from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from app.api.deps import require_any_permission, require_permission
from app.core.permissions import effective_permissions
from app.core.state import store
from app.core.housing_scope import scoped_data
from app.core.housing_scope import (
    _company_key,
    _department_key,
    _role_scoped_data,
    department_scope_keys,
    ensure_monitor_contractor_scope,
    inactive_company_keys,
    is_housing_monitor,
    monitor_bed_matches,
)
from app.schemas.schemas import LinkWorkersRequest
from app.services.admin import (
    contractor_portal,
    create_contractor,
    delete_contractor,
    link_residents,
    unlink_resident,
    update_contractor,
)
from app.services.common import ServiceError, clean_str, now_iso, paged
from app.services.contractor_requests import request_payload
from app.services.housing import (
    building_by_id,
    contractor_by_id,
    contractor_payload,
    contractor_stats,
    residents_for_contractor,
    room_by_id,
)

router = APIRouter(prefix="/api/contractors", tags=["contractors"])


def _require_portal_access(data: dict[str, Any], user: dict[str, Any], contractor_id: str) -> None:
    permissions = set(effective_permissions(user, data.get("roles", [])))
    if "contractors.manage" in permissions or "contractors.view" in permissions:
        _guard_department(data, user, contractor_id)
        return
    if "contractor.portal" in permissions and str(user.get("contractorId")) == str(contractor_id):
        return
    raise HTTPException(status_code=403, detail="لا تملك صلاحية عرض هذا المتعهد")


def _guard_department(data: dict[str, Any], user: dict[str, Any], contractor_id: str) -> None:
    """مدير الإدارة (بلا صلاحية إدارة المتعهدين) محصور بمتعهدَي إدارته — حتى الضغط المفرد."""
    if "contractors.manage" in set(effective_permissions(user, data.get("roles", []))):
        return
    dept_keys = department_scope_keys(user, data.get("roles"))
    if dept_keys is None:
        return
    contractor = contractor_by_id(data, contractor_id)
    if contractor and _department_key(contractor.get("department")) not in dept_keys:
        raise HTTPException(status_code=404, detail="المتعهد غير موجود ضمن نطاق إدارتك")


@router.get("/directory")
def entities_directory(
    user: dict[str, Any] = Depends(require_any_permission("contractors.view", "contractors.manage", "reports.view")),
):
    """دليل الجهات: جميع الشركات (من السكان) والمتعهدين والمقاولين مع إحصاءاتهم.

    يُستخدم عبر نطاق الأدوار فقط (دون فلترة البوابات) حتى تظهر كل الجهات
    للمخوّل لهم، مع بقاء مديري الإدارات محصورين بإداراتهم المتعددة.
    """
    raw = store.read()
    data = _role_scoped_data(raw, user)
    residents = data.get("residents", []) or []
    buildings_by_id = {str(b.get("id")): clean_str(b.get("name")) for b in data.get("buildings", []) if isinstance(b, dict)}

    inactive_keys = inactive_company_keys(data)
    companies_map: dict[str, dict[str, Any]] = {}
    for resident in residents:
        if not isinstance(resident, dict):
            continue
        company = clean_str(resident.get("company")) or clean_str(resident.get("contractorName"))
        if not company or company in {"غير محدد", "زائر", "غير مسكن"}:
            continue
        if _company_key(company) in inactive_keys:
            continue
        entry = companies_map.setdefault(company, {
            "name": company,
            "workerCount": 0,
            "housedCount": 0,
            "bedCount": 0,
            "departments": {},
            "buildings": {},
        })
        entry["workerCount"] += 1
        has_housing = bool(resident.get("bedId") or resident.get("roomId") or resident.get("buildingId"))
        if has_housing:
            entry["housedCount"] += 1
        if resident.get("bedId"):
            entry["bedCount"] += 1
        department = clean_str(resident.get("department"))
        if department:
            entry["departments"][department] = entry["departments"].get(department, 0) + 1
        building_name = buildings_by_id.get(str(resident.get("buildingId") or "")) or clean_str(resident.get("buildingName"))
        if building_name:
            entry["buildings"][building_name] = entry["buildings"].get(building_name, 0) + 1

    companies = []
    for entry in companies_map.values():
        departments = [
            {"name": name, "count": count}
            for name, count in sorted(entry["departments"].items(), key=lambda item: -item[1])
        ]
        building_rows = [
            {"name": name, "count": count}
            for name, count in sorted(entry["buildings"].items(), key=lambda item: -item[1])
        ]
        companies.append({
            "name": entry["name"],
            "workerCount": entry["workerCount"],
            "housedCount": entry["housedCount"],
            "unhousedCount": entry["workerCount"] - entry["housedCount"],
            "bedCount": entry["bedCount"],
            "departments": departments,
            "buildings": building_rows,
        })
    companies.sort(key=lambda item: (-item["workerCount"], item["name"]))

    contractors = [contractor_payload(data, c) for c in data.get("contractors", []) if isinstance(c, dict)]
    contractor_rows = []
    subcontractor_count = 0
    contractor_count = 0
    for contractor in contractors:
        kind_text = f"{clean_str(contractor.get('contractorType'))} {clean_str(contractor.get('type'))}"
        is_subcontractor = "مقاول" in kind_text
        if is_subcontractor:
            subcontractor_count += 1
        else:
            contractor_count += 1
        stats = contractor.get("stats") or {}
        contractor_rows.append({
            "id": contractor.get("id"),
            "name": clean_str(contractor.get("name")),
            "type": clean_str(contractor.get("contractorType")) or clean_str(contractor.get("type")),
            "kind": "subcontractor" if is_subcontractor else "contractor",
            "department": clean_str(contractor.get("department")),
            "status": contractor.get("status", "active"),
            "contactPhone": clean_str(contractor.get("contactPhone")),
            "contactEmail": clean_str(contractor.get("contactEmail")),
            "workerCount": int(stats.get("workerCount") or 0),
            "capacity": int(stats.get("capacity") or 0),
            "buildingNames": contractor.get("buildingNames") or [],
        })
    contractor_rows.sort(key=lambda item: (-item["workerCount"], item["name"]))

    return {
        "companies": companies,
        "contractors": contractor_rows,
        "totals": {
            "companies": len(companies),
            "contractors": contractor_count,
            "subcontractors": subcontractor_count,
            "workers": len(residents),
            "housedWorkers": sum(1 for r in residents if isinstance(r, dict) and (r.get("bedId") or r.get("roomId") or r.get("buildingId"))),
        },
        "generatedAt": now_iso(),
    }


@router.get("")
def list_contractors(
    q: str = "",
    status: str = "",
    page: int = 1,
    pageSize: int = 100,
    user: dict[str, Any] = Depends(require_any_permission("contractors.manage", "contractors.view")),
):
    data = scoped_data(store.read(), user)
    rows = [contractor_payload(data, c) for c in data.get("contractors", [])]
    # مدير الإدارة (صلاحية عرض دون إدارة) يرى متعهدَي إدارته فقط.
    dept_keys = department_scope_keys(user, data.get("roles"))
    if dept_keys is not None and "contractors.manage" not in set(effective_permissions(user, data.get("roles", []))):
        rows = [r for r in rows if _department_key(r.get("department")) in dept_keys]
    if status:
        rows = [r for r in rows if clean_str(r.get("status")) == status]
    if q:
        needle = clean_str(q).lower()
        rows = [
            r for r in rows
            if needle in " ".join(
                clean_str(v).lower()
                for v in (r.get("name"), r.get("contactPhone"), r.get("contactEmail"), " ".join(r.get("buildingNames") or []))
            )
        ]
    return paged(rows, page, pageSize)


@router.get("/{contractor_id}")
def get_contractor(
    contractor_id: str,
    user: dict[str, Any] = Depends(require_any_permission("contractors.manage", "contractors.view")),
):
    data = scoped_data(store.read(), user)
    contractor = contractor_by_id(data, contractor_id)
    if not contractor:
        raise HTTPException(status_code=404, detail="المتعهد غير موجود")
    _guard_department(data, user, contractor_id)
    return contractor_payload(data, contractor)


@router.get("/{contractor_id}/stats")
def get_stats(
    contractor_id: str,
    user: dict[str, Any] = Depends(require_any_permission("contractors.manage", "contractors.view")),
):
    data = scoped_data(store.read(), user)
    contractor = contractor_by_id(data, contractor_id)
    if not contractor:
        raise HTTPException(status_code=404, detail="المتعهد غير موجود")
    _guard_department(data, user, contractor_id)
    return contractor_stats(data, contractor)


@router.get("/{contractor_id}/workers")
def get_workers(
    contractor_id: str,
    user: dict[str, Any] = Depends(require_any_permission("contractors.manage", "contractors.view")),
):
    data = scoped_data(store.read(), user)
    contractor = contractor_by_id(data, contractor_id)
    if not contractor:
        raise HTTPException(status_code=404, detail="المتعهد غير موجود")
    _guard_department(data, user, contractor_id)
    from app.services.housing import resident_payload

    workers = [resident_payload(data, r) for r in residents_for_contractor(data, contractor_id)]
    return {"items": workers, "total": len(workers)}


@router.post("", status_code=201)
def add_contractor(payload: dict[str, Any], user: dict[str, Any] = Depends(require_permission("contractors.manage"))):
    with store.atomic() as data:
        contractor = create_contractor(data, payload, user)
        return contractor_payload(data, contractor)


@router.put("/{contractor_id}")
@router.patch("/{contractor_id}")
def edit_contractor(
    contractor_id: str,
    payload: dict[str, Any],
    user: dict[str, Any] = Depends(require_permission("contractors.manage")),
):
    with store.atomic() as data:
        contractor = contractor_by_id(data, contractor_id)
        if not contractor:
            raise HTTPException(status_code=404, detail="المتعهد غير موجود")
        update_contractor(data, contractor, payload, user)
        return contractor_payload(data, contractor)


@router.delete("/{contractor_id}")
def remove_contractor(contractor_id: str, user: dict[str, Any] = Depends(require_permission("contractors.manage"))):
    with store.atomic() as data:
        contractor = contractor_by_id(data, contractor_id)
        if not contractor:
            raise HTTPException(status_code=404, detail="المتعهد غير موجود")
        name = contractor.get("name")
        delete_contractor(data, contractor, user)
        return {"ok": True, "message": f"تم حذف المتعهد {name}"}


@router.post("/{contractor_id}/link-workers")
def link_workers(
    contractor_id: str,
    payload: LinkWorkersRequest,
    user: dict[str, Any] = Depends(require_permission("contractors.manage")),
):
    if not payload.residentIds:
        raise ServiceError("يرجى اختيار ساكن واحد على الأقل")
    with store.atomic() as data:
        contractor = contractor_by_id(data, contractor_id)
        if not contractor:
            raise HTTPException(status_code=404, detail="المتعهد غير موجود")
        changed = link_residents(data, contractor, payload.residentIds, user)
        return {"ok": True, "linked": changed}


@router.delete("/{contractor_id}/workers/{resident_id}")
def unlink_worker(
    contractor_id: str,
    resident_id: str,
    user: dict[str, Any] = Depends(require_permission("contractors.manage")),
):
    with store.atomic() as data:
        from app.services.housing import resident_by_id

        contractor = contractor_by_id(data, contractor_id)
        if not contractor:
            raise HTTPException(status_code=404, detail="المتعهد غير موجود")
        resident = resident_by_id(data, resident_id)
        if not resident or str(resident.get("contractorId")) != str(contractor_id):
            raise HTTPException(status_code=404, detail="العامل غير مرتبط بهذا المتعهد")
        unlink_resident(data, resident, user)
        return {"ok": True, "message": "تم فصل العامل عن المتعهد"}


@router.get("/{contractor_id}/free-beds")
def get_free_beds(
    contractor_id: str,
    user: dict[str, Any] = Depends(require_any_permission("requests.supervise", "housing.manage", "requests.housing_internal", "requests.housing_external")),
):
    """الأسرّة الفعلية المتاحة لدى المتعهد — يستخدمها مشرف السكن لتحديد الغرفة/السرير."""
    data = scoped_data(store.read(), user)
    contractor = contractor_by_id(data, contractor_id)
    if not contractor:
        raise HTTPException(status_code=404, detail="المتعهد غير موجود")
    if is_housing_monitor(user, data.get("roles")):
        ensure_monitor_contractor_scope(data, user, contractor)
    from app.services.housing import free_beds_for_contractor

    beds = []
    for bed in free_beds_for_contractor(data, contractor_id):
        if is_housing_monitor(user, data.get("roles")) and not monitor_bed_matches(data, user, bed, contractor):
            continue
        room = room_by_id(data, bed.get("roomId"))
        building = building_by_id(data, (room or {}).get("buildingId"))
        beds.append({
            "id": bed.get("id"),
            "label": clean_str(bed.get("label")),
            "roomId": (room or {}).get("id"),
            "roomName": clean_str((room or {}).get("name")),
            "buildingId": (building or {}).get("id"),
            "buildingName": clean_str((building or {}).get("name")),
        })
    return {"items": beds, "total": len(beds)}


@router.get("/{contractor_id}/portal")
def portal(contractor_id: str, user: dict[str, Any] = Depends(require_any_permission("contractor.portal", "contractors.manage"))):
    data = scoped_data(store.read(), user)
    _require_portal_access(data, user, contractor_id)
    result = contractor_portal(data, contractor_id)
    result["requests"] = [request_payload(data, r) for r in result.get("requests", [])]
    return result
