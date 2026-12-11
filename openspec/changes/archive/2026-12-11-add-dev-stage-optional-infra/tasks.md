## 1. Environment bootstrap

- [ ] 1.1 Create the `subs-dev` resource group and add an Entra federated credential with subject `repo:<org>/<repo>:environment:dev`. Assign the same roles as production. Verify `azure/login` succeeds from a job using `environment: dev`.
- [ ] 1.2 Create the GitHub `dev` environment with no required reviewers. Add secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `SQL_ADMIN_PASSWORD`, `MIGRATE_KEY`, `ALERT_EMAIL` and variable `AZURE_RESOURCE_GROUP=subs-dev`. Verify every name matches what the workflows reference.
- [ ] 1.3 Confirm `production` has required reviewers configured (overlaps task 10.3 of `add-azure-multiuser-hosting`). Verify a production job shows "Waiting for review".

## 2. Shared infrastructure resolution

- [x] 2.1 Add a composite action `.github/actions/resolve-infra`. It finds the newest `subs-*` deployment with `provisioningState == Succeeded` in a resource group and emits its name, sha, and outputs (`functionAppName`, `functionAppHostName`, `staticWebAppName`, `staticWebAppHostName`). Verify it emits nothing and signals "none" against an empty resource group.
- [x] 2.2 Add the drift decision: deploy when the input is forced, when there is no prior deployment, when the prior sha is not in history, or when `git diff --quiet <sha> HEAD -- infra/` reports changes. Verify each branch with a dry run on a test branch.
- [x] 2.3 Add the deploy path: `az bicep upgrade`, then `az deployment group create --name subs-<sha> --template-file infra/main.bicep --parameters infra/environments/<bicep_env>.bicepparam`, with secrets passed as step environment variables. Read outputs from the result. Verify the deployment appears as `subs-<sha>` and dev shows a budget of 25.
- [x] 2.4 Fix the existing Bicep compile errors that block every infrastructure deployment:
  - `sql.bicep`: decimal `minCapacity` literal → `json('0.5')`.
  - `functions.bicep`: `environment()` hidden by the `environment` parameter → `az.environment()`.
  - `main.bicep`: Key Vault secret name built from a module output → `parent:` reference to the vault by a name computed at the start of the deployment.

  Verify `az bicep build --file infra/main.bicep` and `az bicep build-params` for both `.bicepparam` files succeed with no errors.

## 3. Reusable environment workflow

- [x] 3.1 Create `.github/workflows/deploy-env.yml` (`workflow_call`) with inputs `environment`, `bicep_env`, `deploy_infra`. It has a single `deploy` job (`environment: ${{ inputs.environment }}`) that runs infrastructure → API → migrations → SPA as ordered steps, ported from `deploy.yml`, followed by a `smoke` job. Verify the YAML parses.
- [x] 3.2 Make `deploy` check out with `fetch-depth: 0`, call `resolve-infra`, and write to the job summary whether infrastructure was deployed or reused, plus the deployment name. Verify both cases are visible in the run summary.
- [x] 3.3 Print the commit sha, environment, and base URL in `smoke`. On failure, print the rollback command for that environment. Verify a broken health endpoint fails the job and shows the guidance.

## 4. Release orchestration

- [x] 4.1 Reduce `deploy.yml` to: a `build` job (unchanged); `dev`, which calls `deploy-env.yml` with `environment: dev`, `bicep_env: dev`; and `production`, which calls it with `environment: production`, `bicep_env: prod`, `needs: dev`. All calls use `secrets: inherit`, with `concurrency: deploy-<environment>` on each caller job. Remove the hard-coded `ENVIRONMENT`, the workflow-level `AZURE_*` env, and the workflow-level concurrency group.
- [x] 4.2 Add `workflow_dispatch` input `deploy_infra` (boolean, default false) and pass it to both calls. Verify a manual run with the box ticked deploys infrastructure in both environments.

## 5. Rollback

- [x] 5.1 Add `dev` to the `environment` choice in `rollback.yml`. Use workflow-level concurrency group `deploy-${{ inputs.environment }}`, and merge the restore jobs into one `rollback` job. Verify dev and production rollbacks do not block each other.
- [x] 5.2 Download the run's `api-*`/`client-*` artifacts by pattern with `run-id`, and fail clearly when they are missing. Verify artifacts from a real deploy run are found.
- [x] 5.3 Replace the "latest succeeded deployment" query with the `resolve-infra` action. Verify module deployments (`network`, `sql`, …) are no longer selected.

## 6. Documentation

- [x] 6.1 Update `docs/runbook.md`: dev bootstrap, the dev→production release flow, when infrastructure deploys and how to force it, deployment naming, and rollback with `-f environment=dev|production`. Document `AZURE_LOCATION` as an optional override.
- [x] 6.2 Update the README "Deployment" section to describe the two-stage release and conditional infrastructure.

## 7. Verification

- [ ] 7.1 First merge: infrastructure deploys to dev, then to production after approval. Smoke checks pass in both.
- [ ] 7.2 Code-only push: both environments skip infrastructure and the job summary says "reused subs-<sha>". Smoke checks pass.
- [ ] 7.3 Push that changes `infra/`, with the production approval rejected, followed by a code-only push: dev skips infrastructure, and production deploys it. Record the result in `docs/runbook.md`.
- [ ] 7.4 Push with a deliberately failing dev smoke check: production never requests approval.
- [ ] 7.5 Rehearse a dev rollback to the previous run and record the result in `docs/runbook.md`. This also closes 10.5 of `add-azure-multiuser-hosting`.
- [ ] 7.6 Resolve the open question on whether a job waiting for approval holds its concurrency group, and document the answer.
