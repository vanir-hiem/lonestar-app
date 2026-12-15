"""Approved estimates -> QuickBooks Online, as ESTIMATES (never invoices).

The office converts estimates to invoices inside QuickBooks, exactly as today.
Demo mode writes a CSV the office can import by hand, which is also the
fallback if the Intuit API is not set up in time.
"""
from __future__ import annotations

import csv
import json
import os
from pathlib import Path


class NotConfigured(RuntimeError):
    pass


def qbo_estimate_payload(estimate: dict, lines: list[dict], customer: dict, item_ids: dict[str, str]) -> dict:
    """Build the body for POST /v3/company/{realmId}/estimate. Pure, so it is unit tested."""
    if not customer.get("qbo_customer_id"):
        raise ValueError(f"customer '{customer['name']}' has no QuickBooks customer id")
    qbo_lines = []
    for l in lines:
        qty = float(l["qty"])
        price = l["unit_price_cents"] / 100
        qbo_lines.append({
            "DetailType": "SalesItemLineDetail",
            "Amount": round(qty * price, 2),
            "Description": l["description"] + (f" ({l['part_number']})" if l.get("part_number") else ""),
            "SalesItemLineDetail": {"ItemRef": {"value": item_ids[l["kind"]]}, "Qty": qty, "UnitPrice": price},
        })
    return {"CustomerRef": {"value": customer["qbo_customer_id"]}, "Line": qbo_lines,
            "PrivateNote": f"Lonestar app estimate #{estimate['id']}, work order #{estimate['work_order_id']}"}


class DemoQuickBooks:
    def __init__(self, export_dir: str) -> None:
        self.dir = Path(export_dir)

    def push_estimate(self, estimate: dict, lines: list[dict], customer: dict) -> str:
        self.dir.mkdir(parents=True, exist_ok=True)
        path = self.dir / f"estimate-{estimate['id']}.csv"
        with path.open("w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["Customer", "Estimate", "Line", "Part number", "Qty", "Unit price", "Amount"])
            for l in lines:
                qty, price = float(l["qty"]), l["unit_price_cents"] / 100
                w.writerow([customer["name"], estimate["id"], l["description"], l.get("part_number") or "",
                            qty, f"{price:.2f}", f"{qty * price:.2f}"])
        return f"DEMO-{estimate['id']}"


class LiveQuickBooks:
    """Intuit QuickBooks Online Accounting API. Needs an Intuit developer app and OAuth tokens."""

    def __init__(self) -> None:
        self.realm = os.environ.get("QBO_REALM_ID")
        self.token = os.environ.get("QBO_ACCESS_TOKEN")
        self.base = os.environ.get("QBO_BASE_URL", "https://quickbooks.api.intuit.com")
        items = os.environ.get("QBO_ITEM_IDS")   # JSON: {"labor": "1", "part": "2", "fee": "3"}
        if not (self.realm and self.token and items):
            raise NotConfigured("Set QBO_REALM_ID, QBO_ACCESS_TOKEN and QBO_ITEM_IDS")
        self.item_ids = json.loads(items)

    def push_estimate(self, estimate: dict, lines: list[dict], customer: dict) -> str:
        import httpx
        r = httpx.post(f"{self.base}/v3/company/{self.realm}/estimate?minorversion=75",
                       json=qbo_estimate_payload(estimate, lines, customer, self.item_ids),
                       headers={"Authorization": f"Bearer {self.token}", "Accept": "application/json"}, timeout=30)
        r.raise_for_status()
        return r.json()["Estimate"]["Id"]
