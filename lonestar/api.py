"""HTTP API for the office dashboard, the tech phone app, n8n and Outlook."""
from __future__ import annotations

import datetime as dt
import os
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import estimates as est
from .config import load
from .db import User, session, user_for_token
from .extraction import ClaudeExtractor, DemoExtractor, Extractor, Photo
from .intake import Submission, process
from .integrations import outlook, quickbooks

cfg = load()
app = FastAPI(title="Lonestar Equip Pros", version="0.1.0")
WEB = Path(__file__).resolve().parent.parent / "web"


def get_extractor() -> Extractor:
    if cfg.demo or not os.environ.get("ANTHROPIC_API_KEY"):
        return DemoExtractor()
    return ClaudeExtractor(cfg.claude_model)


def get_quickbooks():
    return quickbooks.DemoQuickBooks(cfg.export_dir) if cfg.demo else quickbooks.LiveQuickBooks()


def current_user(authorization: Annotated[str | None, Header()] = None) -> User:
    token = (authorization or "").removeprefix("Bearer ").strip()
    user = user_for_token(cfg.database_url, token) if token else None
    if not user:
        raise HTTPException(401, "sign in required")
    return user


def office(user: Annotated[User, Depends(current_user)]) -> User:
    if not user.is_office:
        raise HTTPException(403, "office or owner only")
    return user


def tech(user: Annotated[User, Depends(current_user)]) -> User:
    if user.role != "tech":
        raise HTTPException(403, "technicians only")
    return user


def deny(user: User, action: str, table: str, record: str) -> None:
    with session(cfg.database_url, user) as conn:
        conn.execute("select log_denied(%s,%s,%s)", (action, table, record))
    raise HTTPException(403, f"{user.role} cannot {action.lower()}")


# ------------------------------------------------------------------ everyone

@app.get("/api/me")
def me(user: Annotated[User, Depends(current_user)]):
    return user.__dict__


# ------------------------------------------------------------------ techs

@app.get("/api/my/jobs")
def my_jobs(user: Annotated[User, Depends(tech)], day: dt.date | None = None):
    with session(cfg.database_url, user) as conn:
        return conn.execute(
            """select j.id, j.summary, j.status, j.scheduled_start, j.scheduled_end,
                      s.name as site, s.address, s.access_notes, c.name as customer
               from jobs j left join sites s on s.id = j.site_id left join customers c on c.id = s.customer_id
               where (j.scheduled_start at time zone %s)::date = coalesce(%s, (now() at time zone %s)::date)
                 and j.status <> 'cancelled' order by j.scheduled_start""", (cfg.timezone, day, cfg.timezone)).fetchall()


@app.get("/api/my/notifications")
def my_notifications(user: Annotated[User, Depends(tech)]):
    with session(cfg.database_url, user) as conn:
        return conn.execute("select * from notifications where read_at is null order by created_at desc").fetchall()


@app.post("/api/my/notifications/{nid}/read")
def read_notification(nid: int, user: Annotated[User, Depends(tech)]):
    with session(cfg.database_url, user) as conn:
        conn.execute("update notifications set read_at = now() where id = %s", (nid,))
    return {"ok": True}


@app.get("/api/my/work-orders")
def my_work_orders(user: Annotated[User, Depends(tech)]):
    with session(cfg.database_url, user) as conn:
        return conn.execute("select id, status, problem, created_at from work_orders order by id desc limit 50").fetchall()


ALLOWED_IMAGES = {"image/jpeg", "image/png", "image/webp", "image/gif"}


@app.post("/api/work-orders")
async def submit_work_order(
    user: Annotated[User, Depends(tech)],
    extractor: Annotated[Extractor, Depends(get_extractor)],
    text: Annotated[str, Form(min_length=3, max_length=20000)],
    job_id: Annotated[int | None, Form()] = None,
    work_date: Annotated[dt.date | None, Form()] = None,
    photos: Annotated[list[UploadFile], File()] = [],
):
    saved, paths = [], []
    for p in photos[:6]:
        if p.content_type not in ALLOWED_IMAGES:
            raise HTTPException(415, f"{p.filename}: photos must be JPEG, PNG, WebP or GIF")
        data = await p.read()
        if len(data) > 8 * 1024 * 1024:
            raise HTTPException(413, f"{p.filename} is over 8 MB")
        Path(cfg.upload_dir).mkdir(parents=True, exist_ok=True)
        path = Path(cfg.upload_dir) / f"{uuid.uuid4().hex}{Path(p.filename or '').suffix[:6]}"
        path.write_bytes(data)
        saved.append(Photo(p.content_type, data))
        paths.append(str(path))
    sub = Submission(text=text, job_id=job_id, technician_id=user.technician_id,
                     work_date=work_date, photos=saved, photo_paths=paths)
    with session(cfg.database_url, user) as conn:
        result = process(conn, user, sub, extractor, cfg.default_threshold)
    return result.__dict__


# ------------------------------------------------------------------ office: review queue

@app.get("/api/review-queue")
def review_queue(user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        return conn.execute(
            """select r.*, w.source, w.problem, w.min_confidence, w.raw_text, t.name as technician,
                      c.name as customer
               from review_items r left join work_orders w on w.id = r.work_order_id
               left join technicians t on t.id = w.technician_id left join customers c on c.id = w.customer_id
               where r.status = 'open' order by r.created_at""").fetchall()


@app.get("/api/work-orders")
def list_work_orders(user: Annotated[User, Depends(office)], status: str | None = None):
    with session(cfg.database_url, user) as conn:
        return conn.execute(
            """select w.id, w.status, w.source, w.problem, w.min_confidence, w.created_at, w.created_by_ai,
                      c.name as customer, s.name as site, t.name as technician,
                      (select e.id from estimates e where e.work_order_id = w.id order by e.id desc limit 1) as estimate_id
               from work_orders w left join customers c on c.id = w.customer_id left join sites s on s.id = w.site_id
               left join technicians t on t.id = w.technician_id
               where %(s)s::text is null or w.status = %(s)s order by w.id desc limit 200""", {"s": status}).fetchall()


@app.get("/api/work-orders/{wid}")
def work_order(wid: int, user: Annotated[User, Depends(current_user)]):
    with session(cfg.database_url, user) as conn:
        wo = conn.execute("select * from work_orders where id = %s", (wid,)).fetchone()
        if not wo:
            raise HTTPException(404, "not found")
        wo["time_entries"] = conn.execute("select * from time_entries where work_order_id = %s", (wid,)).fetchall()
        wo["parts"] = conn.execute("select * from parts_used where work_order_id = %s", (wid,)).fetchall()
        wo["photos"] = conn.execute("select id, caption from work_order_photos where work_order_id = %s", (wid,)).fetchall()
        return wo


class Corrections(BaseModel):
    customer_id: int | None = None
    site_id: int | None = None
    equipment_id: int | None = None
    problem: str | None = None
    work_performed: str | None = None
    hours: float | None = None


@app.post("/api/work-orders/{wid}/approve")
def approve_work_order(wid: int, fix: Corrections, user: Annotated[User, Depends(current_user)]):
    if not user.is_office:
        deny(user, "APPROVE", "work_orders", str(wid))
    with session(cfg.database_url, user) as conn:
        wo = conn.execute("select * from work_orders where id = %s for update", (wid,)).fetchone()
        if not wo:
            raise HTTPException(404, "not found")
        changes = {k: v for k, v in fix.model_dump().items() if v is not None and k != "hours"}
        if changes:
            sets = ", ".join(f"{k} = %({k})s" for k in changes)
            conn.execute(f"update work_orders set {sets} where id = %(id)s", {**changes, "id": wid})
        if fix.hours is not None:
            conn.execute("delete from time_entries where work_order_id = %s", (wid,))
            if wo["technician_id"]:
                conn.execute("insert into time_entries (work_order_id, technician_id, work_date, hours) "
                             "values (%s,%s,current_date,%s)", (wid, wo["technician_id"], fix.hours))
        conn.execute("update work_orders set status = 'approved' where id = %s", (wid,))
        conn.execute("update review_items set status = 'cleared', cleared_by = %s, cleared_at = now() "
                     "where work_order_id = %s and status = 'open'", (user.id, wid))
    return {"ok": True, "status": "approved"}


@app.post("/api/work-orders/{wid}/reject")
def reject_work_order(wid: int, user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        conn.execute("update work_orders set status = 'rejected' where id = %s", (wid,))
        conn.execute("update review_items set status = 'rejected', cleared_by = %s, cleared_at = now() "
                     "where work_order_id = %s and status = 'open'", (user.id, wid))
    return {"ok": True}


# ------------------------------------------------------------------ office: estimates

@app.post("/api/work-orders/{wid}/estimate")
def create_estimate(wid: int, user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        return {"estimate_id": est.draft_from_work_order(conn, wid)}


@app.get("/api/estimates")
def list_estimates(user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        rows = conn.execute(
            """select e.*, c.name as customer, w.problem from estimates e join work_orders w on w.id = e.work_order_id
               left join customers c on c.id = w.customer_id order by e.id desc limit 200""").fetchall()
        for r in rows:
            r["total_cents"] = est.total_cents(conn.execute(
                "select qty, unit_price_cents from estimate_lines where estimate_id = %s", (r["id"],)).fetchall())
        return rows


@app.get("/api/estimates/{eid}")
def get_estimate(eid: int, user: Annotated[User, Depends(current_user)]):
    with session(cfg.database_url, user) as conn:
        e = conn.execute("select * from estimates where id = %s", (eid,)).fetchone()
        if not e:
            raise HTTPException(404, "not found")
        e["lines"] = conn.execute("select * from estimate_lines where estimate_id = %s order by id", (eid,)).fetchall()
        e["total_cents"] = est.total_cents(e["lines"])
        run = conn.execute("select * from check_runs where estimate_id = %s order by id desc limit 1", (eid,)).fetchone()
        e["last_check"] = run and {**run, "results": conn.execute(
            "select rule, ok, detail from check_results where check_run_id = %s order by id", (run["id"],)).fetchall()}
        return e


class Line(BaseModel):
    kind: str
    description: str
    part_number: str | None = None
    qty: float
    unit_price_cents: int


@app.put("/api/estimates/{eid}/lines")
def replace_lines(eid: int, lines: list[Line], user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        status = conn.execute("select status from estimates where id = %s", (eid,)).fetchone()
        if not status:
            raise HTTPException(404, "not found")
        if status["status"] in ("approved", "sent_to_qbo"):
            raise HTTPException(409, "estimate already approved")
        conn.execute("delete from estimate_lines where estimate_id = %s", (eid,))
        for l in lines:
            conn.execute("""insert into estimate_lines (estimate_id, kind, description, part_number, qty, unit_price_cents)
                            values (%s,%s,%s,%s,%s,%s)""",
                         (eid, l.kind, l.description, l.part_number, l.qty, l.unit_price_cents))
        conn.execute("update estimates set status = 'draft' where id = %s", (eid,))
    return {"ok": True}


@app.post("/api/estimates/{eid}/check")
def check_estimate(eid: int, user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        passed, results = est.run_check(conn, eid)
    return {"passed": passed, "results": [r.__dict__ for r in results]}


@app.post("/api/estimates/{eid}/approve")
def approve_estimate(eid: int, user: Annotated[User, Depends(current_user)],
                     override_reason: Annotated[str | None, Query(max_length=500)] = None):
    """Only office or owner. Sends to QuickBooks as an ESTIMATE. A failed check needs a written reason."""
    if not user.is_office:
        deny(user, "APPROVE", "estimates", str(eid))
    with session(cfg.database_url, user) as conn:
        passed, results = est.run_check(conn, eid)
        if not passed and not override_reason:
            failed = [r.detail for r in results if not r.ok]
            raise HTTPException(409, {"message": "estimate check failed", "failed": failed})
        e = conn.execute("select * from estimates where id = %s for update", (eid,)).fetchone()
        if e["status"] == "sent_to_qbo":
            raise HTTPException(409, "already sent to QuickBooks")
        lines = conn.execute("select * from estimate_lines where estimate_id = %s order by id", (eid,)).fetchall()
        customer = conn.execute("""select c.* from customers c join work_orders w on w.customer_id = c.id
                                   where w.id = %s""", (e["work_order_id"],)).fetchone()
        if not customer:
            raise HTTPException(409, "work order has no customer")
        conn.execute("update estimates set status = 'approved', approved_by = %s, approved_at = now() where id = %s",
                     (user.id, eid))
        if override_reason:
            conn.execute("insert into review_items (estimate_id, reason, status, cleared_by, cleared_at) "
                         "values (%s, %s, 'cleared', %s, now())", (eid, "Approved over failed check: " + override_reason, user.id))
        qbo_id = get_quickbooks().push_estimate(e, lines, customer)
        conn.execute("update estimates set status = 'sent_to_qbo', qbo_estimate_id = %s where id = %s", (qbo_id, eid))
        conn.execute("update review_items set status = 'cleared', cleared_by = %s, cleared_at = now() "
                     "where estimate_id = %s and status = 'open'", (user.id, eid))
    return {"ok": True, "qbo_estimate_id": qbo_id}


# ------------------------------------------------------------------ office: audit, metrics, settings

@app.get("/api/audit")
def audit(user: Annotated[User, Depends(current_user)], limit: int = Query(100, le=1000)):
    if not user.is_office:
        deny(user, "READ", "audit_log", "*")
    with session(cfg.database_url, user) as conn:
        return conn.execute(
            """select a.id, a.at, a.actor_kind, a.action, a.table_name, a.record_id, u.name as actor,
                      a.old_row, a.new_row
               from audit_log a left join app_users u on u.id = a.actor_user order by a.id desc limit %s""",
            (limit,)).fetchall()


@app.get("/api/metrics")
def metrics(user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        return {"intake": conn.execute("select * from v_intake_metrics").fetchone(),
                "checks": conn.execute("select * from v_check_metrics").fetchone(),
                "rules": conn.execute("select * from v_rule_catches").fetchall()}


@app.get("/api/reference")
def reference(user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user) as conn:
        return {"customers": conn.execute("select id, name from customers order by name").fetchall(),
                "sites": conn.execute("select id, customer_id, name from sites order by name").fetchall(),
                "equipment": conn.execute("select id, site_id, serial, make, model, unit_number from equipment").fetchall(),
                "technicians": conn.execute("select id, name from technicians where active order by name").fetchall(),
                "settings": conn.execute("select key, value, note from settings order by key").fetchall()}


@app.get("/api/jobs")
def jobs(user: Annotated[User, Depends(office)], day: dt.date | None = None):
    with session(cfg.database_url, user) as conn:
        return conn.execute(
            """select j.*, t.name as technician, s.name as site from jobs j
               left join technicians t on t.id = j.technician_id left join sites s on s.id = j.site_id
               where (j.scheduled_start at time zone %s)::date = coalesce(%s, (now() at time zone %s)::date)
               order by j.scheduled_start""", (cfg.timezone, day, cfg.timezone)).fetchall()


# ------------------------------------------------------------------ intake from n8n and Outlook

class EmailIn(BaseModel):
    sender: str
    subject: str = ""
    body: str


@app.post("/api/intake/email")
def intake_email(msg: EmailIn, user: Annotated[User, Depends(office)],
                 extractor: Annotated[Extractor, Depends(get_extractor)]):
    """Called by the n8n workflow for each customer email. Always lands as a draft for review."""
    text = f"From: {msg.sender}\nSubject: {msg.subject}\n\n{msg.body}"
    with session(cfg.database_url, user) as conn:
        result = process(conn, user, Submission(text=text, source="email"), extractor, cfg.default_threshold)
        if result.status == "auto_saved":   # customer emails never skip a person: they describe, not confirm, work
            conn.execute("update work_orders set status = 'needs_review' where id = %s", (result.work_order_id,))
            conn.execute("insert into review_items (work_order_id, reason) values (%s, %s)",
                         (result.work_order_id, "Customer email: confirm before scheduling"))
            result.status = "needs_review"
    return result.__dict__


@app.post("/api/outlook/demo-event")
def outlook_demo_event(event: dict, user: Annotated[User, Depends(office)]):
    with session(cfg.database_url, user, "system") as conn:
        return outlook.book_from_event(conn, event, cfg.timezone)


@app.post("/api/outlook/notify")
async def outlook_notify(request: Request, validationToken: str | None = None):
    """Microsoft Graph webhook. Echo the validation token on subscribe; then fetch and book each event."""
    if validationToken:
        return PlainTextResponse(validationToken)
    body = await request.json()
    secret = os.environ.get("MS_CLIENT_STATE")
    graph = outlook.GraphCalendar()
    booked = []
    for n in body.get("value", []):
        if not secret or n.get("clientState") != secret:
            raise HTTPException(401, "bad client state")
        event = graph.get_event(n["resourceData"]["id"])
        with session(cfg.database_url, None, "system") as conn:
            conn.execute("select set_config('app.role', 'office', true)")
            booked.append(outlook.book_from_event(conn, event, cfg.timezone))
    return {"booked": booked}


# ------------------------------------------------------------------ static apps

app.mount("/shared", StaticFiles(directory=WEB / "shared"), name="shared")
app.mount("/tech", StaticFiles(directory=WEB / "tech", html=True), name="tech")
app.mount("/dashboard", StaticFiles(directory=WEB / "dashboard", html=True), name="dashboard")


@app.get("/")
def root():
    return RedirectResponse("/dashboard/")
