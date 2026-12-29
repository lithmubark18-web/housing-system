"""وضع الطوارئ المركزي (الوضع الطبيعي/الأصفر/البرتقالي/الأحمر).

كل مرحلة لها تاريخ سريان؛ يُحسب وضع أي يوم من آخر مرحلة سارية في ذلك اليوم
(أو الوضع الطبيعي قبل أول مرحلة). تُحفظ المراحل في قائمة `emergencyStages`
داخل حالة النظام وتُطبَّق على كل الأجهزة عبر `/api/emergency`.
"""

from __future__ import annotations

from datetime import date
from typing import Any

from app.services.common import (
    ServiceError,
    add_audit,
    clean_str,
    date_only,
    new_id,
    now_iso,
    today,
)


EMERGENCY_MODES: tuple[str, ...] = ("normal", "yellow", "orange", "red")

EMERGENCY_LABELS: dict[str, str] = {
    "normal": "الوضع الطبيعي",
    "yellow": "المرحلة الصفراء",
    "orange": "المرحلة البرتقالية",
    "red": "المرحلة الحمراء",
}

EMERGENCY_DESCRIPTIONS: dict[str, str] = {
    "normal": "كل العمليات تعمل بشكلها المعتاد دون قيود إضافية.",
    "yellow": "إيقاف تسجيل الزوار الجدد وتمديد إقامتهم، مع استمرار بقية العمليات.",
    "orange": "إضافة إلى إيقاف الزوار: إيقاف طلبات إسكان العمال (يُسمح بطلبات غير المسكن فقط).",
    "red": "إيقاف طلبات المتعهدين الجديدة (إضافة/استبعاد)، وطلبات السكن، وتسكين الأسرّة، والزوار. يبقى التحضير اليومي والتقارير متاحين.",
}


def _normalize_mode(value: Any) -> str:
    mode = clean_str(value).lower()
    if mode not in EMERGENCY_MODES:
        raise ServiceError("مرحلة الطوارئ غير معروفة")
    return mode


def _stage_day(stage: dict[str, Any]) -> str:
    return date_only(stage.get("effectiveFrom"))


def emergency_stages(data: dict[str, Any]) -> list[dict[str, Any]]:
    """مراحل الطوارئ مرتبة تصاعدياً حسب تاريخ السريان."""
    stages = [
        dict(stage)
        for stage in (data.get("emergencyStages") or [])
        if isinstance(stage, dict)
    ]
    stages.sort(key=lambda stage: _stage_day(stage))
    return stages


def emergency_mode_at(data: dict[str, Any], on: Any = None) -> str:
    """المرحلة السارية على تاريخ معيّن (افتراضياً اليوم)."""
    day = date_only(on) if on else today().isoformat()
    if not day:
        day = today().isoformat()
    mode = "normal"
    for stage in emergency_stages(data):
        stage_day = _stage_day(stage)
        stage_mode = clean_str(stage.get("mode")).lower()
        if stage_day and stage_day <= day and stage_mode in EMERGENCY_MODES:
            mode = stage_mode
    return mode


def emergency_mode(data: dict[str, Any]) -> str:
    return emergency_mode_at(data, today())


def emergency_state(data: dict[str, Any], on: Any = None) -> dict[str, Any]:
    day = date_only(on) if on else today().isoformat()
    if not day:
        day = today().isoformat()
    mode = emergency_mode_at(data, day)
    active_day = ""
    history: list[dict[str, Any]] = []
    stamps: list[str] = []
    for stage in emergency_stages(data):
        stage_day = _stage_day(stage)
        stage_mode = clean_str(stage.get("mode")).lower()
        if not stage_day or stage_mode not in EMERGENCY_MODES:
            continue
        if stage_day <= day:
            active_day = stage_day
        created_at = clean_str(stage.get("createdAt"))
        updated_at = clean_str(stage.get("updatedAt"))
        if created_at:
            stamps.append(created_at)
        if updated_at:
            stamps.append(updated_at)
        history.append({
            "id": stage.get("id"),
            "mode": stage_mode,
            "modeLabel": EMERGENCY_LABELS[stage_mode],
            "effectiveFrom": stage_day,
            "notes": clean_str(stage.get("notes")),
            "createdBy": stage.get("createdBy"),
            "createdByName": clean_str(stage.get("createdByName")),
            "createdAt": created_at,
            "updatedBy": stage.get("updatedBy"),
            "updatedByName": clean_str(stage.get("updatedByName")),
            "updatedAt": updated_at or created_at,
            "isFuture": stage_day > day,
        })
    for row in history:
        row["isCurrent"] = bool(active_day) and row["effectiveFrom"] == active_day
    return {
        "date": day,
        "mode": mode,
        "label": EMERGENCY_LABELS[mode],
        "description": EMERGENCY_DESCRIPTIONS[mode],
        "effectiveFrom": active_day or None,
        "history": history,
        "labels": EMERGENCY_LABELS,
        "descriptions": EMERGENCY_DESCRIPTIONS,
        "modes": list(EMERGENCY_MODES),
        "updated_at": max(stamps) if stamps else None,
    }


def set_emergency_stage(
    data: dict[str, Any],
    payload: dict[str, Any],
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """إضافة/استبدال مرحلة بتاريخ سريان (يستبدل مرحلة نفس اليوم إن وُجدت)."""
    mode = _normalize_mode(payload.get("mode"))
    raw_day = (
        payload.get("effectiveFrom")
        if payload.get("effectiveFrom") not in (None, "")
        else payload.get("effective_from")
    )
    if raw_day in (None, ""):
        raw_day = payload.get("date")
    day = date_only(raw_day)
    if not day:
        raise ServiceError("يرجى تحديد تاريخ سريان المرحلة بصيغة YYYY-MM-DD")
    notes = clean_str(payload.get("notes"))[:500]
    actor_name = clean_str((actor or {}).get("name")) or clean_str((actor or {}).get("username"))
    actor_id = (actor or {}).get("id")
    stages = data.setdefault("emergencyStages", [])
    if not isinstance(stages, list):
        data["emergencyStages"] = stages = []
    existing = next(
        (
            stage for stage in stages
            if isinstance(stage, dict) and date_only(stage.get("effectiveFrom")) == day
        ),
        None,
    )
    if existing:
        existing["mode"] = mode
        existing["notes"] = notes
        existing["updatedBy"] = actor_id
        existing["updatedByName"] = actor_name
        existing["updatedAt"] = now_iso()
        action = "emergency_stage_updated"
    else:
        stages.append({
            "id": new_id("EMG-"),
            "mode": mode,
            "effectiveFrom": day,
            "notes": notes,
            "createdBy": actor_id,
            "createdByName": actor_name,
            "createdAt": now_iso(),
        })
        action = "emergency_stage_set"
    stages.sort(key=lambda stage: _stage_day(stage) if isinstance(stage, dict) else "")
    add_audit(
        data,
        actor,
        action,
        "emergency_stage",
        day,
        {"mode": mode, "label": EMERGENCY_LABELS[mode], "notes": notes},
    )
    return emergency_state(data)


def delete_emergency_stage(
    data: dict[str, Any],
    key: str,
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """حذف مرحلة بمعرّفها أو بتاريخ سريانها."""
    raw = clean_str(key)
    day = date_only(raw)
    stages = data.setdefault("emergencyStages", [])
    if not isinstance(stages, list):
        data["emergencyStages"] = stages = []
    target = next(
        (
            stage for stage in stages
            if isinstance(stage, dict)
            and (
                (str(stage.get("id") or "") == raw and raw)
                or (day and date_only(stage.get("effectiveFrom")) == day)
            )
        ),
        None,
    )
    if not target:
        raise ServiceError("لا توجد مرحلة طوارئ بهذا التاريخ", 404)
    stages.remove(target)
    target_day = date_only(target.get("effectiveFrom")) or raw
    add_audit(
        data,
        actor,
        "emergency_stage_deleted",
        "emergency_stage",
        target_day,
        {"id": target.get("id"), "mode": target.get("mode")},
    )
    return emergency_state(data)


def ensure_emergency_allows(
    data: dict[str, Any],
    action: str,
    *,
    worker_housing: str = "مسكن",
) -> None:
    """يرفض الإجراء إذا كان مقيّداً في المرحلة السارية حالياً."""
    mode = emergency_mode(data)
    if mode == "normal":
        return
    label = EMERGENCY_LABELS[mode]
    if action in {"guest_create", "guest_extend"}:
        raise ServiceError(f"تسجيل الزوار وتمديد إقامتهم موقوف حالياً — {label}", 403)
    if action == "contractor_new_worker":
        if mode == "red":
            raise ServiceError(f"طلبات إضافة العمال موقوفة حالياً — {label}", 403)
        if mode == "orange" and worker_housing != "غير مسكن":
            raise ServiceError(
                f"طلبات إسكان العمال موقوفة حالياً — {label} (يُسمح بطلبات غير المسكن فقط)",
                403,
            )
        return
    if action == "contractor_remove_worker":
        if mode == "red":
            raise ServiceError(f"طلبات استبعاد العمال موقوفة حالياً — {label}", 403)
        return
    if action == "housing_request":
        if mode == "red":
            raise ServiceError(f"طلبات السكن موقوفة حالياً — {label}", 403)
        return
    if action == "bed_assign":
        if mode == "red":
            raise ServiceError(f"تسكين الأسرّة موقوف حالياً — {label}", 403)
        return
