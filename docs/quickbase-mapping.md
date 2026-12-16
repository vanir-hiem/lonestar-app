# Quickbase mapping

The app runs on Postgres, but the model is built so it moves to Quickbase table for table.
Postgres foreign keys become Quickbase relationships; the security rules become Quickbase roles.

| Postgres table | Quickbase table | Relationship (parent → child) | Notable fields |
| --- | --- | --- | --- |
| customers | Customers | Customers → Sites | Name (key), billing email, QuickBooks customer id |
| sites | Sites | Sites → Equipment, Sites → Jobs | Address, access notes |
| equipment | Equipment | Equipment → Work Orders | Make, model, serial (unique), unit number |
| technicians | Technicians | Technicians → Jobs, Time Entries | Linked to a Quickbase user |
| jobs | Jobs | Jobs → Work Orders | Outlook event id (unique), schedule, status |
| work_orders | Work Orders | Work Orders → Time Entries, Parts Used, Photos, Estimates | Raw text, extracted fields, min confidence, status, created by AI (checkbox) |
| time_entries | Time Entries | | Hours; summary field "Total hours" on Work Orders |
| parts_used | Parts Used | | Qty, cost; summary field "Parts cost" on Work Orders |
| estimates | Estimates | Estimates → Estimate Lines, Check Runs | Status, QuickBooks estimate id, approved by |
| estimate_lines | Estimate Lines | | Kind, qty, unit price; formula field "Amount" |
| check_runs, check_results | Check Runs, Check Results | Check Runs → Check Results | Rule, ok, detail; feeds the catch-rate report |
| review_items | Review Queue | | Reason, low fields, status |
| settings | App Settings | | Confidence threshold, labor rate, markup |
| audit_log | Quickbase change history + Audit table | | Actor, person or AI, old and new values |

| Postgres feature | Quickbase equivalent |
| --- | --- |
| `min_confidence >= threshold` routing | Formula checkbox "Auto-save" comparing min confidence with the App Settings threshold |
| Review queue view | Report on Work Orders filtered to status = Needs review, shown on the office dashboard page |
| Row-level security for techs | Tech role with a custom rule: Technician = current user; no access to Estimates or Settings |
| MCP read-only role | Quickbase user token scoped to a read-only role, plus one Pipeline that creates a draft |
| Estimate check | Pipeline on "Estimate submitted" calling the check service, writing Check Results records |
| Outlook webhook | Pipeline with the Outlook channel, or the same Graph webhook posting to the Quickbase API |
