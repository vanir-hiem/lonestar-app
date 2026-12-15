"""Work order intake: extract, verify, route, then save with a full audit trail."""
from __future__ import annotations

import datetime as dt
import json
from dataclasses import dataclass, field

import psycopg

from .db import set_actor, User
from .extraction import Extractor, KnownRecords, Photo, route, verify


LABELS = {"customer": "Customer:", "site": "Site:", "equipment_serial": "Serial:", "problem": "Problem:",
          "work_performed": "Work done:", "hours": "Hours:"}


@dataclass
class Submission:
    text: str
    source: str = "tech_app"                   # tech_app | email
    job_id: int | None = None
    technician_id: int | None = None
    work_date: dt.date | None = None
    photos: list[Photo] = field(default_factory=list)
    photo_paths: list[str] = field(default_factory=list)


@dataclass
class IntakeResult:
    work_order_id: int
    status: str
    min_confidence: float
    low_fields: list[str]
    notes: dict[str, str]


def known_records(conn: psycopg.Connection) -> KnownRecords:
    return KnownRecords(
        customers=conn.execute("select id, name from customers order by id").fetchall(),
        sites=conn.execute("select id, customer_id, name from sites order by id").fetchall(),
        equipment=conn.execute(
            "select id, site_id, serial, make, model, unit_number from equipment order by id").fetchall(),
    )


def threshold(conn: psycopg.Connection, default: float) -> float:
    row = conn.execute("select value from settings where key = 'confidence_threshold'").fetchone()
    return float(row["value"]) if row else default


def process(conn: psycopg.Connection, user: User | None, sub: Submission, extractor: Extractor,
            default_threshold: float = 0.85) -> IntakeResult:
    """Runs inside the caller's transaction. Records written here are marked as AI-made."""
    known = known_records(conn)
    limit = threshold(conn, default_threshold)
    extraction = extractor.extract(sub.text, sub.photos, known)
    verified = verify(extraction, sub.text, known, has_photos=bool(sub.photos))
    status, low = route(verified, limit)

    # From here on the audit log records these rows as made by the AI on the user's behalf.
    set_actor(conn, user, "ai")
    ex = verified.extraction
    wo = conn.execute(
        """insert into work_orders (job_id, technician_id, source, raw_text, customer_id, site_id,
               equipment_id, problem, work_performed, extraction, min_confidence, status, created_by_ai)
           values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,true) returning id""",
        (sub.job_id, sub.technician_id, sub.source, sub.text, verified.customer_id, verified.site_id,
         verified.equipment_id, ex.problem.value, ex.work_performed.value,
         json.dumps({"fields": ex.model_dump(), "verification_notes": verified.notes, "threshold": limit}),
         round(verified.min_confidence, 3), status),
    ).fetchone()["id"]

    if verified.hours and sub.technician_id:
        conn.execute(
            "insert into time_entries (work_order_id, technician_id, work_date, hours) values (%s,%s,%s,%s)",
            (wo, sub.technician_id, sub.work_date or dt.date.today(), verified.hours))
    for p in ex.parts:
        conn.execute(
            "insert into parts_used (work_order_id, part_number, description, qty) values (%s,%s,%s,%s)",
            (wo, p.part_number, p.description, p.qty))
    for path in sub.photo_paths:
        conn.execute("insert into work_order_photos (work_order_id, file_path) values (%s,%s)", (wo, path))
    if status == "needs_review":
        reason = "; ".join(f"{LABELS.get(k, k)} {v}" for k, v in verified.notes.items()) or "confidence below threshold"
        conn.execute("insert into review_items (work_order_id, reason, low_fields) values (%s,%s,%s)",
                     (wo, reason, low))
    set_actor(conn, user, "person")
    return IntakeResult(wo, status, verified.min_confidence, low, verified.notes)
