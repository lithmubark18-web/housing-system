"""اختبارات التحصينات الأمنية: لا حسابات افتراضية، سياسة كلمات مرور، ومنع التكرار."""

from __future__ import annotations

import uuid

from fastapi.testclient import TestClient

from app.core.state import store


def test_no_demo_accounts_are_auto_created(client: TestClient):
    """كانت الحسابات التجريبية بكلمة 123456 تُعاد إنشاؤها في كل إقلاع."""
    from app.core.state import normalize_state

    data: dict = {}
    normalize_state(data)
    assert data["users"] == []
    assert all("password" not in user for user in store.read().get("users", []))


def test_admin_rejects_weak_password(client: TestClient, admin_headers: dict[str, str]):
    response = client.post(
        "/api/admin/users",
        json={
            "name": "حساب ضعيف",
            "username": f"weak_{uuid.uuid4().hex[:8]}",
            "password": "123456",
            "roleId": "r_visitor",
        },
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "كلمة المرور" in response.json()["detail"]


def test_idempotency_key_prevents_duplicate_action(client: TestClient, admin_headers: dict[str, str]):
    key = str(uuid.uuid4())
    bootstrap = client.get("/api/bootstrap", headers=admin_headers).json()
    free_bed = next(
        bed
        for building in bootstrap["tree"]
        for room in building["rooms"]
        for bed in room["beds"]
        if not bed.get("occupied")
    )
    payload = {
        "name": f"زائر مفتاح {uuid.uuid4().hex[:6]}",
        "cardNumber": "ID-TEST-1",
        "birthDate": "1990-01-01",
        "birthPlace": "صنعاء",
        "fromPlace": "صنعاء",
        "department": "إدارة الشؤون",
        "approvalBy": "مشرف السكن",
        "visitPurpose": "زيارة",
        "days": 1,
        "bedId": free_bed["id"],
    }
    headers = {**admin_headers, "Idempotency-Key": key}
    first = client.post("/api/guests", json=payload, headers=headers)
    assert first.status_code == 200, first.text
    guests_after_first = len(store.read().get("guests", []))
    second = client.post("/api/guests", json=payload, headers=headers)
    assert second.status_code == first.status_code
    assert second.json() == first.json()
    assert len(store.read().get("guests", [])) == guests_after_first


def test_state_revision_is_exposed_and_increments(client: TestClient, admin_headers: dict[str, str]):
    before = client.get("/api/bootstrap/version", headers=admin_headers).json()["revision"]
    store.save()
    after = client.get("/api/bootstrap/version", headers=admin_headers).json()["revision"]
    assert after > before


def test_sms_templates_are_saved_and_synced(client: TestClient, admin_headers: dict[str, str]):
    original = client.get("/api/bootstrap", headers=admin_headers).json()["settings"]["smsTemplates"]
    assert original["stage"] and original["done"] and original["rejected"]
    updated = {**original, "stage": "مرحباً {stageLabel} — العامل {workerName}، الأسرّة المتاحة {freeBeds}"}
    saved = client.put("/api/admin/settings", json={"smsTemplates": updated}, headers=admin_headers)
    assert saved.status_code == 200, saved.text
    after = client.get("/api/bootstrap", headers=admin_headers).json()["settings"]["smsTemplates"]
    assert after["stage"] == updated["stage"]
    client.put("/api/admin/settings", json={"smsTemplates": original}, headers=admin_headers)


def test_missing_sms_template_is_restored():
    from app.core.state import normalize_state

    data: dict = {"settings": {"smsTemplates": {"stage": "نص مخصص"}}}
    normalize_state(data)
    assert data["settings"]["smsTemplates"]["stage"] == "نص مخصص"
    assert data["settings"]["smsTemplates"]["done"]
    assert data["settings"]["smsTemplates"]["rejected"]
