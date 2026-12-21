"""اختبارات دفعة v2.2: العمر، سجل الاستبعاد، الزوار، فصل اعتماد السكن داخلي/خارجي، عزل الإدارات."""
from __future__ import annotations

from datetime import timedelta

from fastapi.testclient import TestClient

from app.core.security import hash_password
from app.core.state import store
from app.services.common import today


def _login(client: TestClient, username: str) -> dict[str, str]:
    res = client.post("/api/auth/login", json={"username": username, "password": "123456"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


def _free_bed(client: TestClient, admin_headers: dict[str, str]) -> dict:
    tree = client.get("/api/housing/tree", headers=admin_headers).json()["buildings"]
    for building in tree:
        for room in building["rooms"]:
            for bed in room["beds"]:
                if not bed["occupied"]:
                    return bed
    raise AssertionError("لا يوجد سرير شاغر في البيانات الأولية")


# --------------------------------------------------------------------- العمر

def test_new_worker_age_max_60(client: TestClient, admin_headers: dict[str, str]):
    headers = _login(client, "ctr01")
    payload = {
        "requestType": "new_worker",
        "workerName": "عامل عجوز " + uuid_hex(),
        "workerCardNumber": "1" + uuid_digits(),
        "workerBirthDate": (today() - timedelta(days=63 * 365)).isoformat(),
        "workerBirthPlace": "صنعاء",
        "reason": "طلب إضافة",
    }
    res = client.post("/api/contractor-requests", json=payload, headers=headers)
    assert res.status_code == 409, res.text
    assert "أكبر من 60" in res.json()["detail"]


def test_new_worker_age_under_18(client: TestClient):
    headers = _login(client, "ctr01")
    payload = {
        "requestType": "new_worker",
        "workerName": "عامل صغير " + uuid_hex(),
        "workerCardNumber": "2" + uuid_digits(),
        "workerBirthDate": (today() - timedelta(days=17 * 365)).isoformat(),
        "workerBirthPlace": "عدن",
        "reason": "طلب إضافة",
    }
    res = client.post("/api/contractor-requests", json=payload, headers=headers)
    assert res.status_code == 409, res.text
    assert "أقل من 18" in res.json()["detail"]


# ------------------------------------------------------------ استبعاد سابق

def test_previous_exclusions_shown_to_approvers(client: TestClient):
    headers = _login(client, "ctr01")
    card = "9" + uuid_digits()
    # طلب استبعاد مكتمل لنفس البطاقة (مثل استبعاد قديم من متعهد آخر)
    done = {
        "id": "CR-old-done-" + uuid_digits(),
        "contractorName": "متعهد سابق",
        "contractorId": "old-contractor",
        "requestType": "remove_worker",
        "workerName": "عامل مستبعد سابقاً",
        "workerCardNumber": card,
        "stage": "done",
        "status": "done",
        "createdAt": "2025-01-15T08:00:00",
        "reviewedAt": "2025-01-20T08:00:00",
        "reviewNotes": "تكرار الغياب دون إذن",
        "history": [],
    }
    before = store.read()
    data = dict(before)
    data["contractorRequests"] = [done, *data.get("contractorRequests", [])]
    store.replace(data)
    try:
        payload = {
            "requestType": "new_worker",
            "workerName": "عامل مستبعد سابقاً",
            "workerCardNumber": card,
            "workerBirthDate": (today() - timedelta(days=9000)).isoformat(),
            "workerBirthPlace": "تعز",
            "reason": "طلب إضافة جديد",
        }
        res = client.post("/api/contractor-requests", json=payload, headers=headers)
        assert res.status_code == 201, res.text
        exclusions = res.json().get("previousExclusions")
        assert isinstance(exclusions, list) and len(exclusions) >= 1
        assert exclusions[0]["contractor"] == "متعهد سابق"
        assert "الغياب" in exclusions[0]["reason"]
    finally:
        store.replace(before)


# ---------------------------------------------------------------- الزوار

def test_guest_lifecycle_bed_conflict_and_permissions(client: TestClient, admin_headers: dict[str, str]):
    bed = _free_bed(client, admin_headers)
    guest_payload = {
        "name": "زائر تجريبي",
        "cardNumber": uuid_digits(),
        "birthDate": "1990-05-10",
        "birthPlace": "إب",
        "fromPlace": "حضرموت",
        "department": "الشؤون الإدارية",
        "approvalBy": "مدير الشؤون الإدارية",
        "visitPurpose": "زيارة عائلية",
        "startDate": today().isoformat(),
        "days": 3,
        "bedId": bed["id"],
    }
    created = client.post("/api/guests", json=guest_payload, headers=admin_headers)
    assert created.status_code == 200, created.text
    body = created.json()
    assert body["formNo"].startswith("GH-")
    assert body["housing"]["bedLabel"]

    # نفس السرير مشغول بزائر → 409
    conflict = client.post("/api/guests", json={**guest_payload, "cardNumber": "8" + uuid_digits()}, headers=admin_headers)
    assert conflict.status_code == 409, conflict.text

    # التمديد
    extended = client.post(
        f"/api/guests/{body['id']}/extend",
        json={"days": 2, "reason": "ظروف سفر", "approvalBy": "مشرف السكن"},
        headers=admin_headers,
    )
    assert extended.status_code == 200, extended.text
    assert extended.json()["statusLabel"] == "مُمدَّد"

    # القائمة للمدير فقط (زوار)
    listed = client.get("/api/guests", headers=admin_headers)
    assert listed.status_code == 200
    assert any(g["id"] == body["id"] for g in listed.json()["items"])

    # من دون صلاحية الزوار → 403
    ctr = _login(client, "ctr01")
    denied = client.get("/api/guests", headers=ctr)
    assert denied.status_code == 403

    # CSV الزوار
    csv_res = client.get("/api/reports/export/guests.csv", headers=admin_headers)
    assert csv_res.status_code == 200
    assert csv_res.content.startswith("\ufeff".encode())

    # الإنهاء يفرغ السرير
    ended = client.post(f"/api/guests/{body['id']}/end", json={"reason": "نهاية الزيارة"}, headers=admin_headers)
    assert ended.status_code == 200
    freed = client.post("/api/guests", json={**guest_payload, "name": "زائر ثانٍ"}, headers=admin_headers)
    assert freed.status_code == 200, freed.text
    client.post(f"/api/guests/{freed.json()['id']}/end", json={}, headers=admin_headers)


# ------------------------------------------------ فصل اعتماد السكن داخلي/خارجي

def _seed_housing_scope() -> tuple[dict, str]:
    """مراقبان مرتبطان بنوع السكن: داخلي/خارجي + طلب في مرحلة السكن بسرير متاح للمتعهد."""
    from app.services.housing import free_beds_for_contractor

    before = store.read()
    data = dict(before)
    roles = list(data.get("roles", []))
    roles.append({"id": "r_housing_int", "label": "مراقب سكن داخلي", "isSystem": False, "permissionIds": ["operations.view", "requests.housing_internal"]})
    roles.append({"id": "r_housing_ext", "label": "مراقب سكن خارجي", "isSystem": False, "permissionIds": ["operations.view", "requests.housing_external"]})
    data["roles"] = roles
    users = list(data.get("users", []))
    users.append({
        "id": "test-housing-int-officer",
        "name": "مراقب داخلي",
        "username": "int_officer",
        "passwordHash": hash_password("123456"),
        "roleId": "r_housing_int",
        "housingType": "internal",
        "isActive": True,
    })
    users.append({
        "id": "test-housing-ext-officer",
        "name": "مراقب خارجي",
        "username": "ext_officer",
        "passwordHash": hash_password("123456"),
        "roleId": "r_housing_ext",
        "housingType": "external",
        "isActive": True,
    })
    data["users"] = users

    contractor = next(c for c in data.get("contractors", []) if free_beds_for_contractor(data, c.get("id")))
    bed = free_beds_for_contractor(data, contractor.get("id"))[0]
    room = next(r for r in data.get("rooms", []) if str(r.get("id")) == str(bed.get("roomId")))
    building = next(b for b in data.get("buildings", []) if str(b.get("id")) == str(room.get("buildingId")))
    building["housingType"] = "internal"
    # كل مباني المتعهد داخلياً حتى ينطبق عليه مراقب السكن الداخلي.
    for other in data.get("buildings", []):
        if str(other.get("id")) in {str(v) for v in (contractor.get("buildingIds") or [])}:
            other["housingType"] = "internal"
    req_int = {
        "id": "CR-scope-internal",
        "contractorId": contractor.get("id"),
        "contractorName": clean_str(contractor.get("name")),
        "requestType": "new_worker",
        "stage": "housing",
        "workerName": "عامل داخلي",
        "workerCardNumber": "555000111",
        "workerBirthDate": "1990-01-01",
        "employeeCode": "E-5001",
        "status": "pending",
        "reviewedAt": None,
        "reviewNotes": "",
        "history": [],
    }
    req_int_reject = {
        "id": "CR-scope-internal-reject",
        "contractorId": contractor.get("id"),
        "contractorName": clean_str(contractor.get("name")),
        "requestType": "new_worker",
        "stage": "housing",
        "workerName": "عامل داخلي للرفض",
        "workerCardNumber": "555000112",
        "workerBirthDate": "1991-01-01",
        "employeeCode": "E-5002",
        "status": "pending",
        "reviewedAt": None,
        "reviewNotes": "",
        "history": [],
    }
    data["contractorRequests"] = [req_int, req_int_reject, *data.get("contractorRequests", [])]
    store.replace(data)
    return before, str(bed["id"])


def clean_str(value: object) -> str:
    return str(value or "").strip()


def test_housing_scope_split_internal_external(client: TestClient):
    before, internal_bed_id = _seed_housing_scope()
    try:
        int_headers = _login(client, "int_officer")
        ext_headers = _login(client, "ext_officer")

        req_int = "CR-scope-internal"
        # مراقب خارجي على طلب داخلي → 403 (محصور بنوعه)
        wrong = client.post(f"/api/contractor-requests/{req_int}/approve?stage=housing",
                            json={"bedId": internal_bed_id, "employeeCode": "E-1"}, headers=ext_headers)
        assert wrong.status_code == 403, wrong.text
        # مراقب داخلي على طلب داخلي → ينجح
        right = client.post(f"/api/contractor-requests/{req_int}/approve?stage=housing",
                            json={"bedId": internal_bed_id, "employeeCode": "E-1", "housingCode": "E-1"}, headers=int_headers)
        assert right.status_code == 200, right.text
        assert right.json().get("stage") == "done"

        # الإجراءات متاحة لمراقب السكن بصلاحية نوع سكنه دون صلاحية الإشراف العام.
        me = client.get("/api/auth/me", headers=int_headers).json().get("user") or {}
        assert "requests.supervise" not in (me.get("permissions") or [])
        wrong_reject = client.post("/api/contractor-requests/CR-scope-internal-reject/reject",
                                   json={"notes": "خارج النطاق"}, headers=ext_headers)
        assert wrong_reject.status_code == 403, wrong_reject.text
        rejected = client.post("/api/contractor-requests/CR-scope-internal-reject/reject",
                               json={"notes": "بيانات غير مكتملة"}, headers=int_headers)
        assert rejected.status_code == 200, rejected.text
        assert rejected.json().get("stage") == "rejected"
    finally:
        store.replace(before)


def clean(data: dict, key: str, index: int) -> str:
    rows = data.get(key, [])
    return str(rows[index].get("name")) if len(rows) > index else ""


def uuid_hex() -> str:
    import uuid
    return uuid.uuid4().hex[:6]


def uuid_digits() -> str:
    import uuid
    return uuid.uuid4().hex[:8]



# ------------------------------------------------------- عزل إدارة المتعدين

def test_dept_manager_contractors_view_scoped(client: TestClient):
    headers = _login(client, "dept_affairs")
    me = client.get("/api/auth/me", headers=headers).json()
    my_dept = (me.get("user") or {}).get("department")
    listing = client.get("/api/contractors", headers=headers)
    assert listing.status_code == 200, listing.text
    rows = listing.json()["items"]
    assert rows
    departments = {r.get("department") for r in rows}
    assert departments == {my_dept}

    # لا إضافة لصاحب الإدارة
    denied = client.post("/api/contractors", json={"name": "متعهد جديد"}, headers=headers)
    assert denied.status_code == 403

    other = client.get("/api/contractors", headers=_login(client, "admin"))
    other_rows = other.json()["items"]
    assert len(other_rows) > len(rows)


def test_dashboard_scoped_for_dept_manager(client: TestClient):
    headers = _login(client, "dept_affairs")
    dash = client.get("/api/reports/dashboard", headers=headers)
    assert dash.status_code == 200, dash.text
    body = dash.json()
    contractors = body.get("contractors") if isinstance(body.get("contractors"), list) else (body.get("rows") or [])
    if contractors:
        assert all(c.get("department") in (None, "", "الشؤون الإدارية") for c in contractors)


# ------------------------------------------- كود مراقب السكن ومطابقة الأكواد

def _drive_to_housing(client: TestClient, admin_headers: dict[str, str], employee_code: str) -> tuple[str, str]:
    """ينشئ طلب تسكين عامل جديد ويمرّه عبر المراحل حتى مرحلة مراقب السكن."""
    headers = _login(client, "ctr01")
    payload = {
        "requestType": "new_worker",
        "workerName": "عامل مطابقة الأكواد " + uuid_hex(),
        "workerCardNumber": uuid_digits(),
        "workerBirthDate": (today() - timedelta(days=30 * 365)).isoformat(),
        "workerBirthPlace": "تعز",
        "reason": "تسكين جديد — اختبار الأكواد",
    }
    created = client.post("/api/contractor-requests", json=payload, headers=headers)
    assert created.status_code == 201, created.text
    rid = created.json()["id"]
    empty: dict[str, str] = {}
    for stage in ("department", "security"):
        res = client.post(f"/api/contractor-requests/{rid}/approve-{stage}", json=empty, headers=admin_headers)
        assert res.status_code == 200, res.text
    visitor = client.post(
        f"/api/contractor-requests/{rid}/approve-visitor",
        json={"employeeCode": employee_code},
        headers=admin_headers,
    )
    assert visitor.status_code == 200, visitor.text
    return rid, str(created.json().get("contractorId") or "")


def _contractor_free_bed(client: TestClient, admin_headers: dict[str, str], contractor_id: str) -> dict:
    listing = client.get(f"/api/contractors/{contractor_id}/free-beds", headers=admin_headers)
    assert listing.status_code == 200, listing.text
    beds = listing.json().get("items") or []
    assert beds, "لا توجد أسرّة متاحة لدى المتعهد في البيانات الأولية"
    return beds[0]


def test_housing_monitor_code_match_note(client: TestClient, admin_headers: dict[str, str]):
    visitor_code = "EMP-" + uuid_digits()
    rid, cid = _drive_to_housing(client, admin_headers, visitor_code)
    bed = _contractor_free_bed(client, admin_headers, cid)
    res = client.post(
        f"/api/contractor-requests/{rid}/approve-housing",
        json={"bedId": bed["id"], "housingCode": visitor_code},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["stage"] == "done"
    assert body["housingCode"] == visitor_code
    assert "الأكواد مطابقة" in body["reviewNotes"]
    history = body["history"]
    assert "الأكواد مطابقة" in (history[-1]["notes"] or "")


def test_housing_monitor_code_mismatch_note(client: TestClient, admin_headers: dict[str, str]):
    visitor_code = "VZ-" + uuid_digits()
    rid, cid = _drive_to_housing(client, admin_headers, visitor_code)
    bed = _contractor_free_bed(client, admin_headers, cid)
    housing_code = "HS-" + uuid_digits()
    res = client.post(
        f"/api/contractor-requests/{rid}/approve-housing",
        json={"bedId": bed["id"], "housingCode": housing_code},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["stage"] == "done"
    assert body["housingCode"] == housing_code
    assert "الأكواد مختلفة" in body["reviewNotes"]
    assert "الأكواد مطابقة" not in body["reviewNotes"].replace("الأكواد مختلفة", "")
    history = body["history"]
    assert "الأكواد مختلفة" in (history[-1]["notes"] or "")


# ------------------------------------------- تقييد مدير الإدارة بطلبات قسمه فقط

def _dept_ids(client: TestClient, headers: dict[str, str]) -> tuple[str, set[str], set[str]]:
    listing = client.get("/api/contractors", headers=headers).json()
    rows = listing.get("items") or []
    me = client.get("/api/auth/me", headers=headers).json().get("user") or {}
    return (
        str(me.get("department") or ""),
        {str(r.get("id")) for r in rows},
        {str(r.get("department")) for r in rows},
    )


def test_dept_manager_counts_and_bootstrap_are_scoped(client: TestClient):
    headers = _login(client, "dept_affairs")
    department, contractor_ids, departments = _dept_ids(client, headers)
    assert department
    assert departments == {department}

    listing = client.get("/api/contractors?pageSize=500", headers=headers).json()
    requests = client.get("/api/contractor-requests?pageSize=500", headers=headers).json()
    version = client.get("/api/bootstrap/version", headers=headers).json()

    assert version["counts"]["contractors"] == listing["total"] == len(contractor_ids)
    assert version["counts"]["contractorRequests"] == requests["total"] <= 257
    assert version["counts"]["contractorWorkers"] <= 16

    boot = client.get("/api/bootstrap", headers=headers)
    assert boot.status_code == 200, boot.text
    body = boot.json()
    assert body["meta"]["counts"]["contractors"] == len(contractor_ids)
    assert body["meta"]["counts"]["contractorRequests"] == requests["total"]
    assert len(body.get("residents") or []) == body["meta"]["counts"]["residents"]
    assert "auditLog" not in body
    for user_row in body.get("users") or []:
        assert user_row.get("department") in ("", department) or user_row.get("id") == body["user"]["id"]


def test_dept_manager_dashboard_and_operations_scoped(client: TestClient):
    headers = _login(client, "dept_affairs")
    department, contractor_ids, _ = _dept_ids(client, headers)

    dashboard = client.get("/api/reports/dashboard", headers=headers)
    assert dashboard.status_code == 200, dashboard.text
    body = dashboard.json()
    assert body["totals"]["contractors"] == len(contractor_ids)
    for row in body.get("contractors") or []:
        assert str(row.get("id")) in contractor_ids

    board = client.get("/api/operations/board", headers=headers)
    assert board.status_code == 200, board.text
    board_body = board.json()
    for item in board_body.get("pendingContractorRequests") or []:
        assert str(item.get("contractorId")) in contractor_ids
    assert board_body.get("recentActivity") == []


def test_dept_manager_cannot_read_other_department_request(client: TestClient, admin_headers: dict[str, str]):
    mine = _login(client, "dept_affairs")
    department, contractor_ids, _ = _dept_ids(client, mine)
    all_requests = client.get("/api/contractor-requests?pageSize=500", headers=admin_headers).json()
    foreign = next(
        (
            item for item in all_requests.get("items") or []
            if str(item.get("contractorId")) not in contractor_ids
        ),
        None,
    )
    if foreign:
        denied = client.get(f"/api/contractor-requests/{foreign['id']}", headers=mine)
        assert denied.status_code in (403, 404), denied.text


def test_dept_manager_without_department_sees_nothing(client: TestClient):
    headers = _login(client, "dept_manager")
    version = client.get("/api/bootstrap/version", headers=headers).json()
    assert version["counts"]["contractors"] == 0
    assert version["counts"]["contractorRequests"] == 0
    assert version["counts"]["residents"] == 0
    requests = client.get("/api/contractor-requests?pageSize=500", headers=headers).json()
    assert requests["total"] == 0
    dashboard = client.get("/api/reports/dashboard", headers=headers).json()
    assert dashboard["totals"]["contractors"] == 0


def test_dept_manager_cannot_enter_other_modules(client: TestClient):
    """مدير الإدارة لا يدخل وحدات السكان/السكن/الزوار/الإدارة/تقارير المتعهدين."""
    headers = _login(client, "dept_affairs")
    for path in (
        "/api/residents",
        "/api/housing/tree",
        "/api/guests",
        "/api/admin/users",
        "/api/reports/contractors",
    ):
        res = client.get(path, headers=headers)
        assert res.status_code == 403, f"{path} -> {res.status_code} {res.text[:120]}"


def test_dept_manager_search_only_own_department(client: TestClient):
    headers = _login(client, "dept_affairs")
    _, contractor_ids, _ = _dept_ids(client, headers)
    listing = client.get("/api/contractors?pageSize=10", headers=headers).json()["items"]
    assert listing
    res = client.get("/api/search", params={"q": listing[0]["name"], "limit": 25}, headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    # لا مجموعات سكان/سكن/مستخدمين لمدير الإدارة.
    assert set(body["groups"].keys()) <= {"contractors", "requests"}
    for row in body["groups"].get("contractors") or []:
        assert str(row["id"]) in contractor_ids


def test_dept_manager_cannot_approve_foreign_or_empty_department(client: TestClient, admin_headers: dict[str, str]):
    mine = _login(client, "dept_affairs")
    other = _login(client, "dept_maintenance")
    empty = _login(client, "dept_manager")
    _, my_ids, _ = _dept_ids(client, mine)
    _, other_ids, _ = _dept_ids(client, other)
    assert my_ids and other_ids and not (my_ids & other_ids)

    listing = client.get("/api/contractors?pageSize=200", headers=mine).json()["items"]
    candidate = next(
        (
            row for row in listing
            if int((row.get("stats") or {}).get("freeQuota") or 0) > 0
        ),
        listing[0],
    )
    before = store.read()
    try:
        created = client.post(
            "/api/contractor-requests",
            json={
                "contractorId": candidate["id"],
                "requestType": "new_worker",
                "workerName": "عامل اختبار " + uuid_hex(),
                "workerCardNumber": "7" + uuid_digits(),
                "workerBirthDate": (today() - timedelta(days=30 * 365)).isoformat(),
                "workerBirthPlace": "صنعاء",
                "reason": "اختبار فصل الإدارات",
            },
            headers=admin_headers,
        )
        assert created.status_code == 201, created.text
        request_id = created.json()["id"]

        for blocked in (other, empty):
            denied = client.post(
                f"/api/contractor-requests/{request_id}/reject",
                json={"notes": "خارج النطاق"},
                headers=blocked,
            )
            assert denied.status_code == 403, denied.text

        allowed = client.post(
            f"/api/contractor-requests/{request_id}/reject",
            json={"notes": "داخل النطاق"},
            headers=mine,
        )
        assert allowed.status_code == 200, allowed.text
    finally:
        store.replace(before)


def test_dept_manager_cannot_edit_or_delete_contractors(client: TestClient):
    headers = _login(client, "dept_affairs")
    _, my_ids, _ = _dept_ids(client, headers)
    target = sorted(my_ids)[0]
    before = store.read()
    try:
        updated = client.put(f"/api/contractors/{target}", json={"name": "تعديل غير مسموح"}, headers=headers)
        assert updated.status_code == 403, updated.text
        deleted = client.delete(f"/api/contractors/{target}", headers=headers)
        assert deleted.status_code == 403, deleted.text
    finally:
        store.replace(before)


def test_dept_manager_cannot_create_contractor_request(client: TestClient):
    headers = _login(client, "dept_affairs")
    listing = client.get("/api/contractors?pageSize=50", headers=headers).json()["items"]
    res = client.post(
        "/api/contractor-requests",
        json={
            "contractorId": listing[0]["id"],
            "requestType": "new_worker",
            "workerName": "عامل إدارة " + uuid_hex(),
            "workerCardNumber": "6" + uuid_digits(),
            "workerBirthDate": (today() - timedelta(days=30 * 365)).isoformat(),
            "workerBirthPlace": "صنعاء",
            "reason": "اختبار منع الإنشاء",
        },
        headers=headers,
    )
    assert res.status_code == 403, res.text


def test_dept_manager_dashboard_and_operations_scoped(client: TestClient):
    headers = _login(client, "dept_affairs")
    _, my_ids, _ = _dept_ids(client, headers)

    dashboard = client.get("/api/reports/dashboard", headers=headers)
    assert dashboard.status_code == 200, dashboard.text
    body = dashboard.json()
    assert body["totals"]["contractors"] == len(my_ids)
    assert {str(row["id"]) for row in body["contractors"]} <= my_ids
    assert body["recentActivity"] == []

    board = client.get("/api/operations/board", headers=headers)
    assert board.status_code == 200, board.text
    board_body = board.json()
    for row in board_body["pendingContractorRequests"]:
        assert str(row["contractorId"]) in my_ids
    assert board_body["recentActivity"] == []


def test_dept_manager_cannot_open_other_reports(client: TestClient):
    headers = _login(client, "dept_affairs")
    for path in (
        "/api/reports/attendance",
        "/api/reports/occupancy",
        "/api/reports/requests",
        "/api/reports/duty",
    ):
        res = client.get(path, headers=headers)
        assert res.status_code == 403, f"{path} -> {res.status_code}"


def test_khalid_hazam_department_migration_is_one_time():
    """تصحيح إدارة متعهد خالد حزام يُطبَّق مرة واحدة ولا يعارض تعديلاً يدوياً لاحقاً."""
    import copy

    from app.core.state import normalize_state

    data = copy.deepcopy(store.read())
    data.pop("appliedMigrations", None)
    target = next(c for c in data["contractors"] if c.get("name") == "متعهد خالد حزام")
    target["department"] = "إدارة الصيانة"

    assert normalize_state(data) is True
    assert target["department"] == "إدارة الشؤون"
    assert "khalid_hazam_affairs_v1" in data["appliedMigrations"]

    # تعديل يدوي لاحق لا يُلغى عند إعادة التشغيل.
    target["department"] = "إدارة الصيانة"
    normalize_state(data)
    assert target["department"] == "إدارة الصيانة"


def test_dept_manager_notifications_only_own_department(client: TestClient, admin_headers: dict[str, str]):
    mine = _login(client, "dept_affairs")
    other = _login(client, "dept_maintenance")
    _, my_ids, _ = _dept_ids(client, mine)
    other_listing = client.get("/api/contractors?pageSize=500", headers=other).json()["items"]
    candidate = next(
        (row for row in other_listing if int((row.get("stats") or {}).get("freeQuota") or 0) > 0),
        other_listing[0],
    )
    token = "NOTIF-" + uuid_hex()
    before = store.read()
    try:
        created = client.post(
            "/api/contractor-requests",
            json={
                "contractorId": candidate["id"],
                "requestType": "new_worker",
                "workerName": "عامل إشعار " + token,
                "workerCardNumber": "5" + uuid_digits(),
                "workerBirthDate": (today() - timedelta(days=30 * 365)).isoformat(),
                "workerBirthPlace": "صنعاء",
                "reason": "اختبار عزل الإشعارات",
            },
            headers=admin_headers,
        )
        assert created.status_code == 201, created.text
        assert str(candidate["id"]) not in my_ids

        def bodies(notes: list[dict]) -> str:
            return " ".join(f"{note.get('title') or ''} {note.get('body') or ''}" for note in notes)

        mine_notes = client.get("/api/notifications", headers=mine).json()["items"]
        assert token not in bodies(mine_notes)
        mine_boot = client.get("/api/bootstrap", headers=mine).json()["notifications"]
        assert token not in bodies(mine_boot)

        other_notes = client.get("/api/notifications", headers=other).json()["items"]
        assert token in bodies(other_notes)

        empty = _login(client, "dept_manager")
        empty_notes = client.get("/api/notifications", headers=empty).json()["items"]
        assert token not in bodies(empty_notes)
    finally:
        store.replace(before)


def test_contractor_account_department_follows_contractor(client: TestClient, admin_headers: dict[str, str]):
    """إدارة حساب المتعهد مرتبطة بسجل المتعهد: لا تُقبل يدوياً وتُحدَّث تلقائياً."""
    from app.core.state import normalize_state

    before = store.read()
    mine = _login(client, "dept_affairs")
    _, affair_ids, _ = _dept_ids(client, mine)
    contractor_id = sorted(affair_ids)[0]
    contractor = next(
        c for c in before["contractors"] if str(c.get("id")) == contractor_id
    )
    linked_department = (contractor.get("department") or "").strip()
    conflicting = next(
        option
        for option in ("إدارة الصيانة", "إدارة التخطيط", "إدارة التعبئة", "إدارة الشؤون")
        if option != linked_department
    )
    try:
        username = "sync_" + uuid_hex()[:12]
        created = client.post(
            "/api/admin/users",
            json={
                "name": "حساب مزامنة",
                "username": username,
                "password": "Sync-Pass-2026!",
                "roleId": "r_contractor",
                "contractorId": contractor_id,
                "department": conflicting,
            },
            headers=admin_headers,
        )
        assert created.status_code == 201, created.text
        user_id = created.json()["id"]
        # الإدارة المرسلة يدوياً تُتجاهل وتُشتق من المتعهد.
        assert created.json()["department"] == linked_department

        edited = client.put(
            f"/api/admin/users/{user_id}",
            json={"department": conflicting},
            headers=admin_headers,
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["department"] == linked_department

        # تغيير إدارة المتعهد ينعكس فوراً على الحساب المرتبط.
        moved = client.put(
            f"/api/contractors/{contractor_id}",
            json={"department": conflicting},
            headers=admin_headers,
        )
        assert moved.status_code == 200, moved.text
        linked = next(u for u in store.read()["users"] if u.get("id") == user_id)
        assert linked["department"] == conflicting

        # أي تعارض يُصحَّح تلقائياً عند تطبيع الحالة.
        linked["department"] = linked_department
        normalize_state(store.read())
        assert linked["department"] == conflicting
    finally:
        store.replace(before)


# ------------------------------------------ تعديل طلب المتعهد قبل اعتماد الإدارة

def _create_pending_request(client: TestClient, headers: dict[str, str], *, name: str | None = None) -> dict:
    payload = {
        "requestType": "new_worker",
        "workerName": name or ("عامل تعديل " + uuid_hex()),
        "workerCardNumber": uuid_digits(),
        "workerBirthDate": (today() - timedelta(days=30 * 365)).isoformat(),
        "workerBirthPlace": "تعز",
        "reason": "طلب اختبار التعديل",
    }
    res = client.post("/api/contractor-requests", json=payload, headers=headers)
    assert res.status_code == 201, res.text
    return res.json()


def test_contractor_can_edit_request_before_department_approval(client: TestClient):
    headers = _login(client, "ctr01")
    created = _create_pending_request(client, headers)
    new_card = uuid_digits()
    res = client.put(
        f"/api/contractor-requests/{created['id']}",
        json={
            "requestType": "new_worker",
            "workerName": "عامل معدّل " + uuid_hex(),
            "jobTitle": "نجار",
            "workerCardNumber": new_card,
            "workerBirthDate": (today() - timedelta(days=25 * 365)).isoformat(),
            "workerBirthPlace": "إب",
            "reason": "تصحيح بيانات الطلب",
        },
        headers=headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["stage"] == "department"
    assert body["workerCardNumber"] == new_card
    assert body["workerBirthPlace"] == "إب"
    assert body["jobTitle"] == "نجار"
    assert any(entry.get("action") == "updated" for entry in body.get("history", []))


def test_contractor_cannot_edit_after_department_approval(client: TestClient, admin_headers: dict[str, str]):
    headers = _login(client, "ctr01")
    created = _create_pending_request(client, headers)
    approved = client.post(
        f"/api/contractor-requests/{created['id']}/approve-department",
        json={},
        headers=admin_headers,
    )
    assert approved.status_code == 200, approved.text
    res = client.put(
        f"/api/contractor-requests/{created['id']}",
        json={
            "workerName": "محاولة تعديل بعد الاعتماد",
            "workerCardNumber": created["workerCardNumber"],
            "workerBirthDate": created.get("workerBirthDate"),
            "workerBirthPlace": created.get("workerBirthPlace"),
        },
        headers=headers,
    )
    assert res.status_code == 409, res.text


def test_contractor_cannot_edit_other_contractor_request(client: TestClient):
    owner = _login(client, "ctr01")
    other = _login(client, "ctr02")
    created = _create_pending_request(client, owner)
    res = client.put(
        f"/api/contractor-requests/{created['id']}",
        json={
            "workerName": "تعديل غير مصرح",
            "workerCardNumber": created["workerCardNumber"],
            "workerBirthDate": created.get("workerBirthDate"),
            "workerBirthPlace": created.get("workerBirthPlace"),
        },
        headers=other,
    )
    assert res.status_code in (403, 404), res.text


def test_contractor_edit_revalidates_age_and_duplicate_card(client: TestClient):
    headers = _login(client, "ctr01")
    created = _create_pending_request(client, headers)
    too_old = client.put(
        f"/api/contractor-requests/{created['id']}",
        json={
            "workerName": created["workerName"],
            "workerCardNumber": created["workerCardNumber"],
            "workerBirthDate": (today() - timedelta(days=70 * 365)).isoformat(),
            "workerBirthPlace": created.get("workerBirthPlace") or "تعز",
        },
        headers=headers,
    )
    assert too_old.status_code == 409, too_old.text

    other_request = _create_pending_request(client, headers)
    duplicate = client.put(
        f"/api/contractor-requests/{created['id']}",
        json={
            "workerName": created["workerName"],
            "workerCardNumber": other_request["workerCardNumber"],
            "workerBirthDate": created.get("workerBirthDate"),
            "workerBirthPlace": created.get("workerBirthPlace") or "تعز",
        },
        headers=headers,
    )
    assert duplicate.status_code == 409, duplicate.text
