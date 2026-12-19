# LeadFlow automation with n8n

LeadFlow collects bilingual property inquiries, rotates assignments across the sales team, and records stage changes and email deliveries. The optional n8n Community Edition profile orchestrates three business workflows. Operator Controls authenticates manual requests and forwards only report options to the business workflows. The shared failure workflow alerts the local operations inbox.

| Workflow | Trigger | Business outcome |
| --- | --- | --- |
| [Lead Intake and CRM Automation](workflows/intake.json) | Authenticated inquiry webhook | Classify and assign a new lead or return the existing match, conflict, or saved event outcome. |
| [Automated Lead Follow-up and Escalation](workflows/followup.json) | Every 15 minutes | Queue an owner reminder for a lead still in New after 24 hours. Unassigned leads remain in the assignment queue. |
| [Daily Sales Intelligence and Reporting](workflows/report.json) | 08:00 local time | Send the previous local day's activity and current pipeline priorities to management in Arabic or English. |

![Live n8n canvas for LeadFlow follow-up and escalation](screenshots/workflow-follow-up.png)

[Lead intake canvas](screenshots/workflow-intake.png) · [Daily report canvas](screenshots/workflow-report.png) · [Successful run](screenshots/execution-follow-up.png) · [Delivered reminder](screenshots/mailpit-reminder.png) · [Daily report email](screenshots/mailpit-report-en.png) · [Outage alert](screenshots/mailpit-technical-alert.png)

## Architecture

```mermaid
flowchart LR
  Partner[Inquiry source] -->|Authenticated webhook| N8N[n8n Community Edition]
  Schedule[Schedule and operator triggers] --> N8N
  N8N <-->|Scoped integration API| API[LeadFlow FastAPI]
  N8N --- NS[(Dedicated n8n volume)]
  UI[LeadFlow UI] --> API
  API --- DB[(LeadFlow PostgreSQL)]
  Worker[LeadFlow scheduler and outbox worker] --- DB
  Worker -->|SMTP| Mail[Mailpit]
  N8N -->|Technical alerts via SMTP| Mail
```

### Intake

```mermaid
flowchart LR
  A[Authenticated webhook] --> B[Normalize partner fields]
  B --> C{Required fields?}
  C -->|Missing| D[422 invalid inquiry]
  C -->|Present| E[Submit to LeadFlow]
  E --> F{API result}
  F -->|Created| G{Owner assigned?}
  G -->|Yes| H[201 with notification state]
  G -->|No| I[201 waiting for assignment]
  F -->|Duplicate or replay| J[200 saved result]
  F -->|Conflicting contact| K[409 conflict]
  F -->|Invalid contact| D
  F -->|Temporary failure| L[Wait and retry once]
  L -->|Still failing| M[503 and technical alert]
```

### Follow-up

```mermaid
flowchart LR
  A[Schedule or operator] --> B[Fetch cursor-paginated candidates]
  B --> C{Due candidates?}
  C -->|None| D[Finish]
  C -->|Present| E[Process each lead]
  E --> F{Has owner?}
  F -->|No| G[Keep in assignment queue]
  F -->|Yes| H[Recheck and claim in LeadFlow]
  H --> I[Deliver queued email and record outcome]
```

### Daily reporting

```mermaid
flowchart LR
  A[08:00 or operator] --> B[Load previous local day's metrics]
  B --> C{Deliver or preview?}
  C -->|Preview| D[Keep metrics in execution]
  C -->|Deliver| E[Claim period and recipient]
  E --> F[Render localized HTML in LeadFlow]
  F --> G[Deliver via Mailpit]
```

## Start and provision

Docker Engine or Docker Desktop with the Compose plugin runs the stack. Node.js 24 LTS runs the helper commands from the repository root.

```sh
node n8n/scripts/manage.mjs init
node n8n/scripts/manage.mjs start
```

Open [the n8n editor](http://localhost:5678) and create the owner through the setup form on first use. Then run the setup command. It imports and publishes five workflows, provisions four local credentials, and checks that the production intake webhook reaches LeadFlow contact validation over the internal network.

```sh
node n8n/scripts/manage.mjs setup
```

Run the steps separately with `manage.mjs import` and `manage.mjs publish`. The stable workflow and credential IDs make setup repeatable. Existing drafts, publications, credentials, and unrelated workflows are preserved. Setup stops on an ID or name collision. It publishes only unpublished managed workflows. Each business workflow points to the shared error workflow in its settings.

The helper uses the Server CLI against the installed 2.49.9 release. During import and publication it stops the editor and opens the same volume in a temporary maintenance container so SQLite has one writer. It restarts the editor and verifies the production webhook. `manage.mjs export` reads the installed workflows and writes a sanitized bundle to `n8n/exports/leadflow.json`. It refuses changed node parameters or wiring that need manual review. Run `manage.mjs setup --bundle` on an isolated instance to import that bundle with mapped credentials. The individual import templates are in [workflows](workflows/).

For a standard startup, run `docker compose up --build`. If switching a running profile back to standard mode, run `node n8n/scripts/manage.mjs normal`. This stops the n8n container and recreates the LeadFlow API and worker with default reminder ownership. n8n keeps its volume. The profile alone starts the editor. The helper also loads [the automation override](compose.yml), which hands off the New-lead reminder scan.

| Local service | Address |
| --- | --- |
| LeadFlow English | [127.0.0.1:3000/en](http://127.0.0.1:3000/en) |
| LeadFlow Arabic | [127.0.0.1:3000/ar](http://127.0.0.1:3000/ar) |
| FastAPI reference | [127.0.0.1:8000/docs](http://127.0.0.1:8000/docs) |
| n8n editor | [localhost:5678](http://localhost:5678) |
| Mailpit | [127.0.0.1:8025](http://127.0.0.1:8025) |

## Local credentials and timing

`manage.mjs init` creates the ignored `.automation.env` from the sanitized [environment example](../.env.example). Keep the generated `N8N_ENCRYPTION_KEY` with your volume backup. The persisted n8n volume holds its own workflow and credential database. n8n shares a dedicated bridge with FastAPI and Mailpit. PostgreSQL stays on the LeadFlow bridge. The LeadFlow API uses a separate integration bearer token scoped to `/integrations/n8n`. The inquiry webhook and control webhooks use distinct keys in the `X-LeadFlow-Key` header. Setup passes these keys to n8n over stdin and stores them as encrypted credentials. The SMTP credential points to the local Mailpit service and requires no password.

Set `N8N_HOST_PORT`, `AUTOMATION_TIMEZONE`, `AUTOMATION_REPORT_LANGUAGE`, or `AUTOMATION_REPORT_RECIPIENT` in `.automation.env`. The time zone controls both the schedule and the reporting period. The default is `Asia/Damascus`. `AUTOMATION_REMINDER_MINUTES` sets the New-lead eligibility threshold. `AUTOMATION_REMINDER_CRON` sets the schedule on first import. For an existing installation, edit the schedule node and republish. Rotate tokens through the n8n credential editor and update the matching `.automation.env` entries before recreating the services.

LeadFlow's existing bilingual Automation page shows availability and the editor link. To read publication state and saved run metadata, create a **Read only** n8n Public API key in the local editor and set `N8N_STATUS_KEY`, then rerun `manage.mjs start`. The backend exposes only workflow state and timestamps. Intake, Operator Controls and failure alerts keep no completed execution payloads. The follow-up and reporting workflows retain their business steps without the operator request headers.

For a UI import into a separate instance, import the five JSON files, assign the three Header Auth credentials and one SMTP credential to the matching nodes, and select **LeadFlow Technical Failure Alerts** as the error workflow. In Operator Controls, point the two Execute Sub-workflow nodes to the imported follow-up and reporting workflows. Change `http://api:8000` in the HTTP nodes if your instance uses another LeadFlow service address. Publish the business workflows before Operator Controls.

| n8n credential | Use | Mapping |
| --- | --- | --- |
| LeadFlow integration API | HTTP Request nodes | Header Auth with `Authorization` set to `Bearer <AUTOMATION_TOKEN>` |
| LeadFlow intake webhook | Intake webhook | Header Auth with `X-LeadFlow-Key` set to `AUTOMATION_HOOK_TOKEN` |
| LeadFlow operator webhooks | Operator Controls triggers | Header Auth with `X-LeadFlow-Key` set to `AUTOMATION_CONTROL_TOKEN` |
| LeadFlow Mailpit SMTP | Technical alert node | SMTP host `mailpit`, port `1025`, TLS and authentication disabled for the local bridge |

### Migrate legacy control workflows

The legacy follow-up and report workflows had their own control webhooks. Their saved executions may contain the old operator key. Stop the old instance, rotate `AUTOMATION_CONTROL_TOKEN`, and provision the audited workflows in a fresh n8n volume. This preserves the old volume for retention or review. If retaining the legacy instance, let the owner remove affected execution history and replace both legacy webhook triggers before publishing Operator Controls. Setup stops before modifying a catalog with legacy control routes.

## Run a demonstration

```sh
node n8n/scripts/manage.mjs sample en
node n8n/scripts/manage.mjs sample en
node n8n/scripts/manage.mjs sample ar
node n8n/scripts/manage.mjs follow-up
node n8n/scripts/manage.mjs report en
```

The sample commands send [English](examples/intake-en.json) and [Arabic](examples/intake-ar.json) inquiries. Add `--new` for a fresh synthetic identity. A direct POST to `/webhook/leadflow/intake` uses the same JSON and the intake key. The `event_id`, name, and a contact method are required. Reusing an ID with a different normalized inquiry returns HTTP 409. The partner acquisition label, interest, budget, and message map to the CRM inquiry. Source analytics use LeadFlow's stored channels of web form, CSV, and webhook.

With `AUTOMATION_HOOK_TOKEN` set in your shell, the same request can be sent directly.

```sh
curl http://localhost:5678/webhook/leadflow/intake \
  -H "X-LeadFlow-Key: $AUTOMATION_HOOK_TOKEN" \
  -H 'Content-Type: application/json' --data-binary @n8n/examples/intake-en.json
```

A new lead responds with HTTP 201 and a record ID. A successful replay returns HTTP 200 with the same ID and `replayed: true`. The response also includes the assignment and notification state. The [API contract](docs/integration.md) covers invalid input and conflict responses.

For a reminder demonstration, create a lead with an active owner and use **Automation → Advance 24 hours** in LeadFlow. Then run `follow-up` and look for the actual message in Mailpit. The LeadFlow worker rechecks the lead before sending. Moving a lead out of New cancels its pending untouched-lead reminder. If the lead becomes eligible again before delivery, the next scan requeues that same reminder. Explicitly scheduled follow-ups for open leads remain with the built-in scheduler.

The `report` command defaults to yesterday in the configured time zone. The workflow pins that date from the preview through delivery and retries. Add a previous date in `YYYY-MM-DD` form for a different demo period, and `ar` for Arabic. Use `--preview` to fetch the metrics without sending. The controls acknowledge the request immediately. Inspect the called workflow's execution or Mailpit for the result. Historical backfills and per-run language overrides require `DEMO_MODE=true`. To show both languages to the same recipient, use different dates. A period and recipient can have one report.

## Reporting definitions

| Area | Definition |
| --- | --- |
| Daily activity | Created leads and distinct leads entering each named stage inside the half-open local calendar day. One lead can appear in multiple stage counts. |
| Source and agent breakdowns | Leads created that day, grouped by saved source and current assigned agent, including unassigned. |
| Current pipeline | Open leads, open unassigned leads, due scheduled follow-ups, and overdue leads as of the LeadFlow workspace clock. Overdue uses the dashboard rule. |
| Cumulative conversion | Current Won leads divided by all leads. The report displays a dash when the denominator is zero. |

## Failures and recovery

HTTP requests time out after 3.5 seconds and retry once after two seconds for transport failures, HTTP 408, 429, and 5xx. Validation and other permanent HTTP responses take the corresponding error or business route. Resubmit a temporarily failed inquiry using the same `event_id`. Contact conflicts stay visible in LeadFlow for operator review. The workflows send technical alerts with workflow and execution references through Mailpit.

Check **Notifications** in LeadFlow for assignment and follow-up SMTP attempts. After Mailpit recovers, retry failed items from that screen. Report delivery retries automatically up to three attempts with 30- and 60-second delays. If it exhausts retries, use `POST /integrations/n8n/reports/{id}/retry` with the integration bearer token. Report status is available at `GET /integrations/n8n/reports/{id}`. The [integration reference](docs/integration.md) lists the API contracts.

For a 404 on a production webhook, verify that the workflow is published and use `/webhook/`, then rerun `manage.mjs publish`. For a 403, check the intake or control credential selected by that trigger. If the editor is healthy and LeadFlow returns a reminder ownership conflict, start with the automation helper so the API and worker use the automation override. While n8n is down, new reminders are picked up when its scan returns or after switching back to standard mode.

## Publish workflow updates

Use the [separate publication checkout](../docs/publishing.md). Keep generated credentials, database volumes, raw instance exports and execution data local. For the built-in catalog, update the generator in `scripts/workflows.mjs`, regenerate the exports from the repository root, and review the resulting JSON changes.

```sh
node n8n/scripts/workflows.mjs
node n8n/tests/workflows.mjs
```

For layout-only edits made in the editor, `node n8n/scripts/manage.mjs export` writes an ignored sanitized bundle. Use `setup --bundle` to validate it in an isolated n8n volume. Business behavior changes belong in the reviewed templates and must be retested after import. Only the five credential-free workflow files in [workflows](workflows/) are distributed.

## Verification

Run the live suite against a disposable Compose project. The usual loopback ports must be free because this project uses the same local addresses. In PowerShell, set `$env:LEADFLOW_COMPOSE_PROJECT = 'leadflow-automation-demo'`. In a POSIX shell, run `export LEADFLOW_COMPOSE_PROJECT=leadflow-automation-demo`.

```sh
node n8n/scripts/manage.mjs start
# Finish owner creation the first time this project starts.
node n8n/scripts/manage.mjs setup
node n8n/scripts/manage.mjs test --infrastructure
node n8n/scripts/manage.mjs reset-demo
```

The live suite exercises production webhooks, PostgreSQL records, a three-page reminder scan, SMTP recovery, and both email templates. Set `DEMO_SEED=false` before starting a fresh project to exercise reports against a completely empty workspace and then a workspace with leads and zero conversions. Add `--infrastructure` to exercise service restarts, API timeouts, outage recovery, and startup without n8n. Set the optional read-only `N8N_STATUS_KEY` to include the saved-execution credential check. Reset replaces this project's CRM demo records and simulated inbox while preserving n8n. See the [walkthrough](../docs/demo-script.md) and [screenshots](screenshots/).

## Known limitations

The demo is loopback-only, uses one local team, and delivers to Mailpit. A lost SMTP acknowledgement after message acceptance can require operator investigation. The stable Message-ID allows Mailpit to discard duplicate SMTP submissions. Reports summarize the day at execution time and use current ownership for the agent breakdown. When no catch-up execution has been configured, an outage at report time requires a manual run.

Release and CLI references. [n8n 2.49.9 release](https://github.com/n8n-io/n8n/releases/tag/n8n%402.49.9), [Server CLI](https://docs.n8n.io/hosting/cli-commands/), [n8n 2.x migration notes](https://docs.n8n.io/changelog/v20-breaking-changes/), [Schedule Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.scheduletrigger/).
