# Operations runbook

Everything here assumes the repository is checked out and the Azure CLI is
signed in (`az login`) for manual operations. Pipelines use OIDC and never store
a service-principal password.

## One-time Azure and GitHub bootstrap

For a step-by-step walkthrough with every command, see
[deployment-setup.md](deployment-setup.md). The summary follows.

There are two environments, `dev` and `production`. Repeat steps 1–5 for each.

| | dev | production |
| --- | --- | --- |
| Resource group | `subs-dev` | `subs-prod` |
| GitHub environment | `dev` (no reviewers) | `production` (required reviewers) |
| Federated credential subject | `repo:<org>/<repo>:environment:dev` | `repo:<org>/<repo>:environment:production` |
| Parameter file | `infra/environments/dev.bicepparam` | `infra/environments/prod.bicepparam` |

1. Create the resource group in the region the resources should live in.
   Resources take the resource group's location.
2. Register an Entra ID application (or use a managed identity) for GitHub
   Actions and add a **federated credential** for the environment's subject
   (table above). One application can hold both credentials.
3. Assign the app the `Contributor` role on the resource group (and
   `User Access Administrator` if it must create role assignments).
4. Create the GitHub environment (table above) with these **environment secrets**:

   | Secret | Purpose |
   | --- | --- |
   | `AZURE_CLIENT_ID` | Federated app/client ID |
   | `AZURE_TENANT_ID` | Entra tenant ID |
   | `AZURE_SUBSCRIPTION_ID` | Target subscription |
   | `SQL_ADMIN_PASSWORD` | SQL administrator password (never committed) |
   | `MIGRATE_KEY` | Shared secret for the migration endpoint (different per environment) |
   | `ALERT_EMAIL` | Budget and alert recipient |

5. Create the **environment variable** `AZURE_RESOURCE_GROUP` (`subs-dev` or
   `subs-prod`). The optional `AZURE_LOCATION` overrides the resource group's
   location; set it only if an environment was first deployed to a region other
   than its resource group's.

## Deployment

Merge to `main` (or run the `deploy` workflow manually). The workflow builds once
and releases the same artifacts to each environment in turn:

```
build ──▶ dev: deploy ──▶ dev: smoke ──▶ production: deploy (approval) ──▶ production: smoke
```

1. **build** — install, lint, type-check, tests, client build, API bundle.
   Uploads `client-<sha>` and `api-<sha>` (kept 30 days).
2. **deploy** (`deploy-env.yml`, one job per environment, steps in order):
   1. **Resolve infrastructure** — deploy `infra/main.bicep` if needed (below),
      otherwise reuse the last deployment's outputs.
   2. **Deploy API** — upload `api/deploy` to the Flex Consumption Function App.
   3. **Apply migrations** — `POST /api/migrations/apply` through the Function hostname.
   4. **Deploy SPA** — upload `dist` to the Static Web App.
3. **smoke** — `GET /api/health` and `GET /api/bootstrap` through the SWA URL.
   On failure it prints the rollback command for that environment.

A failed step stops the rest of that environment's release (for example, a failed
migration prevents the SPA from deploying). A failed dev release prevents the
production release from starting, so production never asks for approval.

Dev and production each have a concurrency group (`deploy-dev`,
`deploy-production`) that the rollback workflow shares. A production release
waiting for approval does not block the next push from reaching dev. If several
releases queue for the same environment, only the newest pending one runs.

### When infrastructure deploys

Each environment deploys infrastructure only when one of these is true:

- No successful `subs-*` deployment exists in its resource group (first deploy).
- `infra/` changed between the commit of its last successful `subs-*`
  deployment and the commit being released.
- That commit is no longer in history (for example after a force-push).
- The run was started manually with **deploy_infra** ticked.

Otherwise it reuses the outputs of the last successful deployment. The comparison
is per environment: if an infrastructure change reached dev but its production
approval was rejected, the next release to production still deploys it.

Infrastructure deployments are named `subs-<sha>`. The job summary of each run
says whether infrastructure was `deployed` or `reused`, and which deployment
supplied the outputs.

To force a reconcile (for example after a portal edit):

```bash
gh workflow run deploy.yml -f deploy_infra=true
```

### Manual infrastructure deploy

```bash
export SQL_ADMIN_PASSWORD='...'
export MIGRATE_KEY="$(openssl rand -hex 32)"
export ALERT_EMAIL='ops@example.com'

az deployment group create \
  --resource-group subs-dev \
  --name "subs-$(git rev-parse HEAD)" \
  --parameters infra/environments/dev.bicepparam
```

The `.bicepparam` file reads `SQL_ADMIN_PASSWORD`, `MIGRATE_KEY`, and
`ALERT_EMAIL` from the environment and never stores them in source control.
Keep the `subs-<sha>` name: the pipeline treats it as the environment's last
infrastructure deployment. A different name is ignored by the pipeline.

Success signal: command exits 0 and prints outputs such as
`staticWebAppHostName` and `functionAppHostName`. `az deployment group show -g
subs-dev -n subs-<sha> --query properties.outputs` returns the same values.

### Manual migration

```bash
curl -fsS -X POST "https://<functionAppHostName>/api/migrations/apply" \
  -H "x-migrate-key: $MIGRATE_KEY"
```

Success signal: `{"applied":[...]}`. `{"applied":[]}` means already current.

## Smoke checks

```bash
curl -fsS https://<staticWebAppHostName>/api/health
# {"status":"ok","database":"ok"}

curl -fsS https://<staticWebAppHostName>/api/bootstrap
# {"teams":...
```

A deep link such as `https://<host>/teams/<id>` must load the SPA (the
`navigationFallback` excludes `/api/*`).

## Two-browser verification

1. Open the deployed app in two browsers (or one normal and one private window).
2. In browser A, create a team, add six players, create a game, and start it.
3. Refresh browser B; the team, roster, and game must appear.
4. In browser B, advance a shift and make an injury sub; refresh browser A and
   confirm it converges to the same state.
5. Confirm the PWA is installable and that stopping the API shows the offline
   banner and blocks saves.

Record the date, commit SHA, and result here:

- _Not yet performed against a deployed environment._

## Backup and restore

Azure SQL automatically takes backups. Serverless databases retain
point-in-time restore (PITR) for the configured retention period (default 7 days;
adjust with the `shortTermRetentionPolicy` if a longer window is required).

Restore to a new database (never overwrite production in place):

```bash
az sql db restore \
  --resource-group subs-prod \
  --server <sqlServerName> \
  --name subs \
  --dest-name subs-restore-$(date +%Y%m%d%H%M) \
  --time "2026-01-01T12:00:00Z"
```

Success signal: the new `subs-restore-*` database exists and `SELECT COUNT(*)`
on `Teams` matches expectations.

## Data reset (destructive)

Only for the dev environment or an explicit user request:

```bash
export SQL_CONNECTION_STRING="Server=tcp:<fqdn>,1433;Database=subs;User ID=subsadmin;Password=...;Encrypt=true"
npm run db:migrate   # ensures schema exists
```

Then delete teams through the app or run, in order, `DELETE FROM dbo.Teams`
(cascades to players, games, segments, shifts, splits). Do **not** drop
`SchemaVersions`; that re-runs migrations.

## Rollback

Use the `rollback` workflow with the deploy run ID whose artifacts you want to
restore and the target environment (`dev` or `production`). It downloads that
run's retained `client-<sha>` and `api-<sha>` artifacts and finds the
environment's resources from its last successful `subs-*` deployment. It then
redeploys the API and SPA and checks health. Every deploy run builds once for
both environments, so any deploy run's artifacts can be restored to either one.

```bash
gh workflow run rollback.yml -f run_id=<deploy-run-id> -f environment=dev
gh workflow run rollback.yml -f run_id=<deploy-run-id> -f environment=production   # waits for approval
```

Rollback restores application code only. Infrastructure and database schema stay
as they are; migrations are forward-only, so recover from a bad migration with a
compensating migration. A rollback waits for any release to the same
environment that is already running.

Success signal: the `verify` job passes and `/api/health` returns `ok`.

Manual equivalent:

```bash
# API
az functionapp deployment source config-zip -g subs-prod -n <functionAppName> --src api.zip
# SPA: re-run Azure/static-web-apps-deploy with the previous dist artifact
```

### Rollback rehearsal

- _Not yet rehearsed. Rehearse in dev before relying on this in production and
  record the run ID and result here._

## Cost monitoring

- A resource-group budget (`infra/modules/budget.bicep`) alerts at 80% actual
  and 100% forecasted spend to `ALERT_EMAIL`.
- SQL serverless auto-pauses after 60 minutes idle (`autoPauseDelay: 60`,
  `minCapacity: 0.5`). Expect a short cold-start on the first request after
  idle.
- Static Web Apps Standard and Flex Consumption scale to zero when unused.

Record actual monthly spend and any SKU changes here:

- _Not yet measured._

## Logs

- Application Insights: function requests, failures, and dependencies.
- `az functionapp log tail -g subs-prod -n <functionAppName>` for live host logs.
- `az monitor app-insights query` for KQL over `requests` and `exceptions`.
