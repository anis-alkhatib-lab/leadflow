# Schedule the 24-hour reminder in LeadFlow

LeadFlow's built-in scheduler is the sole scheduler for the automatic 24-hour reminder in both the standard and n8n profiles. The previous handoff to n8n made this core behavior depend on the companion's availability and workflow publication, even though LeadFlow already owns eligibility, deduplication and email delivery.

Retire the n8n reminder workflow and its manual trigger. The companion walkthrough covers authenticated partner intake and replay, bilingual daily sales reports and technical alerts.

Preflight installed workflows before the maintenance window. Stop the old scheduler and quiesce n8n before enabling the built-in reminder in the companion profile. Unpublish the old reminder workflow and publish the report-only operator controls before reopening n8n. If publication fails, keep the old reminder paths offline and bring back the core scheduler independently. Retain the unpublished workflow's history and use role-based reconciliation to finish the companion upgrade.
