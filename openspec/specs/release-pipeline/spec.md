# release-pipeline Specification

## Purpose

Defines the automated build, validation, infrastructure deployment, database migration, and release process that ships the cloud-hosted Subs app safely and repeatably.

## Requirements

### Requirement: Pull-request quality gates

Every pull request SHALL run dependency installation, linting, type checking, unit tests, and a production build. A failing check MUST fail the pull request workflow.

#### Scenario: Failing test blocks the check
- **WHEN** a pull request contains a failing unit test
- **THEN** the validation workflow reports failure and records the failing test output

#### Scenario: Successful pull request validates
- **WHEN** a pull request passes linting, type checking, tests, and build
- **THEN** the validation workflow reports success and produces a build artifact

### Requirement: Ordered production release

A push to the main branch SHALL build and validate the app once, then release the same artifacts to the development environment and, after that succeeds, to the production environment. Each environment's release SHALL resolve infrastructure, deploy the API, apply pending database migrations, deploy the SPA, and run smoke checks, in that order. A failed step MUST stop that environment's release before later steps run. A failed development release MUST prevent the production release from starting.

#### Scenario: Happy-path release
- **WHEN** a valid commit lands on main
- **THEN** the workflow deploys and smoke-checks development, then, after approval, deploys and smoke-checks production, and reports the deployed revision for each environment

#### Scenario: Migration failure stops deployment
- **WHEN** a database migration fails in an environment
- **THEN** the workflow stops that environment's release, does not deploy the new client build there, and reports the failing migration

#### Scenario: Development failure blocks production
- **WHEN** any development stage, including its smoke checks, fails
- **THEN** the production release does not start and no production approval is requested

### Requirement: Secretless Azure authentication

The deployment pipeline SHALL authenticate to Azure using federated OpenID Connect credentials. It MUST NOT store a long-lived Azure client secret in the repository or workflow file.

#### Scenario: Workflow authenticates with OIDC
- **WHEN** the release workflow runs
- **THEN** it exchanges a short-lived GitHub identity token for Azure access and completes without a stored client secret

### Requirement: Versioned, idempotent migrations

Database migrations MUST be versioned, forward-only, and applied at most once. Re-running the pipeline MUST skip already-applied migrations, and destructive migrations MUST require explicit approval.

#### Scenario: Re-run does not reapply migrations
- **WHEN** the release pipeline runs with no new migration files
- **THEN** all previously applied migrations are skipped and the schema version is unchanged

#### Scenario: New migration applies once
- **WHEN** a new migration file is added to a release
- **THEN** the pipeline applies it once and records the new schema version

### Requirement: Environment approval for production

The production deployment SHALL use a protected GitHub environment that requires reviewer approval. Non-production validation and preview deployments MUST NOT require production approval.

#### Scenario: Production waits for approval
- **WHEN** a release reaches the production deployment job
- **THEN** the job waits for an authorized reviewer before changing production resources

#### Scenario: Pull-request build needs no approval
- **WHEN** a pull request runs validation
- **THEN** the workflow completes without a production approval prompt

### Requirement: Post-deployment smoke verification

After deployment, the pipeline SHALL call the API health endpoint and at least one read endpoint, and MUST fail the release and report the failure when either check is unhealthy.

#### Scenario: Healthy deployment passes
- **WHEN** the new revision is running and the health and read checks succeed
- **THEN** the pipeline marks the release successful

#### Scenario: Unhealthy deployment fails
- **WHEN** the health endpoint reports failure or times out after deployment
- **THEN** the pipeline marks the release failed and prints the rollback guidance

### Requirement: Rollback and recovery guidance

The pipeline and repository documentation MUST describe how to redeploy the previous known-good build and how to mitigate a bad database migration.

#### Scenario: Redeploy the previous revision
- **WHEN** an operator follows the rollback instructions after a bad release
- **THEN** the prior application revision is deployed and the health check passes

#### Scenario: Bad migration is mitigated
- **WHEN** a deployed migration causes a regression
- **THEN** the documented recovery step identifies the compensating action and does not require deleting production data

### Requirement: Build artifacts and deployment traceability

The pipeline SHALL retain the built client and API artifacts for each successful release and record the source commit, workflow run, and deployed environment in its output.

#### Scenario: Release is traceable to a commit
- **WHEN** a release completes
- **THEN** its logs and summary identify the commit SHA, workflow run, and target environment

#### Scenario: Artifact is available after the run
- **WHEN** a successful release has finished
- **THEN** the built artifacts remain downloadable from the workflow run for the configured retention period

### Requirement: Development environment stage

Every push to the main branch SHALL deploy to a development environment without requiring reviewer approval. The development environment MUST use its own Azure resource group, credentials, secrets, and infrastructure parameters, separate from production.

#### Scenario: Push deploys to development without approval
- **WHEN** a commit lands on main
- **THEN** the development release runs to completion without waiting for a reviewer

#### Scenario: Environments are isolated
- **WHEN** the development release runs
- **THEN** it changes only resources in the development resource group, using development parameters

### Requirement: Conditional infrastructure deployment

For each environment, the release SHALL deploy infrastructure only when:
- infrastructure source has changed since that environment's last successful infrastructure deployment, or
- no successful infrastructure deployment exists for that environment, or
- an operator explicitly requests it on a manual run.

When infrastructure is not deployed, the release MUST obtain the resource names and hostnames it needs from the environment's last successful infrastructure deployment. Each infrastructure deployment MUST record the source commit it deployed.

#### Scenario: Code-only push skips infrastructure
- **WHEN** a commit lands on main that does not change infrastructure source since the environment's last successful infrastructure deployment
- **THEN** that environment's release skips the infrastructure deployment and still deploys the API and SPA to the existing resources

#### Scenario: Infrastructure change deploys infrastructure
- **WHEN** infrastructure source differs from the commit of the environment's last successful infrastructure deployment
- **THEN** that environment's release deploys infrastructure before deploying the API

#### Scenario: Production catches up on a missed infrastructure change
- **WHEN** an earlier release that changed infrastructure reached development but not production, and a later code-only commit is released to production
- **THEN** the production release deploys infrastructure

#### Scenario: First deployment to an empty environment
- **WHEN** an environment has no successful infrastructure deployment
- **THEN** the release deploys infrastructure regardless of what changed

#### Scenario: Operator forces infrastructure deployment
- **WHEN** an operator starts the release manually and requests infrastructure deployment
- **THEN** each environment's release deploys infrastructure

### Requirement: Environment-targeted rollback

The rollback workflow SHALL let an operator choose the development or production environment. It SHALL redeploy the API and client artifacts built by a chosen earlier release run to that environment, then verify health. Rollback and release for the same environment MUST NOT run at the same time.

#### Scenario: Roll back development
- **WHEN** an operator runs rollback with environment development and an earlier release run identifier
- **THEN** that run's artifacts are redeployed to development and the development health check passes

#### Scenario: Roll back production
- **WHEN** an operator runs rollback with environment production and an earlier release run identifier
- **THEN** that run's artifacts are redeployed to production after approval and the production health check passes

#### Scenario: Rollback waits for an in-progress release
- **WHEN** a rollback is started while a release to the same environment is running
- **THEN** the rollback waits until that release finishes before changing the environment
