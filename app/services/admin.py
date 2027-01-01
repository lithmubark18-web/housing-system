from __future__ import annotations

from typing import Any

from app.core.permissions import (
    PERMISSION_IDS,
    ROLE_DEFAULT_BY_ROLE,
    ROLE_LABELS,
    SYSTEM_ROLES,
    default_role_id,
    effective_permissions,
    public_user,
)
from app.core.security import hash_password, password_problem
from app.core.state import contractor_department_for_name
from app.services.common import (
    ServiceError,
    add_audit,
    add_notification,
    clean_str,
    int_value,
    new_id,
    now_iso,
)
from app.services.housing import (
    bed_by_id,
    building_by_id,
    by_id,
    contractor_by_id,
    contractor_payload,
    normalize_housing_type,
    residents_for_contractor,
    room_by_id,
)


def resident_rows_all(data: dict[str, Any], contractor_id: Any) -> list[dict[str, Any]]:
    """كل أسماء عمالة المتعهد: الساكنون + المسجّلون (بدون تكرار بالاسم/البطاقة)."""
    rows: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for r in residents_for_contractor(data, contractor_id):
        key = (clean_str(r.get("name")), clean_str(r.get("cardNumber")))
        if key in seen:
            continue
        seen.add(key)
        rows.append(r)
    for w in data.get("contractorWorkers", []):
        if str(w.get("contractorId")) != str(contractor_id):
            continue
        key = (clean_str(w.get("fullName")), clean_str(w.get("cardNumber")))
        if key in seen:
            continue
        seen.add(key)
        row = dict(w)
        row["name"] = row.get("fullName")
        rows.append(row)
    return rows


def role_name_for_id(data: dict[str, Any], role_id: str) -> str:
    role = by_id(data.get("roles", []), role_id)
    perms = set((role or {}).get("permissionIds") or [])
    if role_id == "r_admin" or "admin.users" in perms:
        return "admin"
    if "contractor.portal" in perms:
        return "contractor"
    if role_id == "r_dept_attendance":
        return "deptAttendance"
    if role_id == "r_dept_manager" or "requests.department" in perms:
        return "deptManager"
    if perms & {"attendance.view", "attendance.manage"}:
        return "deptAttendance"
    if "requests.supervise" in perms:
        return "housingSupervisor"
    if "requests.security" in perms:
        return "securitySupervisor"
    if "requests.visitor" in perms:
        return "visitorSupervisor"
    return "housingSupervisor"


DEPT_ATTENDANCE_ROLE = "r_dept_attendance"


def _require_attendance_department(role_id: str, department: Any) -> None:
    """مسؤول تحضير الإدارة يجب ربطه بإدارة محددة (أو أكثر) حتى لا يرى عمال كل الإدارات."""
    if role_id != DEPT_ATTENDANCE_ROLE:
        return
    if isinstance(department, (list, tuple, set)):
        if not any(clean_str(item) for item in department):
            raise ServiceError("يرجى تحديد الإدارة لمسؤول تحضير الإدارة")
    elif not clean_str(department):
        raise ServiceError("يرجى تحديد الإدارة لمسؤول تحضير الإدارة")


def _scope_name_list(payload: dict[str, Any], plural_key: str, singular_key: str) -> list[str]:
    """يقرأ قائمة الأسماء المتعددة مع الرجوع للحقل المفرد القديم."""
    values = _clean_name_list(payload.get(plural_key))
    if values:
        return values
    single = clean_str(payload.get(singular_key))
    return [single] if single else []


def _username_taken(data: dict[str, Any], username: str, except_id: str | None = None) -> bool:
    target = username.strip().lower()
    return any(
        str(u.get("username", "")).strip().lower() == target and str(u.get("id")) != str(except_id or "")
        for u in data.get("users", [])
    )


def create_user(data: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    name = clean_str(payload.get("name"))
    username = clean_str(payload.get("username"))
    password = str(payload.get("password") or "")
    role_id = clean_str(payload.get("roleId")) or default_role_id(payload)
    if not name:
        raise ServiceError("يرجى إدخال الاسم")
    if not username:
        raise ServiceError("يرجى إدخال اسم المستخدم")
    if " " in username:
        raise ServiceError("اسم المستخدم لا يجب أن يحتوي مسافات")
    if _username_taken(data, username):
        raise ServiceError("اسم المستخدم مستخدم مسبقاً", 409)
    problem = password_problem(password)
    if problem:
        raise ServiceError(problem)
    if not by_id(data.get("roles", []), role_id):
        raise ServiceError("الدور المحدد غير موجود", 404)
    housing_type = None
    if role_id == "r_housing":
        housing_type = normalize_housing_type(payload.get("housingType"))
        if housing_type not in {"internal", "external"}:
            raise ServiceError("يرجى تحديد نوع السكن لمراقب السكن")

    contractor_id = payload.get("contractorId") or None
    contractor = contractor_by_id(data, contractor_id) if contractor_id else None
    if role_id == "r_contractor" and not contractor:
        raise ServiceError("يجب ربط حساب المتعهد بمتعهد موجود")
    if contractor:
        department_names = [clean_str(contractor.get("department"))] if clean_str(contractor.get("department")) else []
        company_names: list[str] = []
    else:
        department_names = _scope_name_list(payload, "departments", "department")
        company_names = _scope_name_list(payload, "companyNames", "companyName")
    _require_attendance_department(role_id, department_names)
    user = {
        "id": new_id("u_"),
        "name": name,
        "username": username,
        "passwordHash": hash_password(password),
        "role": role_name_for_id(data, role_id),
        "roleId": role_id,
        "housingType": housing_type,
        "phone": clean_str(payload.get("phone")),
        "contractorId": contractor.get("id") if contractor else None,
        "contractorName": clean_str((contractor or {}).get("name")),
        "companyName": company_names[0] if company_names else "",
        "companyNames": company_names,
        # إدارة حساب المتعهد تُشتق دائماً من سجل المتعهد المرتبط به ولا تُقبل يدوياً.
        "department": department_names[0] if department_names else "",
        "departments": department_names,
        "permissionIds": [],
        "isActive": payload.get("isActive", True) is not False,
        "mustChangePassword": bool(payload.get("mustChangePassword")),
        "tokenVersion": 0,
        "createdAt": now_iso(),
        "updatedAt": now_iso(),
    }
    data.setdefault("users", []).insert(0, user)
    add_audit(data, actor, "user_created", "user", user["id"], {"username": username, "roleId": role_id})
    return user


def update_user(data: dict[str, Any], user: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    actor_id = str((actor or {}).get("id"))
    # تحقق استباقي قبل أي تعديل: دور تحضير الإدارة يتطلب إدارة محددة.
    prospective_role = clean_str(payload.get("roleId")) if "roleId" in payload else str(user.get("roleId") or "")
    prospective_contractor_id = (
        (payload.get("contractorId") or None) if "contractorId" in payload else user.get("contractorId")
    )
    prospective_contractor = (
        contractor_by_id(data, prospective_contractor_id) if prospective_contractor_id else None
    )
    if prospective_contractor is not None:
        prospective_departments = [prospective_contractor.get("department")]
    elif "departments" in payload or "department" in payload:
        prospective_departments = _scope_name_list(payload, "departments", "department")
    else:
        prospective_departments = user.get("departments") or [user.get("department")]
    if prospective_role == DEPT_ATTENDANCE_ROLE:
        _require_attendance_department(prospective_role, prospective_departments)
    if "name" in payload:
        if not clean_str(payload.get("name")):
            raise ServiceError("يرجى إدخال الاسم")
        user["name"] = clean_str(payload.get("name"))
    if "username" in payload:
        username = clean_str(payload.get("username"))
        if not username:
            raise ServiceError("يرجى إدخال اسم المستخدم")
        if _username_taken(data, username, str(user.get("id"))):
            raise ServiceError("اسم المستخدم مستخدم مسبقاً", 409)
        user["username"] = username
    if "roleId" in payload:
        role_id = clean_str(payload.get("roleId"))
        if not by_id(data.get("roles", []), role_id):
            raise ServiceError("الدور المحدد غير موجود", 404)
        user["roleId"] = role_id
        user["role"] = role_name_for_id(data, role_id)
    effective_role_id = str(user.get("roleId") or "")
    if effective_role_id == "r_housing":
        if "housingType" in payload or "roleId" in payload:
            housing_type = normalize_housing_type(
                payload.get("housingType", user.get("housingType"))
            )
            if housing_type not in {"internal", "external"}:
                raise ServiceError("يرجى تحديد نوع السكن لمراقب السكن")
            user["housingType"] = housing_type
    else:
        user["housingType"] = None

    if "contractorId" in payload:
        contractor_id = payload.get("contractorId") or None
        contractor = contractor_by_id(data, contractor_id) if contractor_id else None
        user["contractorId"] = contractor.get("id") if contractor else None
        user["contractorName"] = clean_str((contractor or {}).get("name"))
    if "phone" in payload:
        user["phone"] = clean_str(payload.get("phone"))
    if "companyNames" in payload or "companyName" in payload:
        company_names = _scope_name_list(payload, "companyNames", "companyName")
        user["companyNames"] = company_names
        user["companyName"] = company_names[0] if company_names else ""
    linked = contractor_by_id(data, user.get("contractorId")) if user.get("contractorId") else None
    if str(user.get("roleId") or "") == "r_contractor" and not linked:
        raise ServiceError("يجب ربط حساب المتعهد بمتعهد موجود")
    if linked is not None:
        # إدارة حساب المتعهد تُشتق من سجل المتعهد دائماً، وأي قيمة مرسلة يدوياً تُتجاهل.
        linked_department = clean_str(linked.get("department"))
        user["department"] = linked_department
        user["departments"] = [linked_department] if linked_department else []
        user["contractorName"] = clean_str(linked.get("name"))
    elif "departments" in payload or "department" in payload:
        department_names = _scope_name_list(payload, "departments", "department")
        user["departments"] = department_names
        user["department"] = department_names[0] if department_names else ""
    if "isActive" in payload:
        active = payload.get("isActive") is not False
        if str(user.get("id")) == actor_id and not active:
            raise ServiceError("لا يمكنك تعطيل حسابك الحالي")
        if user.get("roleId") == "r_admin" and not active:
            _ensure_not_last_admin(data, user)
        user["isActive"] = active
    password = str(payload.get("password") or "")
    if password:
        problem = password_problem(password)
        if problem:
            raise ServiceError(problem)
        user["passwordHash"] = hash_password(password)
        user["tokenVersion"] = int_value(user.get("tokenVersion")) + 1
        user["mustChangePassword"] = bool(payload.get("mustChangePassword", False))
        user["passwordChangedAt"] = now_iso()
    if "mustChangePassword" in payload:
        user["mustChangePassword"] = bool(payload.get("mustChangePassword"))
    user["updatedAt"] = now_iso()
    add_audit(data, actor, "user_updated", "user", user.get("id"), {"username": user.get("username")})
    return user


def _ensure_not_last_admin(data: dict[str, Any], user: dict[str, Any]) -> None:
    admins = [
        u for u in data.get("users", [])
        if u.get("roleId") == "r_admin" and u.get("isActive", True) is not False
    ]
    if len(admins) <= 1 and str(admins[0].get("id")) == str(user.get("id")):
        raise ServiceError("لا يمكن إزالة أو تعطيل آخر مدير نظام نشط", 409)


def delete_user(data: dict[str, Any], user: dict[str, Any], actor: dict[str, Any] | None = None) -> None:
    if str(user.get("id")) == str((actor or {}).get("id")):
        raise ServiceError("لا يمكنك حذف حسابك الحالي", 409)
    if user.get("roleId") == "r_admin":
        _ensure_not_last_admin(data, user)
    data["users"] = [u for u in data.get("users", []) if str(u.get("id")) != str(user.get("id"))]
    add_audit(data, actor, "user_deleted", "user", user.get("id"), {"username": user.get("username")})


def reset_user_password(data: dict[str, Any], user: dict[str, Any], password: str, actor: dict[str, Any] | None = None) -> None:
    problem = password_problem(password)
    if problem:
        raise ServiceError(problem)
    user["passwordHash"] = hash_password(password)
    user["tokenVersion"] = int_value(user.get("tokenVersion")) + 1
    user["mustChangePassword"] = True
    user["passwordChangedAt"] = now_iso()
    add_audit(data, actor, "user_password_reset", "user", user.get("id"), {"username": user.get("username")})


def _sanitize_permissions(values: Any) -> list[str]:
    if not isinstance(values, list):
        return []
    return [p for p in PERMISSION_IDS if p in {str(v) for v in values}]


def create_role(data: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    name = clean_str(payload.get("name"))
    if not name:
        raise ServiceError("يرجى إدخال اسم الدور")
    if any(clean_str(r.get("name")) == name for r in data.get("roles", [])):
        raise ServiceError("يوجد دور بنفس الاسم", 409)
    role = {
        "id": new_id("r_"),
        "name": name,
        "description": clean_str(payload.get("description")),
        "isSystem": False,
        "permissionIds": _sanitize_permissions(payload.get("permissionIds")),
        "createdAt": now_iso(),
    }
    data.setdefault("roles", []).append(role)
    add_audit(data, actor, "role_created", "role", role["id"], {"name": name})
    return role


def update_role(data: dict[str, Any], role: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    if "name" in payload:
        name = clean_str(payload.get("name"))
        if not name:
            raise ServiceError("يرجى إدخال اسم الدور")
        if any(clean_str(r.get("name")) == name and r.get("id") != role.get("id") for r in data.get("roles", [])):
            raise ServiceError("يوجد دور بنفس الاسم", 409)
        role["name"] = name
    if "description" in payload:
        role["description"] = clean_str(payload.get("description"))
    if "permissionIds" in payload:
        if role.get("id") == "r_admin":
            role["permissionIds"] = list(PERMISSION_IDS)
        else:
            role["permissionIds"] = _sanitize_permissions(payload.get("permissionIds"))
    role["updatedAt"] = now_iso()
    add_audit(data, actor, "role_updated", "role", role.get("id"), {"name": role.get("name")})
    return role


def delete_role(data: dict[str, Any], role: dict[str, Any], actor: dict[str, Any] | None = None) -> None:
    if role.get("isSystem") or str(role.get("id")) in {r["id"] for r in SYSTEM_ROLES}:
        raise ServiceError("لا يمكن حذف الأدوار النظامية", 409)
    if any(str(u.get("roleId")) == str(role.get("id")) for u in data.get("users", [])):
        raise ServiceError("لا يمكن حذف دور مرتبط بمستخدمين", 409)
    data["roles"] = [r for r in data.get("roles", []) if str(r.get("id")) != str(role.get("id"))]
    add_audit(data, actor, "role_deleted", "role", role.get("id"), {"name": role.get("name")})


def users_payload(data: dict[str, Any]) -> list[dict[str, Any]]:
    return [public_user(u, data.get("roles", [])) for u in data.get("users", [])]


# ---------------------------------------------------------------------------
# المتعهدون
# ---------------------------------------------------------------------------

def create_contractor(data: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    name = clean_str(payload.get("name"))
    if not name:
        raise ServiceError("يرجى إدخال اسم المتعهد/المقاول")
    if any(clean_str(c.get("name")) == name for c in data.get("contractors", [])):
        raise ServiceError("يوجد متعهد بنفس الاسم", 409)
    building_ids = [str(v) for v in (payload.get("buildingIds") or [])]
    if not building_ids:
        raise ServiceError("يرجى اختيار مبنى واحد على الأقل")
    for bid in building_ids:
        if not building_by_id(data, bid):
            raise ServiceError("أحد المباني المحددة غير موجود", 404)
    contractor = {
        "id": new_id("ctr_"),
        "name": name,
        "contractorType": clean_str(payload.get("contractorType")) or "general",
        "contractorClass": (
            clean_str(payload.get("contractorClass"))
            if clean_str(payload.get("contractorClass")) in {"شركة", "متعهد", "مقاول"}
            else "متعهد"
        ),
        "department": (
            clean_str(payload.get("department"))
            or contractor_department_for_name(name)
        ),
        "contactPhone": clean_str(payload.get("contactPhone")),
        "contactEmail": clean_str(payload.get("contactEmail")),
        "status": clean_str(payload.get("status")) or "active",
        "buildingIds": building_ids,
        "bedQuota": max(0, int_value(payload.get("bedQuota"))),
        "notes": clean_str(payload.get("notes")),
        "createdAt": now_iso(),
    }
    data.setdefault("contractors", []).append(contractor)
    add_audit(data, actor, "contractor_created", "contractor", contractor["id"], {"name": name})
    return contractor


def update_contractor(data: dict[str, Any], contractor: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    if "name" in payload:
        name = clean_str(payload.get("name"))
        if not name:
            raise ServiceError("يرجى إدخال اسم المتعهد/المقاول")
        if any(clean_str(c.get("name")) == name and c.get("id") != contractor.get("id") for c in data.get("contractors", [])):
            raise ServiceError("يوجد متعهد بنفس الاسم", 409)
        contractor["name"] = name
    if "buildingIds" in payload:
        building_ids = [str(v) for v in (payload.get("buildingIds") or [])]
        if not building_ids:
            raise ServiceError("يرجى اختيار مبنى واحد على الأقل")
        for bid in building_ids:
            if not building_by_id(data, bid):
                raise ServiceError("أحد المباني المحددة غير موجود", 404)
        removed = {str(v) for v in (contractor.get("buildingIds") or [])} - set(building_ids)
        workers = residents_for_contractor(data, contractor.get("id"))
        conflict = [w for w in workers if str(w.get("buildingId")) in removed]
        if conflict:
            raise ServiceError("لا يمكن إزالة مبنى يحتوي عمالاً مسكّنين لهذا المتعهد", 409)
        contractor["buildingIds"] = building_ids
    for field, default in (("contractorType", "general"), ("contactPhone", ""), ("contactEmail", ""), ("status", "active"), ("notes", "")):
        if field in payload:
            contractor[field] = clean_str(payload.get(field)) or default
    if "contractorClass" in payload:
        value = clean_str(payload.get("contractorClass"))
        contractor["contractorClass"] = value if value in {"شركة", "متعهد", "مقاول"} else "متعهد"
    if "department" in payload:
        department = clean_str(payload.get("department"))
        contractor["department"] = department or contractor_department_for_name(str(contractor.get("name") or ""))
    if "bedQuota" in payload:
        contractor["bedQuota"] = max(0, int_value(payload.get("bedQuota")))
    contractor["updatedAt"] = now_iso()
    # مصدر الحقيقة لإدارة الحساب هو سجل المتعهد: ننشرها فوراً على كل حسابات الدخول المرتبطة.
    department = clean_str(contractor.get("department"))
    contractor_name = clean_str(contractor.get("name"))
    for linked_user in data.get("users", []):
        if str(linked_user.get("contractorId")) != str(contractor.get("id")):
            continue
        if clean_str(linked_user.get("department")) != department:
            linked_user["department"] = department
        if clean_str(linked_user.get("contractorName")) != contractor_name:
            linked_user["contractorName"] = contractor_name
        linked_user["updatedAt"] = now_iso()
    add_audit(data, actor, "contractor_updated", "contractor", contractor.get("id"), {"name": contractor.get("name")})
    return contractor


def delete_contractor(data: dict[str, Any], contractor: dict[str, Any], actor: dict[str, Any] | None = None) -> None:
    workers = residents_for_contractor(data, contractor.get("id"))
    if workers:
        raise ServiceError("لا يمكن حذف متعهد مرتبط بعمال مسكّنين", 409)
    if any(str(u.get("contractorId")) == str(contractor.get("id")) for u in data.get("users", [])):
        raise ServiceError("لا يمكن حذف متعهد مرتبط بمستخدم دخول", 409)
    data["contractors"] = [c for c in data.get("contractors", []) if str(c.get("id")) != str(contractor.get("id"))]
    add_audit(data, actor, "contractor_deleted", "contractor", contractor.get("id"), {"name": contractor.get("name")})


def link_residents(data: dict[str, Any], contractor: dict[str, Any], resident_ids: list[str], actor: dict[str, Any] | None = None) -> int:
    changed = 0
    ids = {str(v) for v in resident_ids}
    for resident in data.get("residents", []):
        if str(resident.get("id")) in ids:
            resident["contractorId"] = contractor.get("id")
            resident["company"] = clean_str(contractor.get("name"))
            resident["updatedAt"] = now_iso()
            changed += 1
    add_audit(data, actor, "contractor_workers_linked", "contractor", contractor.get("id"), {"count": changed})
    return changed


def unlink_resident(data: dict[str, Any], resident: dict[str, Any], actor: dict[str, Any] | None = None) -> None:
    resident["contractorId"] = None
    resident["updatedAt"] = now_iso()
    add_audit(data, actor, "resident_unlinked_from_contractor", "resident", resident.get("id"), {"name": resident.get("name")})


# ---------------------------------------------------------------------------
# الإعدادات
# ---------------------------------------------------------------------------

SETTING_KEYS = {
    "orgName", "orgSubtitle", "buildingLabel", "defaultPageSize",
    "lowVacancyThreshold", "notifyOnRequestStage", "notifyOnLowVacancy",
    "requireEmployeeCode", "minWorkerAge", "maxWorkerAge", "smsTemplates", "portals",
    "attendanceShifts", "lookups",
}


def _clean_name_list(value: Any, limit: int = 50, max_len: int = 80) -> list[str]:
    """توحيد قائمة أسماء (شركات/إدارات/ورديات): إزالة الفارغ والتكرار مع الحفاظ على الترتيب."""
    if value is None:
        return []
    raw = value if isinstance(value, (list, tuple, set)) else [value]
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        text = clean_str(item)[:max_len]
        if not text:
            continue
        key = text.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(text)
        if len(out) >= limit:
            break
    return out


def update_settings(data: dict[str, Any], payload: dict[str, Any], actor: dict[str, Any] | None = None) -> dict[str, Any]:
    settings = data.setdefault("settings", {})
    for key in SETTING_KEYS:
        if key not in payload:
            continue
        value = payload.get(key)
        if key in {"defaultPageSize", "lowVacancyThreshold", "minWorkerAge", "maxWorkerAge"}:
            settings[key] = max(1, int_value(value, int_value(settings.get(key), 1)))
        elif key in {"notifyOnRequestStage", "notifyOnLowVacancy", "requireEmployeeCode"}:
            settings[key] = payload.get(key) is not False
        elif key == "smsTemplates":
            incoming = value if isinstance(value, dict) else {}
            templates = settings.setdefault("smsTemplates", {})
            for template_key in ("stage", "done", "rejected"):
                if template_key in incoming:
                    templates[template_key] = clean_str(incoming.get(template_key))[:500]
        elif key == "portals":
            incoming = value if isinstance(value, dict) else {}
            portals = settings.setdefault("portals", {})
            for portal_key in ("guests", "employees", "contractors", "subcontractors"):
                if portal_key in incoming:
                    portals[portal_key] = incoming.get(portal_key) is not False
        elif key == "attendanceShifts":
            shifts = _clean_name_list(value, limit=30, max_len=60)
            if not shifts:
                raise ServiceError("يجب إبقاء وردية واحدة على الأقل")
            settings["attendanceShifts"] = shifts
        elif key == "lookups":
            incoming = value if isinstance(value, dict) else {}
            lookups = settings.setdefault("lookups", {})
            for sub_key in (
                "companies", "departments", "jobTitles", "dutyTypes",
                "shiftTables", "originalHousings", "serviceTypes", "transportTypes",
                "inactiveCompanies",
            ):
                if sub_key in incoming:
                    lookups[sub_key] = _clean_name_list(incoming.get(sub_key), limit=300, max_len=100)
        else:
            settings[key] = clean_str(value)
    if isinstance(payload.get("features"), dict):
        features = settings.setdefault("features", {})
        for key, value in payload["features"].items():
            features[str(key)] = value is not False
    add_audit(data, actor, "settings_updated", "settings", "global", {"keys": list(payload.keys())})
    return settings


def contractor_portal(data: dict[str, Any], contractor_id: Any) -> dict[str, Any]:
    contractor = contractor_by_id(data, contractor_id)
    if not contractor:
        raise ServiceError("لا يوجد متعهد مرتبط بالحساب", 404)
    workers = residents_for_contractor(data, contractor_id)

    requests = [
        r for r in data.get("contractorRequests", [])
        if str(r.get("contractorId")) == str(contractor_id)
    ]
    requests.sort(key=lambda r: str(r.get("createdAt") or ""), reverse=True)

    # مفاتيح العمال الذين لديهم طلب استبعاد قيد المعالجة (غير منجز أو مرفوض).
    removal_pending_keys: set[str] = set()
    for r in requests:
        if r.get("requestType") == "remove_worker" and r.get("stage") not in {"rejected", "done"}:
            if r.get("targetResidentId"):
                removal_pending_keys.add(f"rid:{r.get('targetResidentId')}")
            if r.get("workerName"):
                removal_pending_keys.add(f"name:{clean_str(r.get('workerName'))}")
            if r.get("workerCardNumber"):
                removal_pending_keys.add(f"card:{clean_str(r.get('workerCardNumber'))}")

    def is_removal_pending(worker: dict[str, Any]) -> bool:
        return (
            f"rid:{worker.get('id')}" in removal_pending_keys
            or f"name:{clean_str(worker.get('name'))}" in removal_pending_keys
            or f"card:{clean_str(worker.get('cardNumber'))}" in removal_pending_keys
        )

    from app.services.housing import building_by_id, bed_by_id, room_by_id, supervisor_codes

    from app.services.common import age_on, normalize_card

    worker_rows: list[dict[str, Any]] = []
    for worker in workers:
        row = dict(worker)
        row.update(supervisor_codes(data, worker))
        row["age"] = age_on(worker.get("birthDate"))
        onRemovalCall = is_removal_pending(worker)
        row["onRemovalCall"] = onRemovalCall
        bed = bed_by_id(data, worker.get("bedId"))
        room = room_by_id(data, bed.get("roomId")) if bed else None
        building = building_by_id(data, room.get("buildingId")) if room else None
        row["housing"] = {
            "bedLabel": clean_str((bed or {}).get("label")),
            "roomName": clean_str((room or {}).get("name")),
            "buildingName": clean_str((building or {}).get("name")),
            "buildingId": (room or {}).get("buildingId"),
            "housingType": normalize_housing_type((building or {}).get("housingType")),
        }
        row["location"] = (
            f"{row['housing']['buildingName']} • {row['housing']['roomName']} • {row['housing']['bedLabel']}"
            if worker.get("bedId") else "غير مسكن"
        )
        # إخفاء العامل الذي قُدّم له طلب استدعاء/استبعاد (حتى لو معلّق) من قائمة العمال المسکّنين.
        if onRemovalCall:
            continue
        worker_rows.append(row)

    # سجل العمال الكامل (سكان + مسجّلون غير ساكنين) مع كافة البيانات: الكود، البطاقة، الميلاد، السكن.
    residents_by_card: dict[str, dict[str, Any]] = {}
    for res in data.get("residents", []):
        if str(res.get("contractorId")) != str(contractor_id):
            continue
        card_key = normalize_card(res.get("cardNumber"))
        if card_key:
            residents_by_card[card_key] = res

    registered_rows: list[dict[str, Any]] = []
    for w in data.get("contractorWorkers", []):
        if str(w.get("contractorId")) == str(contractor_id):
            row = dict(w)
            card_key = normalize_card(row.get("cardNumber"))
            matched_resident = residents_by_card.get(card_key)
            if matched_resident:
                # إثراء السجل بالكود الرسمي حتى لو كان الحقل موجوداً بقيمة فارغة.
                if not clean_str(row.get("employeeCode")):
                    row["employeeCode"] = clean_str(matched_resident.get("employeeCode"))
                if not row.get("birthDate") and not row.get("workerBirthDate"):
                    row["birthDate"] = matched_resident.get("birthDate")
                if not clean_str(row.get("birthPlace")):
                    row["birthPlace"] = clean_str(matched_resident.get("birthPlace"))
                row["residentId"] = matched_resident.get("id")
                bed = bed_by_id(data, matched_resident.get("bedId"))
                room = room_by_id(data, bed.get("roomId")) if bed else None
                building = building_by_id(data, room.get("buildingId")) if room else None
                row["housing"] = {
                    "bedLabel": clean_str((bed or {}).get("label")),
                    "roomName": clean_str((room or {}).get("name")),
                    "buildingName": clean_str((building or {}).get("name")),
                    "buildingId": (room or {}).get("buildingId"),
                    "housingType": normalize_housing_type((building or {}).get("housingType")),
                }
                row["location"] = (
                    f"{row['housing']['buildingName']} • {row['housing']['roomName']} • {row['housing']['bedLabel']}"
                    if matched_resident.get("bedId") else "غير مسكن"
                )
            else:
                row["housing"] = None
                row["location"] = "غير مسكن"
            lookup = dict(w)
            lookup["name"] = w.get("fullName")
            if matched_resident:
                for key in ("id", "contractorId", "cardNumber", "employeeCode", "visitorCode", "housingCode"):
                    if matched_resident.get(key):
                        lookup[key] = matched_resident.get(key)
            row.update(supervisor_codes(data, lookup))
            if not clean_str(row.get("employeeCode")):
                row["employeeCode"] = clean_str(row.get("visitorCode"))
            row["onRemovalCall"] = (
                f"card:{clean_str(row.get('cardNumber'))}" in removal_pending_keys
                or f"name:{clean_str(row.get('fullName'))}" in removal_pending_keys
                or f"card:{card_key}" in removal_pending_keys
            )
            row["age"] = age_on(row.get("birthDate") or row.get("workerBirthDate"))
            registered_rows.append(row)

    names = sorted({
        clean_str(r.get("name")) for r in resident_rows_all(data, contractor_id) if clean_str(r.get("name"))
    })

    return {
        "contractor": contractor_payload(data, contractor),
        "workers": worker_rows,
        "registeredWorkers": registered_rows,
        "allWorkerNames": names,
        "requests": requests,
    }
