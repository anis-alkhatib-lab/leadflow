# LeadFlow in 90 seconds

Start the [n8n profile](../n8n/README.md#start-and-provision) in a disposable workspace. Open the English dashboard, Automation page, n8n and Mailpit in advance. Start with an unused sample inquiry and an unused report date. Use the English sample below for the intake and do the locale switch at the end.

| Time | Show | Suggested narration |
| --- | --- | --- |
| 0–10s | Open the CRM dashboard. Point to open leads, overdue inquiries and pipeline conversion. | “LeadFlow brings web, CSV and partner inquiries into one bilingual sales workspace.” |
| 10–22s | Run `node n8n/scripts/manage.mjs sample en`. Show the intake canvas and HTTP 201. | “The authenticated n8n workflow normalizes the incoming inquiry and sends it to the CRM.” |
| 22–33s | Open the resulting LeadFlow record and its assignment activity. | “LeadFlow classifies the inquiry and assigns the next active agent. The owner and the routing decision are recorded together.” |
| 33–42s | Run the same command again. Show the repeated lead ID and replay result. | “A repeated event returns the original outcome. The CRM keeps one record and one assignment.” |
| 42–57s | Advance the demo clock 24 hours on Automation, then run `node n8n/scripts/manage.mjs follow-up`. | “n8n scans the unattended queue. LeadFlow applies the same eligibility check before claiming a reminder.” |
| 57–65s | Open the delivered owner reminder in Mailpit. | “The local delivery log shows the email sent to the assigned agent.” |
| 65–81s | Run `node n8n/scripts/manage.mjs report en` and open the Mailpit message. | “The management report combines the previous local day's activity, today's follow-up priorities and cumulative conversion.” |
| 81–90s | Switch to Arabic and show the RTL pipeline. | “Coordinators can work in Arabic or English with the same leads, owners and activity history.” |

The control commands acknowledge the request while the workflow runs. Prepare a visible Mailpit search by subject and leave a few seconds for the outbox worker. If that day already has a delivered report, use a different past date in demo mode.
