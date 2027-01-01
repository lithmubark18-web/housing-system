from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from app.api.deps import get_current_user
from app.core.housing_scope import scoped_data
from app.core.state import store
from app.services.attendance import (
    attendance_payload,
    can_manage_attendance,
    can_view_attendance,
    save_attendance,
)
from app.services.common import ServiceError, build_csv

router = APIRouter(prefix="/api/attendance", tags=["attendance"])


def _require_view(user: dict[str, Any], roles: list[dict[str, Any]]) -> None:
    if not can_view_attendance(user, roles):
        raise ServiceError("لا تملك صلاحية عرض تحضير المتواجدين", 403)


@router.get("")
def get_attendance(
    date: str = "",
    q: str = "",
    date_from: str = Query("", alias="from"),
    date_to: str = Query("", alias="to"),
    user: dict[str, Any] = Depends(get_current_user),
):
    raw = store.read()
    _require_view(user, raw.get("roles", []))
    data = scoped_data(raw, user)
    return attendance_payload(data, user, date, q, date_from, date_to)


@router.get("/export.csv")
def export_attendance(
    date: str = "",
    q: str = "",
    user: dict[str, Any] = Depends(get_current_user),
):
    raw = store.read()
    _require_view(user, raw.get("roles", []))
    data = scoped_data(raw, user)
    result = attendance_payload(data, user, date, q)
    headers = [
        "التاريخ", "الاسم", "الكود", "الشركة/المتعهد", "الإدارة", "الموقع",
        "السكن الأصلي", "الدوام الدوري", "الوردية", "الحالة", "ملاحظة", "سجّله", "وقت التسجيل",
    ]
    rows = [
        [
            result["date"],
            row.get("name"),
            row.get("employeeCode"),
            row.get("company"),
            row.get("department"),
            row.get("location"),
            row.get("homeLocation"),
            row.get("dutyStatus"),
            row.get("shift"),
            row.get("status"),
            row.get("note"),
            row.get("markedBy"),
            row.get("markedAt"),
        ]
        for row in result.get("rows", [])
    ]
    content = build_csv(headers, rows)
    filename = f"attendance-{result['date']}.csv"
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("")
def save_attendance_batch(
    payload: dict[str, Any],
    user: dict[str, Any] = Depends(get_current_user),
):
    with store.atomic() as data:
        roles = data.get("roles", [])
        if not can_manage_attendance(user, roles):
            raise ServiceError("لا تملك صلاحية اعتماد تحضير المتواجدين", 403)
        scoped = scoped_data(data, user)
        return save_attendance(data, scoped, payload, user)
