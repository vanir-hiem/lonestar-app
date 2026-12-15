# UAT log

Acceptance tests from the [requirements doc](https://claude.ai/artifact/U8HdyUUcbqF8QGo7x7xXLf).
Each test is run twice: automated against test data, then by the named person on a real job.
Record the date and result; a fail gets a note and a retest.

| Test | Covers | Automated (test data) | Person, real job | Run by | Date | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| T1 Outlook booking notifies tech | R1 | Pass 2026-12-15 (demo event, not live Graph) | | Office | | Live Graph webhook not yet connected |
| T2 Tech sees only own jobs, no prices | R2 | Pass 2026-12-15 | | A tech | | |
| T3 Work order survives no signal | R3 | Not automated | | A tech | | Outbox in the phone app; needs a real phone test |
| T4 Clear work order auto-saves, marked AI | R4, R5 | Pass 2026-12-15 (demo extractor) | | Thomas | | Rerun with the Claude API key set |
| T5 Messy work order goes to review | R4, R5 | Pass 2026-12-15 (demo extractor) | | Thomas | | |
| T6 Hours mismatch flagged | R6, R7 | Pass 2026-12-15 | | Office | | |
| T7 Missing part flagged | R6 | Pass 2026-12-15 | | Office | | |
| T8 Tech cannot approve; attempt audited | R8 | Pass 2026-12-15 | | Thomas | | |
| T9 Approval sends an estimate, not an invoice | R8 | Pass 2026-12-15 (CSV export, not live QuickBooks) | | Office | | Live QuickBooks needs the Intuit app |
| T10 Edits audited with old and new values | R9 | Pass 2026-12-15 | | Thomas | | |
| T11 Claude answers "what's open for the airport" | R10 | Pass 2026-12-15 (tool call) | | Thomas | | Try from Claude Desktop |
| T12 Claude write only makes a draft | R10 | Pass 2026-12-15 | | Thomas | | |
| T13 Customer email becomes a draft | R11 | Pass 2026-12-15 (API; n8n flow not yet run) | | Thomas | | |
| T14 Office uses the guide with no help | R14 | n/a | | Office | | |
| T15 Each tech completes the walkthrough | R14 | n/a | | Each tech | | |

Extra automated checks: photos must be images; the audit log rejects deletes; a failed check blocks
approval unless a reason is written; the MCP role cannot update rows or read rates, users or the audit log;
AI confidence is capped when its evidence is not in the source, the serial is unknown or at another site,
or hours are out of range.
