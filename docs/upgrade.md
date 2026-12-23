# Upgrading LeadFlow

Record the installed release and Compose project. Pause external intake and schedules. Run `docker compose stop api scheduler` from the old checkout before taking the PostgreSQL backup and saving the matching configuration. If n8n is installed, use the [companion cutover steps](../n8n/README.md#upgrade-an-audited-installation-to-leadflow-reminders). Use the same Compose project and overrides throughout. For a standard installation, run the following from the new checkout.

```sh
docker compose build api
docker compose run --rm --no-deps api alembic upgrade head
docker compose up -d --wait api
docker compose exec -T api alembic current
docker compose up --build -d scheduler frontend
```

Revision `0005` cancels pending and failed custom follow-up emails and keeps saved times, sent records, delivery attempts, errors and Lead history. Reminders use the workspace's 24-hour rule. The new API and scheduler must both use the upgraded release. Before reopening intake, check that the API is healthy, open the workspace in both languages and verify reminder delivery with a synthetic assigned Lead in New.

If an upgrade is interrupted, keep the old processes stopped, resolve the error and rerun the migration before starting the new services. To restore the earlier runtime, restore the coordinated pre-upgrade backup before reinstating its API, scheduler or n8n workers. An Alembic downgrade cannot recover the former status of cancelled messages.

### Legacy intake files

CSV files must use UTF-8. Legacy CSV and JSON inputs still accept `follow_up_at` as a timezone-aware ISO 8601 timestamp. Lead creation and edits ignore incoming times and preserve any previously saved time. Saved times have no effect on reminders or overdue counts.
