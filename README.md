# LeadFlow

LeadFlow is an English and Arabic sales workspace for GCC real estate teams. It brings property inquiries into one pipeline, matches duplicate contacts, assigns leads to agents and reminds owners when a lead has been in **New** for 24 hours.

[Open the live demo](https://leadflow-portfolio-demo-no-team-26ce.vercel.app) to browse the dashboard, follow-up queue, and 150 synthetic leads in English or Arabic. The shared demo is read-only. The first request after inactivity may take about a minute while the API starts.

[Quick start](#quick-start) · [Try the demo](#try-the-demo) · [Reset the demo](#reset-the-demo) · [Project guides](#project-guides)

[![LeadFlow desktop overview](docs/screenshots/overview-en.png)](docs/screenshots/overview-en.png)

[Watch the demo](docs/leadflow-demo.webm) · [Arabic pipeline](docs/screenshots/pipeline-ar.png) · [English mobile](docs/screenshots/mobile-en.png) · [Arabic mobile](docs/screenshots/mobile-ar.png)

## Quick start

With Docker running, open a terminal in the repository root and run:

```sh
docker compose config --quiet
docker compose up --build
```

The first startup creates 150 synthetic leads and five agents. The demo runs locally with the default settings. To override them, copy `.env.example` to `.env`.

| Open | What you can do |
| --- | --- |
| [English workspace](http://127.0.0.1:3000/en) | View the pipeline and follow-up queue |
| [Arabic workspace](http://127.0.0.1:3000/ar) | Try the right-to-left layout |
| [Mailpit inbox](http://127.0.0.1:8025) | Read assignment and reminder emails |
| [API reference](http://127.0.0.1:8000/docs) | Explore the API endpoints |

## Try the demo

1. Open **Intake** and add a lead with the web form, or upload the [sample CSV](frontend/public/sample-leads.csv). On a fresh seed, the CSV creates eight leads, matches one duplicate and rejects one row.
2. Open **Pipeline** to move a lead to its next stage and review its history.
3. Open **Automation** to move the demo clock ahead by 24 hours. Check the follow-up queue and Mailpit for overdue leads and owner reminders. You can restore real time from the same screen.

<details>
<summary>Submit an inquiry by webhook</summary>

Use the [English JSON sample](frontend/public/webhook-en.json) or the [Arabic JSON sample](frontend/public/webhook-ar.json). In Windows PowerShell, use `curl.exe`.

```sh
curl -X POST http://127.0.0.1:8000/webhooks/leads -H "Authorization: Bearer leadflow-local-demo" -H "Content-Type: application/json" --data-binary "@frontend/public/webhook-en.json"
```

If you changed the demo token, use your configured `WEBHOOK_TOKEN`. Reusing the same `event_id` returns the stored outcome. Review contact conflicts from CSV imports and webhook requests in **Intake**.

</details>

## Reset the demo

This replaces workspace records with the synthetic dataset and clears the simulated inbox.

```sh
docker compose stop scheduler
docker compose exec api python -m app.demo reset --clear-mail
docker compose start scheduler
```

To seed an empty workspace, run `docker compose exec api python -m app.demo seed`.

## Project guides

| Guide | What it covers |
| --- | --- |
| [Architecture](docs/architecture.md) | Next.js frontend, FastAPI backend, PostgreSQL and the reminder scheduler |
| [Testing](docs/testing.md) | Backend tests, frontend checks and Playwright |
| [Upgrading](docs/upgrade.md) | Backups, database migration and recovery |
| [Optional n8n automation](n8n/README.md) | Partner intake, bilingual sales reports and technical alerts |
| [Demo walkthrough](docs/demo.md) | A 90-second tour of the workspace |
