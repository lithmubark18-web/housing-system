from __future__ import annotations

import base64
import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt

from app.core.config import settings

ALGORITHM = "HS256"

MAX_N = 2**20
MAX_R = 16
MAX_P = 4
# أقصى ذاكرة لـscrypt (بايت). القيمة الافتراضية في OpenSSL (32MB) لا تكفي لـn=2^15.
SCRYPT_MAXMEM = 2_147_483_647

MIN_PASSWORD_LENGTH = 8
COMMON_PASSWORDS = {
    "123456",
    "1234567",
    "12345678",
    "123456789",
    "1234567890",
    "password",
    "password1",
    "qwerty",
    "qwerty123",
    "11111111",
    "00000000",
    "admin",
    "admin123",
    "adminadmin",
    "iloveyou",
    "letmein",
    "welcome",
    "welcome1",
    "abc12345",
    "a1234567",
    "passw0rd",
    "p@ssw0rd",
    "changeme",
    "change-me-in-production",
}


def password_problem(password: str) -> str | None:
    """يعيد رسالة عربية عند ضعف كلمة المرور، أو None إذا كانت مقبولة."""
    value = str(password or "")
    if len(value.strip()) < MIN_PASSWORD_LENGTH:
        return f"كلمة المرور يجب أن تكون {MIN_PASSWORD_LENGTH} أحرف على الأقل"
    lowered = value.strip().lower()
    if lowered in COMMON_PASSWORDS:
        return "كلمة المرور شائعة جداً — اختر كلمة أبسط تخميناً"
    if lowered.isdigit() or lowered.isalpha():
        return "كلمة المرور يجب أن تجمع بين حروف وأرقام على الأقل"
    return None


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    log_n = max(1, min(int(settings.scrypt_log_n), MAX_N.bit_length() - 1))
    n = 2**log_n
    r, p = 8, 1
    digest = hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=n, r=r, p=p, maxmem=SCRYPT_MAXMEM
    )
    return "scrypt$%d$%d$%d$%s$%s" % (
        n,
        r,
        p,
        base64.urlsafe_b64encode(salt).decode().rstrip("="),
        base64.urlsafe_b64encode(digest).decode().rstrip("="),
    )


def verify_password(password: str, stored: str) -> bool:
    if not stored:
        return False
    try:
        scheme, n, r, p, salt_b64, digest_b64 = stored.split("$", 5)
        if scheme != "scrypt":
            return False
        padding_salt = "=" * (-len(salt_b64) % 4)
        padding_digest = "=" * (-len(digest_b64) % 4)
        salt = base64.urlsafe_b64decode(salt_b64 + padding_salt)
        expected = base64.urlsafe_b64decode(digest_b64 + padding_digest)
        n = max(1, min(int(n), MAX_N))
        r = max(1, min(int(r), MAX_R))
        p = max(1, min(int(p), MAX_P))
        actual = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=n, r=r, p=p, maxmem=SCRYPT_MAXMEM
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


_DUMMY_HASH = hash_password("dummy-password-for-timing")


def verify_password_or_dummy(password: str, stored: str) -> bool:
    """يتحقق من كلمة المرور ويستهلك نفس الزمن حتى لو لم يكن الحساب موجوداً."""
    if not stored:
        verify_password(password, _DUMMY_HASH)
        return False
    return verify_password(password, stored)



def verify_legacy_password(password: str, stored: str) -> bool:
    if not stored:
        return False
    return hmac.compare_digest(password.encode("utf-8"), str(stored).encode("utf-8"))


def create_token(subject: str, token_type: str, expires_delta: timedelta, token_version: int = 0) -> str:
    now = datetime.now(timezone.utc)
    payload: dict[str, Any] = {
        "sub": subject,
        "type": token_type,
        "pv": token_version,
        "iat": now,
        "exp": now + expires_delta,
    }
    return jwt.encode(payload, settings.secret_key, algorithm=ALGORITHM)


def create_access_token(user_id: str, token_version: int = 0) -> str:
    return create_token(
        user_id,
        "access",
        timedelta(minutes=settings.access_token_expire_minutes),
        token_version,
    )


def create_refresh_token(user_id: str, token_version: int = 0) -> str:
    return create_token(
        user_id,
        "refresh",
        timedelta(days=settings.refresh_token_expire_days),
        token_version,
    )


def decode_token(token: str) -> dict[str, Any]:
    return jwt.decode(token, settings.secret_key, algorithms=[ALGORITHM])
