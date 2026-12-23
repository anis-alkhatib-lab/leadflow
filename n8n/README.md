# LeadFlow automation with n8n

LeadFlow collects bilingual property inquiries, rotates assignments across the sales team, and records stage changes and email deliveries. The optional n8n Community Edition profile orchestrates partner intake and daily reporting. Operator Controls authenticates manual report requests and passes report options to the reporting workflow. The built-in LeadFlow scheduler owns 24-hour reminders in both profiles. The shared failure workflow alerts the local operations inbox.

| Workflow | Trigger | Business outcome |
| --- | --- | --- |
| Lead Intake and CRM Automation | Authenticated inquiry webhook | Classify and assign a new lead or return the existing match, conflict, or saved event outcome. |
| Daily Sales Intelligence and Reporting | 08:00 local time | Send the previous local day's activity and current pipeline priorities to management in Arabic or English. |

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
  E --> F{Retryable failure?}
  F -->|Yes| G[Wait and retry once]
  F -->|No| H{Final API result}
  G --> H
  H -->|Created, duplicate, replay or conflict| I[Return LeadFlow status and body]
  H -->|Invalid contact| J[422 invalid contact]
  H -->|Retry exhausted| K[503 and technical alert]
  H -->|Permanent integration failure| L[502 and technical alert]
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

Docker Engine or Docker Desktop with the Compose plugin runs the stack. Node.js 24 LTS runs the helper commands from the repository root. If you already have the n8n reminder workflow installed, follow the [cutover steps](#upgrade-an-audited-installation-to-leadflow-reminders).

```sh
node n8n/scripts/manage.mjs init
node n8n/scripts/manage.mjs start
```

Open [the n8n editor](http://localhost:5678) and create the owner through the setup form on first use. Then run the setup command. It imports and publishes four workflows, provisions four local credentials, and checks that the production intake webhook reaches LeadFlow contact validation over the internal network.

```sh
node n8n/scripts/manage.mjs setup
```

Setup checks the managed drafts and published graphs, workflow identities, credential bindings, and project access before writing. It recognizes the audited predecessor, retains existing node positions and installed IDs, and leaves encrypted credentials and workflow history in place. It stops on unrecognized structural edits or identity collisions. The daily report publishes before Operator Controls so the control can call it in the same project.

Use `manage.mjs import` and `manage.mjs publish` to run the steps separately. Import leaves n8n stopped. After a successful publication, the helper starts the editor and checks the intake webhook. If setup is interrupted, rerun `manage.mjs setup` to verify the current state and complete publication. A completed rerun makes no workflow or credential changes.

The helper stops the editor for imports and publication and uses the pinned 2.49.9 Server CLI for both. `manage.mjs preflight` reads the saved graphs and project access from the companion's SQLite volume while the editor is running or stopped. `manage.mjs export` reads the installed workflows and writes a sanitized bundle to `n8n/exports/leadflow.json`. It refuses changed node parameters or wiring that need manual review. Run `manage.mjs setup --bundle` on an isolated instance to import that bundle with mapped credentials. The individual import templates are in [workflows](workflows/).

For a standard startup, run `docker compose up --build`. If switching a running profile back to standard mode, run `node n8n/scripts/manage.mjs normal`. This stops n8n and runs the standard LeadFlow services. n8n keeps its volume. The profile alone starts the editor. The helper also loads [the automation override](compose.yml) to connect the companion to the integration API.

| Local service | Address |
| --- | --- |
| LeadFlow English | [127.0.0.1:3000/en](http://127.0.0.1:3000/en) |
| LeadFlow Arabic | [127.0.0.1:3000/ar](http://127.0.0.1:3000/ar) |
| FastAPI reference | [127.0.0.1:8000/docs](http://127.0.0.1:8000/docs) |
| n8n editor | [localhost:5678](http://localhost:5678) |
| Mailpit | [127.0.0.1:8025](http://127.0.0.1:8025) |

## Local credentials and timing

`manage.mjs init` creates the ignored `.automation.env` from the sanitized [environment example](../.env.example). Keep the generated `N8N_ENCRYPTION_KEY` with your volume backup. The persisted n8n volume holds its own workflow and credential database. n8n shares a dedicated bridge with FastAPI and Mailpit. PostgreSQL stays on the LeadFlow bridge. The LeadFlow API uses a separate integration bearer token scoped to `/integrations/n8n`. The inquiry webhook and control webhooks use distinct keys in the `X-LeadFlow-Key` header. Setup passes these keys to n8n over stdin and stores them as encrypted credentials. The SMTP credential points to the local Mailpit service and requires no password.

Set `N8N_HOST_PORT`, `AUTOMATION_TIMEZONE`, `AUTOMATION_REPORT_LANGUAGE`, or `AUTOMATION_REPORT_RECIPIENT` in `.automation.env`. The time zone controls both the schedule and the reporting period. The default is `Asia/Damascus`. Rotate tokens through the n8n credential editor and update the matching `.automation.env` entries before recreating the services.

LeadFlow's existing bilingual Automation page shows availability and the editor link. To read publication state and saved run metadata, create a **Read only** n8n Public API key in the local editor and set `N8N_STATUS_KEY`, then rerun `manage.mjs start`. The backend exposes only workflow state and timestamps. Intake, Operator Controls and failure alerts keep no completed execution payloads. The reporting workflow retains its execution steps.

For a UI import into a separate instance, import the four JSON files, assign the three Header Auth credentials and one SMTP credential to the matching nodes, and select **LeadFlow Technical Failure Alerts** as the error workflow. In Operator Controls, point Execute Sub-workflow to the imported reporting workflow. Change `http://api:8000` in the HTTP nodes if your instance uses another LeadFlow service address. Publish the business workflows before Operator Controls.

### Upgrade an audited installation to LeadFlow reminders

Record the old release, the Alembic revision, and the installed workflows. Use the same Compose project, named volumes and local overrides throughout. Before the maintenance window, run this check from the upgraded checkout against the existing companion. Resolve any workflow, credential or project access error before scheduling the cutover.

```sh
node n8n/scripts/manage.mjs preflight
```

During the maintenance window, gate intake and production webhooks, then run this command from the old checkout.

```sh
docker compose -f docker-compose.yml -f n8n/compose.yml --env-file .automation.env --profile automation stop n8n api scheduler
```

Back up PostgreSQL and the entire stopped n8n volume in the same maintenance window. Keep the matching Compose configuration, `.automation.env` and `N8N_ENCRYPTION_KEY` with the backup. Restrict access to those copies.

From the upgraded checkout, repeat preflight after stopping the old services and completing the backup to check for any changes since the online check. Resolve any workflow, credential or project access error before continuing. Import unpublishes the retired reminder workflow in place, retains its history and prepares the supported workflow drafts.

```sh
node n8n/scripts/manage.mjs preflight
node n8n/scripts/manage.mjs import
docker compose -f docker-compose.yml -f n8n/compose.yml --env-file .automation.env --profile automation build api
docker compose -f docker-compose.yml -f n8n/compose.yml --env-file .automation.env --profile automation run --rm --no-deps api alembic upgrade head
docker compose -f docker-compose.yml -f n8n/compose.yml --env-file .automation.env --profile automation up -d --wait api
docker compose -f docker-compose.yml -f n8n/compose.yml --env-file .automation.env --profile automation exec -T api alembic current
docker compose -f docker-compose.yml -f n8n/compose.yml --env-file .automation.env --profile automation up --build -d scheduler frontend
```

Add `--env-file .env` before `--env-file .automation.env` if you use a separate base environment file. Set `LEADFLOW_COMPOSE_PROJECT` for the helper and pass the same project with `-p` to the Compose commands when you use a named project.

With n8n stopped, verify that an assigned synthetic Lead still in New at the 24-hour boundary has one reminder in Notifications and one message in Mailpit across two scheduler ticks. Keep ingress gated and run `node n8n/scripts/manage.mjs publish`. The report publishes before Operator Controls. Confirm that the retired reminder workflow is unpublished, the control exposes the authenticated report command, and a known partner event replays its saved outcome. Run `node n8n/scripts/manage.mjs report en --preview` and check for the child report execution and the absence of a new report delivery. Reopen ingress after those checks.

If migration fails, keep the old services stopped and rerun the migration after resolving the error. If import or publication is interrupted, keep ingress gated and run `node n8n/scripts/manage.mjs setup` after resolving the error. Setup reconciles from the saved drafts and published versions, so a partially published report can be retained when it publishes Operator Controls. If the post-start webhook check fails, stop n8n again before troubleshooting. The upgraded core can continue to deliver reminders during companion reconciliation.

To restore the old runtime, stop the upgraded writers and restore the matching pre-upgrade PostgreSQL database, n8n volume and encryption key before starting the old services. See the [core upgrade steps](../README.md#upgrade-an-existing-workspace).

### Migrating a pre-audit installation

The legacy follow-up and report workflows had their own control webhooks. Their saved executions may contain the old operator key. Stop the old instance, rotate `AUTOMATION_CONTROL_TOKEN`, and provision the audited workflows in a fresh n8n volume. This preserves the old volume for retention or review. If retaining the legacy instance, let the owner remove affected execution history, unpublish the legacy workflows, move the legacy report draft to its audited definition with the matching credentials, and follow the audited cutover above. Setup preserves the retired reminder draft and its history. Setup checks legacy control routes in both drafts and published graphs.

The preflight accepts the managed graphs from the verified `eca57c0` baseline. Its graph fingerprints in `scripts/predecessors.json` cover node behavior, wiring, credential references and settings. Keep those entries when updating a workflow so a replacement can adopt the installed predecessor without overwriting an unknown edit.

## Run a demonstration

```sh
node n8n/scripts/manage.mjs sample en
node n8n/scripts/manage.mjs sample en
node n8n/scripts/manage.mjs sample ar
node n8n/scripts/manage.mjs report en
```

The sample commands send [English](examples/intake-en.json) and [Arabic](examples/intake-ar.json) inquiries. Add `--new` for a fresh synthetic identity. A direct POST to `/webhook/leadflow/intake` uses the same JSON and the intake key. The `event_id`, name, and a contact method are required. Reusing an ID with a different normalized inquiry returns HTTP 409. The partner acquisition label, interest, budget, and message map to the CRM inquiry. Source analytics use LeadFlow's stored channels of web form, CSV, and webhook.

With `AUTOMATION_HOOK_TOKEN` set in your shell, the same request can be sent directly.

```sh
curl http://localhost:5678/webhook/leadflow/intake \
  -H "X-LeadFlow-Key: $AUTOMATION_HOOK_TOKEN" \
  -H 'Content-Type: application/json' --data-binary @n8n/examples/intake-en.json
```

For a reminder demonstration, create a lead with an active owner and use **Automation → Advance 24 hours** in LeadFlow. Wait for the scheduler tick and look for the message in Mailpit. The LeadFlow worker rechecks the lead before sending. Moving a lead out of New cancels its pending untouched-lead reminder. If the lead becomes eligible again before delivery, the next scan requeues that same reminder.

The `report` command defaults to yesterday in the configured time zone. Delivery resolves the day from LeadFlow's period metadata and sends that day with every claim attempt. Add a previous date in `YYYY-MM-DD` form for a different demo period, and `ar` for Arabic. Use `--preview` to fetch the metrics without sending. The controls acknowledge the request immediately. Inspect the called workflow's execution or Mailpit for the result. Historical backfills and per-run language overrides require `DEMO_MODE=true`. To show both languages to the same recipient, use different dates. A period and recipient can have one report.

## Reporting definitions

| Area | Definition |
| --- | --- |
| Daily activity | Created leads and distinct leads entering each named stage inside the half-open local calendar day. One lead can appear in multiple stage counts. |
| Source and agent breakdowns | Leads created that day, grouped by saved source and current assigned agent, including unassigned. |
| Current pipeline | Open leads, open unassigned leads and overdue leads as of the LeadFlow workspace clock. Overdue uses the dashboard rule. |
| Cumulative conversion | Current Won leads divided by all leads. The report displays a dash when the denominator is zero. |

## Failures and recovery

HTTP requests time out after 3.5 seconds and retry once after two seconds for transport failures, HTTP 408, 429, and 5xx. Validation and other permanent HTTP responses take the corresponding error or business route. Resubmit a temporarily failed inquiry using the same `event_id`. Contact conflicts stay visible in LeadFlow for operator review. The workflows send technical alerts with workflow and execution references through Mailpit.

Check **Notifications** in LeadFlow for assignment and 24-hour reminder SMTP attempts. After Mailpit recovers, retry failed items from that screen. Report delivery retries automatically up to three attempts with 30- and 60-second delays. If it exhausts retries, use `POST /integrations/n8n/reports/{id}/retry` with the integration bearer token. Report status is available at `GET /integrations/n8n/reports/{id}`. The [integration reference](docs/integration.md) lists the API contracts.

For a 404 on a production webhook, verify that the workflow is published and use `/webhook/`, then rerun `manage.mjs publish`. For a 403, check the intake or control credential selected by that trigger.

## Verification and portfolio handoff

Run the workflow reconciliation test in a disposable container with the pinned n8n image. It uses a synthetic owner and credentials, a fresh SQLite store, and no host ports.

```sh
docker run --rm --network none -v "${PWD}/n8n:/opt/leadflow-n8n:ro" --entrypoint node docker.n8n.io/n8nio/n8n:2.49.9 /opt/leadflow-n8n/tests/reconciliation.mjs
```

Run the report workflow fixture with the pinned image and no host ports. It verifies the production 08:00 schedule, runs a temporary accelerated schedule, simulates a midnight rollover between delivery attempts, and checks the published preview child.

```sh
docker run --rm --network none -v "${PWD}/n8n:/opt/leadflow-n8n:ro" --entrypoint node docker.n8n.io/n8nio/n8n:2.49.9 /opt/leadflow-n8n/tests/report.mjs
```

Run the published intake test on a disposable Docker network with an empty Mailpit inbox. It uses a synthetic LeadFlow API to exercise response forwarding, normalization, retries and alert privacy. To exercise a retained installation, also mount the supported predecessor intake JSON and pass its container path after the test script.

```sh
docker network create leadflow-intake-test
docker run --rm -d --name leadflow-intake-mailpit --network leadflow-intake-test --network-alias mailpit axllent/mailpit:v1.30
docker run --rm --network leadflow-intake-test -v "${PWD}/n8n:/opt/leadflow-n8n:ro" --entrypoint node docker.n8n.io/n8nio/n8n:2.49.9 /opt/leadflow-n8n/tests/intake.mjs
docker stop leadflow-intake-mailpit
docker network rm leadflow-intake-test
```

Run the live suite against a disposable Compose project. The usual loopback ports must be free because this project uses the same local addresses. In PowerShell, set `$env:LEADFLOW_COMPOSE_PROJECT = 'leadflow-automation-demo'`. In a POSIX shell, run `export LEADFLOW_COMPOSE_PROJECT=leadflow-automation-demo`.

```sh
node n8n/scripts/manage.mjs start
# Finish owner creation the first time this project starts.
node n8n/scripts/manage.mjs setup
node n8n/scripts/manage.mjs test
node n8n/scripts/manage.mjs reset-demo
```

The live suite exercises production webhooks, PostgreSQL records, core reminders while n8n is stopped, SMTP recovery, and both report languages. Set `DEMO_SEED=false` before starting a fresh project to exercise reports against a completely empty workspace and then a workspace with leads and zero conversions. Add `--infrastructure` to exercise service restarts, API timeouts, outage recovery, and startup without n8n. Set the optional read-only `N8N_STATUS_KEY` to include the saved-execution credential check. Reset replaces this project's CRM demo records and simulated inbox while preserving n8n. See the [walkthrough](docs/demo.md) and [screenshots](screenshots/).

### Architecture rollout rehearsal

The architecture candidate `9edb52a` was verified in separate fresh core, fresh companion and populated upgrade projects. Both Compose configurations validated. The fresh core seeded 150 synthetic Leads and passed 44 backend tests, Ruff, Alembic, frontend type checking and lint. All 18 production-build Playwright journeys passed, including an isolated rerun of the Mailpit recovery case after Docker recovered.

The fresh companion published four workflows and published zero on rerun. The live suite verified authenticated intake and replay, bilingual reports, a preview with no delivery, and both the n8n-off reminder and Mailpit recovery. The infrastructure suite passed after an isolated rerun. It verified credential persistence across restarts, bounded retry and technical alerts, a real HTTP timeout after a committed inquiry, idempotent recovery and core startup with n8n stopped. The report fixture verified the production 08:00 schedule, a real schedule tick at an accelerated interval, a retry across midnight and authenticated preview. The standalone intake fixture used the supported predecessor and verified the published intake contract, bounded retry, alert sanitization and saved-execution privacy. The optional live `N8N_STATUS_KEY` check was omitted.

The populated upgrade used `eca57c0` with PostgreSQL at revision `0004`, five installed workflows, a partner webhook event and a sent report. Revision `0005` cancelled pending and failed custom mail while preserving the saved time, history and attempts. The original partner event replayed to the same Lead, with four retained event records. Across multiple scheduler ticks with n8n offline, one assigned Lead received one reminder and an unassigned overdue Lead received none.

After stopping at `import`, `setup` resumed publication with the report before Operator Controls. The old reminder workflow kept its ID and history and its production control route returned HTTP 404. The authenticated preview completed in the child workflow without a report row or Mailpit message. The subsequent `setup` published zero workflows and preserved workflow versions, credential IDs, project bindings and history. The rehearsal captured coordinated backups and exercised forward recovery. Restoring those backups was outside this rehearsal.

The reconciliation fixture passed after its simulated successor was updated to recognize the installed report graph. It checked structural and project-access conflicts, kept custom report layout and credential bindings, and recovered from an interruption that left only the report published.

The demo is loopback-only, uses one local team, and delivers to Mailpit. A lost SMTP acknowledgement after message acceptance can require operator investigation. The stable Message-ID allows Mailpit to discard duplicate SMTP submissions. Reports summarize the day at execution time and use current ownership for the agent breakdown. When no catch-up execution has been configured, an outage at report time requires a manual run.

Release and CLI references. [n8n 2.49.9 release](https://github.com/n8n-io/n8n/releases/tag/n8n%402.49.9), [Server CLI](https://docs.n8n.io/hosting/cli-commands/), [n8n 2.x migration notes](https://docs.n8n.io/changelog/v20-breaking-changes/), [Schedule Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.scheduletrigger/).
