from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import padding as sym_padding
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.core.config import settings

router = APIRouter(prefix="/api/app", tags=["app-updates"])

# الواجهة المبنية (Next.js static export) ضمن المستودع — تُحدَّث تلقائياً مع كل نشر.
# نكتشف جذر المستودع من موقع هذا الملف ليعمل في البنية الإنتاجية (app/ في الجذر)
# والبنية المحلية (backend/app/) على حد سواء.
def _repo_root() -> Path:
    here = Path(__file__).resolve()
    for base in here.parents:
        if (base / "frontend").is_dir() and ((base / "app").is_dir() or (base / "backend").is_dir()):
            return base
    return here.parents[2]


REPO_ROOT = _repo_root()
DIST_DIR = REPO_ROOT / "frontend" / "dist"
BACKEND_DIR = REPO_ROOT / "backend" if (REPO_ROOT / "backend").is_dir() else REPO_ROOT

# ذاكرة بيان الحزمة الموقّعة، مفتاحها بصمة محتوى الواجهة.
_manifest_cache: dict[str, dict[str, Any]] = {}


def _dist_fingerprint() -> str:
    """بصمة ثابتة لمحتوى الواجهة (أسماء الملفات وأحجامها)."""
    if not DIST_DIR.is_dir():
        return ""
    digest = hashlib.sha1()
    for path in sorted(DIST_DIR.rglob("*")):
        if not path.is_file():
            continue
        digest.update(path.relative_to(DIST_DIR).as_posix().encode("utf-8"))
        digest.update(str(path.stat().st_size).encode("ascii"))
    return digest.hexdigest()[:8]


def _version_info() -> dict[str, Any]:
    path = DIST_DIR / "app-version.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _bundle_version() -> str:
    fingerprint = _dist_fingerprint()
    if not fingerprint:
        return ""
    base = str(_version_info().get("version") or _version_info().get("appVersion") or "app").strip()
    return f"{base}.{fingerprint}"


def _normalize_pem(raw: str) -> str:
    """يوحّد صيغة PEM الملصوقة في متغيرات البيئة (أسطر هاربة، مسافات، اقتباسات، Base64)."""
    text = raw.strip().lstrip("\ufeff")
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    text = (
        text.replace("\\r\\n", "\n")
        .replace("\\n", "\n")
        .replace("\\r", "\n")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
    )
    blocks = re.findall(
        r"-----BEGIN ([A-Z0-9 ]+)-----(.*?)-----END \1-----", text, flags=re.S
    )
    if not blocks:
        # ربما القيمة Base64 لنص PEM كامل دون أسطر.
        compact = re.sub(r"\s+", "", text)
        if not compact:
            return ""
        try:
            decoded = base64.b64decode(compact + "=" * (-len(compact) % 4)).decode("utf-8")
        except Exception:
            return text
        return _normalize_pem(decoded)
    out: list[str] = []
    for label, body in blocks:
        clean = re.sub(r"\s+", "", body)
        lines = [clean[i : i + 64] for i in range(0, len(clean), 64)]
        out.append(f"-----BEGIN {label}-----\n" + "\n".join(lines) + f"\n-----END {label}-----")
    return "\n".join(out)


def _load_private_key(pem: str) -> rsa.RSAPrivateKey | None:
    for candidate in (pem, _normalize_pem(pem)):
        if not candidate:
            continue
        try:
            key = serialization.load_pem_private_key(candidate.encode("utf-8"), password=None)
        except (ValueError, TypeError):
            continue
        if isinstance(key, rsa.RSAPrivateKey):
            return key
    return None


def _private_key() -> rsa.RSAPrivateKey | None:
    """مفتاح التوقيع الخاص: من متغير البيئة أولاً ثم من ملف على الخادم."""
    pem = (settings.ota_private_key or "").strip()
    key = _load_private_key(pem) if pem else None
    if key is not None:
        return key
    path = Path(settings.ota_private_key_file)
    if not path.is_absolute():
        path = BACKEND_DIR / path
    if path.is_file():
        return _load_private_key(path.read_text(encoding="utf-8"))
    return None


def _unavailable_reason() -> str:
    """سبب رمز 404 برسالة واضحة دون كشف أي قيمة سرية."""
    if _private_key() is None:
        return "مفتاح التوقيع الخاص غير مهيأ"
    if not DIST_DIR.is_dir():
        return "الواجهة المبنية غير موجودة"
    if not _dist_fingerprint() or not _bundle_version():
        return "ملف إصدار الواجهة مفقود"
    return "خطأ غير متوقع في بناء الحزمة"


def _rsa_private_encrypt(key: rsa.RSAPrivateKey, payload: bytes) -> bytes:
    """تشفير بمفتاح RSA الخاص بتبطين PKCS#1 v1.5 (النوع 1).

    يطابق ما تفكّه مكتبة التحديث في التطبيق باستخدام المفتاح العام
    (RSA/ECB/PKCS1Padding في وضع فك التشفير).
    """
    numbers = key.private_numbers()
    modulus = numbers.public_numbers.n
    size = (modulus.bit_length() + 7) // 8
    if len(payload) > size - 11:
        raise ValueError("payload too large for RSA key")
    block = b"\x00\x01" + b"\xff" * (size - 3 - len(payload)) + b"\x00" + payload
    encrypted = pow(int.from_bytes(block, "big"), numbers.d, modulus)
    return encrypted.to_bytes(size, "big")


def _zip_dist() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(DIST_DIR.rglob("*")):
            if path.is_file():
                archive.write(path, path.relative_to(DIST_DIR).as_posix())
    return buffer.getvalue()


def _build_bundle() -> tuple[dict[str, Any], Path] | None:
    """ينشئ حزمة مشفّرة وموقّعة، ويعيد بيانها ومسارها (مع تخزين مؤقت بالبصمة)."""
    key = _private_key()
    fingerprint = _dist_fingerprint()
    version = _bundle_version()
    if key is None or not fingerprint or not version:
        return None
    target = Path(tempfile.gettempdir()) / f"housing-web-bundle-{fingerprint}.enc.zip"
    cached = _manifest_cache.get(fingerprint)
    if cached and target.is_file() and target.stat().st_size > 0:
        return cached, target

    plain = _zip_dist()
    session_key = os.urandom(16)
    iv = os.urandom(16)
    padder = sym_padding.PKCS7(128).padder()
    padded = padder.update(plain) + padder.finalize()
    encryptor = Cipher(algorithms.AES(session_key), modes.CBC(iv)).encryptor()
    encrypted = encryptor.update(padded) + encryptor.finalize()
    tmp = target.with_suffix(target.suffix + ".tmp")
    tmp.write_bytes(encrypted)
    os.replace(tmp, target)

    info = _version_info()
    manifest = {
        "version": version,
        "url": "/api/app/bundle",
        "appVersion": str(info.get("appVersion") or ""),
        "builtAt": str(info.get("builtAt") or ""),
        # SHA-256 للحزمة الأصلية، مشفَّر بالمفتاح الخاص (يفكّه التطبيق بالمفتاح العام).
        "checksum": _rsa_private_encrypt(key, hashlib.sha256(plain).digest()).hex(),
        # مفتاح الجلسة AES: base64(IV):base64(المفتاح مشفَّراً بالمفتاح الخاص).
        "sessionKey": base64.b64encode(iv).decode()
        + ":"
        + base64.b64encode(_rsa_private_encrypt(key, session_key)).decode(),
    }
    _manifest_cache[fingerprint] = manifest
    return manifest, target


@router.get("/manifest")
def update_manifest():
    """بيان آخر حزمة واجهة موقّعة للتطبيق — يقرأه التطبيق عند الإقلاع لتحديث نفسه تلقائياً.

    لا يُعرض شيء إن لم يكن مفتاح التوقيع الخاص مضبوطاً على الخادم؛ فلا يمكن
    أبداً دفع حزمة غير موقّعة إلى التطبيقات.
    """
    bundle = _build_bundle()
    if not bundle:
        raise HTTPException(
            status_code=404,
            detail=f"لا توجد حزمة تحديث موقّعة متاحة ({_unavailable_reason()})",
        )
    manifest, _ = bundle
    return manifest


@router.get("/bundle")
def update_bundle():
    """حزمة الواجهة مشفّرة وموقّعة — يحمّلها تطبيق الجوال ويتحقق منها ويطبّقها عند الإقلاع التالي."""
    bundle = _build_bundle()
    if not bundle:
        raise HTTPException(
            status_code=404,
            detail=f"لا توجد حزمة تحديث موقّعة متاحة ({_unavailable_reason()})",
        )
    manifest, target = bundle
    return FileResponse(
        target,
        media_type="application/zip",
        filename=f"housing-web-bundle-{manifest['version']}.zip",
    )
