"""T11, T12: the MCP server answers from the database and can only create drafts."""
import asyncio
import json

import psycopg
import pytest

from conftest import MCP_URL


@pytest.fixture(scope="module")
def server(database):
    import importlib
    import lonestar.config, lonestar.mcp_server
    importlib.reload(lonestar.config)
    return importlib.reload(lonestar.mcp_server).mcp


def call(server, name, **args):
    result = asyncio.run(server.call_tool(name, args))
    assert not result.is_error, result
    if result.structured_content is not None:
        return result.structured_content
    return json.loads(result.content[0].text)


def test_T11_open_jobs_for_a_customer(server, client):
    from test_api import book
    book(client, "evt-mcp", "riley@example.com", "Fleet maintenance yard", "PM service")
    jobs = call(server, "open_jobs", customer="Metro Airport")["result"]
    assert jobs and all(j["customer"] == "Metro Airport Authority" for j in jobs)


def test_T12_write_only_creates_a_draft_in_review(server, admin):
    out = call(server, "create_draft_work_order", note="Customer says loader L-12 is leaking again",
               customer="Metro Airport")
    wid = out["draft_work_order_id"]
    status, ai = admin.execute("select status, created_by_ai from work_orders where id = %s", (wid,)).fetchone()
    assert (status, ai) == ("needs_review", True)
    assert admin.execute("select count(*) from review_items where work_order_id = %s", (wid,)).fetchone()[0] == 1


def test_mcp_role_cannot_change_or_see_private_data(database):
    with psycopg.connect(MCP_URL) as c:
        assert c.execute("select * from settings where key = 'labor_rate_cents'").fetchall() == []
        for sql in ("update work_orders set status = 'approved'", "select * from audit_log", "select * from app_users", "insert into estimates (work_order_id) values (1)"):
            with pytest.raises(psycopg.Error):
                c.execute(sql)
            c.rollback()
