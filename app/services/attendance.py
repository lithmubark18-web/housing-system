"""تحضير المتواجدين اليومي.

كل العمال (الساكنون وغير المسكنين، موظفو الشركات وعمال المتعهدين) يظهرون
افتراضياً بحالة «متواجد» في أي يوم بلا سجل محفوظ، ويمكن لصاحب الصلاحية
تغيير الحالة إلى «إجازة» / «غائب» / «غير متواجد» مع ملاحظة اختيارية.

السجلات تُحفظ في قائمة `attendanceRecords` بشكل سجل لكل (تاريخ + عامل)،
وتُعرض في تقرير مجمّع حسب الشركة ثم موقع السكن. نطاق الرؤية والتعديل:
- مدير النظام: كل العمال.
- مسؤول تحضير الإدارة (أو أي دور بصلاحية تحضير): عمال إدارته فقط.
- حساب المتعهد: عمال متعهده فقط.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from app.core.permissions import effective_permissions
from app.core.housing_scope import (
    department_company_scope,
    department_manager_scope,
    exclude_inactive_company_residents,
)
from app.services.common import (
    ServiceError,
    add_audit,
    clean_str,
    date_only,
    duty_status,
    int_value,
    is_staff,
    new_id,
    now_iso,
    parse_date,
    today,
)
from app.services.housing import (
    bed_by_id,
    building_by_id,
    residents_for_contractor,
    room_by_id,
)

ATTENDANCE_STATUSES: tuple[str, ...] = ("متواجد", "إجازة", "غائب", "غير متواجد")
DEFAULT_ATTENDANCE_STATUS = "متواجد"
# الحالة الافتراضية لأيام الراحة حسب الدوام الدوري (قابلة للتعديل يدوياً).
REST_DAY_DEFAULT_STATUS = "غير متواجد"

_STATUS_ALIASES: dict[str, str] = {
    "متواجد": "متواجد",
    "حاضر": "متواجد",
    "موجود": "متواجد",
    "present": "متواجد",
    "إجازة": "إجازة",
    "اجازة": "إجازة",
    "leave": "إجازة",
    "غائب": "غائب",
    "absent": "غائب",
    "غير موجود": "غير متواجد",
    "غيرموجود": "غير متواجد",
    "مفقود": "غير متواجد",
    "missing": "غير متواجد",
    "غير متواجد": "غير متواجد",
    "غيرمتواجد": "غير متواجد",
    "not present": "غير متواجد",
    "absent without leave": "غير متواجد",
}


def normalize_attendance_status(value: Any) -> str:
    key = " ".join(clean_str(value).casefold().split())
    mapped = _STATUS_ALIASES.get(key)
    if not mapped and key:
        # إزالة التشكيل/الهمزات البسيطة في «إجازة/اجازة» وما شابه.
        mapped = _STATUS_ALIASES.get(key.replace("أ", "ا").replace("إ", "ا"))
    if not mapped:
        raise ServiceError("حالة التحضير غير معروفة — القيم المتاحة: متواجد، إجازة، غائب، غير متواجد")
    return mapped


DEFAULT_SHIFT_OPTIONS: tuple[str, ...] = ("الوردية الأولى", "الوردية الثانية", "الوردية الثالثة")


def shift_options(data: dict[str, Any]) -> list[str]:
    """خيارات الورديات من إعدادات المدير مع قيم افتراضية ثابتة."""
    settings = data.get("settings") if isinstance(data.get("settings"), dict) else {}
    raw = settings.get("attendanceShifts")
    if isinstance(raw, list):
        values = [clean_str(item) for item in raw if clean_str(item)]
        if values:
            return values[:30]
    return list(DEFAULT_SHIFT_OPTIONS)


def attendance_date(value: Any = "") -> str:
    """يوحّد التاريخ إلى YYYY-MM-DD (افتراضياً تاريخ اليوم)."""
    if value in (None, ""):
        return today().isoformat()
    day = date_only(value)
    if not day:
        raise ServiceError("تاريخ التحضير غير صالح")
    return day


def can_view_attendance(user: dict[str, Any], roles: Any) -> bool:
    perms = set(effective_permissions(user, roles))
    if is_staff(user, roles):
        return bool(perms & {"attendance.view", "attendance.manage"})
    return "contractor.portal" in perms and bool(user.get("contractorId"))


def can_manage_attendance(user: dict[str, Any], roles: Any) -> bool:
    perms = set(effective_permissions(user, roles))
    if is_staff(user, roles):
        return "attendance.manage" in perms
    return "contractor.portal" in perms and bool(user.get("contractorId"))


def attendance_residents(data: dict[str, Any], user: dict[str, Any]) -> list[dict[str, Any]]:
    """العمال المرئيون للمستخدم — `data` يجب أن تكون نسخة مقيّدة عبر scoped_data.

    شركات الإعدادات غير النشطة تُستبعد من التحضير وملخصاته (تبقى سجلاتهم محفوظة).
    """
    roles = data.get("roles", [])
    if is_staff(user, roles):
        return exclude_inactive_company_residents(data, list(data.get("residents", [])))
    perms = set(effective_permissions(user, roles))
    if "contractor.portal" in perms and user.get("contractorId"):
        return exclude_inactive_company_residents(
            data,
            residents_for_contractor(data, user.get("contractorId")),
        )
    return []


def _location_parts(data: dict[str, Any], resident: dict[str, Any]) -> dict[str, Any]:
    bed = bed_by_id(data, resident.get("bedId")) if resident.get("bedId") else None
    room = room_by_id(data, resident.get("roomId")) if resident.get("roomId") else None
    if not room and bed:
        room = room_by_id(data, bed.get("roomId"))
    building = building_by_id(data, resident.get("buildingId")) if resident.get("buildingId") else None
    if not building and room:
        building = building_by_id(data, room.get("buildingId"))
    building_name = clean_str((building or {}).get("name")) or clean_str(resident.get("buildingName"))
    room_name = clean_str((room or {}).get("name")) or clean_str(resident.get("roomName"))
    bed_label = clean_str((bed or {}).get("label")) or clean_str(resident.get("bedLabel"))
    has_bed = bool(resident.get("bedId"))
    has_room = bool(resident.get("roomId"))
    has_building = bool(resident.get("buildingId"))
    # يُعتبر مسكّناً على مستوى المبنى/الغرفة/السرير؛ فالربط بالغرفة أو المبنى وحده
    # تسكين جزئي يجب إظهار اسمه بدل تصنيف العامل «غير مسكن» خطأً.
    is_housed = has_bed or has_room or has_building
    if has_bed:
        housing_level = "bed"
    elif has_room:
        housing_level = "room"
    elif has_building:
        housing_level = "building"
    else:
        housing_level = "none"
    if is_housed:
        parts = [part for part in (building_name, room_name, bed_label) if part]
        location = " • ".join(parts) or "غير مسكن"
    else:
        location = "غير مسكن"
    return {
        "buildingId": (building or {}).get("id") or resident.get("buildingId"),
        "roomId": (room or {}).get("id") or resident.get("roomId"),
        "bedId": (bed or {}).get("id") or resident.get("bedId"),
        "buildingName": building_name,
        "roomName": room_name,
        "bedLabel": bed_label,
        "housingLevel": housing_level,
        "location": location,
        "isHoused": is_housed,
    }


def _saved_records_for_day(data: dict[str, Any], day: str) -> dict[str, dict[str, Any]]:
    saved: dict[str, dict[str, Any]] = {}
    for record in data.get("attendanceRecords", []) or []:
        if not isinstance(record, dict):
            continue
        if date_only(record.get("date")) != day:
            continue
        resident_id = str(record.get("residentId") or "")
        if resident_id:
            saved[resident_id] = record
    return saved


def _default_status_for(resident: dict[str, Any], day: Any) -> str:
    """الحالة الافتراضية حسب الدوام الدوري: راحة → غير متواجد، غير ذلك → متواجد."""
    try:
        current = duty_status(resident, day)
    except Exception:
        current = ""
    return REST_DAY_DEFAULT_STATUS if current == "إجازة" else DEFAULT_ATTENDANCE_STATUS


def _status_of(record: dict[str, Any] | None, default_status: str = DEFAULT_ATTENDANCE_STATUS) -> str:
    if not record:
        return default_status
    try:
        return normalize_attendance_status(record.get("status"))
    except ServiceError:
        return default_status


def _count_by_status(rows: list[dict[str, Any]]) -> dict[str, int]:
    counts = {status: 0 for status in ATTENDANCE_STATUSES}
    for row in rows:
        status = row.get("status")
        if status in counts:
            counts[status] += 1
        elif status == "غير متواجد":
            counts["غير متواجد"] = counts.get("غير متواجد", 0) + 1
    return counts


DUTY_STATUSES: tuple[str, ...] = ("مداوم", "إجازة", "غير محدد")


def _duty_key(value: Any) -> str:
    text = clean_str(value)
    return text if text in ("مداوم", "إجازة") else "غير محدد"


def _count_by_duty(rows: list[dict[str, Any]]) -> dict[str, int]:
    counts = {key: 0 for key in DUTY_STATUSES}
    for row in rows:
        counts[_duty_key(row.get("dutyStatus"))] += 1
    return counts


def _report_worker(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "residentId": str(row.get("residentId") or ""),
        "name": clean_str(row.get("name")),
        "employeeCode": clean_str(row.get("employeeCode")),
        "department": clean_str(row.get("department")),
        "location": clean_str(row.get("location")) or "غير مسكن",
        "isHoused": bool(row.get("isHoused")),
        "homeLocation": clean_str(row.get("homeLocation")),
        "dutyStatus": clean_str(row.get("dutyStatus")),
        "dutyLabel": clean_str(row.get("dutyLabel")),
        "presence": clean_str(row.get("presence")),
        "periodDays": int(row.get("periodDays") or 0),
        "presentDays": int(row.get("presentDays") or 0),
        "leaveDays": int(row.get("leaveDays") or 0),
        "absentDays": int(row.get("absentDays") or 0),
        "missingDays": int(row.get("missingDays") or row.get("notPresentDays") or 0),
        "notPresentDays": int(row.get("notPresentDays") or row.get("missingDays") or 0),
        "status": str(row.get("status") or DEFAULT_ATTENDANCE_STATUS),
        "note": clean_str(row.get("note")),
    }


def _report_locations(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_location: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        by_location.setdefault(str(row.get("location") or "غير مسكن"), []).append(row)
    locations: list[dict[str, Any]] = []
    for location in sorted(by_location, key=lambda label: (label == "غير مسكن", label)):
        location_rows = by_location[location]
        sample = location_rows[0]
        workers = [_report_worker(row) for row in location_rows]
        workers.sort(key=lambda item: str(item.get("name") or ""))
        locations.append({
            "location": location,
            "buildingName": sample.get("buildingName") or "",
            "roomName": sample.get("roomName") or "",
            "bedLabel": sample.get("bedLabel") or "",
            "isHoused": bool(sample.get("isHoused")),
            "total": len(location_rows),
            "byStatus": _count_by_status(location_rows),
            "dutyByStatus": _count_by_duty(location_rows),
            "workers": workers,
        })
    return locations


def _build_report(rows: list[dict[str, Any]]) -> dict[str, Any]:
    by_company: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        by_company.setdefault(str(row.get("company") or "غير محدد"), []).append(row)
    companies: list[dict[str, Any]] = []
    for company in sorted(by_company, key=lambda name: (-len(by_company[name]), name)):
        company_rows = by_company[company]
        by_department: dict[str, list[dict[str, Any]]] = {}
        for row in company_rows:
            department = clean_str(row.get("department")) or "غير محدد"
            by_department.setdefault(department, []).append(row)
        departments: list[dict[str, Any]] = []
        for department in sorted(by_department, key=lambda name: (-len(by_department[name]), name)):
            department_rows = by_department[department]
            departments.append({
                "department": department,
                "total": len(department_rows),
                "byStatus": _count_by_status(department_rows),
                "dutyByStatus": _count_by_duty(department_rows),
                "locations": _report_locations(department_rows),
            })
        non_housed = [row for row in company_rows if not row.get("isHoused")]
        non_housed_workers = [_report_worker(row) for row in non_housed]
        non_housed_workers.sort(key=lambda item: str(item.get("name") or ""))
        companies.append({
            "company": company,
            "total": len(company_rows),
            "byStatus": _count_by_status(company_rows),
            "dutyByStatus": _count_by_duty(company_rows),
            "locations": _report_locations(company_rows),
            "departments": departments,
            "nonHousedTotal": len(non_housed),
            "nonHousedWorkers": non_housed_workers,
        })
    return {
        "companies": companies,
        "totals": {
            "total": len(rows),
            "companies": len(companies),
            "byStatus": _count_by_status(rows),
            "dutyByStatus": _count_by_duty(rows),
        },
    }


def attendance_payload(
    data: dict[str, Any],
    user: dict[str, Any],
    day: Any = "",
    q: str = "",
    date_from: Any = "",
    date_to: Any = "",
) -> dict[str, Any]:
    """بيانات صفحة التحضير: صفوف العمال + الملخص + التقرير المجمّع.

    عند تمرير فترة (date_from/date_to) تُجمع حالة كل عامل على أيام الفترة:
    متواجد إذا حضر يوماً واحداً على الأقل، وغير متواجد إذا غاب/كان في إجازة كل الأيام.
    """
    range_requested = bool(clean_str(date_from) or clean_str(date_to))
    if range_requested:
        start_text = attendance_date(date_from or date_to or day)
        end_text = attendance_date(date_to or date_from or day)
        if start_text > end_text:
            start_text, end_text = end_text, start_text
        date_text = start_text
    else:
        start_text = end_text = date_text = attendance_date(day)
    parsed_start = parse_date(start_text)
    parsed_end = parse_date(end_text)
    start_day = parsed_start.date() if hasattr(parsed_start, "date") else parsed_start
    end_day = parsed_end.date() if hasattr(parsed_end, "date") else parsed_end
    period_days = (end_day - start_day).days + 1
    if period_days > 366:
        raise ServiceError("الفترة المحددة أكبر من 366 يوم")
    range_mode = period_days > 1
    on_day = end_day
    roles = data.get("roles", [])
    perms = set(effective_permissions(user, roles))
    staff = is_staff(user, roles)
    contract_scoped = (not staff) and ("contractor.portal" in perms) and bool(user.get("contractorId"))
    saved = _saved_records_for_day(data, date_text)
    period_records: dict[str, dict[str, dict[str, Any]]] = {}
    if range_mode:
        for record in data.get("attendanceRecords", []) or []:
            if not isinstance(record, dict):
                continue
            record_day = date_only(record.get("date"))
            if not record_day or record_day < start_text or record_day > end_text:
                continue
            rid = str(record.get("residentId") or "")
            if rid:
                period_records.setdefault(rid, {})[record_day] = record
    residents = attendance_residents(data, user)

    rows: list[dict[str, Any]] = []
    for resident in residents:
        resident_id = str(resident.get("id") or "")
        if not resident_id:
            continue
        record = saved.get(resident_id)
        location = _location_parts(data, resident)
        company = (
            clean_str(resident.get("company"))
            or clean_str(resident.get("contractorName"))
            or "غير محدد"
        )
        duty_value = duty_status(resident, on_day)
        # الحالة الافتراضية المقترحة قبل تدخل المختص: مداوم → متواجد، راحة دورية → غير متواجد.
        suggested_status = (
            REST_DAY_DEFAULT_STATUS if duty_value == "إجازة" else DEFAULT_ATTENDANCE_STATUS
        )
        base_row: dict[str, Any] = {
            "residentId": resident_id,
            "id": resident_id,
            "name": clean_str(resident.get("name")),
            "employeeCode": clean_str(resident.get("employeeCode")),
            "cardNumber": clean_str(resident.get("cardNumber")),
            "jobTitle": clean_str(resident.get("jobTitle")),
            "company": company,
            "department": clean_str(resident.get("department")),
            "contractorId": resident.get("contractorId"),
            "serviceType": clean_str(resident.get("serviceType")),
            "baseStatus": clean_str(resident.get("baseStatus")),
            "homeLocation": clean_str(resident.get("originalHousing")) or clean_str(resident.get("birthPlace")),
            "dutyStatus": duty_value,
            "suggestedStatus": suggested_status,
            "shift": clean_str((record or {}).get("shift")),
            "housingLevel": location.get("housingLevel") or "none",
            "dutyLabel": (
                f"{int_value(resident.get('dutyWorkDays'))} / {int_value(resident.get('dutyRestDays'))}"
                if (int_value(resident.get("dutyWorkDays")) + int_value(resident.get("dutyRestDays"))) > 0
                else ""
            ),
            "isHoused": location["isHoused"],
            "isNonHoused": not location["isHoused"],
            "buildingId": location["buildingId"],
            "roomId": location["roomId"],
            "bedId": location["bedId"],
            "buildingName": location["buildingName"],
            "roomName": location["roomName"],
            "bedLabel": location["bedLabel"],
            "location": location["location"],
        }
        if range_mode:
            day_records = period_records.get(resident_id, {})
            counts = {status: 0 for status in ATTENDANCE_STATUSES}
            cursor = start_day
            while cursor <= end_day:
                counts[_status_of(
                    day_records.get(cursor.isoformat()),
                    _default_status_for(resident, cursor),
                )] += 1
                cursor += timedelta(days=1)
            present_days = counts["متواجد"]
            # في وضع الفترة: متواجد إذا حضر كل أيام الفترة، وغير متواجد إذا غاب/كان في إجازة أي يوم.
            presence = "متواجد" if present_days == period_days else "غير متواجد"
            marked_records = sorted(
                day_records.values(), key=lambda item: str(item.get("markedAt") or "")
            )
            last_record = marked_records[-1] if marked_records else None
            base_row.update({
                "status": presence,
                "presence": presence,
                "periodDays": period_days,
                "presentDays": present_days,
                "leaveDays": counts["إجازة"],
                "absentDays": counts["غائب"],
                "missingDays": counts["غير متواجد"],
                "notPresentDays": counts["غير متواجد"],
                "note": clean_str((last_record or {}).get("note")),
                "marked": bool(marked_records),
                "markedBy": clean_str((last_record or {}).get("markedBy")),
                "markedByUsername": clean_str((last_record or {}).get("markedByUsername")),
                "markedAt": clean_str((last_record or {}).get("markedAt")),
            })
        else:
            base_row.update({
                "status": _status_of(record, suggested_status),
                "shift": clean_str((record or {}).get("shift")),
                "note": clean_str((record or {}).get("note")),
                "marked": bool(record),
                "markedBy": clean_str((record or {}).get("markedBy")),
                "markedByUsername": clean_str((record or {}).get("markedByUsername")),
                "markedAt": clean_str((record or {}).get("markedAt")),
            })
        rows.append(base_row)

    needle = clean_str(q).casefold()
    if needle:
        rows = [
            row for row in rows
            if needle in " ".join(
                str(row.get(key) or "").casefold()
                for key in ("name", "employeeCode", "cardNumber", "company", "department", "location", "jobTitle", "homeLocation")
            )
        ]

    rows.sort(key=lambda row: (
        str(row.get("company") or ""),
        not bool(row.get("isHoused")),
        str(row.get("buildingName") or ""),
        str(row.get("roomName") or ""),
        str(row.get("bedLabel") or ""),
        str(row.get("name") or ""),
    ))

    by_status = _count_by_status(rows)
    marked = sum(1 for row in rows if row.get("marked"))
    marked_stamps = [row["markedAt"] for row in rows if row.get("markedAt")]
    summary = {
        "total": len(rows),
        "marked": marked,
        "unmarked": len(rows) - marked,
        "present": by_status.get("متواجد", 0),
        "onLeave": by_status.get("إجازة", 0),
        "absent": by_status.get("غائب", 0),
        "missing": by_status.get("غير متواجد", 0),
        "notPresent": by_status.get("غير متواجد", 0),
    }
    department = department_manager_scope(user, roles)
    scope = "contractor" if contract_scoped else ("department" if department is not None else "all")
    can_manage = can_manage_attendance(user, roles)
    scoped_departments = (
        [clean_str(x) for x in (user.get("departments") or [user.get("department")]) if clean_str(x)]
        if department is not None
        else []
    )
    scoped_companies = (
        [clean_str(x) for x in (user.get("companyNames") or [user.get("companyName")]) if clean_str(x)]
        if department is not None and department_company_scope(user, roles)
        else []
    )
    scoped_department = scoped_departments[0] if scoped_departments else ""
    scoped_company = scoped_companies[0] if scoped_companies else ""

    return {
        "date": date_text,
        "dateFrom": start_text,
        "dateTo": end_text,
        "periodDays": period_days,
        "rangeMode": range_mode,
        "rows": rows,
        "items": rows,
        "total": len(rows),
        "summary": summary,
        "byStatus": by_status,
        "report": _build_report(rows),
        "statuses": list(ATTENDANCE_STATUSES),
        "defaultStatus": DEFAULT_ATTENDANCE_STATUS,
        "restDefaultStatus": REST_DAY_DEFAULT_STATUS,
        "shifts": shift_options(data),
        "canManage": can_manage,
        "scope": scope,
        "scopeCompany": scoped_company,
        "scopeDepartment": scoped_department,
        "scopeCompanies": scoped_companies,
        "scopeDepartments": scoped_departments,
        "updatedAt": max(marked_stamps) if marked_stamps else None,
    }


def save_attendance(
    data: dict[str, Any],
    scoped: dict[str, Any],
    payload: dict[str, Any],
    actor: dict[str, Any],
) -> dict[str, Any]:
    """حفظ دفعة تحضير ليوم واحد (upsert لكل تاريخ + عامل) وإرجاع صفحة اليوم."""
    date_text = attendance_date(payload.get("date") or payload.get("day"))
    records = payload.get("records")
    if not isinstance(records, list) or not records:
        raise ServiceError("لا توجد سجلات تحضير للحفظ")
    if len(records) > 10000:
        raise ServiceError("عدد السجلات أكبر من الحد المسموح")

    visible = {str(resident.get("id")): resident for resident in attendance_residents(scoped, actor)}
    store_records = data.setdefault("attendanceRecords", [])
    if not isinstance(store_records, list):
        data["attendanceRecords"] = store_records = []

    identity = str(actor.get("id") or "")
    actor_name = clean_str(actor.get("name")) or clean_str(actor.get("username"))
    actor_username = clean_str(actor.get("username")) or actor_name
    stamp = now_iso()
    # وردية واحدة للدفعة كلها؛ يمكن أيضاً تمرير وردية لكل سجل عند الحاجة.
    batch_shift = clean_str(payload.get("shift"))[:60]
    allowed_shifts = set(shift_options(data))
    if batch_shift and allowed_shifts and batch_shift not in allowed_shifts:
        # لا نرفض وردية جديدة كتبها المستخدم، لكن نقصّها فقط؛ الخيارات تُدار من الإعدادات.
        batch_shift = batch_shift[:60]
    touched: dict[tuple[str, str], dict[str, Any]] = {}
    counts = {status: 0 for status in ATTENDANCE_STATUSES}
    shifts_used: set[str] = set()

    for raw in records:
        if not isinstance(raw, dict):
            raise ServiceError("سجل تحضير غير صالح")
        resident_id = clean_str(raw.get("residentId") or raw.get("id"))
        if not resident_id:
            raise ServiceError("معرّف العامل مطلوب في سجل التحضير")
        if resident_id not in visible:
            raise ServiceError("أحد العمال المحددين خارج نطاقك — لا يمكنك تعديل حضوره", 403)
        status = normalize_attendance_status(raw.get("status"))
        note = clean_str(raw.get("note"))[:300]
        shift = clean_str(raw.get("shift"))[:60] or batch_shift
        if shift:
            shifts_used.add(shift)
        key = (date_text, resident_id)
        existing = touched.get(key)
        if existing is None:
            existing = next(
                (
                    record for record in store_records
                    if isinstance(record, dict)
                    and date_only(record.get("date")) == date_text
                    and str(record.get("residentId") or "") == resident_id
                ),
                None,
            )
        if existing is not None:
            existing["date"] = date_text
            existing["status"] = status
            existing["note"] = note
            if shift:
                existing["shift"] = shift
            existing["markedBy"] = actor_name
            existing["markedByUsername"] = actor_username
            existing["markedById"] = identity
            existing["markedAt"] = stamp
        else:
            existing = {
                "id": new_id("ATT-"),
                "date": date_text,
                "residentId": resident_id,
                "status": status,
                "note": note,
                "shift": shift,
                "markedBy": actor_name,
                "markedByUsername": actor_username,
                "markedById": identity,
                "markedAt": stamp,
            }
            store_records.append(existing)
        touched[key] = existing
        counts[status] += 1

    add_audit(
        data,
        actor,
        "attendance_saved",
        "attendance",
        date_text,
        {
            "date": date_text,
            "count": len(touched),
            "byStatus": counts,
            "shifts": sorted(shifts_used),
        },
    )
    from app.core.housing_scope import scoped_data

    return attendance_payload(scoped_data(data, actor), actor, date_text)
