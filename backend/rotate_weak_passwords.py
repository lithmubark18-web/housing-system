"""أداة تدوير كلمات المرور الافتراضية/الضعيفة في مخزن الحالة.

تقرأ نفس إعدادات الخادم (ملف JSON محلي أو Supabase/PostgreSQL) وتتحقق من
الحسابات التي ما زالت تستخدم كلمات مرور شائعة مثل 123456، ثم يمكنها توليد
كلمة مرور قوية لكل حساب وطباعتها مرة واحدة لتوزيعها بأمان.

الاستخدام:
    python rotate_weak_passwords.py                 # فحص فقط (افتراضي)
    python rotate_weak_passwords.py --apply         # تدوير فعلي وطباعة الكلمات
    python rotate_weak_passwords.py --apply --only admin,visitor

تحذيرات:
- لا تشارك مخرجات --apply في محادثة أو سجل عام.
- كل حساب مدوّر يُجبر على تغيير كلمة المرور عند أول دخول، وتُلغى جلساته.
"""

from __future__ import annotations

import argparse
import secrets
import string
import sys

from app.core.security import hash_password, verify_password
from app.core.state import store

# كلمات المرور الافتراضية المعروفة التي قد تكون بقيت من البذور القديمة.
WEAK_CANDIDATES = (
    "123456",
    "12345678",
    "123456789",
    "password",
    "admin",
    "admin123",
    "qwerty",
    "111111",
    "000000",
)


def strong_password(length: int = 16) -> str:
    alphabet = string.ascii_letters + string.digits + "!@#$%^&*-_=+"
    while True:
        value = "".join(secrets.choice(alphabet) for _ in range(length))
        if (
            any(c.islower() for c in value)
            and any(c.isupper() for c in value)
            and any(c.isdigit() for c in value)
            and any(c in "!@#$%^&*-_=+" for c in value)
        ):
            return value


def is_weak(user: dict) -> bool:
    stored = str(user.get("passwordHash") or "")
    legacy = str(user.get("password") or "")
    if legacy and legacy in WEAK_CANDIDATES:
        return True
    if not stored:
        return False
    for candidate in WEAK_CANDIDATES:
        if verify_password(candidate, stored):
            return True
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="تدوير كلمات المرور الافتراضية الضعيفة")
    parser.add_argument("--apply", action="store_true", help="تنفيذ التدوير فعلياً (بدونه: فحص فقط)")
    parser.add_argument("--only", default="", help="أسماء مستخدمين محددة مفصولة بفاصلة")
    args = parser.parse_args()

    only = {name.strip().lower() for name in args.only.split(",") if name.strip()}
    store.initialize()
    data = store.read()
    targets = [
        user
        for user in data.get("users", [])
        if isinstance(user, dict)
        and (not only or str(user.get("username", "")).lower() in only)
        and is_weak(user)
    ]
    if not targets:
        print("لا توجد حسابات بكلمات مرور افتراضية معروفة.")
        return 0

    print(f"وجدت {len(targets)} حساباً بكلمة مرور افتراضية/ضعيفة:")
    for user in targets:
        print(f"  - {user.get('username')} ({user.get('roleId') or user.get('role')})")
    if not args.apply:
        print("\nفحص فقط. لإتمام التدوير أعد التشغيل مع --apply.")
        return 0

    rotated: list[tuple[str, str]] = []
    with store.atomic() as draft:
        by_username = {str(u.get("username")): u for u in draft.get("users", []) if isinstance(u, dict)}
        for target in targets:
            username = str(target.get("username"))
            user = by_username.get(username)
            if not user:
                continue
            password = strong_password()
            user["passwordHash"] = hash_password(password)
            user.pop("password", None)
            user["mustChangePassword"] = True
            user["tokenVersion"] = int(user.get("tokenVersion") or 0) + 1
            rotated.append((username, password))

    print("\nكلمات المرور الجديدة (تُطبع مرة واحدة فقط — وزّعها بأمان):")
    for username, password in rotated:
        print(f"  {username}: {password}")
    print("\nكل حساب سيُطلب منه تغيير كلمة المرور عند أول دخول، وجلساته القديمة أُلغيت.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
