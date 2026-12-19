# LeadFlow

An automated bilingual CRM for capturing leads, managing sales pipelines and orchestrating business workflows with n8n. Built by Anis at **ProFlow Tech** as an independent portfolio demonstration with synthetic GCC property inquiries.

![Next.js](https://img.shields.io/badge/Next.js-16-20282b)
![FastAPI](https://img.shields.io/badge/FastAPI-Python-14665d)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-30628a)
![n8n](https://img.shields.io/badge/n8n-2.49.9-d74963)
[![CI](https://github.com/anis-alkhatib-lab/leadflow/actions/workflows/ci.yml/badge.svg)](https://github.com/anis-alkhatib-lab/leadflow/actions/workflows/ci.yml)

![LeadFlow English dashboard showing pipeline conversion, overdue leads and acquisition channels](docs/screenshots/overview-en.png)

Small sales teams often receive the same inquiry through several channels. LeadFlow gives the coordinator one record, a clear owner, and an activity history. n8n connects external inquiry sources, schedules follow-ups, and delivers a daily view of sales activity to management.

[Watch the 90-second walkthrough](docs/leadflow-n8n-demo.mp4?raw=true)

## n8n automation

The optional profile runs three business workflows, with supporting workflows for [operator controls](n8n/workflows/control.json) and [technical failure alerts](n8n/workflows/errors.json).

| Workflow | Trigger | Business purpose | Main actions | Output |
| --- | --- | --- | --- | --- |
| [Lead Intake and CRM Automation](n8n/workflows/intake.json) | Authenticated inquiry webhook | Route partner inquiries to sales | Normalize partner fields, submit to LeadFlow, and route the result | New lead and assignment status, existing match, replay, or conflict |
| [Automated Lead Follow-up and Escalation](n8n/workflows/followup.json) | Every 15 minutes or operator request | Surface unattended inquiries | Scan eligible New leads, keep unassigned leads in the queue, and claim one reminder per eligible lead | Owner reminder delivered through Mailpit |
| [Daily Sales Intelligence and Reporting](n8n/workflows/report.json) | 08:00 local time or operator request | Give managers a daily view of activity and priorities | Read the prior local day's activity and current pipeline metrics, then preview or queue a localized report | English or Arabic HTML email in Mailpit, or metrics in a preview execution |

![Published Lead Intake and CRM Automation workflow in n8n](n8n/screenshots/workflow-intake.png)

[Follow-up workflow](n8n/screenshots/workflow-follow-up.png) · [Daily reporting workflow](n8n/screenshots/workflow-report.png) · [Successful execution](n8n/screenshots/execution-follow-up.png) · [Delivered sales report](n8n/screenshots/mailpit-report-en.png) · [Automation setup and troubleshooting](n8n/README.md)

## CRM workspace

- Capture inquiries from the bilingual form, CSV or webhook. CSV feedback shows created, duplicate and rejected rows.
- Match on normalized email or international phone. A split contact match goes to the conflict queue. Replayed webhook IDs return the original result.
- Categorize leads with editable English and Arabic routing rules. Rotate assignments across active agents or leave leads in the unassigned queue.
- Move leads through New, Contacted, Qualified, Won and Lost with drag-and-drop or a stage selector. Review the saved activity history and schedule follow-up.
- Filter dashboard totals, overdue leads and conversion by source, date and owner. Use the same workspace in English or Arabic RTL on desktop and mobile.
- See assignment and reminder delivery attempts, retry failed items, and monitor the optional n8n integration from the Automation page.

| Pipeline | Lead details and activity |
| --- | --- |
| ![Populated English sales pipeline](docs/screenshots/pipeline-en.png) | ![Lead details with assignment and stage history](docs/screenshots/lead-details.png) |
| **Arabic RTL pipeline** | **Mobile workspace** |
| ![Arabic right-to-left pipeline](docs/screenshots/pipeline-ar.png) | [English mobile](docs/screenshots/mobile-en.png) · [Arabic mobile](docs/screenshots/mobile-ar.png) |

[Lead management](docs/screenshots/leads-en.png) · [CSV import results](docs/screenshots/csv-import.png) · [Agent assignment](docs/screenshots/automated-assignment.png) · [Automation management](n8n/screenshots/leadflow-automation-en.png)

## Architecture

```mermaid
flowchart LR
  Coordinator["Sales coordinator"] --> UI["Next.js workspace / English and Arabic"]
  UI -->|"Same-origin API proxy"| API["FastAPI / intake, routing, pipeline and metrics"]
  Partner["Inquiry source"] -->|"Direct webhook"| API
  Partner -->|"Partner webhook"| N8N["Optional n8n / webhook and schedules"]
  N8N -->|"Authenticated integration API"| API
  API --> DB[("PostgreSQL / leads, activity and outbox")]
  Worker["APScheduler / follow-ups and outbox"] <-->|"Claim and record delivery"| DB
  Worker -->|"CRM email via SMTP"| Mailpit["Mailpit / local inbox"]
  N8N -->|"Technical alerts via SMTP"| Mailpit
  N8N --> State[("Dedicated n8n volume")]
```

Next.js and TypeScript provide the workspace. FastAPI applies shared intake rules across all channels. PostgreSQL, SQLAlchemy and Alembic persist records and migrations. An APScheduler worker delivers CRM email in both modes. n8n owns the untouched-New reminder scan only when automation is enabled. Database constraints, transaction locking and outbox claims protect lead identity, assignments and repeat sends. See [architecture and failure recovery](docs/architecture.md).

## Run locally

Requires Docker Engine or Docker Desktop with Compose. Node.js 24 LTS is needed for the n8n helpers and browser tests.

```sh
docker compose config --quiet
docker compose up --build --detach --wait
```

| Service | Address |
| --- | --- |
| CRM | [English](http://127.0.0.1:3000/en) · [Arabic](http://127.0.0.1:3000/ar) |
| API | [FastAPI reference](http://127.0.0.1:8000/docs) |
| Mail | [Mailpit inbox](http://127.0.0.1:8025) |
| Automation profile | [n8n editor](http://localhost:5678) |

Compose migrates PostgreSQL and seeds 150 synthetic leads and five agents on first boot. Copy [`.env.example`](.env.example) to `.env` only if you need to override local defaults. Upload the [sample CSV](frontend/public/sample-leads.csv) on a fresh seed to see eight created leads, one duplicate and one rejection. The direct webhook has [English](frontend/public/webhook-en.json) and [Arabic](frontend/public/webhook-ar.json) examples.

### Enable n8n

```sh
node n8n/scripts/manage.mjs init
node n8n/scripts/manage.mjs start
# Create the local owner in the n8n editor, then provision the workflows.
node n8n/scripts/manage.mjs setup
node n8n/scripts/manage.mjs sample en
node n8n/scripts/manage.mjs sample en
```

The second call returns the stored outcome. Use the **Automation** page to advance the demo clock 24 hours, then run `node n8n/scripts/manage.mjs follow-up`. Run `node n8n/scripts/manage.mjs report en` for the previous local day. Observe the actual delivery in Mailpit. The [automation guide](n8n/README.md) includes manual import, credential mapping and reporting options. Use `node n8n/scripts/manage.mjs normal` to return reminder scheduling to LeadFlow.

<details>
<summary>Seed, reset and test commands</summary>

Seed an empty workspace with `docker compose exec -T api python -m app.demo seed`. The following reset replaces local CRM records and clears Mailpit. Run it on a disposable standard-mode workspace.

```sh
docker compose stop scheduler
docker compose exec -T api python -m app.demo reset --clear-mail
docker compose start scheduler
```

With the standard stack up, create a dedicated test database once. Pytest migrates and clears that database between cases.

```sh
docker compose exec -T db createdb -U leadflow leadflow_test
docker compose run --rm --no-deps api sh -ec 'export DATABASE_URL=${DATABASE_URL%/*}/leadflow_test; python -m pytest -q'
docker compose exec -T api ruff check
docker compose exec -T api ruff format --check
docker compose exec -T api alembic check

cd frontend
npm ci
npx playwright install chromium
npm run typecheck
npm run lint
npm run build
npm run test:e2e
```

The browser tests write synthetic records, change the demo clock and temporarily stop Mailpit. Use a disposable workspace. For another Compose project, set `COMPOSE_PROJECT_NAME` for Playwright. [Run the live n8n tests](n8n/README.md#verification).

</details>

## Portfolio notes

[Business case study](docs/case-study.md) · [Architecture](docs/architecture.md) · [90-second demo script](docs/demo-script.md) · [Publication procedure](docs/publishing.md)

LeadFlow is a loopback-only, single-team demonstration. The workspace assumes a trusted operator. It uses a simulated inbox and has no tenant isolation, public deployment or live email integration. Report delivery is local, with one report per date and recipient. See the [automation limitations](n8n/README.md#known-limitations).

**Anis · ProFlow Tech**

CRM development, workflow automation, API integrations and full-stack applications.
