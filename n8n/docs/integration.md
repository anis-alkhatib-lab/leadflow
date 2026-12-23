# LeadFlow integration API

Use the automation bearer token for `/integrations/n8n` requests. The credentials used to call n8n webhooks have no access to this API.

| Method and path | Contract |
| --- | --- |
| `POST /intake` | Accepts LeadFlow `WebhookInput`. Returns 201 for a new lead, 200 for a contact match or replayed success, 409 for conflicting matches or a reused event ID with changed normalized data, and 422 for invalid input. Assignment and email state are returned without customer data. |
| `GET /reports/daily` | Returns the previous local day's activity, pipeline state, cumulative totals, source breakdown, and agent breakdown. A demo may specify `day`. |
| `GET /reports/daily/period` | Resolves the report day without querying sales metrics. Returns `day`, `timezone`, and the UTC `start` and `end` boundaries. Accepts the same optional `day` as preview. |
| `POST /reports/daily` | Accepts `{}` or a pinned `day` from the last two completed local days so a retry can cross midnight. Demo mode also supports historical dates and a `language` override. Returns 202 when queued and 200 with the existing state for the same recipient and UTC period. The recipient comes from configuration. |
| `GET /reports/{id}` | Returns the stored delivery state, attempts, last sanitized failure category, and sent timestamp. |
| `POST /reports/{id}/retry` | Returns a failed report to the same outbox row with a new retry budget. Pending and sent reports keep their state. |

The intake workflow stores contact matches using the same SourceEvent idempotency key and contact constraints as the existing webhook path. New n8n events also record a fingerprint of the normalized input. Historical events lack the original payload, so those IDs retain their existing replay behavior. Partner payloads cannot fill in or replace existing contact fields. The LeadFlow scheduler uses a PostgreSQL advisory transaction lock to serialize reminder decisions with stage changes and final send checks. Report timestamps use UTC and local calendar boundaries use IANA time zones.
