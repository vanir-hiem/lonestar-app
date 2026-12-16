"""Outlook calendar -> jobs. The office keeps booking in Outlook; the app follows.

Microsoft Graph sends a change notification when an event in the office
calendar changes. We fetch the event, match it to a technician (attendee email
or a category named after the tech) and a site (the event location), upsert a
job, and notify the tech. In demo mode an event JSON is posted directly.
"""
from __future__ import annotations

import datetime as dt
import os
from zoneinfo import ZoneInfo

import psycopg


class NotConfigured(RuntimeError):
    pass


def _parse_time(t: dict | None) -> dt.datetime | None:
    if not t or not t.get("dateTime"):
        return None
    value = dt.datetime.fromisoformat(t["dateTime"].replace("Z", "+00:00")[:26])
    if value.tzinfo is None:   # Graph returns the zone separately; default UTC unless Prefer header set
        value = value.replace(tzinfo=dt.timezone.utc)
    return value


def match_technician(conn: psycopg.Connection, event: dict) -> int | None:
    emails = [a.get("emailAddress", {}).get("address", "").lower() for a in event.get("attendees", [])]
    cats = [c.lower() for c in event.get("categories", [])]
    for t in conn.execute("select id, name, email from technicians where active").fetchall():
        if (t["email"] and t["email"].lower() in emails) or t["name"].lower() in cats \
                or t["name"].split()[0].lower() in cats:
            return t["id"]
    return None


def match_site(conn: psycopg.Connection, event: dict) -> int | None:
    where = (event.get("location", {}) or {}).get("displayName", "").lower()
    text = f"{where} {event.get('subject', '').lower()}"
    for s in conn.execute("select id, name, address from sites").fetchall():
        if s["name"].lower() in text or (s["address"] and s["address"].lower() in text):
            return s["id"]
    return None


def book_from_event(conn: psycopg.Connection, event: dict, tz: str = "America/Chicago") -> dict:
    """Create or update the job for an Outlook event and tell the assigned tech."""
    tech = match_technician(conn, event)
    site = match_site(conn, event)
    start, end = _parse_time(event.get("start")), _parse_time(event.get("end"))
    if start is None:
        raise ValueError("event has no start time")
    cancelled = bool(event.get("isCancelled"))
    job = conn.execute(
        """insert into jobs (outlook_event_id, technician_id, site_id, scheduled_start, scheduled_end, summary, status)
           values (%(id)s, %(tech)s, %(site)s, %(start)s, %(end)s, %(summary)s, %(status)s)
           on conflict (outlook_event_id) do update set technician_id = excluded.technician_id,
               site_id = excluded.site_id, scheduled_start = excluded.scheduled_start,
               scheduled_end = excluded.scheduled_end, summary = excluded.summary, status = excluded.status
           returning id, (xmax = 0) as created""",
        {"id": event["id"], "tech": tech, "site": site, "start": start, "end": end,
         "summary": event.get("subject", "(no subject)"), "status": "cancelled" if cancelled else "scheduled"},
    ).fetchone()
    if tech:
        verb = "cancelled" if cancelled else ("New job" if job["created"] else "Job updated")
        conn.execute("insert into notifications (technician_id, job_id, message) values (%s,%s,%s)",
                     (tech, job["id"], f"{verb}: {event.get('subject', '')}, {start.astimezone(ZoneInfo(tz)):%a %b %d %-I:%M %p}"))
    return {"job_id": job["id"], "created": job["created"], "technician_id": tech, "site_id": site,
            "needs_attention": tech is None or site is None}


class GraphCalendar:
    """Live Microsoft Graph access. Needs an app registration with Calendars.Read."""

    def __init__(self) -> None:
        self.tenant = os.environ.get("MS_TENANT_ID")
        self.client_id = os.environ.get("MS_CLIENT_ID")
        self.secret = os.environ.get("MS_CLIENT_SECRET")
        self.mailbox = os.environ.get("MS_OFFICE_MAILBOX")
        if not all([self.tenant, self.client_id, self.secret, self.mailbox]):
            raise NotConfigured("Set MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET and MS_OFFICE_MAILBOX")

    def _token(self) -> str:
        import httpx
        r = httpx.post(f"https://login.microsoftonline.com/{self.tenant}/oauth2/v2.0/token", data={
            "client_id": self.client_id, "client_secret": self.secret,
            "scope": "https://graph.microsoft.com/.default", "grant_type": "client_credentials"}, timeout=20)
        r.raise_for_status()
        return r.json()["access_token"]

    def get_event(self, event_id: str) -> dict:
        import httpx
        r = httpx.get(f"https://graph.microsoft.com/v1.0/users/{self.mailbox}/events/{event_id}",
                      headers={"Authorization": f"Bearer {self._token()}", "Prefer": 'outlook.timezone="UTC"'},
                      timeout=20)
        r.raise_for_status()
        return r.json()
