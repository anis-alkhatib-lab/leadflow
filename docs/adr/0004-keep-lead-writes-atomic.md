# Keep Lead writes atomic

The Lead module owns matching, edits, stage changes and assignment. Lead writes acquire the workspace lock before any dependent notification row lock. History, rotation, source events and Lead email effects participate in the same transaction as the write they describe.

The request adapters retain transaction ownership and the existing response contracts. CSV keeps one transaction per row. An intake conflict still records the reviewable event on the response path that returns a conflict. The notification module owns eligibility, delivery and retry transitions for Lead email and shares the lock order with Lead writes. Sales reports keep their own delivery policy.
