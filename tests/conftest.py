"""Tests run against a real Postgres with the real migrations and row-level security.

Set TEST_ADMIN_URL to a superuser connection (default: local postgres/postgres).
Each test session builds a fresh `lonestar_test` database.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

import psycopg
import pytest

ROOT = Path(__file__).resolve().parent.parent
ADMIN = os.environ.get("TEST_ADMIN_URL", "postgresql://postgres:postgres@localhost/postgres")
DB = "lonestar_test"
TEST_URL = ADMIN.rsplit("/", 1)[0] + f"/{DB}"
API_URL = TEST_URL.replace("postgres:postgres@", "lonestar_api:lonestar_api@")
MCP_URL = TEST_URL.replace("postgres:postgres@", "lonestar_mcp:lonestar_mcp@")

os.environ["DATABASE_URL"] = API_URL
os.environ["MCP_DATABASE_URL"] = MCP_URL
os.environ["LONESTAR_DEMO"] = "1"


@pytest.fixture(scope="session", autouse=True)
def database(tmp_path_factory):
    with psycopg.connect(ADMIN, autocommit=True) as c:
        c.execute(f"drop database if exists {DB} with (force)")
        c.execute(f"create database {DB}")
    subprocess.run([str(ROOT / "db/apply.sh"), "--seed"], check=True, env={**os.environ, "DATABASE_URL": TEST_URL})
    os.environ["LONESTAR_EXPORT_DIR"] = str(tmp_path_factory.mktemp("exports"))
    os.environ["LONESTAR_UPLOAD_DIR"] = str(tmp_path_factory.mktemp("uploads"))
    yield TEST_URL


@pytest.fixture()
def admin(database):
    with psycopg.connect(database, autocommit=True) as c:
        yield c


@pytest.fixture(scope="session")
def client(database):
    from fastapi.testclient import TestClient
    import importlib
    import lonestar.config, lonestar.api
    importlib.reload(lonestar.config)
    importlib.reload(lonestar.api)
    return TestClient(lonestar.api.app)


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


OFFICE, OWNER = auth("demo-office"), auth("demo-owner")
ALEX, JORDAN = auth("demo-tech-alex"), auth("demo-tech-jordan")
