# LeadFlow

**Route every property inquiry to an owner and see which leads still need a response.** LeadFlow gives sales teams one CRM workspace for web forms, spreadsheets and webhook leads. Coordinators can work in English or Arabic on the same pipeline.

![Next.js](https://img.shields.io/badge/Next.js-16-20242b) ![TypeScript](https://img.shields.io/badge/TypeScript-5.9-275b86) ![FastAPI](https://img.shields.io/badge/FastAPI-Python-07766b) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-365a7c)

![LeadFlow overview showing lead counts, overdue inquiries, win rate and intake sources](docs/screenshots/overview-en.png)

[Watch the 88-second walkthrough](https://github.com/anis-alkhatib-lab/leadflow/releases/tag/v1.0.0) · [Run locally](#run-locally) · [Case study](docs/case-study.md)

## From inquiry to follow-up

When buyers reach out through several channels, coordinators need to recognize repeat contacts, assign a clear owner, and catch leads that are waiting for a response. LeadFlow applies the same intake rules to all three channels and carries each lead through assignment, follow-up, and closed stages.

- **Intake and deduplication.** Submit a form, import a UTF-8 CSV with row-level outcomes, or send an authenticated JSON webhook. Matching email or phone links to existing leads. Split matches enter a review queue.
- **Automated routing.** Editable Arabic and English keywords classify inquiries. A round-robin assigns new leads to active agents and holds them in an unassigned queue when no one is active.
- **Bilingual pipeline.** Move a lead from New to Contacted, Qualified, Won or Lost using drag-and-drop or a keyboard-accessible selector. The lead detail view records each transition.
- **Follow-up and reporting.** Review assignment and reminder deliveries, retry failures, schedule follow-ups and filter the dashboard by source, owner and date.

## Screenshots

| Sales pipeline | Lead details and activity |
| --- | --- |
| ![English pipeline with all five stages](docs/screenshots/pipeline-en.png) | ![Lead details with assigned owner and stage history](docs/screenshots/lead-details.png) |
| **CSV import results** | **Assignment and reminder delivery history** |
| ![CSV import with created, duplicate and rejected outcomes](docs/screenshots/csv-import.png) | ![Notifications with delivered assignments and reminders](docs/screenshots/automated-assignment.png) |
| **Arabic right-to-left pipeline** | **Mobile workspace** |
| ![Arabic pipeline with New on the right](docs/screenshots/pipeline-ar.png) | <img src="docs/screenshots/mobile-en.png" alt="LeadFlow overview on a mobile viewport" width="260"> |

[Arabic mobile screenshot](docs/screenshots/mobile-ar.png) · [Walkthrough script](docs/demo-script.md)

## Architecture

```mermaid
flowchart LR
    UI["Next.js workspace<br/>English and Arabic"] --> API["FastAPI intake and pipeline"]
    Webhook["JSON webhook sender"] --> API
    API --> DB[("PostgreSQL")]
    DB <--> Worker["APScheduler"]
    Worker --> Mail["Mailpit"]
```

The UI uses Next.js, TypeScript, next-intl, TanStack Query and Recharts. The backend uses Python, FastAPI, SQLAlchemy, PostgreSQL and Alembic. Docker Compose starts the production frontend build, API, database, scheduler and local mail inbox as separate services.

Intake saves leads, routing state and assignment notifications in one database transaction. Contact constraints and webhook event IDs protect retries and concurrent submissions. The scheduler records delivery attempts so a temporary SMTP outage can be recovered from the workspace. See the [architecture notes](docs/architecture.md) for the database and delivery design.

## Verified behavior

| Scenario | Observed result |
| --- | --- |
| Ten-row CSV with mixed results | Eight leads created, one duplicate matched, one row rejected |
| Two scheduler runs at hour 24 | One reminder for an assigned New lead, zero for the Contacted lead |
| Four leads routed to two active agents | Two assignments per agent |
| One win among four filtered leads | 25% win rate, with stage and history persisted after reload |
| Mailpit stopped, then restarted | One saved lead and one assignment delivered after retry |

These are workflow checks using synthetic data. See [Tests and build](#tests-and-build) to reproduce them.

## Run locally

Requires Docker Desktop or Docker Engine with Docker Compose V2. Run from the repository root.

```sh
docker compose config --quiet
docker compose up --build --wait
```

| Service | Address |
| --- | --- |
| English workspace | [127.0.0.1:3000/en](http://127.0.0.1:3000/en) |
| Arabic workspace | [127.0.0.1:3000/ar](http://127.0.0.1:3000/ar) |
| API reference | [127.0.0.1:8000/docs](http://127.0.0.1:8000/docs) |
| Simulated inbox | [127.0.0.1:8025](http://127.0.0.1:8025) |

The API applies the migrations and loads 150 synthetic leads and five agents on first boot. PostgreSQL and Mailpit use named volumes. Use `docker compose down` to stop the stack and retain the demo data.

Copy [`.env.example`](.env.example) to `.env` when you need local overrides.

| Variable | Purpose | Default |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Local database password. Use a URL-safe value. | `leadflow-local` |
| `WEBHOOK_TOKEN` | Bearer token for the local intake endpoint | `leadflow-local-demo` |
| `DEMO_MODE` | Enables the demo clock controls | `true` |
| `DEMO_SEED` | Adds synthetic data on initialization | `true` |

### Seed and reset

To seed an empty workspace, run `docker compose exec -T api python -m app.demo seed`. These commands replace all records and clear the simulated inbox. Use them on a disposable demo workspace.

```sh
docker compose stop scheduler
docker compose exec -T api python -m app.demo reset --clear-mail
docker compose start scheduler
```

### Try intake

- Upload the [sample CSV](frontend/public/sample-leads.csv) from **CSV import**. Use UTF-8. An optional `follow_up_at` value must include a timezone in ISO 8601 format.
- Send the [English request](frontend/public/webhook-en.json) or [Arabic request](frontend/public/webhook-ar.json) to FastAPI. In Windows PowerShell, set `$LEADFLOW_DEMO_TOKEN = 'leadflow-local-demo'` and use `curl.exe` for the request. Use your configured token if you changed it locally.

```sh
LEADFLOW_DEMO_TOKEN=leadflow-local-demo
curl -X POST http://127.0.0.1:8000/webhooks/leads -H "Authorization: Bearer ${LEADFLOW_DEMO_TOKEN}" -H "Content-Type: application/json" --data-binary "@frontend/public/webhook-en.json"
```

Replay the original `event_id` to receive the recorded outcome.

## Tests and build

With the stack running, create the dedicated test database once. The test suite migrates and clears that database between cases.

```sh
docker compose exec -T db createdb -U leadflow leadflow_test
docker compose run --rm --no-deps api sh -ec 'export DATABASE_URL=${DATABASE_URL%/*}/leadflow_test; python -m pytest -q'
docker compose exec -T api ruff check
docker compose exec -T api ruff format --check
docker compose exec -T api alembic check
```

With Node.js 24 LTS installed, run the frontend checks. On Linux, add `--with-deps` to the Playwright install command when system browser dependencies are missing.

```sh
cd frontend
npm ci
npx playwright install chromium
npm run typecheck
npm run lint
npm run build
npm run test:e2e
```

Playwright targets the running Compose stack. It creates synthetic records, adjusts the demo clock and temporarily stops Mailpit. Run it against a disposable workspace and use the reset commands afterward. To regenerate the base screenshots or record the walkthrough, run `npm run demo:capture` or `npm run demo:capture -- --record` from `frontend/` after resetting the demo.

## Scope

LeadFlow is an independent portfolio demonstration for a single trusted local team. The UI, API and inbox bind to loopback. The workspace has no user sign-in, tenant isolation, live CRM sync or production email delivery.

## Author

**Anis Alkhatib, ProFlow Tech**

Business automation, API integrations, document processing and full-stack development. [GitHub profile](https://github.com/anis-alkhatib-lab)
