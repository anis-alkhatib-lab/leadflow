# Use the 24-hour rule for overdue leads

Remove coordinator-selected follow-up times and their separate emails. The workspace dashboard and the n8n daily sales report will both count leads that are still in New at least 24 hours after creation, including leads awaiting assignment. The built-in 24-hour reminder covers the original portfolio workflow, and a single rule removes the need to enter, reschedule and cancel separate follow-up times.

On upgrade, cancel pending and failed custom follow-up emails so they cannot be sent or retried. Preserve sent messages, delivery attempts, lead activity and saved follow-up times. Saved times have no effect on future reminders or reports.

Use one rule for timestamp comparisons in Python and PostgreSQL. Delivery also requires an owner and an eligible unsent notification. Recheck eligibility immediately before sending.

Run the forward migration while the old API and scheduler are stopped. Deploy the application guard with the migration because an old scheduler can queue a cancelled custom follow-up again. Keep the saved times read-only and preserve the original attempt details. A downgrade cannot infer a cancelled row's previous status. Restoring legacy runtime behavior requires restoring the matching pre-upgrade data and companion state together.
