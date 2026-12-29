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

# تصنيف الجهة على سجل المتعهد (contractorClass): شركة أو متعهد أو مقاول.
# الشركة تُدار كجهة مستقلة ولا ترتبط ببوابة المتعهدين/المقاولين.
CONTRACTOR_CLASSES: tuple[str, ...] = ("شركة", "متعهد", "مقاول")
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


def contractor_portal_key(contractor: dict[str, Any] | None) -> str | None:
    """البوابة التابعة للجهة، أو None إذا لم تكن مرتبطة ببوابة (شركة)."""
    return CONTRACTOR_CLASS_PORTAL.get(contractor_class(contractor))


def closed_contractor_classes(data: dict[str, Any] | None) -> set[str]:
    state = portals_state(data)
    return {cls for cls, key in CONTRACTOR_CLASS_PORTAL.items() if not state.get(key, True)}


def apply_portal_scope(
    scoped: dict[str, Any],
    data: dict[str, Any],
    user: dict[str, Any],
) -> dict[str, Any]:
    """يخفي بيانات البوابات المغلقة من نسخة القراءة المقيّدة."""
    # نسخة ضحلة دائماً: قد يصل كائن البيانات الحيّ نفسه (مستخدم غير مقيّد بإدارة)،
    # ولا يجوز أبداً تعديل بيانات المخزن من مسار قراءة.
    scoped = dict(scoped)
    state = portals_state(data)
    original_residents = list(scoped.get("residents") or [])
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

    # إخفاء السكنات المرتبطة بموظفين اختفت بياناتهم مع البوابة المغلقة:
    # يُحذف السرير، ثم الغرفة والمبنى إذا لم يبقَ فيهما شيء.
    visible_resident_ids = {str(row.get("id")) for row in scoped.get("residents", [])}
    hidden_bed_ids = {
        str(row.get("bedId"))
        for row in original_residents
        if str(row.get("id")) not in visible_resident_ids and row.get("bedId")
    }
    if hidden_bed_ids:
        scoped["beds"] = [
            bed for bed in scoped.get("beds", []) if str(bed.get("id")) not in hidden_bed_ids
        ]
        room_ids = {str(bed.get("roomId")) for bed in scoped.get("beds", [])}
        scoped["rooms"] = [
            room for room in scoped.get("rooms", []) if str(room.get("id")) in room_ids
        ]
        building_ids = {str(room.get("buildingId")) for room in scoped.get("rooms", [])}
        scoped["buildings"] = [
            building for building in scoped.get("buildings", []) if str(building.get("id")) in building_ids
        ]

    # إبقاء الطلبات المرتبطة بسكان ما زالوا ظاهرين فقط.
    visible_residents = {str(row.get("id")) for row in scoped.get("residents", [])}
    if isinstance(scoped.get("requests"), list):
        scoped["requests"] = [
            row
            for row in scoped.get("requests", [])
            if not row.get("residentId") or str(row.get("residentId")) in visible_residents
        ]
    if isinstance(scoped.get("attendanceRecords"), list):
        scoped["attendanceRecords"] = [
            row
            for row in scoped.get("attendanceRecords", [])
            if str(row.get("residentId") or "") in visible_residents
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
