# Pin the daily sales report period

LeadFlow resolves and validates the local calendar day for each report invocation. Delivery obtains lightweight authenticated period metadata and sends the resolved day on every timed or on-demand delivery attempt. Reusing the day across retries protects report identity at local midnight and keeps the existing period and recipient deduplication contract.

Preview renders report data without creating a delivery record. Preserve the 08:00 local schedule, authenticated operator control, and explicit demo date and language choices. Existing delivery rows keep the report snapshots captured when they were created.
