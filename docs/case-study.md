# LeadFlow case study

A small property sales team may collect the same inquiry from its website, a partner webhook and a spreadsheet. When each channel has a separate inbox, the coordinator must reconcile contacts, assign an owner and remind agents to respond. Managers have to assemble pipeline updates from those same sources. LeadFlow models that process for a GCC sales team with English and Arabic operators. The same intake and routing pattern applies to other small sales teams and agencies.

## From inquiry to management report

| Manual process | LeadFlow process |
| --- | --- |
| Copy an inquiry into the tracker and search for the contact. | A form, CSV import or authenticated n8n webhook uses the same normalization and matching rules. Conflicting contacts go to the coordinator. |
| Pick an available agent and forward the inquiry. | LeadFlow classifies the inquiry, rotates among active agents and records the assignment. Leads without an owner stay visible in the queue. |
| Check the tracker for prospects who are still waiting. | n8n scans for eligible New leads and requests one owner reminder. LeadFlow checks eligibility again and records delivery and retry attempts. |
| Ask agents for status and summarize the day by hand. | The daily workflow sends prior-day activity, current pipeline priorities and cumulative conversion in an English or Arabic HTML report. |

## Engineering decisions

LeadFlow owns contact identity and routing so retries from any channel use the same rules. A database lock protects duplicate resolution and rotation, and the lead and assignment commit together. The automation profile hands only the 24-hour reminder scan to n8n. LeadFlow retains scheduled follow-ups and delivery, so core CRM operations continue with the optional service off. A durable outbox and stable message IDs support recovery in the local Mailpit inbox.

Daily reporting separates calendar-day activity from current pipeline totals. The report uses local date boundaries, then queries UTC timestamps. A keyed report record prevents concurrent runs from sending two emails for the same date and recipient.

## Verified scenarios

- A real n8n webhook created and assigned a lead. Concurrent replays produced one record and one assignment notification.
- A CSV import accepted valid contacts, detected a duplicate and rejected an invalid row. A conflicting email and phone match preserved both existing records.
- An unattended New lead received one reminder after 24 hours, while contacted and unassigned leads were excluded. Failed SMTP attempts could be retried after Mailpit recovered.
- The daily email matched PostgreSQL lead, activity, source, owner and conversion totals. English and Arabic messages rendered in Mailpit.
- Published workflows and credentials survived service restarts. An API outage produced a technical alert, and replaying the inquiry after recovery created one lead.
- The workspace supported both English and Arabic RTL in desktop and mobile Chromium tests.

The demonstration uses synthetic records and one trusted sales team. It provides no production ROI measurements, tenant isolation or live messaging. See the [demo script](demo-script.md) and [automation screenshots](../n8n/screenshots/README.md) for the recorded evidence and paths through the UI.
