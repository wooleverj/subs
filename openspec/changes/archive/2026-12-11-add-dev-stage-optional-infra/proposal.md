## Why

Every push to `main` goes directly to production. No environment validates a release before prod sees it, and `ENVIRONMENT: prod` is hard-coded in `deploy.yml`. Each run also does a full ARM deployment of the resource group, even when only application code changed. This makes code-only releases slower, and every push gets a chance to alter infrastructure.

## What Changes

- Add a **dev stage**. Every push to `main` builds once and deploys to `dev` without approval. Production deploys the same artifacts only after the dev smoke checks pass and a reviewer approves the `production` environment.
- Move the per-environment stages (infrastructure, API, migrations, SPA, smoke) into a reusable workflow parameterized by environment. `deploy.yml` calls it for `dev`, then for `production`.
- Make **infrastructure deployment conditional**. For each environment it runs when:
  - `infra/**` changed since that environment's last successful infrastructure deployment, or
  - no successful infrastructure deployment exists yet, or
  - a manual run requests it through a `deploy_infra` input.

  Otherwise the stage reads outputs from the last successful deployment.
- Deploy infrastructure from the per-environment `.bicepparam` files instead of inline parameters. Today the prod budget (`100`) in `prod.bicepparam` is silently ignored and the template default (`50`) is used.
- Give infrastructure deployments traceable names (`subs-<sha>`), so later runs and rollbacks can look up outputs and the deployed commit reliably.
- Add `dev` to the environment choices in `rollback.yml`. Fix rollback's artifact lookup: deploy uploads `client-<sha>`/`api-<sha>`, but rollback downloads `client-<run_id>`/`api-<run_id>`, so it cannot find them.
- Give dev and production their own concurrency groups, shared by deploy and rollback. A pending production approval then no longer blocks dev releases.
- **BREAKING (operations)**: a GitHub `dev` environment, a federated credential for `environment:dev`, and a dev resource group must exist before the first run. Resources take the resource group's location; `AZURE_LOCATION` becomes an optional override.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `release-pipeline`: the ordered release now goes through dev before production; infrastructure deployment becomes conditional; rollback targets a selectable environment.

## Impact

- `.github/workflows/deploy.yml`: reduced to build plus two environment calls, and gains a `workflow_dispatch` input.
- `.github/workflows/deploy-env.yml`: new reusable workflow.
- `.github/workflows/rollback.yml`: environment choice, concurrency, deployment lookup, and artifact names.
- `infra/environments/*.bicepparam`: become the source of per-environment parameters in CI.
- `docs/runbook.md`, `README.md`: bootstrap for the dev environment, the release flow, and rollback.
- GitHub settings: new `dev` environment with secrets and variables; Entra federated credential for `environment:dev`.
- Depends on `add-azure-multiuser-hosting`, which introduces the `release-pipeline` capability. That change must be archived first, so this delta has a base spec to modify.
