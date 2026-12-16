# LeadFlow case study

LeadFlow is an independent portfolio demonstration for small sales teams, using synthetic property inquiries from Saudi Arabia and the UAE.

## Business problem

Inquiries arrive through forms, spreadsheet exports and partner integrations. A sales coordinator needs to identify repeat contacts, assign new inquiries, and see which owner should follow up. Teams that work in Arabic and English also need to share the same records across both interfaces.

## Implemented solution

| Workflow | What the coordinator can do |
| --- | --- |
| Collect | Enter an inquiry, upload a UTF-8 CSV or receive a JSON webhook. |
| Resolve duplicates | Open the matching lead from CSV results or review a conflict between separate email and phone matches. |
| Assign | Route newly classified inquiries to active agents in rotation and assign waiting leads once an agent becomes available. |
| Follow up | Move records through five sales stages, review activity, schedule follow-ups and retry failed simulated email. |
| Report | Filter lead volume, source mix, overdue counts and win rate by source, owner or creation date. |

## Engineering decisions

CSV imports record a result per row because a single invalid entry should leave the remaining rows usable. Contact normalization and assignment run through one intake service, with PostgreSQL enforcing uniqueness. A separate worker processes messages after the intake transaction commits, so an inbox outage leaves the lead available to the coordinator. Stage and follow-up changes cancel obsolete unsent messages.

## Verified outcomes

- A ten-row import created eight leads, matched one duplicate and rejected one invalid row. A conflicting email and phone match preserved both records and created no assignment message.
- Four new leads split evenly across two active agents. A fifth lead remained unassigned when both agents were inactive.
- Two scheduler runs at hour 24 produced a single reminder for the New lead. The Contacted lead received zero reminders.
- One win among four filtered leads produced a 25% win rate. Reloading preserved the stage and its activity history.
- Chromium exercised English and Arabic layouts, including mobile editing. When Mailpit stopped and restarted, retry delivered one assignment message for the saved lead.

Verification is reproducible with the [local test commands](../README.md#tests-and-build).

## Scope

LeadFlow serves one trusted local team. Mailpit simulates email, and the token-protected intake endpoint accepts synthetic requests. The workspace has no user sign-in, tenant isolation, live CRM sync or production mail delivery. The verification covers workflow behavior and local recovery.
