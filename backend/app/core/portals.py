"""البوابات: فتح/إغلاق أقسام النظام من مدير النظام.

إغلاق بوابة لا يمنع المستخدم من الدخول، بل يخفي بيانات تلك البوابة من كل
الواجهات (bootstrap والقوائم) ويبقى ما تسمح به صلاحياته من البوابات المفتوحة.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from app.core.state import store

PORTAL_KEYS: tuple[str, ...] = ("guests", "employees", "contractors", "subcontractors")

PORTAL_LABELS: dict[str, str] = {
    "guests": "بوابة الزوار",
    "employees": "بوابة الموظفين الرسميين",
    "contractors": "بوابة المتعهدين",
    "subcontractors": "بوابة المقاولين",
}

# تصنيف المتعهد/المقاول على سجل المتعهد (contractorClass) يحدد البوابة التابعة له.
CONTRACTOR_CLASSES: tuple[str, ...] = ("متعهد", "مقاول")
CONTRACTOR_CLASS_PORTAL: dict[str, str] = {
    "متعهد": "contractors",
    "مقاول": "subcontractors",
}


def portals_state(data: dict[str, Any] | None) -> dict[str, bool]:
    raw = ((data or {}).get("settings") or {}).get("portals") or {}
    return {key: raw.get(key) is not False for key in PORTAL_KEYS}


def portal_enabled(data: dict[str, Any] | None, key: str) -> bool:
    return portals_state(data).get(key, True)


def contractor_class(contractor: dict[str, Any] | None) -> str:
    value = str((contractor or {}).get("contractorClass") or "").strip()
    return value if value in CONTRACTOR_CLASSES else "متعهد"


def contractor_portal_key(contractor: dict[str, Any] | None) -> str:
    return CONTRACTOR_CLASS_PORTAL[contractor_class(contractor)]


def closed_contractor_classes(data: dict[str, Any] | None) -> set[str]:
    state = portals_state(data)
    return {cls for cls, key in CONTRACTOR_CLASS_PORTAL.items() if not state.get(key, True)}


def apply_portal_scope(
    scoped: dict[str, Any],
    data: dict[str, Any],
    user: dict[str, Any],
) -> dict[str, Any]:
    """يخفي بيانات البوابات المغلقة من نسخة القراءة المقيّدة."""
    state = portals_state(data)
    if not state.get("guests", True):
        scoped["guests"] = []

    if not state.get("employees", True):
        # الموظفون الرسميون = السكان غير المرتبطين بمتعهد (عمال المتعهدين يبقون لبواباتهم).
        scoped["residents"] = [
            row for row in scoped.get("residents", []) if str(row.get("contractorId") or "").strip()
        ]

    closed = closed_contractor_classes(data)
    if closed:
        hidden_ids = {
            str(row.get("id"))
            for row in scoped.get("contractors", [])
            if contractor_class(row) in closed
        }
        scoped["contractors"] = [
            row for row in scoped.get("contractors", []) if contractor_class(row) not in closed
        ]
        for key in ("contractorWorkers", "contractorRequests"):
            if isinstance(scoped.get(key), list):
                scoped[key] = [
                    row for row in scoped.get(key, []) if str(row.get("contractorId") or "") not in hidden_ids
                ]
        scoped["residents"] = [
            row for row in scoped.get("residents", []) if str(row.get("contractorId") or "") not in hidden_ids
        ]

    # إبقاء الطلبات المرتبطة بسكان ما زالوا ظاهرين فقط.
    if isinstance(scoped.get("requests"), list):
        visible_residents = {str(row.get("id")) for row in scoped.get("residents", [])}
        scoped["requests"] = [
            row
            for row in scoped.get("requests", [])
            if not row.get("residentId") or str(row.get("residentId")) in visible_residents
        ]
    return scoped


def require_portal(key: str):
    """اعتمادية FastAPI: ترفض المسار إذا كانت البوابة مغلقة."""

    def checker() -> None:
        data = store.read()
        if not portal_enabled(data, key):
            label = PORTAL_LABELS.get(key, key)
            raise HTTPException(status_code=403, detail=f"{label} مغلقة حالياً من مدير النظام")

    return checker
