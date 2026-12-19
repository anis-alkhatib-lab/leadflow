# LeadFlow architecture

Next.js serves the English and Arabic workspace and forwards same-origin `/api/*` requests to FastAPI. Web forms, CSV and direct webhooks use the same domain rules. The optional n8n profile sends partner inquiries and scheduled operator work to a dedicated authenticated integration API. [System diagram](../README.md#architecture)

## Durable workspace state

| PostgreSQL records | Responsibility |
| --- | --- |
| `workspace`, `agents` | Routing rules, rotation cursor, demo-clock offset and assignment roster |
| `leads`, `source_events` | Normalized contacts, inquiries, stages, owners, replay fingerprints and conflict records |
| `activities` | Lead creation, assignment, stage and follow-up history |
| `notifications`, `delivery_attempts` | CRM email outbox, send results and delivery history |
| `sales_reports` | Collected metrics, recipient and period claims, localized content and delivery state |

Alembic migrates PostgreSQL on API startup. LeadFlow stores timestamps in UTC and builds daily report boundaries from the configured time zone. The dashboard filters by source, owner and UTC creation dates. Conversion is Won leads divided by all leads in the selected scope.

## Intake, matching and assignment

1. FastAPI validates a name and a contact method. It trims and lowercases email and normalizes international phone numbers. A duplicate may fill missing contact information on the existing lead. When two contact fields identify two different leads, the conflict queue preserves both for review.
2. A source event ID identifies a webhook replay. n8n intake also checks a fingerprint of the normalized payload and rejects changed payloads that reuse an event ID.
3. Editable keywords classify inquiries as sales, rental or other. A persistent cursor rotates assignments among active agents and keeps leads without an available agent in the assignment queue.
4. Database constraints and a transaction lock protect contact writes and cursor updates. The lead, event, activity and assignment outbox commit together. CSV imports commit each row independently so valid rows survive invalid ones.

## Background processing and ownership

| Work | Standard mode | Automation mode |
| --- | --- | --- |
| Untouched New lead reminder | APScheduler scans and queues eligible leads | n8n scans and asks FastAPI to recheck and claim each reminder |
| Explicitly scheduled follow-up for an open lead | APScheduler | APScheduler |
| Assignment, reminder and report SMTP delivery | LeadFlow outbox | LeadFlow outbox |
| Daily management report | — | n8n triggers collection and delivery through FastAPI |
| Technical workflow alerts | — | n8n sends a short execution reference directly to Mailpit |

The scheduler holds a PostgreSQL session lock to prevent parallel workers. When n8n owns the untouched-New scan, the built-in scan is disabled and the integration checks ownership before accepting reminder claims. The worker rechecks state at delivery. Moving a lead out of New cancels an unsent reminder. An eligible lead that reopens can reuse the cancelled record.

n8n persists its published workflows, encrypted credentials and configured execution history in a dedicated local volume. It shares a Compose network with FastAPI and Mailpit. PostgreSQL stays on the core network. The optional read-only n8n API key supplies publication and execution summaries to the Automation screen.

## Delivery and recovery

LeadFlow locks an outbox item while delivering. Assignment and reminder SMTP failures are visible in Notifications and can be retried after Mailpit recovers. Reports retry automatically up to three total attempts, and an operator can retry an exhausted report by ID. Mailpit uses stable Message-IDs to deduplicate local SMTP submissions.

The intake workflow retries temporary HTTP failures once and reuses the event ID. The controls pass only report options to business workflows, and intake and operator runs discard saved execution payloads. An API outage can trigger the technical alert and a retryable response. After recovery, the same event can safely be resubmitted. [Automation recovery and API contracts](../n8n/README.md#failures-and-recovery)
