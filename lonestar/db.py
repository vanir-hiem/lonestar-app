"""Database access with the caller's identity attached to every transaction.

Each request runs inside one transaction that sets app.user_id, app.role,
app.tech_id and app.actor_kind with SET LOCAL. Row-level security policies
and the audit trigger read those settings, so the database itself enforces
who can see and change what, and records who did it.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from typing import Iterator, Literal

import psycopg
from psycopg.rows import dict_row

ActorKind = Literal["person", "ai", "system"]


@dataclass(frozen=True)
class User:
    id: int
    name: str
    role: Literal["owner", "office", "tech"]
    technician_id: int | None

    @property
    def is_office(self) -> bool:
        return self.role in ("owner", "office")


@contextmanager
def session(dsn: str, user: User | None, actor_kind: ActorKind = "person") -> Iterator[psycopg.Connection]:
    """One transaction as `user`. Commits on success, rolls back on any error."""
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        with conn.transaction():
            set_actor(conn, user, actor_kind)
            yield conn


def set_actor(conn: psycopg.Connection, user: User | None, actor_kind: ActorKind) -> None:
    conn.execute(
        "select set_config('app.user_id', %s, true), set_config('app.role', %s, true),"
        " set_config('app.tech_id', %s, true), set_config('app.actor_kind', %s, true)",
        (str(user.id) if user else "", user.role if user else "",
         str(user.technician_id) if user and user.technician_id else "", actor_kind),
    )


def user_for_token(dsn: str, token: str) -> User | None:
    """Look up a demo API token through a narrow security-definer function."""
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        row = conn.execute("select * from auth_user_for_token(%s)", (token,)).fetchone()
    return User(**row) if row else None
