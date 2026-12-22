"""اختبارات البوابات: إغلاق بوابة يخفي بياناتها فقط ولا يمنع الدخول."""

from __future__ import annotations

from fastapi.testclient import TestClient


def _set_portals(client: TestClient, headers: dict[str, str], **portals: bool) -> None:
    response = client.put("/api/admin/settings", json={"portals": portals}, headers=headers)
    assert response.status_code == 200, response.text


def _portals(client: TestClient, headers: dict[str, str]) -> dict[str, bool]:
    return client.get("/api/bootstrap", headers=headers).json()["settings"]["portals"]


def test_employees_portal_hides_official_employees(client: TestClient, admin_headers: dict[str, str]):
    original = _portals(client, admin_headers)
    try:
        _set_portals(client, admin_headers, employees=False)
        body = client.get("/api/bootstrap", headers=admin_headers).json()
        assert body["settings"]["portals"]["employees"] is False
        # يبقى عمال المتعهدين (المرتبطون بمتعهد) وتختفي بيانات الموظفين الرسميين.
        assert all(str(row.get("contractorId") or "").strip() for row in body["residents"])
        # المستخدم نفسه يبقى قادراً على الدخول.
        assert body["user"]["username"] == "admin"
    finally:
        _set_portals(client, admin_headers, **original)


def test_guests_portal_blocks_guests_api(client: TestClient, admin_headers: dict[str, str]):
    original = _portals(client, admin_headers)
    try:
        _set_portals(client, admin_headers, guests=False)
        assert client.get("/api/guests", headers=admin_headers).status_code == 403
    finally:
        _set_portals(client, admin_headers, **original)
    assert client.get("/api/guests", headers=admin_headers).status_code == 200


def test_contractors_portal_filters_by_class(client: TestClient, admin_headers: dict[str, str]):
    original = _portals(client, admin_headers)
    try:
        _set_portals(client, admin_headers, contractors=False, subcontractors=True)
        body = client.get("/api/bootstrap", headers=admin_headers).json()
        assert body["contractors"] == []
    finally:
        _set_portals(client, admin_headers, **original)


def test_contractor_account_sees_closed_notice(client: TestClient, admin_headers: dict[str, str]):
    original = _portals(client, admin_headers)
    login = client.post("/api/auth/login", json={"username": "ctr01", "password": "123456"})
    assert login.status_code == 200, login.text
    contractor_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    try:
        _set_portals(client, admin_headers, contractors=False, subcontractors=False)
        body = client.get("/api/bootstrap", headers=contractor_headers).json()
        assert body["portalClosed"] is True
        assert body["contractorPortal"] is None
        # الحساب ما زال قادراً على الدخول وقراءة بياناته الأساسية.
        assert body["user"]["username"] == "ctr01"
    finally:
        _set_portals(client, admin_headers, **original)


def test_company_class_is_not_hidden_by_contractor_portals(client: TestClient, admin_headers: dict[str, str]):
    original = _portals(client, admin_headers)
    contractor = client.get("/api/contractors", headers=admin_headers).json()["items"][0]
    contractor_id = contractor["id"]
    try:
        updated = client.put(
            f"/api/contractors/{contractor_id}",
            json={"contractorClass": "شركة"},
            headers=admin_headers,
        )
        assert updated.status_code == 200, updated.text
        _set_portals(client, admin_headers, contractors=False, subcontractors=False)
        body = client.get("/api/bootstrap", headers=admin_headers).json()
        assert any(str(row.get("id")) == str(contractor_id) for row in body["contractors"])
    finally:
        client.put(
            f"/api/contractors/{contractor_id}",
            json={"contractorClass": contractor.get("contractorClass") or "متعهد"},
            headers=admin_headers,
        )
        _set_portals(client, admin_headers, **original)
