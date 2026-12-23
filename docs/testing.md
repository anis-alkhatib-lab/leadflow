# Testing LeadFlow

With the stack up, create the dedicated test database once, then run Pytest against it. The suite migrates and clears that database between cases.

```sh
docker compose exec -T db createdb -U leadflow leadflow_test
docker compose run --rm --no-deps api sh -ec 'export DATABASE_URL=${DATABASE_URL%/*}/leadflow_test; python -m pytest -q'
docker compose exec -T api ruff check
docker compose exec -T api ruff format --check
docker compose exec -T api alembic check
```

Install Node.js 24 LTS for local frontend tooling. In PowerShell, use `npm.cmd` and `npx.cmd` if PowerShell script execution is disabled.

```sh
cd frontend
npm ci
npx playwright install chromium
npm run typecheck
npm run lint
npm run build
npm run test:e2e
```

Playwright uses the running Compose stack, creates synthetic records, advances the demo clock and temporarily stops Mailpit for the recovery scenario. Run it against a disposable local workspace. Use the [reset commands](../README.md#reset-the-demo) to restore the baseline afterward.

For an alternate local Compose project, set `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` for the test process and point `LEADFLOW_E2E_URL` and `LEADFLOW_E2E_MAILPIT_URL` to that project's published ports.
