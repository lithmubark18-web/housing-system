from __future__ import annotations

import copy
import json
import logging
import os
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

from app.core.config import settings
from app.core.permissions import (
    PERMISSION_IDS,
    ROLE_DEFAULT_BY_ROLE,
    SYSTEM_ROLES,
    default_role_id,
)
from app.core.security import hash_password

logger = logging.getLogger("uvicorn.error")

LIST_KEYS = (
    "buildings",
    "rooms",
    "beds",
    "residents",
    "requests",
    "users",
    "contractors",
    "contractorWorkers",
    "contractorRequests",
    "roles",
    "rotations",
    "notifications",
    "auditLog",
    "guests",
    "attendanceRecords",
    "emergencyStages",
)

DEFAULT_SETTINGS: dict[str, Any] = {
    "orgName": "إدارة السكن",
    "orgSubtitle": "نظام إسكان الموظفين والمتعهدين",
    "buildingLabel": "مبنى",
    "defaultPageSize": 50,
    "lowVacancyThreshold": 5,
    "notifyOnRequestStage": True,
    "notifyOnLowVacancy": True,
    "requireEmployeeCode": True,
    "minWorkerAge": 18,
    "maxWorkerAge": 60,
    # قوالب الرسائل النصية — يحرّرها مدير النظام وتُزامن لكل المستخدمين.
    # المتغيرات المتاحة: {workerName} {workerFirst} {workerLast} {workerCode}
    # {workerCodePart} {requestType} {stage} {stageLabel} {contractor}
    # {department} {requestId} {formNo} {reason} {bedLabel} {capacity}
    # {freeBeds} {totalWorkers} {physicalBeds} {freePhysicalBeds}
    "smsTemplates": {
        "stage": "الأخ {stageLabel}، يرجى اعتماد {requestType} للعامل {workerName}{workerCodePart}، عدد الأسرّة المتاحة {freeBeds} سرير، إجمالي عدد العمال {totalWorkers} عامل.",
        "done": "تم اكتمال طلبك للعامل {workerName}. عدد الأسرّة المتاحة لديك {freeBeds} سرير، وإجمالي عمالك {totalWorkers} عامل.",
        "rejected": "تم رفض طلب العامل {workerName} في مرحلة {stageLabel}. السبب: {reason}",
    },
    # فتح/إغلاق البوابات: الإغلاق يخفي بيانات البوابة فقط ولا يمنع الدخول.
    "portals": {
        "guests": True,
        "employees": True,
        "contractors": True,
        "subcontractors": True,
    },
    "features": {
        "bedRotations": True,
        "auditLog": True,
        "notifications": True,
        "bulkImport": True,
        "contractorPortal": True,
    },
    # خيارات الورديات في التحضير اليومي — يديرها مدير النظام إضافة/تعديل/حذف.
    "attendanceShifts": [
        "الوردية الأولى",
        "الوردية الثانية",
        "الوردية الثالثة",
    ],
    # قوائم منسدلة لنموذج الموظف تُشتق في normalize_state من البيانات الحالية
    # عند غياب مفتاحها، ويديرها مدير النظام إضافة/تعديل/حذف من الإعدادات.
}

LOOKUP_KEYS: tuple[str, ...] = (
    "companies",
    "departments",
    "jobTitles",
    "dutyTypes",
    "shiftTables",
    "originalHousings",
    "serviceTypes",
    "transportTypes",
    "inactiveCompanies",
)


def _distinct_clean(values: Any, limit: int = 500) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in values or []:
        text = str(item or "").strip()
        if not text or text == "غير محدد":
            continue
        key = text.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(text)
    out.sort()
    return out[:limit]


def _derive_lookups(data: dict[str, Any]) -> dict[str, list[str]]:
    """اشتقاق قوائم النماذج المنسدلة من البيانات الحالية عند غياب إعداداتها."""
    residents = [r for r in data.get("residents", []) if isinstance(r, dict)]
    contractors = [c for c in data.get("contractors", []) if isinstance(c, dict)]
    return {
        "companies": _distinct_clean([r.get("company") for r in residents] + [c.get("name") for c in contractors]),
        "departments": _distinct_clean(
            [r.get("department") for r in residents]
            + [c.get("department") for c in contractors]
            + list(CONTRACTOR_DEPARTMENTS)
        ),
        "jobTitles": _distinct_clean([r.get("jobTitle") for r in residents]),
        "dutyTypes": _distinct_clean([r.get("shift") for r in residents]),
        "shiftTables": _distinct_clean([r.get("shiftTable") for r in residents]),
        "originalHousings": _distinct_clean([r.get("originalHousing") for r in residents]),
        "serviceTypes": _distinct_clean([r.get("serviceType") for r in residents]),
        "transportTypes": _distinct_clean([r.get("transportType") for r in residents]),
        # الشركات غير النشطة تُضبط يدوياً من الإعدادات ولا تُشتق من البيانات.
        "inactiveCompanies": [],
    }


def now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _seed_state() -> dict[str, Any]:
    path: Path = settings.seed_path
    if not path.is_file():
        logger.warning("seed.json غير موجود في %s — سيبدأ النظام ببيانات فارغة", path)
        return {key: [] for key in LIST_KEYS}
    with path.open("r", encoding="utf-8") as fh:
        seed = json.load(fh)
    data: dict[str, Any] = {key: seed.get(key) or [] for key in LIST_KEYS}
    return data


def _ensure_roles(data: dict[str, Any]) -> bool:
    changed = False
    roles = data.setdefault("roles", [])
    if not isinstance(roles, list):
        data["roles"] = roles = []
        changed = True
    by_id = {str(r.get("id")): r for r in roles if isinstance(r, dict)}
    for system_role in SYSTEM_ROLES:
        existing = by_id.get(system_role["id"])
        if not existing:
            roles.append(copy.deepcopy(system_role))
            changed = True
            continue
        # الأدوار النظامية تحصل دائماً على صلاحياتها الأساسية والصلاحيات الجديدة.
        perms = existing.get("permissionIds")
        if not isinstance(perms, list):
            perms = []
            existing["permissionIds"] = perms
            changed = True
        if existing.get("id") == "r_admin":
            target = list(PERMISSION_IDS)
        else:
            target = list(system_role["permissionIds"])
        for permission in target:
            if permission not in perms:
                perms.append(permission)
                changed = True
        # تقليم أي صلاحية خارج القائمة الافتراضية للأدوار النظامية.
        stale = [p for p in perms if p not in target]
        for permission in stale:
            perms.remove(permission)
            changed = True
        if existing.get("isSystem") is not True:
            existing["isSystem"] = True
            changed = True
    # ضمان أن كل مستخدم له دور فعلي موجود.
    for user in data.get("users", []):
        if not isinstance(user, dict):
            continue
        role_id = default_role_id(user)
        if role_id not in by_id:
            fallback = SYSTEM_ROLES[0]["id"]
            if user.get("roleId") != fallback:
                user["roleId"] = fallback
                changed = True
    return changed


def _migrate_passwords(data: dict[str, Any]) -> bool:
    """يحوّل كلمات المرور النصية القديمة إلى scrypt دون فقدان الحسابات."""
    changed = False
    for user in data.get("users", []):
        if not isinstance(user, dict):
            continue
        stored_hash = str(user.get("passwordHash") or "").strip()
        legacy = str(user.get("password") or "")
        if legacy:
            if not stored_hash:
                user["passwordHash"] = hash_password(legacy)
            user.pop("password", None)
            changed = True
        elif stored_hash:
            user.pop("password", None)
    return changed


def _normalize_users(data: dict[str, Any]) -> bool:
    changed = False
    for user in data.get("users", []):
        if not isinstance(user, dict):
            continue
        defaults: dict[str, Any] = {
            "name": "",
            "username": "",
            "phone": "",
            "role": "housingSupervisor",
            "roleId": None,
            "contractorId": None,
            "contractorName": "",
            "companyName": "",
            "department": "",
            "isActive": True,
            "mustChangePassword": False,
            "tokenVersion": 0,
            "permissionIds": [],
        }
        for key, value in defaults.items():
            if key not in user:
                user[key] = copy.deepcopy(value)
                changed = True
        if not user.get("roleId"):
            user["roleId"] = ROLE_DEFAULT_BY_ROLE.get(str(user.get("role")), "r_housing")
            changed = True
        if not isinstance(user.get("permissionIds"), list):
            user["permissionIds"] = []
            changed = True
        # حقول النطاق المتعدد (شركات/إدارات) مع إبقاء الحقل المفرد مرآة للقيمة الأولى
        # حتى تعمل نسخ التطبيق القديمة والمنطق المعتمد على القيمة المفردة.
        company_list = user.get("companyNames")
        if not isinstance(company_list, list) or not all(isinstance(x, str) and x.strip() for x in company_list):
            single = str(user.get("companyName") or "").strip()
            user["companyNames"] = [single] if single else []
            changed = True
        dept_list = user.get("departments")
        if not isinstance(dept_list, list) or not all(isinstance(x, str) and x.strip() for x in dept_list):
            single = str(user.get("department") or "").strip()
            user["departments"] = [single] if single else []
            changed = True
    return changed


# ---------------------------------------------------------------------------
# إدارات المتعهدين — تُحدد تلقائياً من اسم المتعهد عند غيابها فقط
# (لا تتجاوز تعديل المدير اليدوي).
# ---------------------------------------------------------------------------
CONTRACTOR_DEPARTMENTS: tuple[str, ...] = (
    "إدارة الشؤون",
    "إدارة التخطيط",
    "إدارة التعبئة",
    "إدارة الصيانة",
)

DEPARTMENT_KEYWORDS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("مطعم", "بوفية", "بوفيه", "زراع", "نظاف", "حلاق", "حلاقة", "صالون"), "إدارة الشؤون"),
    (("دكة تحميل", "دكّة", "دكة", "تحميل"), "إدارة التخطيط"),
    (("تعبئة", "تعبئ"), "إدارة التعبئة"),
)


def contractor_department_for_name(name: str) -> str:
    text = str(name or "").strip()
    for keywords, department in DEPARTMENT_KEYWORDS:
        if any(keyword in text for keyword in keywords):
            return department
    return "إدارة الصيانة"


def _ensure_contractors_departments(data: dict[str, Any]) -> bool:
    changed = False
    departments = set(CONTRACTOR_DEPARTMENTS)
    for contractor in data.get("contractors", []):
        if not isinstance(contractor, dict):
            continue
        current = str(contractor.get("department") or "").strip()
        if current in departments:
            continue
        if current:
            contractor["department"] = current
        else:
            contractor["department"] = contractor_department_for_name(str(contractor.get("name") or ""))
        changed = True
    return changed


# تصحيحات بيانات تُطبّق مرة واحدة فقط (يُسجَّل كل تصحيح في appliedMigrations)
# حتى لا تُلغي أي إعادة توزيع يدوية لاحقة يقوم بها مدير النظام.
DATA_MIGRATIONS: tuple[tuple[str, str, str], ...] = (
    # (المعرّف, اسم المتعهد, الإدارة الصحيحة)
    ("khalid_hazam_affairs_v1", "متعهد خالد حزام", "إدارة الشؤون"),
)


def _apply_data_migrations(data: dict[str, Any]) -> bool:
    applied = data.get("appliedMigrations")
    if not isinstance(applied, list):
        data["appliedMigrations"] = applied = []
    changed = False
    for migration_id, contractor_name, department in DATA_MIGRATIONS:
        if migration_id in applied:
            continue
        target = next(
            (
                contractor for contractor in data.get("contractors", [])
                if isinstance(contractor, dict)
                and " ".join(str(contractor.get("name") or "").split()) == contractor_name
            ),
            None,
        )
        if not target:
            continue
        if str(target.get("department") or "").strip() != department:
            target["department"] = department
            changed = True
        applied.append(migration_id)
        changed = True
    return changed


def _sync_contractor_user_departments(data: dict[str, Any]) -> bool:
    """ربط مباشر: إدارة حساب المتعهد تتبع إدارة المتعهد المرتبط به دائماً."""
    changed = False
    contractors = {
        str(contractor.get("id")): contractor
        for contractor in data.get("contractors", [])
        if isinstance(contractor, dict) and contractor.get("id") is not None
    }
    for user in data.get("users", []):
        if not isinstance(user, dict) or not user.get("contractorId"):
            continue
        contractor = contractors.get(str(user.get("contractorId")))
        if not contractor:
            continue
        department = str(contractor.get("department") or "").strip()
        if str(user.get("department") or "").strip() != department:
            user["department"] = department
            changed = True
        contractor_name = str(contractor.get("name") or "").strip()
        if str(user.get("contractorName") or "").strip() != contractor_name:
            user["contractorName"] = contractor_name
            changed = True
    return changed


def normalize_state(data: dict[str, Any]) -> bool:
    changed = False
    if not isinstance(data, dict):
        raise ValueError("حالة البيانات يجب أن تكون كائناً JSON")
    for key in LIST_KEYS:
        value = data.get(key)
        if not isinstance(value, list):
            data[key] = []
            changed = True
    if data.get("schemaVersion") != 4:
        data["schemaVersion"] = 4
        changed = True
    if not isinstance(data.get("settings"), dict):
        data["settings"] = copy.deepcopy(DEFAULT_SETTINGS)
        changed = True
    else:
        for key, value in DEFAULT_SETTINGS.items():
            if key not in data["settings"]:
                data["settings"][key] = copy.deepcopy(value)
                changed = True
        if not isinstance(data["settings"].get("features"), dict):
            data["settings"]["features"] = copy.deepcopy(DEFAULT_SETTINGS["features"])
            changed = True
        templates = data["settings"].get("smsTemplates")
        if not isinstance(templates, dict):
            data["settings"]["smsTemplates"] = copy.deepcopy(DEFAULT_SETTINGS["smsTemplates"])
            changed = True
        else:
            for key, value in DEFAULT_SETTINGS["smsTemplates"].items():
                if not isinstance(templates.get(key), str) or not templates.get(key).strip():
                    templates[key] = value
                    changed = True
        portals = data["settings"].get("portals")
        if not isinstance(portals, dict):
            data["settings"]["portals"] = copy.deepcopy(DEFAULT_SETTINGS["portals"])
            changed = True
        else:
            for key, value in DEFAULT_SETTINGS["portals"].items():
                if not isinstance(portals.get(key), bool):
                    portals[key] = value
                    changed = True
    lookups = data["settings"].get("lookups")
    if not isinstance(lookups, dict):
        lookups = {}
        data["settings"]["lookups"] = lookups
        changed = True
    derived_lookups: dict[str, list[str]] | None = None
    for lookup_key in LOOKUP_KEYS:
        if not isinstance(lookups.get(lookup_key), list):
            if derived_lookups is None:
                derived_lookups = _derive_lookups(data)
            lookups[lookup_key] = derived_lookups.get(lookup_key, [])
            changed = True
    if data.pop("tokens", None) is not None:
        changed = True
    revision = data.get("stateRevision")
    if not isinstance(revision, int) or isinstance(revision, bool) or revision < 0:
        data["stateRevision"] = 0
        changed = True
    changed = _ensure_roles(data) or changed
    changed = _migrate_passwords(data) or changed
    changed = _normalize_users(data) or changed
    changed = _ensure_contractors_departments(data) or changed
    changed = _apply_data_migrations(data) or changed
    changed = _sync_contractor_user_departments(data) or changed
    changed = _ensure_buildings_housing_type(data) or changed
    return changed


HOUSING_TYPES: tuple[str, ...] = ("internal", "external")


def _ensure_buildings_housing_type(data: dict[str, Any]) -> bool:
    """ضبط نوع السكن لكل مبنى (داخلي افتراضياً) مع backfill للبيانات القديمة."""
    changed = False
    for building in data.get("buildings", []):
        if not isinstance(building, dict):
            continue
        raw = str(building.get("housingType") or "").strip().lower()
        if raw not in HOUSING_TYPES:
            building["housingType"] = HOUSING_TYPES[0]
            changed = True
    return changed


def counts(data: dict[str, Any]) -> dict[str, int]:
    return {
        "buildings": len(data.get("buildings") or []),
        "rooms": len(data.get("rooms") or []),
        "beds": len(data.get("beds") or []),
        "residents": len(data.get("residents") or []),
        "requests": len(data.get("requests") or []),
        "users": len(data.get("users") or []),
        "contractors": len(data.get("contractors") or []),
        "contractorWorkers": len(data.get("contractorWorkers") or []),
        "contractorRequests": len(data.get("contractorRequests") or []),
        "roles": len(data.get("roles") or []),
        "rotations": len(data.get("rotations") or []),
        "notifications": len(data.get("notifications") or []),
        "auditLog": len(data.get("auditLog") or []),
    }


class StateConflictError(RuntimeError):
    """يُرفع عندما تكون نسخة الخادم المحلية قديمة إزاء نسخة أحدث في قاعدة البيانات."""


class StateStore:
    """مخزن الحالة الموحّد: ملف JSON محلي أو جدول kv_store في PostgreSQL.

    المفتاح الافتراضي هو housing_state_v1 نفسه المستخدم في النسخة الحالية،
    لذلك تبقى بيانات الإنتاج كما هي عند تشغيل الخادم الجديد.
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._data: dict[str, Any] = {}
        self.mode = "postgres" if settings.database_url.strip() else "file"
        self._engine: Engine | None = None

    # ------------------------------------------------------------------ setup
    def initialize(self) -> None:
        with self._lock:
            if self.mode == "postgres":
                self._init_pg()
                data, exists = self._read_pg()
            else:
                data, exists = self._read_file()
            if not exists:
                data = _seed_state()
            changed = normalize_state(data)
            self._data = data
            if not exists or changed:
                try:
                    self._save_locked()
                except StateConflictError:
                    if self.mode != "postgres":
                        raise
                    # نسخة أخرى من الخادم كتبت أثناء الإقلاع: نكمل بأحدث نسخة.
                    logger.warning("تعارض أثناء تهيئة المخزن — تمت إعادة قراءة أحدث نسخة")
                    fresh, fresh_exists = self._read_pg()
                    if fresh_exists:
                        normalize_state(fresh)
                        self._data = fresh
            logger.info(
                "التخزين: %s — %s",
                "PostgreSQL kv_store" if self.mode == "postgres" else str(settings.data_path),
                counts(self._data),
            )

    # ---------------------------------------------------------------- postgres
    def _connect_engine(self) -> Engine:
        if self._engine is None:
            self._engine = create_engine(
                settings.sqlalchemy_database_url,
                pool_pre_ping=True,
                pool_size=3,
                max_overflow=5,
                pool_recycle=1800,
            )
        return self._engine

    def _init_pg(self) -> None:
        engine = self._connect_engine()
        with engine.begin() as conn:
            conn.execute(
                text(
                    "CREATE TABLE IF NOT EXISTS kv_store ("
                    "key TEXT PRIMARY KEY, "
                    "value JSONB NOT NULL, "
                    "updated_at TIMESTAMPTZ NOT NULL DEFAULT now())"
                )
            )

    def _read_pg(self) -> tuple[dict[str, Any], bool]:
        engine = self._connect_engine()
        with engine.begin() as conn:
            row = conn.execute(
                text("SELECT value FROM kv_store WHERE key = :key"),
                {"key": settings.state_key},
            ).fetchone()
        if not row:
            return {}, False
        value = row[0]
        if isinstance(value, str):
            value = json.loads(value)
        if not isinstance(value, dict):
            raise RuntimeError("قيمة kv_store ليست كائن JSON صالحاً")
        return value, True

    def _save_pg(self, data: dict[str, Any]) -> None:
        engine = self._connect_engine()
        expected = int(data.get("stateRevision") or 0)
        data["stateRevision"] = expected + 1
        payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        with engine.begin() as conn:
            result = conn.execute(
                text(
                    "UPDATE kv_store SET value = CAST(:value AS JSONB), updated_at = now() "
                    "WHERE key = :key "
                    "AND COALESCE((value->>'stateRevision')::int, 0) = :expected"
                ),
                {"key": settings.state_key, "value": payload, "expected": expected},
            )
            if result.rowcount:
                return
            inserted = conn.execute(
                text(
                    "INSERT INTO kv_store (key, value, updated_at) "
                    "VALUES (:key, CAST(:value AS JSONB), now()) "
                    "ON CONFLICT (key) DO NOTHING"
                ),
                {"key": settings.state_key, "value": payload},
            )
            if inserted.rowcount:
                return
            # نسخة أخرى من الخادم كتبت قبلنا: نقرأ أحدث نسخة ونرفض العملية
            # بدل الكتابة فوقها بصمت (يمنع فقدان التحديثات).
            row = conn.execute(
                text("SELECT value FROM kv_store WHERE key = :key"),
                {"key": settings.state_key},
            ).fetchone()
        data["stateRevision"] = expected
        if row:
            latest = row[0]
            if isinstance(latest, str):
                latest = json.loads(latest)
            if isinstance(latest, dict):
                self._data = latest
        raise StateConflictError("تغيّرت البيانات من نسخة أخرى من الخادم — أعد المحاولة")

    # -------------------------------------------------------------------- file
    def _read_file(self) -> tuple[dict[str, Any], bool]:
        path = settings.data_path
        if not path.is_file():
            return {}, False
        try:
            with path.open("r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                return data, True
            logger.error("data.json ليس كائناً JSON — سيتم تجاهله")
        except (OSError, ValueError) as exc:
            logger.error("تعذر قراءة data.json: %s", exc)
        return {}, False

    def _save_file(self, data: dict[str, Any]) -> None:
        path = settings.data_path
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, path)

    # ------------------------------------------------------------------- core
    def _save_locked(self) -> None:
        if self.mode == "postgres":
            self._save_pg(self._data)
        else:
            self._data["stateRevision"] = int(self._data.get("stateRevision") or 0) + 1
            self._save_file(self._data)

    @property
    def revision(self) -> int:
        with self._lock:
            return int(self._data.get("stateRevision") or 0)

    def save(self) -> None:
        with self._lock:
            self._save_locked()

    def read(self) -> dict[str, Any]:
        """قراءة مرجعية للبيانات. لا تُعدّل النتيجة خارج transaction."""
        with self._lock:
            return self._data

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self._data)

    @contextmanager
    def transaction(self) -> Iterator[dict[str, Any]]:
        with self._lock:
            yield self._data
            self._save_locked()

    @contextmanager
    def atomic(self) -> Iterator[dict[str, Any]]:
        """معاملة ذرّية: تُطبّق التعديلات على نسخة، ولا تُحفظ عند حدوث خطأ."""
        with self._lock:
            draft = copy.deepcopy(self._data)
            yield draft
            self._data = draft
            self._save_locked()

    def replace(self, data: dict[str, Any]) -> None:
        with self._lock:
            normalize_state(data)
            # النسخة المستوردة قد تحمل ترقيماً قديماً؛ نعتمد ترقيم المخزن الحالي.
            data["stateRevision"] = int(self._data.get("stateRevision") or 0)
            self._data = data
            self._save_locked()

    def diagnostics(self) -> dict[str, Any]:
        with self._lock:
            return {
                "mode": self.mode,
                "stateKey": settings.state_key if self.mode == "postgres" else str(settings.data_path),
                "counts": counts(self._data),
                "schemaVersion": self._data.get("schemaVersion", 4),
                "revision": int(self._data.get("stateRevision") or 0),
            }


store = StateStore()
