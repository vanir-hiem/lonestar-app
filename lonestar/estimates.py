"""Draft estimates and the pre-QuickBooks estimate check.

The check compares the estimate against its primary sources (logged time
entries, parts used, the rate card and the work order) and logs every rule
result, so the catch rate can be reported and recurring misses become new
checklist rules.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Callable

import psycopg


@dataclass
class Bundle:
    estimate: dict
    lines: list[dict]
    work_order: dict
    time_entries: list[dict]
    parts: list[dict]
    settings: dict[str, Decimal]


@dataclass
class RuleResult:
    rule: str
    ok: bool
    detail: str


Rule = Callable[[Bundle], RuleResult]


def _labor_hours(b: Bundle) -> Decimal:
    return sum((Decimal(l["qty"]) for l in b.lines if l["kind"] == "labor"), Decimal(0))


def rule_work_order_approved(b: Bundle) -> RuleResult:
    ok = b.work_order["status"] in ("auto_saved", "approved")
    return RuleResult("work_order_cleared", ok,
                      "work order is cleared" if ok else f"work order is still '{b.work_order['status']}'")


def rule_customer_and_site(b: Bundle) -> RuleResult:
    ok = b.work_order["customer_id"] is not None and b.work_order["site_id"] is not None
    return RuleResult("customer_and_site_set", ok, "customer and site set" if ok else "customer or site missing")


def rule_hours_match(b: Bundle) -> RuleResult:
    logged = sum((Decimal(t["hours"]) for t in b.time_entries), Decimal(0))
    billed = _labor_hours(b)
    tol = b.settings.get("hours_tolerance", Decimal("0.25"))
    ok = abs(billed - logged) <= tol and logged > 0
    return RuleResult("labor_hours_match_time", ok, f"billed {billed} h, logged {logged} h")


def rule_labor_rate(b: Bundle) -> RuleResult:
    rate = int(b.settings.get("labor_rate_cents", 0))
    wrong = [l for l in b.lines if l["kind"] == "labor" and l["unit_price_cents"] != rate]
    return RuleResult("labor_rate_matches_rate_card", not wrong,
                      "labor billed at the rate card" if not wrong else
                      f"{len(wrong)} labor line(s) not at ${rate / 100:.2f}/h")


def _part_key(description: str | None, part_number: str | None) -> str:
    return (part_number or description or "").strip().lower()


def rule_parts_billed(b: Bundle) -> RuleResult:
    billed = {_part_key(l["description"], l["part_number"]): Decimal(l["qty"]) for l in b.lines if l["kind"] == "part"}
    missing = [p["description"] for p in b.parts
               if billed.get(_part_key(p["description"], p["part_number"]), Decimal(0)) < Decimal(p["qty"])]
    return RuleResult("every_used_part_billed", not missing,
                      "every part used is billed" if not missing else "not billed: " + ", ".join(missing))


def rule_no_phantom_parts(b: Bundle) -> RuleResult:
    used = {_part_key(p["description"], p["part_number"]) for p in b.parts}
    extra = [l["description"] for l in b.lines if l["kind"] == "part"
             and _part_key(l["description"], l["part_number"]) not in used]
    return RuleResult("no_part_billed_that_was_not_used", not extra,
                      "no extra parts" if not extra else "billed but not logged as used: " + ", ".join(extra))


def rule_has_lines(b: Bundle) -> RuleResult:
    ok = bool(b.lines) and all(l["qty"] > 0 and l["unit_price_cents"] >= 0 for l in b.lines)
    return RuleResult("lines_present_and_positive", ok, "lines look valid" if ok else "empty or negative lines")


# The checklist. Add a rule here when a mistake slips through, and it runs on every estimate after.
CHECKLIST: list[Rule] = [
    rule_work_order_approved,
    rule_customer_and_site,
    rule_has_lines,
    rule_hours_match,
    rule_labor_rate,
    rule_parts_billed,
    rule_no_phantom_parts,
]


def load_bundle(conn: psycopg.Connection, estimate_id: int) -> Bundle:
    est = conn.execute("select * from estimates where id = %s", (estimate_id,)).fetchone()
    if not est:
        raise LookupError(f"estimate {estimate_id} not found")
    wo_id = est["work_order_id"]
    return Bundle(
        estimate=est,
        lines=conn.execute("select * from estimate_lines where estimate_id = %s order by id", (estimate_id,)).fetchall(),
        work_order=conn.execute("select * from work_orders where id = %s", (wo_id,)).fetchone(),
        time_entries=conn.execute("select * from time_entries where work_order_id = %s", (wo_id,)).fetchall(),
        parts=conn.execute("select * from parts_used where work_order_id = %s", (wo_id,)).fetchall(),
        settings={r["key"]: r["value"] for r in conn.execute("select key, value from settings").fetchall()},
    )


def run_check(conn: psycopg.Connection, estimate_id: int) -> tuple[bool, list[RuleResult]]:
    bundle = load_bundle(conn, estimate_id)
    results = [rule(bundle) for rule in CHECKLIST]
    passed = all(r.ok for r in results)
    run_id = conn.execute("insert into check_runs (estimate_id, passed) values (%s,%s) returning id",
                          (estimate_id, passed)).fetchone()["id"]
    for r in results:
        conn.execute("insert into check_results (check_run_id, rule, ok, detail) values (%s,%s,%s,%s)",
                     (run_id, r.rule, r.ok, r.detail))
    if bundle.estimate["status"] in ("draft", "checked", "flagged"):
        conn.execute("update estimates set status = %s where id = %s",
                     ("checked" if passed else "flagged", estimate_id))
    if not passed:
        conn.execute(
            "insert into review_items (estimate_id, reason, low_fields) values (%s,%s,%s)",
            (estimate_id, "Estimate check found mismatches", [r.rule for r in results if not r.ok]))
    return passed, results


def draft_from_work_order(conn: psycopg.Connection, work_order_id: int) -> int:
    """Build a draft estimate straight from logged time and parts at rate-card prices."""
    s = {r["key"]: r["value"] for r in conn.execute("select key, value from settings").fetchall()}
    rate = int(s.get("labor_rate_cents", 0))
    markup = Decimal(s.get("parts_markup_pct", 0)) / 100
    est = conn.execute("insert into estimates (work_order_id) values (%s) returning id", (work_order_id,)).fetchone()["id"]
    hours = conn.execute("select coalesce(sum(hours), 0) as h from time_entries where work_order_id = %s",
                         (work_order_id,)).fetchone()["h"]
    if hours:
        conn.execute("""insert into estimate_lines (estimate_id, kind, description, qty, unit_price_cents)
                        values (%s, 'labor', 'Field service labor', %s, %s)""", (est, hours, rate))
    for p in conn.execute("select * from parts_used where work_order_id = %s order by id", (work_order_id,)).fetchall():
        price = int(Decimal(p["unit_cost_cents"] or 0) * (1 + markup))
        conn.execute("""insert into estimate_lines (estimate_id, kind, description, part_number, qty, unit_price_cents)
                        values (%s, 'part', %s, %s, %s, %s)""", (est, p["description"], p["part_number"], p["qty"], price))
    return est


def total_cents(lines: list[dict]) -> int:
    return int(sum(Decimal(l["qty"]) * l["unit_price_cents"] for l in lines))
