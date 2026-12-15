"""Fill a fresh demo database with a realistic day: Outlook bookings, tech work orders,
one messy note for the review queue, one customer email and one estimate with a mistake.

Usage: python scripts/demo_scenario.py [http://localhost:8000]
"""
import datetime as dt
import sys

import httpx

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
H = lambda t: {"Authorization": f"Bearer {t}"}
today = dt.date.today().isoformat()
c = httpx.Client(base_url=BASE, timeout=60)


def book(eid, email, where, subject, hour):
    c.post("/api/outlook/demo-event", headers=H("demo-office"), json={
        "id": eid, "subject": subject, "location": {"displayName": where},
        "attendees": [{"emailAddress": {"address": email}}],
        "start": {"dateTime": f"{today}T{hour:02d}:00:00Z"}, "end": {"dateTime": f"{today}T{hour + 2:02d}:00:00Z"}}).raise_for_status()


book("demo-1", "alex@example.com", "Terminal C ramp", "Loader L-12 hydraulic leak", 14)
book("demo-2", "jordan@example.com", "Batch plant", "Wheel loader no-start", 15)
book("demo-3", "sam@example.com", "I-30 widening job site", "Milling machine PM", 16)
book("demo-4", "riley@example.com", "Fleet maintenance yard", "Boom lift inspection", 18)

jobs = {t: c.get("/api/my/jobs", headers=H(t)).json() for t in ("demo-tech-alex", "demo-tech-jordan", "demo-tech-sam")}


def submit(tok, text):
    j = jobs[tok][0]["id"] if jobs[tok] else None
    r = c.post("/api/work-orders", headers=H(tok), data={"text": text, **({"job_id": str(j)} if j else {})})
    r.raise_for_status()
    return r.json()


a = submit("demo-tech-alex", "Metro Airport Authority, Terminal C ramp. Unit L-12 serial CAT0950MKJ1234.\n"
           "Problem: hydraulic leak at boom cylinder\nFixed: replaced seal kit (SK-4471), topped off fluid\n3.5 hrs")
submit("demo-tech-jordan", "batch plant loader wont start, swapped starter relay. 2 hrs. plate unreadable")
s = submit("demo-tech-sam", "Trinity Paving Co., I-30 widening job site, MM-1 serial WIR210FI0099.\n"
           "Problem: scheduled 500 hr PM\nDid: changed oil and filters, replaced 2 x cutter teeth (WT-220)\n4 hrs")
c.post("/api/intake/email", headers=H("demo-office"), json={
    "sender": "office@trinitypaving.example", "subject": "Track loader TL-2 down",
    "body": "Hi, our Bobcat at the I-30 widening job site is throwing a code and won't move. Can someone come out tomorrow?"})

# Estimate for Alex's order with the labor hours keyed wrong: the check should catch it.
eid = c.post(f"/api/work-orders/{a['work_order_id']}/estimate", headers=H("demo-office")).json()["estimate_id"]
e = c.get(f"/api/estimates/{eid}", headers=H("demo-office")).json()
lines = [{k: l[k] for k in ("kind", "description", "part_number", "qty", "unit_price_cents")} for l in e["lines"]]
for l in lines:
    if l["kind"] == "labor":
        l["qty"] = 5
lines.append({"kind": "part", "description": "Seal kit", "part_number": "SK-4471", "qty": 1, "unit_price_cents": 6500})
lines = [l for l in lines if not (l["kind"] == "part" and l["unit_price_cents"] == 0)]
c.put(f"/api/estimates/{eid}/lines", headers=H("demo-office"), json=lines).raise_for_status()
c.post(f"/api/estimates/{eid}/check", headers=H("demo-office")).raise_for_status()
c.post(f"/api/work-orders/{s['work_order_id']}/estimate", headers=H("demo-office")).raise_for_status()
print("Demo day loaded. Dashboard:", f"{BASE}/dashboard/", " Tech app:", f"{BASE}/tech/")
