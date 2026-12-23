# 90-second walkthrough

Before recording, start and provision the isolated stack. Open the published workflows, LeadFlow's Automation page, and Mailpit. Pick an unused report date or start with an empty report outbox.

| Time | Show | Narration |
| --- | --- | --- |
| 0–12s | Intake canvas and authenticated webhook | “Partner inquiries enter through this n8n webhook. The workflow validates the envelope, then sends it to the CRM for matching and assignment.” |
| 12–30s | Run `sample ar` twice. Show the Arabic lead and assignment email. | “The first request creates the lead and assigns an owner. Replaying the same event returns the saved result and produces one assignment email.” |
| 30–53s | Advance the workspace clock by 24 hours in LeadFlow. Show the reminder in Mailpit. | “The LeadFlow scheduler sends one reminder to the owner of a lead that is still New. Unassigned leads stay visible for triage.” |
| 53–75s | Open the reporting canvas and run `report en`. Show the management email. | “At eight local time, management gets the previous day's activity, the current pipeline including overdue leads, and cumulative conversion. An Arabic template supports right-to-left email.” |
| 75–90s | Show a real execution's result or technical alert. | “The workflow retries temporary service failures with the same event ID. The execution view and Mailpit alert support recovery.” |
