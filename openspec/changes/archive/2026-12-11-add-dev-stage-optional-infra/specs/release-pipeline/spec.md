## MODIFIED Requirements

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

## ADDED Requirements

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
