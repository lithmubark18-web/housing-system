from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.api.deps import get_current_user, require_permission
from app.core.state import store
from app.services.emergency import (
    delete_emergency_stage,
    emergency_state,
    set_emergency_stage,
)

router = APIRouter(prefix="/api/emergency", tags=["emergency"])


@router.get("")
def get_emergency(user: dict[str, Any] = Depends(get_current_user)):
    """أي مستخدم مسجّل يقرأ الوضع الساري وسجل المراحل (لمزامنة الأجهزة)."""
    return emergency_state(store.read())


@router.post("")
def save_emergency_stage(
    payload: dict[str, Any],
    user: dict[str, Any] = Depends(require_permission("admin.settings")),
):
    """ضبط مرحلة بتاريخ سريان — مدير النظام فقط."""
    with store.atomic() as data:
        return set_emergency_stage(data, payload, user)


@router.delete("/{stage_key}")
def remove_emergency_stage(
    stage_key: str,
    user: dict[str, Any] = Depends(require_permission("admin.settings")),
):
    """حذف مرحلة بمعرّفها أو بتاريخ سريانها — مدير النظام فقط."""
    with store.atomic() as data:
        return delete_emergency_stage(data, stage_key, user)
