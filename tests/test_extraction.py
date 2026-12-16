"""Verification and routing: unit tests, no database."""
from lonestar.extraction import (DemoExtractor, Extracted, ExtractedPart, KnownRecords, WorkOrderExtraction,
                                 route, verify)

KNOWN = KnownRecords(
    customers=[{"id": 1, "name": "Metro Airport Authority"}, {"id": 2, "name": "Riverbend Concrete"}],
    sites=[{"id": 1, "customer_id": 1, "name": "Terminal C ramp"}, {"id": 3, "customer_id": 2, "name": "Batch plant"}],
    equipment=[{"id": 1, "site_id": 1, "serial": "CAT0950MKJ1234", "make": "Caterpillar", "model": "950M", "unit_number": "L-12"},
               {"id": 3, "site_id": 3, "serial": "VCEL120HX5678", "make": "Volvo", "model": "L120H", "unit_number": "WL-7"}],
)

CLEAR = ("Metro Airport Authority, Terminal C ramp. Unit L-12 serial CAT0950MKJ1234.\n"
         "Problem: hydraulic leak at boom cylinder\nFixed: replaced seal kit (SK-4471), topped off fluid\n3.5 hrs")


def test_clear_note_auto_saves():
    ex = DemoExtractor().extract(CLEAR, [], KNOWN)
    v = verify(ex, CLEAR, KNOWN, has_photos=False)
    status, low = route(v, 0.85)
    assert status == "auto_saved", (low, v.notes)
    assert (v.customer_id, v.site_id, v.equipment_id, v.hours) == (1, 1, 1, 3.5)
    assert ex.parts[0].part_number == "SK-4471"


def test_messy_note_goes_to_review_with_serial_flagged():
    text = "batch plant loader wont start, swapped starter relay. 2 hrs. plate unreadable"
    ex = DemoExtractor().extract(text, [], KNOWN)
    v = verify(ex, text, KNOWN, has_photos=False)
    status, low = route(v, 0.85)
    assert status == "needs_review"
    assert "equipment_serial" in low


def _fields(**over):
    base = {k: Extracted(value=v, confidence=0.99, evidence=v) for k, v in {
        "customer": "Metro Airport Authority", "site": "Terminal C ramp", "equipment_serial": "CAT0950MKJ1234",
        "equipment_description": "Caterpillar 950M", "problem": "leak", "work_performed": "seal", "hours": "2"}.items()}
    base.update(over)
    return WorkOrderExtraction(**base, parts=[])


SRC = "Metro Airport Authority Terminal C ramp CAT0950MKJ1234 leak seal 2"


def test_model_confidence_is_capped_when_evidence_is_not_in_source():
    ex = _fields(problem=Extracted(value="cracked frame", confidence=0.99, evidence="frame is cracked"))
    v = verify(ex, SRC, KNOWN, has_photos=False)
    assert ex.problem.confidence == 0.5 and "problem" in v.notes
    assert route(v, 0.85)[0] == "needs_review"


def test_unknown_serial_is_capped():
    ex = _fields(equipment_serial=Extracted(value="ZZZ999", confidence=0.99, evidence="ZZZ999"))
    v = verify(ex, SRC + " ZZZ999", KNOWN, has_photos=False)
    assert ex.equipment_serial.confidence <= 0.4 and v.equipment_id is None


def test_serial_at_wrong_site_is_capped():
    ex = _fields(equipment_serial=Extracted(value="VCEL120HX5678", confidence=0.99, evidence="VCEL120HX5678"))
    v = verify(ex, SRC + " VCEL120HX5678", KNOWN, has_photos=False)
    assert ex.equipment_serial.confidence == 0.5
    assert "different site" in v.notes["equipment_serial"]


def test_serial_from_photo_needs_a_photo():
    ex = _fields(equipment_serial=Extracted(value="CAT0950MKJ1234", confidence=0.95, evidence="photo"))
    assert verify(ex, "Metro Airport Authority Terminal C ramp leak seal 2", KNOWN, has_photos=True).equipment_id == 1
    ex2 = _fields(equipment_serial=Extracted(value="CAT0950MKJ1234", confidence=0.95, evidence="photo"))
    verify(ex2, "nothing", KNOWN, has_photos=False)
    assert ex2.equipment_serial.confidence == 0.5


def test_bad_hours_are_zeroed():
    ex = _fields(hours=Extracted(value="30", confidence=0.99, evidence="2"))
    v = verify(ex, SRC, KNOWN, has_photos=False)
    assert ex.hours.confidence == 0.0 and v.hours is None


def test_low_confidence_part_blocks_auto_save():
    ex = _fields()
    ex.parts = [ExtractedPart(description="filter", qty=1, confidence=0.6)]
    status, low = route(verify(ex, SRC, KNOWN, has_photos=False), 0.85)
    assert status == "needs_review" and low == ["part: filter"]
