"""اختبارات توقيع وتشفير حزم التحديث التلقائي (OTA)."""

from __future__ import annotations

import base64
import hashlib
import io
import zipfile
from pathlib import Path

from cryptography.hazmat.primitives import padding as sym_padding
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from app.api import app_updates
from app.core.config import settings


def _public_decrypt(key: rsa.RSAPublicKey, ciphertext: bytes) -> bytes:
    """فك تشفير عملية أُجريت بالمفتاح الخاص (PKCS#1 v1.5 type 1) كما يفعل التطبيق."""
    numbers = key.public_numbers()
    size = (numbers.n.bit_length() + 7) // 8
    block = pow(int.from_bytes(ciphertext, "big"), numbers.e, numbers.n).to_bytes(size, "big")
    assert block[:2] == b"\x00\x01"
    end = block.index(b"\x00", 2)
    return block[end + 1:]


def test_ota_bundle_is_encrypted_and_signed(tmp_path, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>ok</html>", encoding="utf-8")
    (dist / "app-version.json").write_text(
        '{"version":"9.9.9","appVersion":"9.9.9"}', encoding="utf-8"
    )
    monkeypatch.setattr(app_updates, "DIST_DIR", dist)
    monkeypatch.setattr(settings, "ota_private_key", pem)
    monkeypatch.setattr(settings, "ota_private_key_file", str(tmp_path / "missing.pem"))
    app_updates._manifest_cache.clear()

    built = app_updates._build_bundle()
    assert built is not None
    manifest, target = built
    public_key = key.public_key()

    # 1) التوقيع: البصمة تعود كما هي عند فكها بالمفتاح العام.
    checksum = _public_decrypt(public_key, bytes.fromhex(manifest["checksum"]))
    # 2) مفتاح الجلسة يعود 16 بايت.
    iv_b64, session_b64 = manifest["sessionKey"].split(":")
    iv = base64.b64decode(iv_b64)
    session_key = _public_decrypt(public_key, base64.b64decode(session_b64))
    assert len(iv) == 16 and len(session_key) == 16
    # 3) الحزمة تُفك إلى ZIP سليم وبصمته تطابق الموقّع.
    decryptor = Cipher(algorithms.AES(session_key), modes.CBC(iv)).decryptor()
    padded = decryptor.update(target.read_bytes()) + decryptor.finalize()
    unpadder = sym_padding.PKCS7(128).unpadder()
    plain = unpadder.update(padded) + unpadder.finalize()
    assert hashlib.sha256(plain).digest() == checksum
    with zipfile.ZipFile(io.BytesIO(plain)) as archive:
        assert "index.html" in archive.namelist()


def test_ota_bundle_disabled_without_private_key(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "ota_private_key", "")
    monkeypatch.setattr(settings, "ota_private_key_file", str(tmp_path / "missing.pem"))
    app_updates._manifest_cache.clear()
    assert app_updates._build_bundle() is None


def test_ota_paths_resolve_inside_repo():
    """حزم الواجهة تُقرأ من frontend/dist داخل المستودع مهما كانت بنية app أو backend/app."""
    repo_root = Path(app_updates.__file__).resolve().parents[2]
    assert (repo_root / "app").is_dir()
    assert (repo_root / "frontend").is_dir()
    assert app_updates.DIST_DIR == repo_root / "frontend" / "dist"
    assert app_updates.BACKEND_DIR == repo_root
