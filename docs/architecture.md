# LeadFlow architecture

LeadFlow runs as a single sales workspace. Next.js serves the bilingual UI and forwards same-origin `/api/*` requests to FastAPI. Webhook senders call FastAPI directly. PostgreSQL stores workflow state, and a separate scheduler sends messages to the simulated Mailpit inbox.

```mermaid
flowchart LR
    Operator["Sales coordinator"] --> UI["Next.js workspace<br/>English and Arabic"]
    UI -->|"Form, CSV, pipeline and reporting"| API["FastAPI"]
    Sender["Webhook sender"] -->|"Bearer token and event ID"| API
    API --> Intake["Shared intake service"]
    API --> DB[("PostgreSQL")]
    Intake -->|"Lead, history and outbox transaction"| DB
    Worker["APScheduler worker"] <-->|"Due work and delivery attempts"| DB
    Worker -->|"SMTP"| Inbox["Mailpit"]
```

## Intake and assignment

1. Pydantic validates contact data from the form, CSV or webhook. Intake normalizes email and international phone numbers before matching either field.
2. A match can backfill a missing contact field on the existing lead. When email and phone match separate records, intake records a conflict for manual review and preserves both leads.
3. Editable English and Arabic keywords classify new inquiries as sales, rental or other. A persistent round-robin cursor selects among active agents. Leads enter the unassigned queue when no agent is active.
4. An advisory transaction lock serializes contact writes and cursor updates. Unique indexes enforce normalized contact identity and webhook event identity. The lead, source event, activity history and assignment email record commit together. CSV imports commit each row independently so valid rows survive invalid ones.

## Database

| Table | Responsibility |
| --- | --- |
| `workspace` | Routing rules, rotation cursor and demo clock offset |
| `agents` | Owners and active status |
| `leads` | Normalized contacts, inquiry, stage, owner and follow-up time |
| `source_events` | Intake outcomes, webhook replay identity and contact conflicts |
| `activities` | Lead creation, assignment, stage and follow-up history |
| `notifications`, `delivery_attempts` | Durable outbound messages and attempt history |

Alembic applies migrations on API startup. Stored timestamps are UTC. Reports use the same source, owner and inclusive UTC creation-date filters for unique lead counts, overdue counts and win rate. Win rate divides won leads by all leads in the filtered set. The trend defaults to the latest 30 days when date filters are absent.

## Reminder and delivery reliability

- The scheduler takes a PostgreSQL session lock to prevent parallel workers. If it loses its database connection, it exits and Compose restarts it.
- It queues a 24-hour reminder for assigned leads still in New and separately handles explicitly scheduled follow-ups for open leads. Unique keys guard against scheduling the same occurrence twice.
- The worker locks a delivery row while sending. SMTP failures are recorded and the coordinator can retry the same message from Notifications. Changes to stage or follow-up can cancel obsolete unsent messages and preserve the attempt history.
- Mailpit deduplicates stable Message-IDs in the demo. This protects the simulated inbox if it accepts a message before the worker records delivery in PostgreSQL.

See the [case study](case-study.md) for verified scenarios and scope.
