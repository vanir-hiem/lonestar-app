"""MCP server: lets Claude answer questions about the business, read-only.

It connects to Postgres as `lonestar_mcp`, a role that can SELECT business
tables and call exactly one write function, which creates a DRAFT work order
in the review queue. It cannot see labor rates, users, or the audit log, and
it cannot approve, edit or send anything.

Run:  python -m lonestar.mcp_server            (stdio, for Claude Desktop / Claude Code)
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import psycopg
from psycopg.rows import dict_row
from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations

from .config import load

cfg = load()
mcp = MCPServer("lonestar", instructions=(
    "Read-only access to Lonestar Equip Pros jobs, work orders, equipment and the review queue. "
    "Use create_draft_work_order only when the user asks to log new work; a person reviews every draft."))

READ = ToolAnnotations(read_only_hint=True, destructive_hint=False, idempotent_hint=True, open_world_hint=False)


def _q(sql: str, params: tuple = ()) -> list[dict]:
    with psycopg.connect(cfg.mcp_database_url, row_factory=dict_row) as conn:
        conn.execute("set transaction read only")
        rows = conn.execute(sql, params).fetchall()
    return [{k: (float(v) if isinstance(v, Decimal) else v.isoformat() if isinstance(v, (dt.date, dt.datetime)) else v)
             for k, v in r.items()} for r in rows]


@mcp.tool(annotations=READ)
def open_jobs(customer: str | None = None) -> list[dict]:
    """Jobs that are scheduled or in progress, optionally for one customer (name match, e.g. 'Metro Airport')."""
    return _q("""select j.id, j.summary, j.status, j.scheduled_start, t.name as technician, s.name as site,
                        c.name as customer
                 from jobs j left join sites s on s.id = j.site_id left join customers c on c.id = s.customer_id
                 left join technicians t on t.id = j.technician_id
                 where j.status in ('scheduled', 'in_progress') and (%s::text is null or c.name ilike '%%' || %s || '%%')
                 order by j.scheduled_start""", (customer, customer))


@mcp.tool(annotations=READ)
def open_work(customer: str | None = None) -> list[dict]:
    """Work orders not yet estimated or still waiting on review, optionally for one customer."""
    return _q("""select w.id, w.status, w.problem, w.created_at, c.name as customer, s.name as site
                 from work_orders w left join customers c on c.id = w.customer_id left join sites s on s.id = w.site_id
                 where w.status in ('submitted', 'needs_review', 'auto_saved', 'approved')
                   and not exists (select 1 from estimates e where e.work_order_id = w.id and e.status = 'sent_to_qbo')
                   and (%s::text is null or c.name ilike '%%' || %s || '%%')
                 order by w.id desc limit 100""", (customer, customer))


@mcp.tool(annotations=READ)
def equipment_history(serial_or_unit: str) -> list[dict]:
    """Every work order on one machine, by serial or unit number, newest first."""
    return _q("""select w.id, w.created_at, w.status, w.problem, w.work_performed, e.serial, e.unit_number,
                        e.make, e.model
                 from equipment e join work_orders w on w.equipment_id = e.id
                 where upper(e.serial) = upper(%s) or upper(e.unit_number) = upper(%s)
                 order by w.id desc""", (serial_or_unit, serial_or_unit))


@mcp.tool(annotations=READ)
def review_queue() -> list[dict]:
    """Items waiting for the office to review, with the reason each one was routed there."""
    return _q("""select r.id, r.work_order_id, r.estimate_id, r.reason, r.low_fields, r.created_at
                 from review_items r where r.status = 'open' order by r.created_at""")


@mcp.tool(annotations=READ)
def intake_metrics() -> dict:
    """How many work orders the AI auto-saved versus sent to a person."""
    return _q("select * from v_intake_metrics")[0]


@mcp.tool(annotations=ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False,
                                      open_world_hint=False))
def create_draft_work_order(note: str, customer: str | None = None) -> dict:
    """Log new work as a DRAFT. It goes to the office review queue; nothing is scheduled, billed or sent."""
    with psycopg.connect(cfg.mcp_database_url, row_factory=dict_row) as conn:
        cust = None
        if customer:
            row = conn.execute("select id from customers where name ilike '%%' || %s || '%%' limit 1", (customer,)).fetchone()
            cust = row and row["id"]
        wid = conn.execute("select mcp_create_draft_work_order(%s, %s) as id", (note, cust)).fetchone()["id"]
    return {"draft_work_order_id": wid, "status": "needs_review",
            "message": "Draft saved to the review queue. The office will confirm it."}


if __name__ == "__main__":
    mcp.run()
