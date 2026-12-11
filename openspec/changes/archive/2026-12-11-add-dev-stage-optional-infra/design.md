## Context

`deploy.yml` runs these jobs in a straight line on every push to `main`: `build → infrastructure → deploy-api → migrate → deploy-spa → smoke`. Every job targets a single hard-coded environment (`prod`). The infrastructure job always runs `azure/arm-deploy` with inline parameters, so the per-environment `.bicepparam` files are never used in CI. Later jobs read Function and Static Web App names from that job's outputs.

`rollback.yml` finds the "latest successful deployment" in the resource group and downloads artifacts named `api-<run_id>`/`client-<run_id>`. The deploy workflow names them `api-<sha>`/`client-<sha>`, so rollback cannot find them. The "latest successful deployment" query can also match nested module deployments (`network`, `sql`, …), not only the top-level one.

## Goals / Non-Goals

**Goals:**
- Build once and release the same artifacts to dev, then production.
- Run dev on every push to `main` with no approval, and gate production on passing dev smoke checks and reviewer approval.
- Skip the ARM deployment when infrastructure has not changed for the target environment, and still deploy it when it is needed.
- Use the same rollback workflow for dev and production.

**Non-Goals:**
- Preview environments per pull request.
- Changing the migration endpoint's exposure. This is accepted for now.
- Rolling back database schema or infrastructure (migrations stay forward-only).
- Parallel or canary production deployments.

## Decisions

### D1. Reusable workflow per environment

Create `.github/workflows/deploy-env.yml` (`on: workflow_call`) with these inputs:
- `environment`: `dev` | `production`
- `bicep_env`: `dev` | `prod`
- `deploy_infra`: boolean

`deploy.yml` becomes:

```
build ──▶ dev: uses deploy-env.yml (environment=dev)
                 │ needs
                 ▼
          production: uses deploy-env.yml (environment=production)
```

Callers pass `secrets: inherit`. Inside, a single `deploy` job sets `environment: ${{ inputs.environment }}`, so the environment's secrets, variables, and protection rules apply, and the OIDC subject is `repo:<org>/<repo>:environment:<env>`. A `smoke` job follows; it needs no environment.

*Why one `deploy` job, not one job per stage (revised during apply):* every job that references an environment with required reviewers asks for approval separately. Four stage jobs would mean four production approvals per release. In one job, the stages run as ordered steps, and a failed step stops the rest, which keeps the ordering guarantee.

*Alternative:* duplicate the jobs with a `-dev` and `-prod` suffix in one file. Rejected because it creates two copies that will drift apart.

Production approval is triggered once, by the production call's `deploy` job. Because production `needs: dev`, a failed dev smoke check means production never asks for approval.

### D2. A composite `resolve-infra` step owns infrastructure, deployed or skipped

The first step of the `deploy` job, the composite action `.github/actions/resolve-infra`, always runs and always produces these outputs: `functionAppName`, `functionAppHostName`, `staticWebAppName`, `staticWebAppHostName`.

Steps:
1. Check out with full history (`fetch-depth: 0`).
2. Find the last successful infrastructure deployment for this resource group: the newest deployment whose name starts with `subs-` and whose `provisioningState` is `Succeeded`. Its name carries the commit it deployed (`subs-<sha>`).
3. Decide whether to deploy:

   ```
   deploy = inputs.deploy_infra
         || no prior deployment
         || prior sha not in history (force-push / squash)
         || git diff --quiet <prior-sha> HEAD -- infra/  → differs
   ```

4. If deploying: `az deployment group create --name subs-<sha> --template-file infra/main.bicep --parameters infra/environments/<bicep_env>.bicepparam`. Pass `SQL_ADMIN_PASSWORD`, `MIGRATE_KEY` and `ALERT_EMAIL` as step environment variables, which `readEnvironmentVariable` reads. Take the outputs from the command result.
5. If not deploying: run `az deployment group show --name <prior>` and take its outputs.
6. Write which path was taken, and the deployment name, to the job summary.

*Why a conditional step, not an optional job:* if a job is skipped, every job that depends on it is also skipped, unless each one adds `if: ${{ !failure() && !cancelled() }}`. That pattern is easy to break. A conditional *step* keeps the dependency graph fixed.

*Why compare against what each environment last deployed, not against `github.event.before`:* suppose push N changes `infra/`, deploys dev, and its production approval is rejected. Push N+1 changes only code. With a push-diff, production would skip infrastructure and receive code that expects infrastructure it doesn't have. Comparing against each environment's own last deployment detects that drift. It also covers the first deployment and multi-commit pushes.

*Why `az` CLI over `azure/arm-deploy`:* the runbook already documents the CLI form with `.bicepparam`. It avoids depending on whether the action supports `.bicepparam` files, and it gives full control over the deployment name.

*Why `.bicepparam`:* dev and prod differ (budget 25 vs 100). Inline parameters silently dropped `budgetAmount`. `location` falls back to `resourceGroup().location`. `AZURE_LOCATION` becomes an optional override, passed as `--parameters location=…` only when it is set. An environment first deployed to a region other than its resource group's then does not try to move its resources.

### D3. Concurrency per environment, shared with rollback

The `dev` and `production` caller jobs in `deploy.yml` set `concurrency: { group: deploy-<environment>, cancel-in-progress: false }`, and `rollback.yml` sets the same group at workflow level. Concurrency on the caller job covers the whole called workflow. Per-job groups would let two runs' jobs interleave. The workflow-level `deploy-${{ github.ref }}` group is removed from `deploy.yml`. A production run waiting for approval then does not stop the next push from releasing to dev. A newer pending production run replaces an older pending one, so production always receives the latest approved build.

### D4. Rollback by environment

- `rollback.yml` adds `dev` to the `environment` choices. It maps the choice to the GitHub environment and resource group through that environment's variables.
- It downloads from the given run with `pattern: api-*` / `client-*` and `merge-multiple: true`. Each deploy run has exactly one of each, named by commit. This avoids having to look up the run's `head_sha`. A check fails clearly if the artifacts are missing or expired.
- It reads infrastructure outputs through `resolve-infra` in `lookup` mode, which never deploys and fails if no `subs-*` deployment exists.
- Restore and verification are one `rollback` job plus a `verify` job, so production asks for approval once.

Because the build runs once, a single deploy run's artifacts can be restored to either environment.

### D5. Manual dispatch

`deploy.yml` adds `workflow_dispatch` with the input `deploy_infra: boolean (default false)`. A manual run with the box ticked forces the ARM deployment in both environments. On `push`, the input is false and the D2 drift check decides.

## Risks / Trade-offs

- [Infrastructure changed outside `infra/`, for example a Bicep module referenced from elsewhere, or a portal edit] → the drift check misses it. Mitigation: everything lives under `infra/`. Use the `deploy_infra` checkbox to force a reconcile, and record portal edits as drift to fix in Bicep.
- [A failed deployment named `subs-<sha>`] → the lookup ignores it (it filters on `Succeeded`). The next run diffs against the last *successful* sha and retries.
- [Azure keeps at most 800 deployments per resource group] → it deletes old ones automatically. Only the newest successful one is needed.
- [The Bicep CLI on the runner is too old for `readEnvironmentVariable` in `.bicepparam`] → run `az bicep upgrade` before deploying.
- [Dev and production share the migration key pattern] → each environment has its own `MIGRATE_KEY` secret.
- [Dev runs on every push and costs money] → dev budget is 25, SQL auto-pauses, and Functions use Flex Consumption, which scales to zero.

## Migration Plan

1. Create the `subs-dev` resource group, the GitHub `dev` environment (no reviewers) with its secrets and variables, and a federated credential with the subject `environment:dev`.
2. Configure required reviewers on `production` (open task 10.3 in `add-azure-multiuser-hosting`).
3. Merge. The first run finds no `subs-*` deployment in either resource group, so it deploys infrastructure to dev, then to production after approval.
4. Rehearse rollback against dev.

Rollback of this change: revert the workflow files. Infrastructure is unaffected; existing `subs-*` deployments are harmless.

## Open Questions

- Does a job waiting for environment approval hold its `concurrency` group? If it does, a pending production run would block a production rollback until it is approved or rejected. Verify during rollout and document.
- Should the drift check also watch `db/migrations/**`? Migrations already run on every deploy and are idempotent, so this is probably not needed.
