# Lonestar Equip Pros app

Work order intake, estimate checks and a review queue for a mobile heavy equipment repair company.
Outlook stays where jobs get booked and QuickBooks stays where invoices get made. This app carries
everything in between, and nothing reaches QuickBooks, a technician or a customer until the office approves it.

**Status: v1, built and tested, not yet in daily use.** Baseline numbers are being measured the week of
Dec 16 to 22, 2026, before go-live. Requirements and acceptance tests:
[requirements doc](https://claude.ai/artifact/U8HdyUUcbqF8QGo7x7xXLf).

## How it works

```
 Outlook calendar ──Graph webhook──▶ jobs ──notify──▶ Tech phone app
                                                        │ notes, hours, photos
 Customer email ──n8n──▶ /api/intake/email              ▼
                              │                 AI intake (Claude)
                              └────────────────▶ extract each field + confidence + evidence
                                                        │
                                       verify against primary sources (raw text, customer,
                                       site and equipment records); cap what isn't backed up
                                                        │
                                  every field ≥ threshold?──yes──▶ auto-saved
                                                        │no
                                                        ▼
                                              Office review queue ◀── MCP drafts from Claude
                                                        │ approve
                                                        ▼
                                  Draft estimate ──▶ estimate check (7-rule checklist, logged)
                                                        │ passes, or office writes a reason
                                                        ▼
                                      QuickBooks Online ESTIMATE (office converts to invoice)

 Every insert, update, AI-made record and blocked attempt ──▶ append-only audit log
```

| Piece | Where | What it shows |
| --- | --- | --- |
| Relational model, 18 tables | `db/migrations/001_schema.sql` | Customers → sites → equipment → jobs → work orders → time, parts, estimates |
| Least privilege | `db/migrations/003_roles_rls.sql` | Row-level security: techs see only their own jobs and never prices; the MCP role is read-only plus one draft function |
| Audit log | `db/migrations/002_audit.sql` | Append-only; records person vs AI vs system, old and new values, and denied attempts |
| AI intake | `lonestar/extraction.py`, `lonestar/intake.py` | Claude structured output with per-field confidence, then deterministic verification against source data |
| Estimate check | `lonestar/estimates.py` | Reusable checklist; every rule result is stored so the catch rate is measurable |
| MCP server | `lonestar/mcp_server.py` | "What's open for the airport?" answered read-only; writes only create review-queue drafts |
| Integrations | `lonestar/integrations/` | Microsoft Graph calendar, QuickBooks Online estimates (CSV fallback) |
| Email intake | `n8n/customer-email-intake.json` | Outlook inbox → n8n → API; customer emails always need a person |
| Office dashboard | `web/dashboard/`, `electron/` | Review queue, estimates, numbers, audit log; desktop app for the office PC |
| Tech app | `web/tech/` | Phone web app; saves work orders offline and sends when there's signal |
| Docs | `docs/` | Office guide, tech guide, Quickbase mapping, UAT log, build log |

## Run it locally

Needs Python 3.11+ and Postgres 16.

```bash
python -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"
createdb lonestar
DATABASE_URL=postgresql://postgres:postgres@localhost/lonestar db/apply.sh --seed
LONESTAR_DEMO=1 uvicorn lonestar.api:app --port 8000
python scripts/demo_scenario.py          # optional: load a demo day
```

Open http://localhost:8000/dashboard/ (office) and http://localhost:8000/tech/ (phone).
Desktop app for the office PC: `cd electron && npm install && npm start`.

**Standalone demo (no server needed).** With no `LONESTAR_URL` set, the desktop app runs fully offline on
fictional data: a built-in stand-in for the API (`electron/demo/backend.js`, a port of the booking, intake,
verification and estimate-check logic) serves the dashboard and a tech-phone window side by side, with a
guided tour, a "Book a job (pretend Outlook)" form and a feedback notes panel that saves to the Desktop.
GitHub Actions (`desktop-demo.yml`) builds a Windows installer and a Mac disk image on every push.
Set `LONESTAR_URL=http://localhost:8000/dashboard/` to point the same app at a real API instead.

Demo mode (`LONESTAR_DEMO=1`, the default) uses a rule-based extractor and writes QuickBooks estimates
to CSV in `exports/`, so nothing leaves the machine. To go live, set `LONESTAR_DEMO=0` and:

| Service | Settings |
| --- | --- |
| Claude API | `ANTHROPIC_API_KEY` (model defaults to `claude-opus-5-5`, set `LONESTAR_CLAUDE_MODEL` to change) |
| Outlook (Graph) | `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_OFFICE_MAILBOX`, `MS_CLIENT_STATE` |
| QuickBooks Online | `QBO_REALM_ID`, `QBO_ACCESS_TOKEN`, `QBO_ITEM_IDS` (JSON: labor, part, fee item ids) |

MCP server for Claude Desktop or Claude Code: `python -m lonestar.mcp_server` (stdio), with
`MCP_DATABASE_URL` pointing at the `lonestar_mcp` role.

## Tests

`pytest` builds a fresh database from the migrations and runs 25 tests, including the automated parts
of the UAT script (T1 to T13): RLS, audit, intake routing, estimate checks, QuickBooks hand-off and MCP limits.
Results and the person-run tests are logged in `docs/uat-log.md`.

## Data rules

Demo data is fictional. No customer, payroll or financial data goes in this repo, screenshots or docs.
Real labor rates live only in the production `settings` table.
