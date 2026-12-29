from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.permissions import PERMISSION_IDS, PERMISSION_LABELS, effective_permissions, public_user
from app.core.portals import contractor_portal_key, portal_enabled
from app.core.state import counts, store
from app.services.admin import contractor_portal
from app.services.attendance import ATTENDANCE_STATUSES
from app.services.common import clean_str, is_staff, now_iso, notifications_for
from app.services.contractor_requests import pending_counts, request_payload
from app.services.emergency import EMERGENCY_MODES, emergency_state
from app.services.housing import (
    buildings_tree,
    contractor_by_id,
    contractor_payload,
    resident_payload,
    residents_for_contractor,
)

from app.core.housing_scope import scoped_data

router = APIRouter(prefix="/api", tags=["bootstrap"])


def _permission_catalog() -> list[dict[str, str]]:
    return [{"id": pid, "label": PERMISSION_LABELS[pid]} for pid in PERMISSION_IDS]


def _contractor_meta(portal: dict[str, Any] | None) -> tuple[dict[str, int], dict[str, int]]:
    """عدّادات المتعهد فقط — لا تُرسل إحصاءات النظام الكاملة لحساب المتعهد."""
    contractor = (portal or {}).get("contractor") or {}
    stats = contractor.get("stats") or {}
    requests = (portal or {}).get("requests") or []
    pending: dict[str, int] = {"total": 0}
    for request in requests:
        stage = str(request.get("stage") or "")
        if stage in {"done", "rejected"}:
            continue
        pending["total"] = pending.get("total", 0) + 1
        pending[stage] = pending.get(stage, 0) + 1
    return (
        {
            "buildings": int(stats.get("buildings") or 0),
            "beds": int(stats.get("capacity") or 0),
            "residents": int(stats.get("workerCount") or 0),
            "contractorRequests": len(requests),
        },
        pending,
    )


def _contractor_bootstrap(data: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    contractor = contractor_by_id(data, user.get("contractorId")) if user.get("contractorId") else None
    portal_key = contractor_portal_key(contractor)
    portal_open = bool(contractor) and (portal_key is None or portal_enabled(data, portal_key))
    portal = contractor_portal(data, user.get("contractorId")) if contractor and portal_open else None
    if portal:
        portal["requests"] = [request_payload(data, r) for r in portal.get("requests", [])]
    contractor_counts, contractor_pending = _contractor_meta(portal)
    # جهات الاتصال المسموح لها باعتماد طلبات هذا المتعهد (لمدير الإدارة نفسه)
    # حتى يستطيع جهاز المتعهد إرسال SMS عند تقديم الطلب. لا تُرسل بقية بيانات المستخدمين.
    contractor_department = " ".join(
        clean_str(((portal or {}).get("contractor") or {}).get("department")).casefold().split()
    )
    sms_contacts: list[dict[str, Any]] = []
    for account in data.get("users", []):
        if account.get("isActive", True) is False:
            continue
        phone = clean_str(account.get("phone"))
        if not phone:
            continue
        perms = set(effective_permissions(account, data.get("roles", [])))
        if "requests.department" not in perms:
            continue
        account_department = " ".join(clean_str(account.get("department")).casefold().split())
        if contractor_department and account_department != contractor_department:
            continue
        sms_contacts.append(
            {
                "id": account.get("id"),
                "name": clean_str(account.get("name")),
                "phone": phone,
                "department": clean_str(account.get("department")),
            }
        )
    # سجلات التحضير الخاصة بعمال هذا المتعهد فقط (وإن أُغلقت البوابة لا تُرسل).
    contractor_resident_ids = {
        str(r.get("id"))
        for r in (residents_for_contractor(data, user.get("contractorId")) if portal else [])
    }
    attendance_records = [
        record for record in data.get("attendanceRecords", [])
        if str(record.get("residentId") or "") in contractor_resident_ids
    ] if portal else []
    return {
        "schemaVersion": data.get("schemaVersion", 4),
        "generatedAt": now_iso(),
        "user": public_user(user, data.get("roles", [])),
        "settings": data.get("settings", {}),
        "permissions": _permission_catalog(),
        "contractorPortal": portal,
        "portalClosed": not portal_open,
        "smsContacts": sms_contacts,
        "notifications": notifications_for(data, user, data.get("roles", [])),
        "attendanceRecords": attendance_records,
        "attendanceStatuses": list(ATTENDANCE_STATUSES),
        "emergencyStages": data.get("emergencyStages", []),
        "emergencyModes": list(EMERGENCY_MODES),
        "emergency": emergency_state(data),
        "meta": {
            "mode": store.mode,
            "serverTime": now_iso(),
            "version": settings.app_version,
            "counts": contractor_counts,
            "pendingCounts": contractor_pending,
            "role": "contractor",
            "revision": store.revision,
        },
    }


@router.get("/bootstrap")
def bootstrap(user: dict[str, Any] = Depends(get_current_user)):
    data = scoped_data(store.read(), user)
    roles = data.get("roles", [])
    permissions = set(effective_permissions(user, roles))
    staff = is_staff(user, roles)

    if not staff:
        return _contractor_bootstrap(data, user)

    residents = [resident_payload(data, r) for r in data.get("residents", [])]
    contractors = [contractor_payload(data, c) for c in data.get("contractors", [])]
    contractor_requests = [request_payload(data, r) for r in data.get("contractorRequests", [])]

    payload: dict[str, Any] = {
        "schemaVersion": data.get("schemaVersion", 4),
        "generatedAt": now_iso(),
        "user": public_user(user, roles),
        "buildings": data.get("buildings", []),
        "rooms": data.get("rooms", []),
        "beds": data.get("beds", []),
        "residents": residents,
        "requests": data.get("requests", []),
        "users": [public_user(u, roles) for u in data.get("users", [])],
        "contractors": contractors,
        "contractorWorkers": data.get("contractorWorkers", []),
        "contractorRequests": contractor_requests,
        "roles": roles,
        "rotations": data.get("rotations", []),
        "attendanceRecords": data.get("attendanceRecords", []),
        "attendanceStatuses": list(ATTENDANCE_STATUSES),
        "emergencyStages": data.get("emergencyStages", []),
        "emergencyModes": list(EMERGENCY_MODES),
        "emergency": emergency_state(data),
        "settings": data.get("settings", {}),
        "permissions": _permission_catalog(),
        "notifications": notifications_for(data, user, roles),
        "meta": {
            "mode": store.mode,
            "serverTime": now_iso(),
            "version": settings.app_version,
            "counts": counts(data),
            "pendingCounts": pending_counts(data),
            "role": "staff",
            "revision": store.revision,
            "canViewAudit": "audit.view" in permissions,
            "canManageUsers": "admin.users" in permissions,
            "canManageSettings": "admin.settings" in permissions,
        },
    }
    if "audit.view" in permissions:
        payload["auditLog"] = data.get("auditLog", [])[:300]
    if "housing.view" in permissions:
        payload["tree"] = buildings_tree(data)
    return payload


@router.get("/bootstrap/version")
def version(user: dict[str, Any] = Depends(get_current_user)):
    data = scoped_data(store.read(), user)
    roles = data.get("roles", [])
    if is_staff(user, roles):
        version_counts = counts(data)
        version_pending = pending_counts(data)
    else:
        portal = contractor_portal(data, user.get("contractorId")) if user.get("contractorId") else None
        version_counts, version_pending = _contractor_meta(portal)
    return {
        "version": settings.app_version,
        "schemaVersion": data.get("schemaVersion", 4),
        "serverTime": now_iso(),
        "counts": version_counts,
        "pendingCounts": version_pending,
        "mode": store.mode,
        "revision": store.revision,
    }
