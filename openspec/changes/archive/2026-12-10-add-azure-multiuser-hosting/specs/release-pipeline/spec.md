# Spec Delta

## Purpose

Defines the automated build, validation, infrastructure deployment, database migration, and release process that ships the cloud-hosted Subs app safely and repeatably.

## ADDED Requirements

### Requirement: Pull-request quality gates

Every pull request SHALL run dependency installation, linting, type checking, unit tests, and a production build. A failing check MUST fail the pull request workflow.

#### Scenario: Failing test blocks the check
- **WHEN** a pull request contains a failing unit test
- **THEN** the validation workflow reports failure and records the failing test output

#### Scenario: Successful pull request validates
- **WHEN** a pull request passes linting, type checking, tests, and build
- **THEN** the validation workflow reports success and produces a build artifact

### Requirement: Ordered production release

A push to the main branch SHALL build and validate the app, deploy infrastructure, apply pending database migrations, deploy the SPA and API, and run smoke checks, in that order. A failed step MUST stop the release before later steps run.

#### Scenario: Happy-path release
- **WHEN** a valid commit lands on main
- **THEN** the workflow completes every stage and reports a deployed revision with passing smoke checks

#### Scenario: Migration failure stops deployment
- **WHEN** a database migration fails
- **THEN** the workflow stops, does not deploy the new client build, and reports the failing migration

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
