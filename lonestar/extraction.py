"""Turn a tech's notes, photos or a customer email into a structured work order.

Two steps, on purpose:
1. A model (Claude, or the offline demo extractor) proposes each field with a
   confidence score and the exact words it relied on.
2. `verify` checks every proposal against primary sources: the raw text itself
   and the customer, site and equipment records in the database. Anything the
   sources do not back up has its confidence capped, so it cannot auto-save.
"""
from __future__ import annotations

import base64
import re
from dataclasses import dataclass, field
from typing import Protocol

from pydantic import BaseModel, Field as PField


class Extracted(BaseModel):
    value: str | None = PField(description="The field's value, or null if the source does not say")
    confidence: float = PField(description="0.0 to 1.0: how sure you are this value is right")
    evidence: str | None = PField(
        default=None, description="Exact words copied from the notes or email that support the value")


class ExtractedPart(BaseModel):
    description: str
    part_number: str | None = None
    qty: float = 1
    confidence: float = PField(description="0.0 to 1.0")


class WorkOrderExtraction(BaseModel):
    customer: Extracted
    site: Extracted
    equipment_serial: Extracted
    equipment_description: Extracted
    problem: Extracted
    work_performed: Extracted
    hours: Extracted = PField(description="Labor hours on site as a number, e.g. '3.5'")
    parts: list[ExtractedPart] = PField(default_factory=list)


REQUIRED = ("customer", "site", "equipment_serial", "problem", "work_performed", "hours")


@dataclass
class KnownRecords:
    """Customers, sites and equipment the extraction must match against."""
    customers: list[dict]        # {id, name}
    sites: list[dict]            # {id, customer_id, name}
    equipment: list[dict]        # {id, site_id, serial, make, model, unit_number}


@dataclass
class Photo:
    media_type: str              # image/jpeg, image/png, image/webp
    data: bytes


@dataclass
class VerifiedWorkOrder:
    extraction: WorkOrderExtraction
    customer_id: int | None = None
    site_id: int | None = None
    equipment_id: int | None = None
    hours: float | None = None
    notes: dict[str, str] = field(default_factory=dict)   # field -> why its confidence was capped

    @property
    def confidences(self) -> dict[str, float]:
        return {name: getattr(self.extraction, name).confidence for name in REQUIRED}

    @property
    def min_confidence(self) -> float:
        scores = list(self.confidences.values()) + [p.confidence for p in self.extraction.parts]
        return min(scores) if scores else 0.0


class Extractor(Protocol):
    def extract(self, text: str, photos: list[Photo], known: KnownRecords) -> WorkOrderExtraction: ...


# ---------------------------------------------------------------- Claude

SYSTEM_PROMPT = """You turn field notes from a heavy equipment repair company into a work order.
The notes come from a technician's phone or a customer's email, and may include photos
(for example an equipment nameplate). Fill every field from what the sources actually say.

Rules:
- Pick customer and site names only from the known records listed. If none clearly fits, set
  the value to null and confidence to 0.
- Copy the serial exactly as written or as shown on a nameplate photo.
- For evidence, copy the exact words from the notes that support the value. If the value came
  from a photo, write "photo".
- Confidence is your honest probability that the value is right. Guesses get 0.5 or less.
  A value that is clearly stated gets 0.9 or more.
- Never invent parts, hours or serials that the sources do not mention."""


def _known_block(known: KnownRecords) -> str:
    cust = {c["id"]: c["name"] for c in known.customers}
    lines = ["Known customers and sites:"]
    for s in known.sites:
        lines.append(f"- {cust.get(s['customer_id'], '?')} / {s['name']}")
    lines.append("Known equipment (serial, unit, make and model):")
    for e in known.equipment:
        lines.append(f"- {e['serial']} | {e.get('unit_number') or ''} | {e.get('make') or ''} {e.get('model') or ''}")
    return "\n".join(lines)


class ClaudeExtractor:
    def __init__(self, model: str, client=None):
        import anthropic
        self.client = client or anthropic.Anthropic()
        self.model = model

    def extract(self, text: str, photos: list[Photo], known: KnownRecords) -> WorkOrderExtraction:
        content: list[dict] = [
            {"type": "image", "source": {"type": "base64", "media_type": p.media_type,
                                         "data": base64.standard_b64encode(p.data).decode()}}
            for p in photos
        ]
        content.append({"type": "text", "text": f"{_known_block(known)}\n\nNotes:\n{text}"})
        response = self.client.messages.parse(
            model=self.model,
            max_tokens=4000,
            system=SYSTEM_PROMPT,
            output_config={"effort": "low"},
            messages=[{"role": "user", "content": content}],
            output_format=WorkOrderExtraction,
        )
        if response.stop_reason == "refusal" or response.parsed_output is None:
            raise ExtractionFailed(f"model returned no work order (stop_reason={response.stop_reason})")
        return response.parsed_output


class ExtractionFailed(RuntimeError):
    pass


# ---------------------------------------------------------------- offline demo

HOURS_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)\b", re.I)
PART_RE = re.compile(r"(?:replaced|installed|part[:\s])\s*(?:(\d+)\s*x\s*)?([^,.;\n]+?)(?:\s*\(([A-Z0-9-]{4,})\))?(?=[,.;\n]|$)", re.I)
PROBLEM_RE = re.compile(r"(?:problem|issue|complaint)\s*[:\-]\s*([^\n.]+)", re.I)
WORK_RE = re.compile(r"(?:work done|did|fixed|repair(?:ed)?)\s*[:\-]?\s*([^\n.]+)", re.I)


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


class DemoExtractor:
    """Rule-based stand-in so the app runs and tests pass without an API key."""

    def extract(self, text: str, photos: list[Photo], known: KnownRecords) -> WorkOrderExtraction:
        low, flat = text.lower(), _norm(text)

        def found(value: str | None, ev: str | None, conf: float) -> Extracted:
            return Extracted(value=value, confidence=conf if value else 0.0, evidence=ev)

        cust_name = site_name = serial = equip_desc = None
        site = next((s for s in known.sites if s["name"].lower() in low), None)
        if site:
            site_name = site["name"]
            cust_name = next(c["name"] for c in known.customers if c["id"] == site["customer_id"])
        cust = next((c for c in known.customers if c["name"].lower() in low), None)
        if cust:
            cust_name = cust["name"]
        equip = next((e for e in known.equipment if e["serial"] and _norm(e["serial"]) in flat), None)
        if equip:
            serial, equip_desc = equip["serial"], f"{equip['make']} {equip['model']}"
        hours = ([None] + list(HOURS_RE.finditer(text)))[-1]   # the total is usually written last
        problem = PROBLEM_RE.search(text)
        work = WORK_RE.search(text)
        parts = [ExtractedPart(description=m.group(2).strip(), part_number=m.group(3),
                               qty=float(m.group(1) or 1), confidence=0.9 if m.group(3) else 0.7)
                 for m in PART_RE.finditer(text)]
        return WorkOrderExtraction(
            customer=found(cust_name, cust_name if cust else (site_name if site else None), 0.95 if cust else 0.8),
            site=found(site_name, site_name, 0.95),
            equipment_serial=found(serial, serial, 0.97),
            equipment_description=found(equip_desc, serial, 0.9),
            problem=found(problem.group(1).strip() if problem else None, problem.group(0) if problem else None, 0.9),
            work_performed=found(work.group(1).strip() if work else None, work.group(0) if work else None, 0.9),
            hours=found(hours.group(1) if hours else None, hours.group(0) if hours else None, 0.95),
            parts=parts,
        )


# ---------------------------------------------------------------- verification

def _evidence_in_source(evidence: str | None, text: str, has_photos: bool = False) -> bool:
    if not evidence:
        return False
    if evidence.strip().lower() == "photo":
        return has_photos
    return _norm(evidence) in _norm(text)


def verify(extraction: WorkOrderExtraction, text: str, known: KnownRecords, has_photos: bool) -> VerifiedWorkOrder:
    """Check each proposed field against primary sources and cap what they do not support."""
    out = VerifiedWorkOrder(extraction=extraction)

    def cap(name: str, ceiling: float, why: str) -> None:
        f: Extracted = getattr(extraction, name)
        if f.confidence > ceiling:
            f.confidence = ceiling
        out.notes[name] = why

    for name in ("problem", "work_performed", "hours", "customer", "site"):
        f: Extracted = getattr(extraction, name)
        if f.value and not _evidence_in_source(f.evidence, text, has_photos):
            cap(name, 0.5, "the quoted evidence is not in the original notes")
    ev = extraction.equipment_serial.evidence
    if extraction.equipment_serial.value and not _evidence_in_source(ev, text, has_photos):
        cap("equipment_serial", 0.5, "the serial is not in the notes or a photo")

    cust = next((c for c in known.customers if extraction.customer.value
                 and c["name"].lower() == extraction.customer.value.lower()), None)
    if extraction.customer.value and not cust:
        cap("customer", 0.4, "no customer record with that name")
    out.customer_id = cust["id"] if cust else None

    site = next((s for s in known.sites if extraction.site.value
                 and s["name"].lower() == extraction.site.value.lower()
                 and (cust is None or s["customer_id"] == cust["id"])), None)
    if extraction.site.value and not site:
        cap("site", 0.4, "no site with that name for this customer")
    out.site_id = site["id"] if site else None

    serial = extraction.equipment_serial.value
    equip = next((e for e in known.equipment if serial and e["serial"]
                  and _norm(e["serial"]) == _norm(serial)), None)
    if serial and not equip:
        cap("equipment_serial", 0.4, "serial does not match any equipment on file")
    elif equip and site and equip["site_id"] != site["id"]:
        cap("equipment_serial", 0.5, "that serial is on file at a different site")
    out.equipment_id = equip["id"] if equip else None

    try:
        hours = float(extraction.hours.value) if extraction.hours.value else None
    except ValueError:
        hours = None
    if extraction.hours.value and (hours is None or not 0 < hours <= 24):
        cap("hours", 0.0, "hours is not a number between 0 and 24")
        hours = None
    out.hours = hours

    for name in REQUIRED:
        if not getattr(extraction, name).value:
            getattr(extraction, name).confidence = 0.0
            out.notes.setdefault(name, "missing")
    return out


def route(verified: VerifiedWorkOrder, threshold: float) -> tuple[str, list[str]]:
    """Auto-save only when every required field and part clears the threshold."""
    low = [n for n, c in verified.confidences.items() if c < threshold]
    low += [f"part: {p.description}" for p in verified.extraction.parts if p.confidence < threshold]
    return ("needs_review", low) if low else ("auto_saved", [])
