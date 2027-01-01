from __future__ import annotations

from typing import Any
from fastapi import HTTPException

from app.core.portals import apply_portal_scope


HOUSING_INTERNAL_PERMISSION = "requests.housing_internal"
HOUSING_EXTERNAL_PERMISSION = "requests.housing_external"


def canonical_housing_type(value: Any) -> str | None:
    key = " ".join(str(value or "").strip().casefold().split())
    if key in {"internal", "inside", "داخلي", "داخل", "سكن داخلي"}:
        return "internal"
    if key in {"external", "outside", "خارجي", "خارج", "سكن خارجي"}:
        return "external"
    return None


def _role_permission_set(user: dict[str, Any], roles: Any) -> set[str]:
    """صلاحيات دور المستخدم (+ صلاحياته المباشرة) كما معرّفة في شجرة البيانات."""
    perms: set[str] = set()
    role_id = str(user.get("roleId") or "").strip()
    for role in roles or []:
        if str(role.get("id")) == role_id:
            perms |= {str(p) for p in (role.get("permissionIds") or [])}
            break
    extra = user.get("permissionIds")
    if isinstance(extra, list):
        perms |= {str(p) for p in extra}
    return perms


def _raw_monitor_type(user: dict[str, Any], roles: Any = None) -> str | None:
    """نوع مراقبة السكن: من حقل housingType أو — عند غيابه — من صلاحيات الدور
    (صلاحية نوع واحد فقط: داخلي أو خارجي)."""
    kind = canonical_housing_type(user.get("housingType"))
    if kind:
        return kind
    perms = _role_permission_set(user, roles)
    has_int = HOUSING_INTERNAL_PERMISSION in perms
    has_ext = HOUSING_EXTERNAL_PERMISSION in perms
    if has_int and not has_ext:
        return "internal"
    if has_ext and not has_int:
        return "external"
    return None


def is_housing_monitor(user: dict[str, Any], roles: Any = None) -> bool:
    role_id = str(user.get("roleId") or "").strip()
    if not role_id:
        role = str(user.get("role") or "")
        role_id = "r_housing" if role == "housingSupervisor" else ""
    if role_id == "r_housing":
        return True
    return bool(_raw_monitor_type(user, roles))


def monitor_housing_type(user: dict[str, Any], roles: Any = None) -> str | None:
    if not is_housing_monitor(user, roles):
        return None
    return _raw_monitor_type(user, roles)


def monitor_permission(user: dict[str, Any], roles: Any = None) -> str | None:
    kind = monitor_housing_type(user, roles)
    if kind == "internal":
        return HOUSING_INTERNAL_PERMISSION
    if kind == "external":
        return HOUSING_EXTERNAL_PERMISSION
    return None


def building_type(data: dict[str, Any], building_id: Any) -> str | None:
    building = next(
        (b for b in data.get("buildings", []) if str(b.get("id")) == str(building_id)),
        None,
    )
    if not building:
        return None
    # يتوافق مع سلوك الشجرة الحالية التي تعتبر النوع غير المحدد داخلياً.
    return canonical_housing_type(building.get("housingType")) or "internal"


def room_building_id(data: dict[str, Any], room_id: Any) -> str | None:
    room = next((r for r in data.get("rooms", []) if str(r.get("id")) == str(room_id)), None)
    return str(room.get("buildingId")) if room and room.get("buildingId") is not None else None


def bed_building_id(data: dict[str, Any], bed_id: Any) -> str | None:
    bed = next((b for b in data.get("beds", []) if str(b.get("id")) == str(bed_id)), None)
    if not bed:
        return None
    return room_building_id(data, bed.get("roomId"))


def resident_building_id(data: dict[str, Any], resident: dict[str, Any]) -> str | None:
    if resident.get("buildingId"):
        return str(resident.get("buildingId"))
    if resident.get("roomId"):
        return room_building_id(data, resident.get("roomId"))
    if resident.get("bedId"):
        return bed_building_id(data, resident.get("bedId"))
    return None


def contractor_building_ids(contractor: dict[str, Any]) -> set[str]:
    return {str(v) for v in (contractor.get("buildingIds") or []) if v is not None}


def contractor_matches_monitor(data: dict[str, Any], user: dict[str, Any], contractor: dict[str, Any] | None) -> bool:
    if not is_housing_monitor(user, data.get("roles")):
        return True
    kind = monitor_housing_type(user, data.get("roles"))
    if not kind or not contractor:
        return False
    ids = contractor_building_ids(contractor)
    kinds = {building_type(data, bid) for bid in ids}
    kinds.discard(None)
    # المتعهد المرتبط بالنوعين معاً لا يُسند إلى مراقب واحد؛ يتطلب فصلاً إدارياً.
    return kinds == {kind}


def ensure_monitor_contractor_scope(data: dict[str, Any], user: dict[str, Any], contractor: dict[str, Any] | None) -> None:
    if is_housing_monitor(user, data.get("roles")) and not contractor_matches_monitor(data, user, contractor):
        raise HTTPException(status_code=403, detail="المتعهد خارج نطاق نوع السكن المخصص لحسابك")


def monitor_bed_matches(data: dict[str, Any], user: dict[str, Any], bed: dict[str, Any], contractor: dict[str, Any] | None = None) -> bool:
    if not is_housing_monitor(user, data.get("roles")):
        return True
    kind = monitor_housing_type(user, data.get("roles"))
    building_id = bed_building_id(data, bed.get("id"))
    if not kind or not building_id or building_type(data, building_id) != kind:
        return False
    if contractor is not None and building_id not in contractor_building_ids(contractor):
        return False
    return True


def ensure_monitor_bed_scope(
    data: dict[str, Any],
    user: dict[str, Any],
    bed_id: Any,
    contractor: dict[str, Any] | None = None,
) -> None:
    if not is_housing_monitor(user, data.get("roles")):
        return
    bed = next((b for b in data.get("beds", []) if str(b.get("id")) == str(bed_id)), None)
    if not bed or not monitor_bed_matches(data, user, bed, contractor):
        raise HTTPException(status_code=403, detail="السرير المحدد خارج نطاق نوع السكن المخصص لحسابك")


def guest_matches_monitor(data: dict[str, Any], user: dict[str, Any], guest: dict[str, Any] | None) -> bool:
    if not is_housing_monitor(user, data.get("roles")):
        return True
    if not guest:
        return False
    bed_id = guest.get("bedId")
    bed = next((b for b in data.get("beds", []) if str(b.get("id")) == str(bed_id)), None)
    return bool(bed and monitor_bed_matches(data, user, bed))


def ensure_monitor_guest_scope(data: dict[str, Any], user: dict[str, Any], guest: dict[str, Any] | None) -> None:
    if is_housing_monitor(user, data.get("roles")) and not guest_matches_monitor(data, user, guest):
        raise HTTPException(status_code=404, detail="الزائر غير موجود ضمن نطاق نوع السكن المخصص لحسابك")


def monitor_request_visible(data: dict[str, Any], user: dict[str, Any], request: dict[str, Any]) -> bool:
    if not is_housing_monitor(user, data.get("roles")):
        return True
    contractor = next(
        (c for c in data.get("contractors", []) if str(c.get("id")) == str(request.get("contractorId"))),
        None,
    )
    if not contractor_matches_monitor(data, user, contractor):
        return False
    history = request.get("history") or []
    housing_was_involved = any(str(h.get("stage") or "") == "housing" for h in history if isinstance(h, dict))
    housing_was_involved = housing_was_involved or bool(request.get("housingApprover"))
    return str(request.get("stage") or "") == "housing" or housing_was_involved


def monitor_guest_tree(data: dict[str, Any], tree: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """شجرة مصغرة لغرض اختيار سرير زائر فقط؛ الأسرّة المشغولة وبيانات شاغليها لا تُرسل."""
    result: list[dict[str, Any]] = []
    for building in tree:
        rooms_out = []
        for room in building.get("rooms", []) or []:
            free = [
                {"id": bed.get("id"), "label": bed.get("label"), "occupied": False}
                for bed in (room.get("beds", []) or [])
                if not bed.get("occupied")
            ]
            if free:
                rooms_out.append({"id": room.get("id"), "name": room.get("name"), "beds": free})
        if rooms_out:
            result.append({
                "id": building.get("id"),
                "name": building.get("name"),
                "housingType": building.get("housingType"),
                "rooms": rooms_out,
            })
    return result


DEPARTMENT_PERMISSION = "requests.department"
# أدوار إدارية أوسع من مدير الإدارة لا تُقيَّد بقسم واحد.
BROAD_DEPARTMENT_PERMISSIONS = {
    "admin.users",
    "admin.settings",
    "contractors.manage",
    "residents.manage",
    "housing.manage",
    "requests.supervise",
}


def _normalize_text(value: Any) -> str:
    return " ".join(str(value or "").strip().casefold().split())


def _unify_arabic(text: str) -> str:
    """توحيد أشكال الحروف العربية: الهمزات والتاء المربوطة والياء والتطويل."""
    return (
        text.replace("أ", "ا")
        .replace("إ", "ا")
        .replace("آ", "ا")
        .replace("ى", "ي")
        .replace("ة", "ه")
        .replace("ـ", "")
    )


def _company_key(value: Any) -> str:
    """مفتاح مطابقة اسم الشركة."""
    return " ".join(_unify_arabic(_normalize_text(value)).split())


def inactive_company_keys(data: dict[str, Any]) -> set[str]:
    """مفاتيح الشركات غير النشطة من الإعدادات (تُستبعد من التقارير والملخصات)."""
    settings = data.get("settings") if isinstance(data.get("settings"), dict) else {}
    lookups = settings.get("lookups") if isinstance(settings.get("lookups"), dict) else {}
    raw = lookups.get("inactiveCompanies") if isinstance(lookups, dict) else []
    if not isinstance(raw, list):
        return set()
    return {_company_key(item) for item in raw if str(item or "").strip()}


def exclude_inactive_company_residents(
    data: dict[str, Any],
    residents: Any,
) -> list[dict[str, Any]]:
    """إزالة سكان الشركات غير النشطة من قوائم التقارير والملخصات فقط.

    لا تُحذف السجلات ولا تتأثر إدارتها من تبويب السكان؛ العاملون بهذه الشركات
    يبقون في البيانات، ويظهرون مجدداً فور إعادة تفعيل الشركة من الإعدادات.
    """
    keys = inactive_company_keys(data)
    if not keys:
        return list(residents or [])
    return [
        resident
        for resident in (residents or [])
        if _company_key(resident.get("company") or resident.get("contractorName")) not in keys
    ]


def _department_key(value: Any) -> str:
    """مفتاح مطابقة الإدارة: يتجاهل اختلاف الحروف وبادئة «إدارة»."""
    text = " ".join(_unify_arabic(_normalize_text(value)).split())
    for prefix in ("اداره ", "الاداره ", "الادارة "):
        if text.startswith(prefix):
            text = text[len(prefix):].strip()
            break
    return text


def department_manager_scope(user: dict[str, Any], roles: Any = None) -> str | None:
    """قسم مدير الإدارة، أو None إذا لم يكن مدير إدارة مقيّداً بقسمه.

    القسم الفارغ يعني مدير إدارة بلا قسم محدد؛ تُعاد هنا سلسلة فارغة حتى
    تُغلق بياناته بالكامل بدل أن يرى بيانات كل الإدارات.
    """
    perms = _role_permission_set(user, roles)
    role_id = str(user.get("roleId") or "").strip()
    if role_id == "r_admin" or perms & {"admin.users", "admin.settings"}:
        return None
    is_department_manager = (
        role_id in {"r_dept_manager", "r_dept_attendance"}
        or DEPARTMENT_PERMISSION in perms
        or "attendance.manage" in perms
        or "attendance.view" in perms
    )
    if not is_department_manager:
        return None
    if perms & BROAD_DEPARTMENT_PERMISSIONS:
        return None
    return _normalize_text(user.get("department"))


def department_company_scope(user: dict[str, Any], roles: Any = None) -> str:
    """شركة المستخدم المقيّد بالإدارة (فارغة = كل الشركات).

    مستخدم تحضير الإدارة يُربط بشركة وإدارة؛ عند تحديد الشركة يرى عمال تلك
    الشركة في إدارته فقط. مدير الإدارة يبقى على نطاق الإدارة دون تقييد بشركة.
    """
    keys = company_scope_keys(user, roles)
    return next(iter(keys), "")


def _scope_clean(value: Any) -> str:
    return str(value or "").strip()


def department_scope_keys(user: dict[str, Any], roles: Any = None) -> set[str] | None:
    """مفاتيح الإدارات المسموح بها للمستخدم.

    - None: المستخدم غير مقيّد بإدارة (مدير نظام/صلاحيات واسعة) → يرى الكل.
    - مجموعة فارغة: مستخدم إدارة بلا إدارة محددة → إغلاق كامل (fail-closed).
    - مجموعة غير فارغة: مفاتيح الإدارات المسموح بها (واحدة أو أكثر).
    """
    perms = _role_permission_set(user, roles)
    role_id = str(user.get("roleId") or "").strip()
    if role_id in {"r_admin", "r_viewer"} or perms & {"admin.users", "admin.settings"}:
        return None
    is_department_user = (
        role_id in {"r_dept_manager", "r_dept_attendance"}
        or DEPARTMENT_PERMISSION in perms
        or "attendance.manage" in perms
        or "attendance.view" in perms
    )
    if not is_department_user:
        return None
    if perms & BROAD_DEPARTMENT_PERMISSIONS:
        return None
    raw = user.get("departments")
    names: list[Any] = []
    if isinstance(raw, list) and any(_scope_clean(item) for item in raw):
        names = list(raw)
    elif _scope_clean(user.get("department")):
        names = [user.get("department")]
    keys = {_department_key(name) for name in names if _scope_clean(name)}
    return keys


def company_scope_keys(user: dict[str, Any], roles: Any = None) -> set[str]:
    """مفاتيح الشركات المسموح بها لمستخدم التحضير (مجموعة فارغة = بلا تقييد شركة)."""
    perms = _role_permission_set(user, roles)
    role_id = str(user.get("roleId") or "").strip()
    if role_id in {"r_admin", "r_viewer"} or perms & {"admin.users", "admin.settings"}:
        return set()
    if role_id != "r_dept_attendance" and not (perms & {"attendance.manage", "attendance.view"}):
        return set()
    raw = user.get("companyNames")
    names: list[Any] = []
    if isinstance(raw, list) and any(_scope_clean(item) for item in raw):
        names = list(raw)
    elif _scope_clean(user.get("companyName")):
        names = [user.get("companyName")]
    return {_company_key(name) for name in names if _scope_clean(name)}


def department_scoped_data(data: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """تقييد بيانات مدير الإدارة على متعهدي قسمه وعمالهم وطلباتهم فقط.

    مستخدم تحضير الإدارة المرتبط بشركة يرى فقط عمال إدارته في تلك الشركة،
    ولا يرى عمال المتعهدين والمقاولين (لهم حساباتهم المرتبطة بهم).
    """
    dept_keys = department_scope_keys(user, data.get("roles"))
    if dept_keys is None:
        return data
    company_keys = company_scope_keys(user, data.get("roles"))

    scoped = dict(data)
    list_keys = (
        "buildings", "rooms", "beds", "residents", "contractors", "contractorWorkers",
        "contractorRequests", "guests", "requests", "rotations", "attendance",
        "attendanceRecords", "dutyRecords", "dutyLogs", "movements", "notifications", "auditLog",
    )
    if not dept_keys:
        for key in list_keys:
            if isinstance(data.get(key), list):
                scoped[key] = []
        if isinstance(data.get("users"), list):
            scoped["users"] = [
                item for item in data["users"]
                if str(item.get("id")) == str(user.get("id"))
            ]
        return scoped

    contractors = [] if company_keys else [
        item for item in data.get("contractors", [])
        if _department_key(item.get("department")) in dept_keys
    ]
    contractor_ids = {
        str(item.get("id")) for item in contractors if item.get("id") is not None
    }

    if company_keys:
        residents = [
            item for item in data.get("residents", [])
            if _department_key(item.get("department")) in dept_keys
            and _company_key(item.get("company")) in company_keys
        ]
    else:
        residents = [
            item for item in data.get("residents", [])
            if (
                item.get("contractorId") is not None
                and str(item.get("contractorId")) in contractor_ids
            )
            or _department_key(item.get("department")) in dept_keys
        ]
    resident_ids = {
        str(item.get("id")) for item in residents if item.get("id") is not None
    }
    employee_codes = {
        str(item.get("employeeCode")) for item in residents if item.get("employeeCode")
    }

    building_ids: set[str] = set()
    for contractor in contractors:
        building_ids |= contractor_building_ids(contractor)
    for resident in residents:
        building_id = resident_building_id(data, resident)
        if building_id:
            building_ids.add(str(building_id))

    buildings = [
        item for item in data.get("buildings", [])
        if str(item.get("id")) in building_ids
    ]
    rooms = [
        item for item in data.get("rooms", [])
        if str(item.get("buildingId")) in building_ids
    ]
    room_ids = {str(item.get("id")) for item in rooms if item.get("id") is not None}
    beds = [
        item for item in data.get("beds", [])
        if str(item.get("roomId")) in room_ids
    ]
    bed_ids = {str(item.get("id")) for item in beds if item.get("id") is not None}

    contractor_requests = [
        item for item in data.get("contractorRequests", [])
        if item.get("contractorId") is not None
        and str(item.get("contractorId")) in contractor_ids
    ]
    contractor_workers = [
        item for item in data.get("contractorWorkers", [])
        if (
            item.get("contractorId") is not None
            and str(item.get("contractorId")) in contractor_ids
        )
        or (
            item.get("buildingId") is not None
            and str(item.get("buildingId")) in building_ids
        )
    ]

    scoped.update({
        "buildings": buildings,
        "rooms": rooms,
        "beds": beds,
        "residents": residents,
        "contractors": contractors,
        "contractorWorkers": contractor_workers,
        "contractorRequests": contractor_requests,
        "guests": [
            item for item in data.get("guests", [])
            if item.get("bedId") is not None and str(item.get("bedId")) in bed_ids
        ],
        "requests": [
            item for item in data.get("requests", [])
            if item.get("residentId") is not None
            and str(item.get("residentId")) in resident_ids
        ],
    })

    if isinstance(data.get("rotations"), list):
        scoped["rotations"] = [
            item for item in data.get("rotations", [])
            if (item.get("buildingId") is not None and str(item.get("buildingId")) in building_ids)
            or (item.get("roomId") is not None and str(item.get("roomId")) in room_ids)
            or (item.get("bedId") is not None and str(item.get("bedId")) in bed_ids)
        ]
    for key in ("attendance", "attendanceRecords", "dutyRecords", "dutyLogs", "movements"):
        if isinstance(data.get(key), list):
            scoped[key] = [
                row for row in data.get(key, [])
                if (row.get("residentId") is not None and str(row.get("residentId")) in resident_ids)
                or (row.get("employeeCode") is not None and str(row.get("employeeCode")) in employee_codes)
            ]

    if isinstance(data.get("users"), list):
        scoped["users"] = [
            item for item in data.get("users", [])
            if str(item.get("id")) == str(user.get("id"))
            or (
                _department_key(item.get("department")) in dept_keys
                and (not company_keys or _company_key(item.get("companyName")) in company_keys)
            )
        ]

    # سجل التدقيق عام على مستوى النظام؛ لا يُعرض لمدير الإدارة.
    if isinstance(data.get("auditLog"), list):
        scoped["auditLog"] = []

    if isinstance(data.get("notifications"), list):
        user_id = str(user.get("id") or "")
        contractor_names = [
            _normalize_text(item.get("name"))
            for item in contractors
            if _normalize_text(item.get("name"))
        ]
        visible: list[dict[str, Any]] = []
        for note in data.get("notifications", []):
            audience = {str(value) for value in (note.get("userIds") or [])}
            if audience:
                # الإشعارات الموجّهة لأشخاص تُعرض لصاحبها فقط.
                if user_id in audience:
                    visible.append(note)
                continue
            note_contractor = str(note.get("contractorId") or "").strip()
            if note_contractor:
                if note_contractor in contractor_ids:
                    visible.append(note)
                continue
            note_department = _department_key(note.get("department"))
            if note_department:
                if note_department in dept_keys:
                    visible.append(note)
                continue
            # إشعارات قديمة سُجّلت قبل ربطها بالمتعهد: نطابق اسم متعهد من القسم داخل النص.
            if str(note.get("permission") or "") == DEPARTMENT_PERMISSION:
                haystack = _normalize_text(note.get("body"))
                if haystack and any(len(name) >= 4 and name in haystack for name in contractor_names):
                    visible.append(note)
                continue
            # أي إشعار عام غير مرتبط بقسم لا يُعرض لمدير الإدارة.
        scoped["notifications"] = visible

    return scoped


def scoped_data(data: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """نسخة قراءة مقيّدة للمراقب أو مدير الإدارة ثم البوابات المفتوحة؛ لا تغيّر الحالة الأصلية."""
    return apply_portal_scope(_role_scoped_data(data, user), data, user)


def _role_scoped_data(data: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    roles = data.get("roles")
    if not is_housing_monitor(user, roles):
        return department_scoped_data(data, user)
    kind = monitor_housing_type(user, roles)
    scoped = dict(data)
    if not kind:
        for key in (
            "buildings", "rooms", "beds", "residents", "contractors", "contractorWorkers",
            "contractorRequests", "guests", "requests", "rotations", "attendance",
            "attendanceRecords", "dutyRecords", "dutyLogs", "movements",
        ):
            if isinstance(data.get(key), list):
                scoped[key] = []
        return scoped

    buildings = [b for b in data.get("buildings", []) if building_type(data, b.get("id")) == kind]
    building_ids = {str(b.get("id")) for b in buildings}
    rooms = [r for r in data.get("rooms", []) if str(r.get("buildingId")) in building_ids]
    room_ids = {str(r.get("id")) for r in rooms}
    beds = [b for b in data.get("beds", []) if str(b.get("roomId")) in room_ids]
    bed_ids = {str(b.get("id")) for b in beds}

    residents = [r for r in data.get("residents", []) if resident_building_id(data, r) in building_ids]
    resident_ids = {str(r.get("id")) for r in residents}
    employee_codes = {str(r.get("employeeCode")) for r in residents if r.get("employeeCode")}

    contractors = [
        c for c in data.get("contractors", [])
        if contractor_matches_monitor(data, user, c)
    ]
    contractor_ids = {str(c.get("id")) for c in contractors}
    guests = [
        g for g in data.get("guests", [])
        if str(g.get("bedId")) in bed_ids
    ]
    requests = [
        r for r in data.get("requests", [])
        if r.get("residentId") is not None and str(r.get("residentId")) in resident_ids
    ]
    contractor_requests = [
        r for r in data.get("contractorRequests", [])
        if str(r.get("contractorId")) in contractor_ids
    ]

    scoped.update({
        "buildings": buildings,
        "rooms": rooms,
        "beds": beds,
        "residents": residents,
        "contractors": contractors,
        "guests": guests,
        "requests": requests,
        "contractorRequests": contractor_requests,
    })

    if isinstance(data.get("contractorWorkers"), list):
        scoped["contractorWorkers"] = [
            w for w in data.get("contractorWorkers", [])
            if (w.get("buildingId") is not None and str(w.get("buildingId")) in building_ids)
            or (w.get("contractorId") is not None and str(w.get("contractorId")) in contractor_ids and not w.get("buildingId"))
        ]
    if isinstance(data.get("rotations"), list):
        scoped["rotations"] = [
            r for r in data.get("rotations", [])
            if (r.get("buildingId") is not None and str(r.get("buildingId")) in building_ids)
            or (r.get("roomId") is not None and str(r.get("roomId")) in room_ids)
            or (r.get("bedId") is not None and str(r.get("bedId")) in bed_ids)
        ]
    for key in ("attendance", "attendanceRecords", "dutyRecords", "dutyLogs", "movements"):
        if isinstance(data.get(key), list):
            scoped[key] = [
                row for row in data.get(key, [])
                if (row.get("residentId") is not None and str(row.get("residentId")) in resident_ids)
                or (row.get("employeeCode") is not None and str(row.get("employeeCode")) in employee_codes)
            ]
    return scoped
