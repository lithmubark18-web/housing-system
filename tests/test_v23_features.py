"""اختبارات دفعة v2.3: العامل غير المسكن، تحضير المتواجدين، مسؤول تحضير الإدارة، وضع الطوارئ."""
from __future__ import annotations

import uuid
from datetime import timedelta

from fastapi.testclient import TestClient

from app.core.housing_scope import monitor_request_visible
from app.core.state import normalize_state, store
from app.services.common import clean_str, today
from app.services.housing import residents_for_contractor


# --------------------------------------------------------------------- أدوات

def _login(client: TestClient, username: str, password: str = "123456") -> dict[str, str]:
    res = client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    body = res.json()
    token = body.get("token") or body.get("access_token")
    assert token, body
    return {"Authorization": f"Bearer {token}"}


def _me(client: TestClient, headers: dict[str, str]) -> dict:
    res = client.get("/api/auth/me", headers=headers)
    assert res.status_code == 200, res.text
    return res.json()["user"]


def _uuid_hex() -> str:
    return uuid.uuid4().hex[:10]


def _contractor_id_for(username: str) -> str:
    user = next(u for u in store.read().get("users", []) if u.get("username") == username)
    cid = clean_str(user.get("contractorId"))
    assert cid, f"لا يوجد متعهد مرتبط بالحساب {username}"
    return cid


def _norm(value) -> str:
    return " ".join(str(value or "").strip().casefold().split())


def _dept_key(value) -> str:
    """مفتاح مطابقة الإدارة كما في الخادم (يتجاهل الهمزات والتاء المربوطة وبادئة «إدارة»)."""
    text = (
        _norm(value)
        .replace("أ", "ا").replace("إ", "ا").replace("آ", "ا")
        .replace("ى", "ي").replace("ة", "ه").replace("ـ", "")
    )
    text = " ".join(text.split())
    for prefix in ("اداره ", "الاداره ", "الادارة "):
        if text.startswith(prefix):
            text = text[len(prefix):].strip()
            break
    return text


def _free_beds(client: TestClient, admin_headers: dict[str, str], count: int = 1) -> list[dict]:
    # الأسرّة المشغولة بزوار قائمين (من اختبارات سابقة) لا تظهر مشغولة في الشجرة
    # لكن خدمة الزوار ترفضها، لذا نستبعدها أيضاً.
    guest_busy = {
        str(g.get("bedId"))
        for g in store.read().get("guests", [])
        if str(g.get("status") or "staying") != "ended"
    }
    tree = client.get("/api/housing/tree", headers=admin_headers).json()["buildings"]
    beds: list[dict] = []
    for building in tree:
        for room in building.get("rooms", []):
            for bed in room.get("beds", []):
                if not bed.get("occupied") and str(bed.get("id")) not in guest_busy:
                    beds.append({**bed, "buildingId": building.get("id"), "roomId": room.get("id")})
                    if len(beds) >= count:
                        return beds
    raise AssertionError("لا توجد أسرّة شاغرة كافية في البيانات الأولية")


def _new_worker_payload(
    *,
    name: str | None = None,
    card: str | None = None,
    housing: str | None = None,
    **extra,
) -> dict:
    payload = {
        "requestType": "new_worker",
        "workerName": name or ("عامل اختبار " + _uuid_hex()),
        "workerCardNumber": card or ("N" + _uuid_hex()),
        "workerBirthDate": "1990-05-10",
        "workerBirthPlace": "صنعاء",
        "jobTitle": "عامل",
        "reason": "طلب إضافة",
    }
    if housing is not None:
        payload["workerHousing"] = housing
    payload.update(extra)
    return payload


def _approve_all(client: TestClient, admin_headers: dict[str, str], req_id: str, employee_code: str = "") -> dict:
    for stage in ("department", "security"):
        res = client.post(f"/api/contractor-requests/{req_id}/approve-{stage}", json={}, headers=admin_headers)
        assert res.status_code == 200, res.text
    res = client.post(
        f"/api/contractor-requests/{req_id}/approve-visitor",
        json={"employeeCode": employee_code or ("EMP-" + _uuid_hex())},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    return res.json()


# ------------------------------------------------- الأدوار والمخطط والإصدار

def test_roles_schema_version_and_helpers(client: TestClient, admin_headers: dict[str, str]):
    from app.core.permissions import (
        PERMISSIONS,
        PERMISSION_IDS,
        ROLE_DEFAULT_BY_ROLE,
        ROLE_LABELS,
        SYSTEM_ROLES,
        default_role_id,
    )
    from app.services.common import ServiceError
    from app.services.contractor_requests import (
        DEFAULT_WORKER_HOUSING,
        is_non_housed_request,
        normalize_worker_housing,
        worker_housing,
    )

    # كتالوج الصلاحيات والدور النظامي لمسؤول تحضير الإدارة
    ids = [p["id"] for p in PERMISSIONS]
    assert ids[-2:] == ["attendance.view", "attendance.manage"]
    assert PERMISSION_IDS[-2:] == ("attendance.view", "attendance.manage")
    sys_role = next(r for r in SYSTEM_ROLES if r["id"] == "r_dept_attendance")
    assert sys_role["permissionIds"] == ["attendance.view", "attendance.manage"]
    assert sys_role["isSystem"] is True
    assert ROLE_DEFAULT_BY_ROLE["deptAttendance"] == "r_dept_attendance"
    assert ROLE_LABELS["deptAttendance"] == "مسؤول تحضير الإدارة"
    assert default_role_id({"role": "deptAttendance"}) == "r_dept_attendance"

    data = store.read()
    role = next((r for r in data["roles"] if r["id"] == "r_dept_attendance"), None)
    assert role is not None, "دور مسؤول تحضير الإدارة يجب أن يُضاف تلقائياً"
    assert role["permissionIds"] == ["attendance.view", "attendance.manage"]
    assert role.get("isSystem") is True

    # normalize_state يضيف الدور والجداول الجديدة ويرفع إصدار المخطط
    fresh: dict = {}
    normalize_state(fresh)
    assert fresh["schemaVersion"] == 4
    assert isinstance(fresh.get("attendanceRecords"), list)
    assert isinstance(fresh.get("emergencyStages"), list)
    fresh_role = next(r for r in fresh["roles"] if r["id"] == "r_dept_attendance")
    assert fresh_role["permissionIds"] == ["attendance.view", "attendance.manage"]

    version = client.get("/api/bootstrap/version", headers=admin_headers)
    assert version.status_code == 200, version.text
    vbody = version.json()
    assert vbody["version"] == "2.4.0"
    assert vbody["schemaVersion"] == 4

    # توحيد خيار السكن
    assert DEFAULT_WORKER_HOUSING == "مسكن"
    assert normalize_worker_housing(None) == "مسكن"
    assert normalize_worker_housing("") == "مسكن"
    assert normalize_worker_housing("مسكن") == "مسكن"
    assert normalize_worker_housing("غير مسكن") == "غير مسكن"
    assert normalize_worker_housing("بدون سكن") == "غير مسكن"
    assert normalize_worker_housing("non-housed") == "غير مسكن"
    try:
        normalize_worker_housing("غير صالح")
        raise AssertionError("كان يجب رفض قيمة السكن غير الصالحة")
    except ServiceError as exc:
        assert exc.status_code == 400
    assert worker_housing({}) == "مسكن"
    assert worker_housing({"workerHousing": "bad"}) == "مسكن"
    assert worker_housing({"workerHousing": "غير مسكن"}) == "غير مسكن"
    assert is_non_housed_request({"workerHousing": "غير مسكن"}) is True
    assert is_non_housed_request({"workerHousing": "مسكن"}) is False
    assert is_non_housed_request({}) is False


# ------------------------------------------------ العامل غير المسكن (المسار)

def test_non_housed_request_skips_housing(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        headers = _login(client, "ctr01")
        ctr01 = _contractor_id_for("ctr01")
        name = "عامل غير مسكن " + _uuid_hex()
        created = client.post(
            "/api/contractor-requests",
            json=_new_worker_payload(name=name, housing="غير مسكن"),
            headers=headers,
        )
        assert created.status_code == 201, created.text
        body = created.json()
        rid = body["id"]
        assert body["stage"] == "department"
        assert body["workerHousing"] == "غير مسكن"
        assert body["housingLabel"] == "غير مسكن"
        assert body["isNonHoused"] is True
        assert body["isHoused"] is False
        assert body["contractorId"] == ctr01

        # لا يظهر لمراقب السكن ولا في قائمة مرحلة السكن
        himo = _login(client, "himo")
        req = next(r for r in store.read()["contractorRequests"] if r["id"] == rid)
        monitor = {"roleId": "r_housing", "housingType": "internal"}
        assert monitor_request_visible(store.read(), monitor, req) is False
        assert client.get(f"/api/contractor-requests/{rid}", headers=himo).status_code == 404
        housing_list = client.get(
            "/api/contractor-requests",
            params={"stage": "housing", "pageSize": 500},
            headers=admin_headers,
        ).json()
        assert rid not in {item["id"] for item in housing_list["items"]}

        # الاعتماد: إدارة ثم أمن ثم زوار — وينتهي عند الزوار دون مرحلة السكن
        for stage, next_stage in (("department", "security"), ("security", "visitor")):
            res = client.post(
                f"/api/contractor-requests/{rid}/approve-{stage}", json={}, headers=admin_headers
            )
            assert res.status_code == 200, res.text
            assert res.json()["stage"] == next_stage
            assert client.get(f"/api/contractor-requests/{rid}", headers=himo).status_code == 404

        visitor_code = "EMP-" + _uuid_hex()
        visitor = client.post(
            f"/api/contractor-requests/{rid}/approve-visitor",
            json={"employeeCode": visitor_code},
            headers=admin_headers,
        )
        assert visitor.status_code == 200, visitor.text
        done = visitor.json()
        assert done["stage"] == "done"
        assert done["housingApprover"] == ""
        assert done["isNonHoused"] is True
        approved_stages = [h.get("stage") for h in done["history"] if h.get("action") == "approved"]
        assert approved_stages == ["department", "security", "visitor"]
        assert "housing" not in approved_stages
        resident_id = done["targetResidentId"]
        assert resident_id

        data = store.read()
        req_after = next(r for r in data["contractorRequests"] if r["id"] == rid)
        assert monitor_request_visible(data, monitor, req_after) is False
        assert client.get(f"/api/contractor-requests/{rid}", headers=himo).status_code == 404
        housing_list2 = client.get(
            "/api/contractor-requests",
            params={"stage": "housing", "pageSize": 500},
            headers=admin_headers,
        ).json()
        assert rid not in {item["id"] for item in housing_list2["items"]}

        resident = next(r for r in data["residents"] if r["id"] == resident_id)
        assert resident["buildingId"] is None
        assert resident["roomId"] is None
        assert resident["bedId"] is None
        assert resident["baseStatus"] == "غير مسكن"
        assert resident["serviceType"] == "بدون إسكان"
        assert resident["contractorId"] == ctr01
        assert resident["name"] == name
        assert resident["employeeCode"] == visitor_code

        worker = next(
            (
                w for w in data["contractorWorkers"]
                if str(w.get("contractorId")) == ctr01 and clean_str(w.get("fullName")) == name
            ),
            None,
        )
        assert worker is not None, "يجب تسجيل العامل غير المسكن في سجل عمال المتعهد"
        assert worker["status"] == "registered"
        assert not worker.get("bedId")
        assert not worker.get("buildingId")

        audits = client.get(
            "/api/admin/audit",
            params={"action": "contractor_worker_registered", "pageSize": 100},
            headers=admin_headers,
        ).json()["items"]
        assert any(a.get("entityId") == resident_id for a in audits)

        notes = [
            n for n in data["notifications"]
            if n.get("permission") in {"requests.housing_internal", "requests.housing_external"}
            and name in clean_str(n.get("body"))
        ]
        assert not notes, "العامل غير المسكن يجب ألا يولّد إشعاراً لمراقب السكن"

        # يظهر في التحضير اليومي بموقع «غير مسكن» وحالة افتراضية «متواجد»
        att = client.get("/api/attendance", params={"q": name}, headers=admin_headers)
        assert att.status_code == 200, att.text
        att_body = att.json()
        assert att_body["total"] == 1
        row = att_body["rows"][0]
        assert row["residentId"] == resident_id
        assert row["isHoused"] is False
        assert row["isNonHoused"] is True
        assert row["location"] == "غير مسكن"
        assert row["status"] == "متواجد"
        assert row["marked"] is False
    finally:
        store.replace(before)


def test_housed_request_routes_to_housing(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        headers = _login(client, "ctr01")
        ctr01 = _contractor_id_for("ctr01")
        name = "عامل مسكن " + _uuid_hex()
        created = client.post(
            "/api/contractor-requests",
            json=_new_worker_payload(name=name),
            headers=headers,
        )
        assert created.status_code == 201, created.text
        body = created.json()
        rid = body["id"]
        assert body["stage"] == "department"
        assert body["workerHousing"] == "مسكن"
        assert body["housingLabel"] == "مسكن"
        assert body["isHoused"] is True
        assert body["isNonHoused"] is False

        for stage, next_stage in (("department", "security"), ("security", "visitor")):
            res = client.post(
                f"/api/contractor-requests/{rid}/approve-{stage}", json={}, headers=admin_headers
            )
            assert res.status_code == 200, res.text
            assert res.json()["stage"] == next_stage

        visitor = client.post(
            f"/api/contractor-requests/{rid}/approve-visitor",
            json={"employeeCode": "EMP-" + _uuid_hex()},
            headers=admin_headers,
        )
        assert visitor.status_code == 200, visitor.text
        housed = visitor.json()
        assert housed["stage"] == "housing"
        assert housed["isHoused"] is True
        assert housed["isNonHoused"] is False
        assert housed.get("targetResidentId") in (None, "")

        data = store.read()
        req = next(r for r in data["contractorRequests"] if r["id"] == rid)
        assert monitor_request_visible(
            data, {"roleId": "r_housing", "housingType": "internal"}, req
        ) is True
        assert not any(clean_str(r.get("name")) == name for r in data["residents"])

        notes = [
            n for n in data["notifications"]
            if n.get("permission") in {"requests.housing_internal", "requests.housing_external"}
            and name in clean_str(n.get("body"))
        ]
        assert notes, "يجب إنشاء إشعار لمراقب السكن عند وصول الطلب لمرحلة السكن"

        listing = client.get(
            "/api/contractor-requests",
            params={"stage": "housing", "pageSize": 500},
            headers=admin_headers,
        ).json()
        assert rid in {item["id"] for item in listing["items"]}
        assert ctr01
    finally:
        store.replace(before)


def test_worker_housing_quota_and_edit_rules(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        headers = _login(client, "ctr01")
        ctr01 = _contractor_id_for("ctr01")
        with store.atomic() as data:
            contractor = next(c for c in data["contractors"] if c["id"] == ctr01)
            original_quota = contractor.get("bedQuota")
            contractor["bedQuota"] = 0

        try:
            # قيمة سكن غير صالحة
            bad = client.post(
                "/api/contractor-requests",
                json=_new_worker_payload(housing="غير صالح"),
                headers=headers,
            )
            assert bad.status_code == 400, bad.text

            # طلب مسكن بلا حصة متاحة ← 409
            housed = client.post(
                "/api/contractor-requests",
                json=_new_worker_payload(),
                headers=headers,
            )
            assert housed.status_code == 409, housed.text
            assert "سرير" in housed.json()["detail"]

            # طلب غير مسكن بلا حصة متاحة ← يُقبل
            name = "عامل بلا حصة " + _uuid_hex()
            created = client.post(
                "/api/contractor-requests",
                json=_new_worker_payload(name=name, housing="غير مسكن"),
                headers=headers,
            )
            assert created.status_code == 201, created.text
            rid = created.json()["id"]

            edit_payload = {
                "workerName": name,
                "workerCardNumber": created.json()["workerCardNumber"],
                "workerBirthDate": created.json()["workerBirthDate"],
                "workerBirthPlace": created.json()["workerBirthPlace"],
                "reason": "تعديل",
                "workerHousing": "مسكن",
            }
            # تحويل غير مسكن → مسكن بلا حصة ← 409 ويبقى غير مسكن
            switched = client.put(f"/api/contractor-requests/{rid}", json=edit_payload, headers=headers)
            assert switched.status_code == 409, switched.text
            assert "سرير" in switched.json()["detail"]
            stored = next(r for r in store.read()["contractorRequests"] if r["id"] == rid)
            assert stored["workerHousing"] == "غير مسكن"

            # البقاء على غير مسكن ← يُقبل
            edit_payload["workerHousing"] = "غير مسكن"
            kept = client.put(f"/api/contractor-requests/{rid}", json=edit_payload, headers=headers)
            assert kept.status_code == 200, kept.text
            assert kept.json()["workerHousing"] == "غير مسكن"

            # قيمة غير صالحة في التعديل ← 400 دون تغيير
            edit_payload["workerHousing"] = "غير صالح"
            bad_edit = client.put(f"/api/contractor-requests/{rid}", json=edit_payload, headers=headers)
            assert bad_edit.status_code == 400, bad_edit.text
            stored = next(r for r in store.read()["contractorRequests"] if r["id"] == rid)
            assert stored["workerHousing"] == "غير مسكن"

            # استعادة الحصة ← التحويل إلى مسكن يُقبل
            with store.atomic() as data:
                contractor = next(c for c in data["contractors"] if c["id"] == ctr01)
                contractor["bedQuota"] = original_quota
            edit_payload["workerHousing"] = "مسكن"
            to_housed = client.put(f"/api/contractor-requests/{rid}", json=edit_payload, headers=headers)
            assert to_housed.status_code == 200, to_housed.text
            assert to_housed.json()["workerHousing"] == "مسكن"
            assert to_housed.json()["isHoused"] is True
            assert to_housed.json()["isNonHoused"] is False

            # إعادة الحصة إلى صفر: تعديل طلب مسكن دون تغيير خيار السكن مسموح
            with store.atomic() as data:
                contractor = next(c for c in data["contractors"] if c["id"] == ctr01)
                contractor["bedQuota"] = 0
            edit_payload["reason"] = "تعديل ثانٍ"
            still_housed = client.put(f"/api/contractor-requests/{rid}", json=edit_payload, headers=headers)
            assert still_housed.status_code == 200, still_housed.text
            assert still_housed.json()["workerHousing"] == "مسكن"
        finally:
            with store.atomic() as data:
                contractor = next(c for c in data["contractors"] if c["id"] == ctr01)
                contractor["bedQuota"] = original_quota
    finally:
        store.replace(before)


def test_sync_direct_assignment_ignores_non_housed():
    from app.services.contractor_requests import sync_direct_assignment

    card = "SYNC" + _uuid_hex()
    name = "عامل مزامنة " + _uuid_hex()
    actor = {"id": "u-test", "name": "مدير الاختبار"}
    data = {
        "contractors": [{"id": "c1", "name": "متعهد اختبار"}],
        "users": [],
        "notifications": [],
        "auditLog": [],
        "contractorWorkers": [],
        "contractorRequests": [
            {
                "id": "CR-nonhoused",
                "contractorId": "c1",
                "contractorName": "متعهد اختبار",
                "requestType": "new_worker",
                "workerName": name,
                "workerCardNumber": card,
                "workerHousing": "غير مسكن",
                "stage": "housing",
                "history": [],
            },
            {
                "id": "CR-housed",
                "contractorId": "c1",
                "contractorName": "متعهد اختبار",
                "requestType": "new_worker",
                "workerName": "عامل مسكن " + name,
                "workerCardNumber": "H" + card,
                "workerHousing": "مسكن",
                "stage": "housing",
                "history": [],
            },
        ],
    }

    non_housed_resident = {
        "id": "res-nh",
        "name": name,
        "cardNumber": card,
        "contractorId": "c1",
        "buildingId": "b-nh",
        "roomId": "r-nh",
        "bedId": "bed-nh",
    }
    assert sync_direct_assignment(data, non_housed_resident, actor) == 0
    req = data["contractorRequests"][0]
    assert req["stage"] == "housing"
    assert req["history"] == []
    assert data["contractorWorkers"] == []
    assert data["auditLog"] == []

    housed_resident = {
        "id": "res-h",
        "name": "اسم مختلف",
        "cardNumber": "H" + card,
        "contractorId": "c1",
        "buildingId": "b-1",
        "roomId": "room-1",
        "bedId": "bed-1",
        "company": "",
    }
    assert sync_direct_assignment(data, housed_resident, actor) == 1
    req = data["contractorRequests"][1]
    assert req["stage"] == "done"
    assert req["housingApprover"] == "مدير الاختبار"
    assert req["bedId"] == "bed-1"
    assert req["buildingId"] == "b-1"
    assert any(h.get("action") == "completed_directly" for h in req["history"])
    assert any(
        a.get("action") == "contractor_request_completed_directly" for a in data["auditLog"]
    )
    worker = data["contractorWorkers"][0]
    assert worker["status"] == "assigned"
    assert worker["bedId"] == "bed-1"
    assert worker["buildingId"] == "b-1"
    # الطلب غير المسكن بقي كما هو
    assert data["contractorRequests"][0]["stage"] == "housing"


# ------------------------------------------------------- التحضير اليومي (إدارة)

def test_attendance_admin_daily_flow(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        day = today().isoformat()
        yesterday = (today() - timedelta(days=1)).isoformat()
        admin = _me(client, admin_headers)

        res = client.get("/api/attendance", headers=admin_headers)
        assert res.status_code == 200, res.text
        page = res.json()
        assert page["date"] == day
        assert page["defaultStatus"] == "متواجد"
        assert page["statuses"] == ["متواجد", "إجازة", "غائب", "غير متواجد"]
        assert page["scope"] == "all"
        assert page["canManage"] is True
        total = page["total"]
        assert total == len(page["rows"]) == len(page["items"]) > 100
        assert all(r["status"] in {"متواجد", "غير متواجد"} for r in page["rows"])
        assert all(
            r["suggestedStatus"] == ("غير متواجد" if r["dutyStatus"] == "إجازة" else "متواجد")
            for r in page["rows"]
        )
        assert all(
            r["marked"] is False and r["markedBy"] == "" and r["note"] == ""
            for r in page["rows"]
        )
        assert page["summary"]["marked"] == 0
        assert page["summary"]["present"] == sum(1 for r in page["rows"] if r["status"] == "متواجد")
        assert page["summary"]["unmarked"] == total
        assert page["byStatus"] == {
            "متواجد": page["summary"]["present"],
            "إجازة": 0,
            "غائب": 0,
            "غير متواجد": sum(1 for r in page["rows"] if r["status"] == "غير متواجد"),
        }

        non_housed = [r for r in page["rows"] if not r.get("isHoused")]
        housed = [r for r in page["rows"] if r.get("isHoused")]
        assert non_housed and housed, "البيانات الأولية تحوي عمالاً مسكّنين وغير مسكّنين"
        assert all(r["location"] == "غير مسكن" and r["isNonHoused"] is True for r in non_housed)
        assert all(r["location"] != "غير مسكن" for r in housed)

        report = page["report"]
        assert report["totals"]["total"] == total
        assert report["totals"]["byStatus"] == page["byStatus"]
        assert sum(c["total"] for c in report["companies"]) == total
        assert sum(sum(l["total"] for l in c["locations"]) for c in report["companies"]) == total
        assert (
            sum(
                sum(l["byStatus"].values())
                for c in report["companies"]
                for l in c["locations"]
            )
            == total
        )
        for company in report["companies"]:
            assert company["total"] == sum(l["total"] for l in company["locations"])
            assert sum(company["byStatus"].values()) == company["total"]
        flat_locations = [l for c in report["companies"] for l in c["locations"]]
        nh_locations = [l for l in flat_locations if l["location"] == "غير مسكن"]
        assert nh_locations and all(l["isHoused"] is False for l in nh_locations)
        housed_locations = [l for l in flat_locations if l["location"] != "غير مسكن"]
        assert housed_locations and all(l["isHoused"] is True for l in housed_locations)

        leave_row = next(r for r in housed if r["name"] and r["residentId"])
        missing_row = next(r for r in non_housed if r["name"])
        batch = {
            "date": day,
            "records": [
                {"residentId": leave_row["residentId"], "status": "إجازة", "note": "إجازة سنوية"},
                {"residentId": missing_row["residentId"], "status": "غير موجود", "note": "لم يحضر"},
            ],
        }
        saved = client.post("/api/attendance", json=batch, headers=admin_headers)
        assert saved.status_code == 200, saved.text
        sb = saved.json()
        assert sb["summary"]["marked"] == 2
        assert sb["summary"]["onLeave"] == 1
        assert sb["summary"]["missing"] == sum(1 for r in sb["rows"] if r["status"] == "غير متواجد")
        assert sb["summary"]["absent"] == 0
        assert sb["summary"]["present"] == sum(1 for r in sb["rows"] if r["status"] == "متواجد")
        assert sb["summary"]["unmarked"] == total - 2
        assert sb["updatedAt"]

        rows_by_id = {r["residentId"]: r for r in sb["rows"]}
        lr = rows_by_id[leave_row["residentId"]]
        assert lr["status"] == "إجازة"
        assert lr["note"] == "إجازة سنوية"
        assert lr["marked"] is True
        assert lr["markedBy"] == admin["name"]
        assert lr["markedByUsername"] == "admin"
        assert lr["markedAt"]
        mr = rows_by_id[missing_row["residentId"]]
        assert mr["status"] == "غير متواجد"
        assert mr["note"] == "لم يحضر"
        assert mr["markedByUsername"] == "admin"
        assert mr["markedBy"] == admin["name"]

        # الحفظ مستمر لنفس التاريخ
        again = client.get("/api/attendance", params={"date": day}, headers=admin_headers).json()
        assert again["summary"]["marked"] == 2
        r_again = {r["residentId"]: r for r in again["rows"]}
        assert r_again[leave_row["residentId"]]["status"] == "إجازة"
        assert r_again[missing_row["residentId"]]["status"] == "غير متواجد"

        # يوم أمس بلا سجلات محفوظة
        y = client.get("/api/attendance", params={"date": yesterday}, headers=admin_headers).json()
        assert y["date"] == yesterday
        assert y["summary"]["marked"] == 0
        assert all(r["status"] == r["suggestedStatus"] and r["marked"] is False for r in y["rows"])

        # البحث
        needle = leave_row["cardNumber"] or leave_row["employeeCode"] or leave_row["name"]
        filtered = client.get(
            "/api/attendance", params={"date": day, "q": needle}, headers=admin_headers
        ).json()
        assert filtered["rows"], "البحث يجب أن يعيد نتائج"
        assert leave_row["residentId"] in {r["residentId"] for r in filtered["rows"]}
        lower = clean_str(needle).casefold()
        for r in filtered["rows"]:
            hay = " ".join(
                str(r.get(k) or "")
                for k in ("name", "employeeCode", "cardNumber", "company", "department", "location", "jobTitle")
            ).casefold()
            assert lower in hay

        # حالات حفظ غير صالحة
        bad = client.post(
            "/api/attendance",
            json={"date": day, "records": [{"residentId": leave_row["residentId"], "status": "حالة خاطئة"}]},
            headers=admin_headers,
        )
        assert bad.status_code == 400, bad.text
        empty = client.post("/api/attendance", json={"date": day, "records": []}, headers=admin_headers)
        assert empty.status_code == 400, empty.text
        unknown = client.post(
            "/api/attendance",
            json={"date": day, "records": [{"residentId": "no-such-resident", "status": "إجازة"}]},
            headers=admin_headers,
        )
        assert unknown.status_code == 403, unknown.text
        assert "خارج نطاقك" in unknown.json()["detail"]

        # سجل التدقيق
        audit = client.get(
            "/api/admin/audit", params={"action": "attendance_saved"}, headers=admin_headers
        ).json()
        top = audit["items"][0]
        assert top["action"] == "attendance_saved"
        assert top["entity"] == "attendance"
        assert top["entityId"] == day
        assert top["details"]["count"] == 2
        assert top["details"]["date"] == day

        # تصدير CSV
        csv_res = client.get("/api/attendance/export.csv", params={"date": day}, headers=admin_headers)
        assert csv_res.status_code == 200, csv_res.text
        assert "text/csv" in csv_res.headers.get("content-type", "")
        raw = csv_res.content
        assert raw.startswith(b"\xef\xbb\xbf")
        text = raw.decode("utf-8-sig")
        assert day in text
        assert "إجازة" in text and "غير متواجد" in text
        assert leave_row["name"] in text
    finally:
        store.replace(before)


# ------------------------------------------------------- التحضير اليومي (المتعهد)

def test_attendance_contractor_scope(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        day = today().isoformat()
        h02 = _login(client, "ctr02")
        h99 = _login(client, "ctr99")
        me02 = _me(client, h02)
        me99 = _me(client, h99)
        cid02 = clean_str(me02.get("contractorId"))
        cid99 = clean_str(me99.get("contractorId"))
        assert cid02 and cid99 and cid02 != cid99

        p02 = client.get("/api/attendance", headers=h02)
        assert p02.status_code == 200, p02.text
        b02 = p02.json()
        assert b02["scope"] == "contractor"
        assert b02["canManage"] is True
        assert b02["rows"]
        assert all(clean_str(r.get("contractorId")) == cid02 for r in b02["rows"])
        ids02 = {r["residentId"] for r in b02["rows"]}
        assert ids02

        p99 = client.get("/api/attendance", headers=h99)
        assert p99.status_code == 200, p99.text
        b99 = p99.json()
        assert b99["scope"] == "contractor"
        assert b99["rows"]
        assert all(clean_str(r.get("contractorId")) == cid99 for r in b99["rows"])
        ids99 = {r["residentId"] for r in b99["rows"]}
        assert ids02.isdisjoint(ids99)

        owner_id = next(r["residentId"] for r in b02["rows"] if r["name"])
        other_id = b99["rows"][0]["residentId"]

        # المتعهد لا يستطيع تحضير عمال متعهد آخر
        denied = client.post(
            "/api/attendance",
            json={"date": day, "records": [{"residentId": other_id, "status": "غائب"}]},
            headers=h02,
        )
        assert denied.status_code == 403, denied.text
        assert "خارج نطاقك" in denied.json()["detail"]

        # المتعهد يحضر عاملَه
        saved = client.post(
            "/api/attendance",
            json={
                "date": day,
                "records": [{"residentId": owner_id, "status": "غائب", "note": "بدون عذر"}],
            },
            headers=h02,
        )
        assert saved.status_code == 200, saved.text
        sb = saved.json()
        assert sb["scope"] == "contractor"
        assert sb["summary"]["marked"] == 1
        row = next(r for r in sb["rows"] if r["residentId"] == owner_id)
        assert row["status"] == "غائب"
        assert row["note"] == "بدون عذر"
        assert row["markedByUsername"] == "ctr02"
        assert row["markedBy"] == me02["name"]

        # متعهد آخر غير متأثر
        after99 = client.get("/api/attendance", headers=h99).json()
        a99_ids = {r["residentId"] for r in after99["rows"]}
        assert owner_id not in a99_ids
        assert after99["summary"]["marked"] == 0
        assert all(r["marked"] is False for r in after99["rows"])

        records = [
            r for r in store.read().get("attendanceRecords", []) if r.get("residentId") in ids02
        ]
        assert any(r["residentId"] == owner_id and r["status"] == "غائب" for r in records)

        # مدير الإدارة ومراقب السكن بلا صلاحية تحضير
        for username in ("dept_affairs", "himo"):
            headers = _login(client, username)
            assert client.get("/api/attendance", headers=headers).status_code == 403
            res = client.post(
                "/api/attendance",
                json={"date": day, "records": [{"residentId": owner_id, "status": "غائب"}]},
                headers=headers,
            )
            assert res.status_code == 403, f"{username}: {res.text}"

        # المسار القديم أُزيل
        legacy = client.post(
            f"/api/residents/{owner_id}/attendance",
            json={"status": "إجازة"},
            headers=admin_headers,
        )
        assert legacy.status_code in (404, 405), legacy.text
    finally:
        store.replace(before)


# ----------------------------------------- مسؤول تحضير الإدارة (نطاق الإدارة)

def test_department_attendance_user_scope(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        day = today().isoformat()
        department = "إدارة التخطيط"

        admin_page = client.get("/api/attendance", headers=admin_headers).json()
        admin_total = admin_page["total"]
        contractors_res = client.get(
            "/api/contractors", params={"pageSize": 500}, headers=admin_headers
        )
        assert contractors_res.status_code == 200, contractors_res.text
        dept_contractor_ids = {
            str(c.get("id"))
            for c in contractors_res.json()["items"]
            if _dept_key(c.get("department")) == _dept_key(department)
        }
        assert dept_contractor_ids, "يجب أن يوجد متعهد واحد على الأقل في إدارة التخطيط"
        expected_ids = {
            r["residentId"]
            for r in admin_page["rows"]
            if clean_str(r.get("contractorId")) in dept_contractor_ids
            or _dept_key(r.get("department")) == _dept_key(department)
        }
        assert expected_ids
        assert len(expected_ids) < admin_total
        outsiders = [r for r in admin_page["rows"] if r["residentId"] not in expected_ids]
        assert outsiders
        outsider_id = outsiders[0]["residentId"]

        # مدير النظام يسجل سجلاً لعامل خارج الإدارة أولاً
        seed = client.post(
            "/api/attendance",
            json={
                "date": day,
                "records": [{"residentId": outsider_id, "status": "إجازة", "note": "خارج الإدارة"}],
            },
            headers=admin_headers,
        )
        assert seed.status_code == 200, seed.text

        username = "att_" + _uuid_hex()
        password = "Test#Pass2026"

        # إنشاء مسؤول تحضير الإدارة بدون إدارة ← 400
        bad = client.post(
            "/api/admin/users",
            json={
                "name": "مسؤول تحضير",
                "username": username,
                "password": password,
                "roleId": "r_dept_attendance",
            },
            headers=admin_headers,
        )
        assert bad.status_code == 400, bad.text
        assert "يرجى تحديد الإدارة" in bad.json()["detail"]

        created = client.post(
            "/api/admin/users",
            json={
                "name": "مسؤول تحضير التخطيط",
                "username": username,
                "password": password,
                "roleId": "r_dept_attendance",
                "department": department,
            },
            headers=admin_headers,
        )
        assert created.status_code == 201, created.text
        new_user = created.json()
        assert new_user["role"] == "deptAttendance"
        assert new_user["roleId"] == "r_dept_attendance"
        assert new_user["department"] == department
        assert new_user["permissions"] == ["attendance.view", "attendance.manage"]
        user_id = new_user["id"]

        nh = _login(client, username, password)
        me = _me(client, nh)
        assert me["role"] == "deptAttendance"
        assert me["department"] == department

        boot_res = client.get("/api/bootstrap", headers=nh)
        assert boot_res.status_code == 200, boot_res.text
        boot = boot_res.json()
        assert boot["meta"]["role"] == "staff"
        assert "auditLog" not in boot
        assert boot["attendanceStatuses"] == ["متواجد", "إجازة", "غائب", "غير متواجد"]
        assert "emergencyStages" in boot and isinstance(boot["emergencyStages"], list)
        assert boot["emergency"]["mode"] == "normal"
        boot_resident_ids = {r["id"] for r in boot["residents"]}
        assert boot_resident_ids == expected_ids
        boot_record_ids = {r["residentId"] for r in boot["attendanceRecords"]}
        assert outsider_id not in boot_record_ids

        page_res = client.get("/api/attendance", headers=nh)
        assert page_res.status_code == 200, page_res.text
        page = page_res.json()
        assert page["scope"] == "department"
        assert page["canManage"] is True
        page_ids = {r["residentId"] for r in page["rows"]}
        assert page_ids == expected_ids
        assert all(r["marked"] is False for r in page["rows"])

        own_row = next(r for r in page["rows"] if r["name"])
        own_id = own_row["residentId"]

        # لا يستطيع تعديل عامل خارج إدارته
        denied = client.post(
            "/api/attendance",
            json={"date": day, "records": [{"residentId": outsider_id, "status": "غائب"}]},
            headers=nh,
        )
        assert denied.status_code == 403, denied.text
        assert "خارج نطاقك" in denied.json()["detail"]

        # يحضر عامل إدارته
        saved = client.post(
            "/api/attendance",
            json={
                "date": day,
                "records": [{"residentId": own_id, "status": "إجازة", "note": "إجازة"}],
            },
            headers=nh,
        )
        assert saved.status_code == 200, saved.text
        save_body = saved.json()
        assert save_body["scope"] == "department"
        saved_row = next(r for r in save_body["rows"] if r["residentId"] == own_id)
        assert saved_row["status"] == "إجازة"
        assert saved_row["markedByUsername"] == username

        # bootstrap لا يحمل إلا سجلات إدارة المستخدم؛ المخزن يحتفظ بسجل مدير النظام
        boot2 = client.get("/api/bootstrap", headers=nh).json()
        assert {r["residentId"] for r in boot2["attendanceRecords"]} == {own_id}
        all_records = store.read()["attendanceRecords"]
        assert any(
            r.get("residentId") == outsider_id and r.get("markedByUsername") == "admin"
            for r in all_records
        )

        # تعديل المستخدم: إدارة فارغة مرفوضة ولا تغيّر القيمة
        upd_bad = client.put(
            f"/api/admin/users/{user_id}", json={"department": ""}, headers=admin_headers
        )
        assert upd_bad.status_code == 400, upd_bad.text
        assert "يرجى تحديد الإدارة" in upd_bad.json()["detail"]
        stored = next(u for u in store.read()["users"] if u["id"] == user_id)
        assert stored["department"] == department

        upd_ok = client.put(
            f"/api/admin/users/{user_id}", json={"department": "إدارة أخرى"}, headers=admin_headers
        )
        assert upd_ok.status_code == 200, upd_ok.text
        assert upd_ok.json()["department"] == "إدارة أخرى"

        # تحويل مدير إدارة بلا قسم إلى مسؤول تحضير مرفوض دون تغيير الدور
        dm = next(u for u in store.read()["users"] if u.get("username") == "dept_manager")
        dm_bad = client.put(
            f"/api/admin/users/{dm['id']}", json={"roleId": "r_dept_attendance"}, headers=admin_headers
        )
        assert dm_bad.status_code == 400, dm_bad.text
        assert "يرجى تحديد الإدارة" in dm_bad.json()["detail"]
        dm_stored = next(u for u in store.read()["users"] if u["id"] == dm["id"])
        assert dm_stored["roleId"] == "r_dept_manager"
    finally:
        store.replace(before)


def test_department_attendance_user_scoped_to_company(client: TestClient, admin_headers: dict[str, str]):
    """مستخدم المحضر يُربط بشركة وإدارة: يرى عمال إدارته في تلك الشركة فقط."""
    before = store.read()
    try:
        day = today().isoformat()
        company = "الشركة اليمنية لتكرير السكر"
        department = "إدارة التعبئة"

        admin_page = client.get("/api/attendance", headers=admin_headers).json()
        expected_ids = {
            r["residentId"]
            for r in admin_page["rows"]
            if clean_str(r.get("company")) == company
            and _dept_key(r.get("department")) == _dept_key(department)
        }
        assert expected_ids
        assert len(expected_ids) < admin_page["total"]
        outsider = next(r for r in admin_page["rows"] if r["residentId"] not in expected_ids)

        username = "att_co_" + _uuid_hex()
        password = "Test#Pass2026"
        created = client.post(
            "/api/admin/users",
            json={
                "name": "مسؤول تحضير تعبئة السكر",
                "username": username,
                "password": password,
                "roleId": "r_dept_attendance",
                "companyName": company,
                "department": department,
            },
            headers=admin_headers,
        )
        assert created.status_code == 201, created.text
        assert created.json()["companyName"] == company

        nh = _login(client, username, password)
        page_res = client.get("/api/attendance", headers=nh)
        assert page_res.status_code == 200, page_res.text
        page = page_res.json()
        assert page["scope"] == "department"
        assert page["scopeCompany"] == company
        assert page["scopeDepartment"] == department
        page_ids = {r["residentId"] for r in page["rows"]}
        assert page_ids == expected_ids
        assert all(r.get("company") == company for r in page["rows"])

        # عمال المتعهدين والمقاولين لهم حساباتهم المرتبطة بهم ولا يظهرون هنا
        boot = client.get("/api/bootstrap", headers=nh).json()
        assert {r["id"] for r in boot["residents"]} == expected_ids

        own_id = next(iter(expected_ids))
        saved = client.post(
            "/api/attendance",
            json={"date": day, "records": [{"residentId": own_id, "status": "إجازة"}]},
            headers=nh,
        )
        assert saved.status_code == 200, saved.text

        denied = client.post(
            "/api/attendance",
            json={"date": day, "records": [{"residentId": outsider["residentId"], "status": "غائب"}]},
            headers=nh,
        )
        assert denied.status_code == 403, denied.text

        # إدارة أخرى في نفس الشركة لا تظهر
        other = client.post(
            "/api/admin/users",
            json={
                "name": "مسؤول تحضير التكرير",
                "username": "att_co_" + _uuid_hex(),
                "password": password,
                "roleId": "r_dept_attendance",
                "companyName": company,
                "department": "إدارة التكرير",
            },
            headers=admin_headers,
        )
        assert other.status_code == 201, other.text
        other_username = other.json()["username"]
        oh = _login(client, other_username, password)
        other_page = client.get("/api/attendance", headers=oh).json()
        other_ids = {r["residentId"] for r in other_page["rows"]}
        assert other_ids
        assert other_ids.isdisjoint(expected_ids)
        assert all(r.get("company") == company for r in other_page["rows"])
    finally:
        store.replace(before)


# ------------------------------------------------------- وضع الطوارئ (الإدارة)

def test_emergency_admin_crud_and_dating(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        day = today()
        today_s = day.isoformat()
        yesterday_s = (day - timedelta(days=1)).isoformat()
        tomorrow_s = (day + timedelta(days=1)).isoformat()
        admin = _me(client, admin_headers)

        ctr01_h = _login(client, "ctr01")
        get0 = client.get("/api/emergency", headers=ctr01_h)
        assert get0.status_code == 200, get0.text
        st0 = get0.json()
        assert st0["mode"] == "normal"
        assert st0["label"] == "الوضع الطبيعي"
        assert st0["modes"] == ["normal", "yellow", "orange", "red"]
        assert set(st0["labels"]) == {"normal", "yellow", "orange", "red"}
        assert set(st0["descriptions"]) == {"normal", "yellow", "orange", "red"}
        assert st0["labels"]["yellow"] == "المرحلة الصفراء"
        assert st0["labels"]["orange"] == "المرحلة البرتقالية"
        assert st0["labels"]["red"] == "المرحلة الحمراء"
        assert st0["date"] == today_s
        assert st0["history"] == []

        # الصلاحيات: القراءة لأي مستخدم، والكتابة والحذف لمدير النظام فقط
        assert (
            client.post(
                "/api/emergency",
                json={"mode": "yellow", "effectiveFrom": today_s},
                headers=ctr01_h,
            ).status_code
            == 403
        )
        dept_h = _login(client, "dept_affairs")
        himo_h = _login(client, "himo")
        assert (
            client.post(
                "/api/emergency",
                json={"mode": "yellow", "effectiveFrom": today_s},
                headers=dept_h,
            ).status_code
            == 403
        )
        assert client.delete(f"/api/emergency/{today_s}", headers=dept_h).status_code == 403
        assert client.delete(f"/api/emergency/{today_s}", headers=himo_h).status_code == 403

        # التحقق من المدخلات
        assert (
            client.post(
                "/api/emergency",
                json={"mode": "purple", "effectiveFrom": today_s},
                headers=admin_headers,
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/emergency",
                json={"mode": "yellow", "effectiveFrom": "not-a-date"},
                headers=admin_headers,
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/emergency", json={"mode": "yellow"}, headers=admin_headers
            ).status_code
            == 400
        )

        # ضبط مرحلة صفراء اليوم
        set_y = client.post(
            "/api/emergency",
            json={"mode": "yellow", "effectiveFrom": today_s, "notes": "استعداد"},
            headers=admin_headers,
        )
        assert set_y.status_code == 200, set_y.text
        b = set_y.json()
        assert b["mode"] == "yellow"
        assert b["label"] == "المرحلة الصفراء"
        assert len(b["history"]) == 1
        h0 = b["history"][0]
        assert h0["mode"] == "yellow" and h0["modeLabel"] == "المرحلة الصفراء"
        assert h0["effectiveFrom"] == today_s
        assert h0["isCurrent"] is True and h0["isFuture"] is False
        assert h0["notes"] == "استعداد"
        assert h0["createdByName"] == admin["name"]
        assert b["updated_at"]
        audit1 = client.get(
            "/api/admin/audit",
            params={"action": "emergency_stage_set", "entity": "emergency_stage"},
            headers=admin_headers,
        ).json()
        assert audit1["items"][0]["action"] == "emergency_stage_set"
        assert audit1["items"][0]["entity"] == "emergency_stage"
        assert audit1["items"][0]["entityId"] == today_s

        # استبدال نفس اليوم إلى حمراء ← تحديث لا إضافة
        set_r = client.post(
            "/api/emergency",
            json={"mode": "red", "effectiveFrom": today_s, "notes": "طارئ"},
            headers=admin_headers,
        )
        assert set_r.status_code == 200, set_r.text
        br = set_r.json()
        assert br["mode"] == "red" and br["label"] == "المرحلة الحمراء"
        assert len(br["history"]) == 1
        hr = br["history"][0]
        assert hr["mode"] == "red"
        assert hr["notes"] == "طارئ"
        assert hr["updatedByName"] == admin["name"]
        assert hr["updatedAt"]
        assert hr["isCurrent"] is True
        audit2 = client.get(
            "/api/admin/audit",
            params={"action": "emergency_stage_updated", "entity": "emergency_stage"},
            headers=admin_headers,
        ).json()
        assert audit2["items"][0]["action"] == "emergency_stage_updated"
        assert audit2["items"][0]["entityId"] == today_s

        # مرحلة مستقبلية (غداً برتقالية): اليوم يبقى أحمر
        set_o = client.post(
            "/api/emergency",
            json={"mode": "orange", "effectiveFrom": tomorrow_s},
            headers=admin_headers,
        )
        assert set_o.status_code == 200, set_o.text
        bo = set_o.json()
        assert bo["mode"] == "red", "المرحلة المستقبلية لا تُطبَّق اليوم"
        assert [h["mode"] for h in bo["history"]] == ["red", "orange"]
        assert [h["effectiveFrom"] for h in bo["history"]] == [today_s, tomorrow_s]
        assert bo["history"][0]["isCurrent"] is True and bo["history"][0]["isFuture"] is False
        assert bo["history"][1]["isFuture"] is True and bo["history"][1]["isCurrent"] is False

        # مرحلة سابقة (أمس صفراء): الترتيب تصاعدي واليوم يبقى أحمر
        set_y2 = client.post(
            "/api/emergency",
            json={"mode": "yellow", "effectiveFrom": yesterday_s},
            headers=admin_headers,
        )
        assert set_y2.status_code == 200, set_y2.text
        by = set_y2.json()
        assert by["mode"] == "red"
        assert [h["effectiveFrom"] for h in by["history"]] == [yesterday_s, today_s, tomorrow_s]
        assert [h["mode"] for h in by["history"]] == ["yellow", "red", "orange"]
        assert [h["isCurrent"] for h in by["history"]] == [False, True, False]
        assert [h["isFuture"] for h in by["history"]] == [False, False, True]
        assert by["effectiveFrom"] == today_s

        # حذف مرحلة اليوم ← الرجوع إلى مرحلة أمس الصفراء
        del_today = client.delete(f"/api/emergency/{today_s}", headers=admin_headers)
        assert del_today.status_code == 200, del_today.text
        bd = del_today.json()
        assert bd["mode"] == "yellow"
        assert [h["effectiveFrom"] for h in bd["history"]] == [yesterday_s, tomorrow_s]
        assert bd["history"][0]["isCurrent"] is True
        assert bd["history"][1]["isFuture"] is True and bd["history"][1]["isCurrent"] is False
        audit3 = client.get(
            "/api/admin/audit",
            params={"action": "emergency_stage_deleted", "entity": "emergency_stage"},
            headers=admin_headers,
        ).json()
        assert audit3["items"][0]["action"] == "emergency_stage_deleted"
        assert audit3["items"][0]["entityId"] == today_s

        # حذف تاريخ غير موجود ← 404
        assert client.delete("/api/emergency/2099-01-01", headers=admin_headers).status_code == 404

        # حذف بالمعرّف لمرحلة مستقبلية
        future_id = bd["history"][1]["id"]
        assert future_id
        del_future = client.delete(f"/api/emergency/{future_id}", headers=admin_headers)
        assert del_future.status_code == 200, del_future.text
        bf = del_future.json()
        assert len(bf["history"]) == 1
        assert [h["effectiveFrom"] for h in bf["history"]] == [yesterday_s]
        assert bf["mode"] == "yellow"

        # المستخدم العادي يقرأ الحالة المحدّثة
        get1 = client.get("/api/emergency", headers=ctr01_h).json()
        assert get1["mode"] == "yellow" and get1["label"] == "المرحلة الصفراء"
    finally:
        store.replace(before)


def test_emergency_guard_matrix():
    from app.services.common import ServiceError
    from app.services.emergency import emergency_mode, emergency_mode_at, ensure_emergency_allows

    all_actions = [
        ("guest_create", {}),
        ("guest_extend", {}),
        ("contractor_new_worker", {}),
        ("contractor_new_worker", {"worker_housing": "مسكن"}),
        ("contractor_new_worker", {"worker_housing": "غير مسكن"}),
        ("contractor_remove_worker", {}),
        ("housing_request", {}),
        ("bed_assign", {}),
    ]

    def blocked(data, action, kwargs):
        try:
            ensure_emergency_allows(data, action, **kwargs)
        except ServiceError as exc:
            return exc.status_code
        return None

    day = today()
    today_s = day.isoformat()
    yesterday_s = (day - timedelta(days=1)).isoformat()
    tomorrow_s = (day + timedelta(days=1)).isoformat()

    normal = {"emergencyStages": []}
    assert emergency_mode(normal) == "normal"
    for action, kwargs in all_actions:
        assert blocked(normal, action, kwargs) is None, action

    yellow = {"emergencyStages": [{"mode": "yellow", "effectiveFrom": today_s}]}
    assert emergency_mode(yellow) == "yellow"
    assert blocked(yellow, "guest_create", {}) == 403
    assert blocked(yellow, "guest_extend", {}) == 403
    for action, kwargs in all_actions:
        if action in {"guest_create", "guest_extend"}:
            continue
        assert blocked(yellow, action, kwargs) is None, action

    orange = {"emergencyStages": [{"mode": "orange", "effectiveFrom": today_s}]}
    assert emergency_mode(orange) == "orange"
    assert blocked(orange, "guest_create", {}) == 403
    assert blocked(orange, "guest_extend", {}) == 403
    assert blocked(orange, "contractor_new_worker", {}) == 403
    assert blocked(orange, "contractor_new_worker", {"worker_housing": "مسكن"}) == 403
    assert blocked(orange, "contractor_new_worker", {"worker_housing": ""}) == 403
    assert blocked(orange, "contractor_new_worker", {"worker_housing": "غير مسكن"}) is None
    assert blocked(orange, "contractor_remove_worker", {}) is None
    assert blocked(orange, "housing_request", {}) is None
    assert blocked(orange, "bed_assign", {}) is None

    red = {"emergencyStages": [{"mode": "red", "effectiveFrom": today_s}]}
    assert emergency_mode(red) == "red"
    for action, kwargs in all_actions:
        assert blocked(red, action, kwargs) == 403, (action, kwargs)

    # سريان التواريخ: مرحلة لاحقة تلغي السابقة، والمستقبلية لا تُطبَّق اليوم
    cleared = {
        "emergencyStages": [
            {"mode": "yellow", "effectiveFrom": yesterday_s},
            {"mode": "normal", "effectiveFrom": today_s},
        ]
    }
    assert emergency_mode(cleared) == "normal"
    assert blocked(cleared, "guest_create", {}) is None
    assert emergency_mode_at(cleared, yesterday_s) == "yellow"

    future = {"emergencyStages": [{"mode": "orange", "effectiveFrom": tomorrow_s}]}
    assert emergency_mode(future) == "normal"
    assert blocked(future, "guest_create", {}) is None
    assert blocked(future, "contractor_new_worker", {"worker_housing": "مسكن"}) is None


# ------------------------------------------------------- وضع الطوارئ (تكامل HTTP)

def test_emergency_http_integration(client: TestClient, admin_headers: dict[str, str]):
    before = store.read()
    try:
        day = today()
        day_s = day.isoformat()
        free_beds = _free_beds(client, admin_headers, 3)

        guest_payload = {
            "name": "زائر اختبار " + _uuid_hex(),
            "cardNumber": "G" + _uuid_hex(),
            "birthDate": "1992-03-04",
            "birthPlace": "صنعاء",
            "fromPlace": "شركة",
            "department": "إدارة الشؤون",
            "approvalBy": "مدير الشؤون الإدارية",
            "visitPurpose": "زيارة عمل",
            "startDate": day_s,
            "days": 2,
        }
        g1 = client.post(
            "/api/guests", json={**guest_payload, "bedId": free_beds[0]["id"]}, headers=admin_headers
        )
        assert g1.status_code == 200, g1.text
        g1_id = g1.json()["id"]
        g2 = client.post(
            "/api/guests",
            json={
                **guest_payload,
                "name": "زائر اختبار 2 " + _uuid_hex(),
                "cardNumber": "G" + _uuid_hex(),
                "bedId": free_beds[1]["id"],
            },
            headers=admin_headers,
        )
        assert g2.status_code == 200, g2.text
        g2_id = g2.json()["id"]

        ctr01 = _contractor_id_for("ctr01")
        ctr02 = _contractor_id_for("ctr02")
        ctr01_h = _login(client, "ctr01")

        pending_remove_names = {
            clean_str(r.get("workerName"))
            for r in store.read().get("contractorRequests", [])
            if r.get("requestType") == "remove_worker" and r.get("stage") not in {"done", "rejected"}
        }
        worker = next(
            w for w in residents_for_contractor(store.read(), ctr02)
            if clean_str(w.get("name")) not in pending_remove_names
        )
        remove_payload = {
            "contractorId": ctr02,
            "requestType": "remove_worker",
            "workerName": worker["name"],
            "workerCardNumber": clean_str(worker.get("cardNumber")) or ("RM-" + _uuid_hex()),
            "employeeCode": clean_str(worker.get("employeeCode")),
            "reason": "استبعاد اختبار",
        }

        # ------------------------------------------------ المرحلة الصفراء
        y = client.post(
            "/api/emergency",
            json={"mode": "yellow", "effectiveFrom": day_s},
            headers=admin_headers,
        )
        assert y.status_code == 200, y.text
        assert y.json()["mode"] == "yellow"

        blocked_guest = client.post(
            "/api/guests",
            json={
                **guest_payload,
                "name": "زائر مرفوض " + _uuid_hex(),
                "cardNumber": "G" + _uuid_hex(),
                "bedId": free_beds[2]["id"],
            },
            headers=admin_headers,
        )
        assert blocked_guest.status_code == 403, blocked_guest.text
        assert "الزوار" in blocked_guest.json()["detail"]

        blocked_extend = client.post(
            f"/api/guests/{g2_id}/extend",
            json={"days": 2, "reason": "تمديد", "approvalBy": "مدير الشؤون الإدارية"},
            headers=admin_headers,
        )
        assert blocked_extend.status_code == 403, blocked_extend.text
        assert "الزوار" in blocked_extend.json()["detail"]

        ended = client.post(
            f"/api/guests/{g1_id}/end", json={"reason": "انتهاء"}, headers=admin_headers
        )
        assert ended.status_code == 200, ended.text

        yellow_nh_name = "عامل أصفر غير مسكن " + _uuid_hex()
        assert (
            client.post(
                "/api/contractor-requests",
                json=_new_worker_payload(name=yellow_nh_name, housing="غير مسكن"),
                headers=ctr01_h,
            ).status_code
            == 201
        )
        yellow_h_name = "عامل أصفر مسكن " + _uuid_hex()
        assert (
            client.post(
                "/api/contractor-requests",
                json=_new_worker_payload(name=yellow_h_name),
                headers=ctr01_h,
            ).status_code
            == 201
        )

        # ------------------------------------------------ المرحلة البرتقالية
        o = client.post(
            "/api/emergency",
            json={"mode": "orange", "effectiveFrom": day_s},
            headers=admin_headers,
        )
        assert o.status_code == 200, o.text
        assert o.json()["mode"] == "orange"

        blocked_housed = client.post(
            "/api/contractor-requests", json=_new_worker_payload(), headers=ctr01_h
        )
        assert blocked_housed.status_code == 403, blocked_housed.text
        assert "المرحلة البرتقالية" in blocked_housed.json()["detail"]

        orange_nh_name = "عامل برتقالي غير مسكن " + _uuid_hex()
        nh = client.post(
            "/api/contractor-requests",
            json=_new_worker_payload(name=orange_nh_name, housing="غير مسكن"),
            headers=ctr01_h,
        )
        assert nh.status_code == 201, nh.text
        nh_id = nh.json()["id"]
        done = _approve_all(client, admin_headers, nh_id, employee_code="EMP-" + _uuid_hex())
        assert done["stage"] == "done"
        orange_resident_id = done["targetResidentId"]
        assert orange_resident_id

        removed = client.post(
            "/api/contractor-requests", json=remove_payload, headers=admin_headers
        )
        assert removed.status_code == 201, removed.text
        assert removed.json()["requestType"] == "remove_worker"

        blocked_guest2 = client.post(
            "/api/guests",
            json={
                **guest_payload,
                "name": "زائر مرفوض 2 " + _uuid_hex(),
                "cardNumber": "G" + _uuid_hex(),
                "bedId": free_beds[2]["id"],
            },
            headers=admin_headers,
        )
        assert blocked_guest2.status_code == 403, blocked_guest2.text
        blocked_extend2 = client.post(
            f"/api/guests/{g2_id}/extend",
            json={"days": 2, "reason": "تمديد", "approvalBy": "مدير الشؤون الإدارية"},
            headers=admin_headers,
        )
        assert blocked_extend2.status_code == 403, blocked_extend2.text

        req_res = client.post(
            "/api/requests",
            json={
                "residentId": orange_resident_id,
                "requestType": "أخرى",
                "details": "طلب تحت البرتقالي",
            },
            headers=admin_headers,
        )
        assert req_res.status_code == 201, req_res.text

        # ------------------------------------------------ المرحلة الحمراء
        r = client.post(
            "/api/emergency",
            json={"mode": "red", "effectiveFrom": day_s},
            headers=admin_headers,
        )
        assert r.status_code == 200, r.text
        assert r.json()["mode"] == "red"

        assert (
            client.post(
                "/api/contractor-requests",
                json=_new_worker_payload(housing="غير مسكن"),
                headers=ctr01_h,
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/contractor-requests", json=_new_worker_payload(), headers=ctr01_h
            ).status_code
            == 403
        )
        red_remove = client.post(
            "/api/contractor-requests", json=remove_payload, headers=admin_headers
        )
        assert red_remove.status_code == 403, red_remove.text
        red_guest = client.post(
            "/api/guests",
            json={
                **guest_payload,
                "name": "زائر أحمر " + _uuid_hex(),
                "cardNumber": "G" + _uuid_hex(),
                "bedId": free_beds[2]["id"],
            },
            headers=admin_headers,
        )
        assert red_guest.status_code == 403, red_guest.text
        red_extend = client.post(
            f"/api/guests/{g2_id}/extend",
            json={"days": 2, "reason": "تمديد", "approvalBy": "مدير الشؤون الإدارية"},
            headers=admin_headers,
        )
        assert red_extend.status_code == 403, red_extend.text
        red_request = client.post(
            "/api/requests",
            json={
                "residentId": orange_resident_id,
                "requestType": "أخرى",
                "details": "طلب تحت الأحمر",
            },
            headers=admin_headers,
        )
        assert red_request.status_code == 403, red_request.text

        assign = client.post(
            f"/api/residents/{orange_resident_id}/assign-bed",
            json={"bedId": free_beds[2]["id"]},
            headers=admin_headers,
        )
        assert assign.status_code == 403, assign.text
        assert "موقوف" in assign.json()["detail"]

        # التحضير اليومي يبقى متاحاً في المرحلة الحمراء
        att = client.get("/api/attendance", headers=admin_headers)
        assert att.status_code == 200, att.text
        saved = client.post(
            "/api/attendance",
            json={
                "date": day_s,
                "records": [{"residentId": orange_resident_id, "status": "إجازة"}],
            },
            headers=admin_headers,
        )
        assert saved.status_code == 200, saved.text
        row = next(r for r in saved.json()["rows"] if r["residentId"] == orange_resident_id)
        assert row["status"] == "إجازة" and row["marked"] is True
    finally:
        store.replace(before)
