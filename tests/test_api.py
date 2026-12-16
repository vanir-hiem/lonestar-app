"""End-to-end tests through the HTTP API, against real Postgres with row-level security.
Test names follow the UAT script (T1..T13) in the requirements doc."""
import datetime as dt
import io

from conftest import ALEX, JORDAN, OFFICE, OWNER

TODAY = dt.date.today().isoformat()


def book(client, event_id, tech_email, location, subject="Hydraulic leak"):
    return client.post("/api/outlook/demo-event", headers=OFFICE, json={
        "id": event_id, "subject": subject, "location": {"displayName": location},
        "attendees": [{"emailAddress": {"address": tech_email}}],
        "start": {"dateTime": f"{TODAY}T14:00:00Z"}, "end": {"dateTime": f"{TODAY}T16:00:00Z"}})


def submit(client, who, text, job_id=None, photos=()):
    files = [("photos", (n, io.BytesIO(b), t)) for n, b, t in photos]
    data = {"text": text, **({"job_id": str(job_id)} if job_id else {})}
    return client.post("/api/work-orders", headers=who, data=data, files=files or None)


CLEAR = ("Metro Airport Authority, Terminal C ramp. Unit L-12 serial CAT0950MKJ1234.\n"
         "Problem: hydraulic leak at boom cylinder\nFixed: replaced seal kit (SK-4471), topped off fluid\n3.5 hrs")


def test_T1_outlook_booking_creates_job_and_notifies_tech(client):
    r = book(client, "evt-1", "alex@example.com", "Terminal C ramp")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] and body["technician_id"] == 1 and body["site_id"] == 1
    notes = client.get("/api/my/notifications", headers=ALEX).json()
    assert any("New job" in n["message"] for n in notes)
    # re-sending the same event updates, never duplicates
    assert book(client, "evt-1", "alex@example.com", "Terminal C ramp", "Leak, moved").json()["created"] is False


def test_T2_tech_sees_only_own_jobs_and_no_money(client):
    book(client, "evt-2", "jordan@example.com", "Batch plant")
    alex_jobs = client.get("/api/my/jobs", headers=ALEX).json()
    assert alex_jobs and all(j["site"] != "Batch plant" for j in alex_jobs)
    assert client.get("/api/estimates", headers=ALEX).status_code == 403
    assert client.get("/api/metrics", headers=ALEX).status_code == 403


def test_T4_clear_work_order_auto_saves_and_is_marked_ai(client, admin):
    jid = client.get("/api/my/jobs", headers=ALEX).json()[0]["id"]
    r = submit(client, ALEX, CLEAR, jid, [("plate.jpg", b"\xff\xd8fake", "image/jpeg")])
    assert r.status_code == 200, r.text
    res = r.json()
    assert res["status"] == "auto_saved", res
    row = admin.execute("select created_by_ai, equipment_id from work_orders where id = %s", (res["work_order_id"],)).fetchone()
    assert row == (True, 1)
    kinds = {k for (k,) in admin.execute(
        "select actor_kind from audit_log where table_name = 'work_orders' and record_id = %s", (str(res["work_order_id"]),))}
    assert kinds == {"ai"}


def test_T5_messy_work_order_goes_to_review(client):
    r = submit(client, JORDAN, "batch plant loader wont start, swapped starter relay. 2 hrs. plate unreadable")
    res = r.json()
    assert res["status"] == "needs_review" and "equipment_serial" in res["low_fields"]
    queue = client.get("/api/review-queue", headers=OFFICE).json()
    assert any(q["work_order_id"] == res["work_order_id"] for q in queue)


def test_photos_must_be_images(client):
    r = submit(client, ALEX, CLEAR, photos=[("x.exe", b"MZ", "application/octet-stream")])
    assert r.status_code == 415


def _estimate_for_clear_order(client, admin, hours_logged=3.5):
    wid = submit(client, ALEX, CLEAR).json()["work_order_id"]
    admin.execute("update parts_used set unit_cost_cents = 4000 where work_order_id = %s", (wid,))
    eid = client.post(f"/api/work-orders/{wid}/estimate", headers=OFFICE).json()["estimate_id"]
    return wid, eid


def test_T6_check_flags_billed_hours_that_do_not_match_time(client, admin):
    wid, eid = _estimate_for_clear_order(client, admin)
    e = client.get(f"/api/estimates/{eid}", headers=OFFICE).json()
    lines = [{k: l[k] for k in ("kind", "description", "part_number", "qty", "unit_price_cents")} for l in e["lines"]]
    for l in lines:
        if l["kind"] == "labor":
            l["qty"] = 5
    assert client.put(f"/api/estimates/{eid}/lines", headers=OFFICE, json=lines).status_code == 200
    r = client.post(f"/api/estimates/{eid}/check", headers=OFFICE).json()
    failed = {x["rule"]: x["detail"] for x in r["results"] if not x["ok"]}
    assert not r["passed"] and "labor_hours_match_time" in failed
    assert "billed 5" in failed["labor_hours_match_time"]


def test_T7_check_flags_a_used_part_left_off(client, admin):
    wid, eid = _estimate_for_clear_order(client, admin)
    e = client.get(f"/api/estimates/{eid}", headers=OFFICE).json()
    lines = [{k: l[k] for k in ("kind", "description", "part_number", "qty", "unit_price_cents")}
             for l in e["lines"] if l["kind"] != "part"]
    client.put(f"/api/estimates/{eid}/lines", headers=OFFICE, json=lines)
    r = client.post(f"/api/estimates/{eid}/check", headers=OFFICE).json()
    assert not r["passed"]
    assert any(x["rule"] == "every_used_part_billed" and not x["ok"] for x in r["results"])


def test_T8_tech_cannot_approve_and_the_attempt_is_audited(client, admin):
    wid, eid = _estimate_for_clear_order(client, admin)
    assert client.post(f"/api/estimates/{eid}/approve", headers=ALEX).status_code == 403
    row = admin.execute("select action from audit_log where table_name = 'estimates' and record_id = %s "
                        "order by id desc limit 1", (str(eid),)).fetchone()
    assert row[0] == "DENIED APPROVE"
    assert admin.execute("select status from estimates where id = %s", (eid,)).fetchone()[0] == "draft"


def test_T9_office_approval_sends_an_estimate_not_an_invoice(client, admin):
    wid, eid = _estimate_for_clear_order(client, admin)
    r = client.post(f"/api/estimates/{eid}/approve", headers=OFFICE)
    assert r.status_code == 200, r.text
    assert r.json()["qbo_estimate_id"] == f"DEMO-{eid}"
    assert admin.execute("select status from estimates where id = %s", (eid,)).fetchone()[0] == "sent_to_qbo"
    assert client.post(f"/api/estimates/{eid}/approve", headers=OFFICE).status_code == 409


def test_failed_check_blocks_approval_unless_reason_given(client, admin):
    wid, eid = _estimate_for_clear_order(client, admin)
    client.put(f"/api/estimates/{eid}/lines", headers=OFFICE, json=[
        {"kind": "labor", "description": "Labor", "qty": 9, "unit_price_cents": 12500}])
    assert client.post(f"/api/estimates/{eid}/approve", headers=OFFICE).status_code == 409
    r = client.post(f"/api/estimates/{eid}/approve", headers=OWNER, params={"override_reason": "Customer agreed to flat 9 h"})
    assert r.status_code == 200


def test_T10_edits_are_audited_with_old_and_new_values(client, admin):
    wid = submit(client, JORDAN, "batch plant loader wont start. 2 hrs").json()["work_order_id"]
    r = client.post(f"/api/work-orders/{wid}/approve", headers=OFFICE,
                    json={"equipment_id": 3, "problem": "No start", "hours": 2.5})
    assert r.status_code == 200
    log = client.get("/api/audit", headers=OFFICE).json()
    edit = next(a for a in reversed(log) if a["table_name"] == "work_orders" and a["record_id"] == str(wid)
                and a["action"] == "UPDATE" and a["new_row"]["problem"] == "No start")
    assert edit["actor"] == "Office (demo)" and edit["actor_kind"] == "person"
    assert edit["old_row"]["problem"] != "No start"
    assert client.get("/api/audit", headers=ALEX).status_code == 403


def test_audit_log_is_append_only(admin):
    import psycopg, pytest
    with pytest.raises(psycopg.errors.RaiseException):
        admin.execute("delete from audit_log where id = 1")


def test_T13_customer_email_always_lands_in_review(client):
    r = client.post("/api/intake/email", headers=OFFICE, json={
        "sender": "ap@metro-airport.example", "subject": "Loader leaking",
        "body": CLEAR})
    assert r.status_code == 200 and r.json()["status"] == "needs_review"


def test_metrics_report_auto_save_share_and_catches(client):
    m = client.get("/api/metrics", headers=OWNER).json()
    assert m["intake"]["work_orders"] > 0 and m["intake"]["auto_saved"] > 0
    assert m["checks"]["mismatches_caught"] >= 2
