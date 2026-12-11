# azure-hosting Specification

## Purpose

Defines the reproducible Azure infrastructure, runtime configuration, observability, and cost guardrails required to host the shared Subs application.

## Requirements

### Requirement: Reproducible infrastructure as code

All Azure resources MUST be defined as Bicep templates and deployable to a target subscription and resource group without manual portal configuration. Templates SHALL accept parameters for environment, region, and resource naming and MUST be safe to redeploy.

#### Scenario: Deploy to an empty resource group
- **WHEN** an operator runs the infrastructure deployment against a resource group with no Subs resources
- **THEN** it creates the static web app, API hosting, SQL server and database, monitoring, and secret storage needed by the app

#### Scenario: Re-run the same deployment
- **WHEN** the same template is deployed again with unchanged parameters
- **THEN** the deployment succeeds without deleting data or duplicating resources

### Requirement: Static Web App hosting topology

The system SHALL serve the production SPA from Azure Static Web Apps Standard and host the HTTP API as integrated Azure Functions in the same static web app. Requests under `/api/*` MUST reach the API, and other routes MUST fall back to the SPA entry point.

#### Scenario: Deep link loads the SPA
- **WHEN** a visitor requests `/teams/<id>/game-setup` directly
- **THEN** Static Web Apps returns the SPA entry point and the client router renders the route

#### Scenario: API route reaches the function
- **WHEN** a client requests `/api/health`
- **THEN** the request is handled by the API rather than the SPA fallback

### Requirement: Managed database with versioned schema

The system SHALL use an Azure SQL serverless database. The schema MUST be created and changed only through versioned migrations, and the application connection string MUST be supplied through configuration or a secret store, never committed to the repository.

#### Scenario: Application connects without a committed secret
- **WHEN** the deployed API starts
- **THEN** it reads the SQL connection string from app settings or Key Vault and connects successfully

#### Scenario: Schema is versioned
- **WHEN** a new migration is applied to a fresh database
- **THEN** the resulting tables match the application model and the applied version is recorded

### Requirement: Observability and health reporting

The system SHALL send API requests, failures, and health signals to Application Insights or Log Analytics. A health endpoint MUST report whether the API can reach the database.

#### Scenario: Failed request is traceable
- **WHEN** an API request fails server-side
- **THEN** an entry with status, route, and error detail is available in the monitoring workspace

#### Scenario: Database outage is visible
- **WHEN** the API cannot reach Azure SQL
- **THEN** the health endpoint reports a degraded or unhealthy status instead of success

### Requirement: Environment separation and configuration

The system SHALL support at least development and production environments with separate configuration and secrets. Environment-specific values MUST be provided through deployment parameters, app settings, or GitHub environments rather than hard-coded in source.

#### Scenario: Production uses its own database
- **WHEN** the production workflow deploys the app
- **THEN** the API uses the production SQL connection string and not a development database

#### Scenario: Misconfigured environment fails fast
- **WHEN** a required setting such as the SQL connection string is missing
- **THEN** the deployment or health check fails with a clear message rather than serving broken data

### Requirement: Network access boundaries

The system MUST expose only HTTPS endpoints for the SPA and API to the public internet. Azure SQL MUST NOT accept unrestricted public connections; only the hosted API and controlled migration runs may connect.

#### Scenario: Direct internet access to SQL is blocked
- **WHEN** a client outside the allowed Azure or migration network tries to open a SQL connection
- **THEN** the connection is refused by the SQL firewall

#### Scenario: Public app access still works
- **WHEN** a visitor loads the static web app URL
- **THEN** the SPA and API respond over HTTPS without exposing the database

### Requirement: Cost and lifecycle guardrails

The infrastructure SHALL enable Azure SQL serverless auto-pause and a budget alert for the Subs resource group. The repository MUST document the expected low-usage monthly cost and how to tear down or pause resources.

#### Scenario: Idle database pauses
- **WHEN** the database has no activity for the configured auto-pause delay
- **THEN** Azure SQL pauses and stops accruing compute charges

#### Scenario: Budget threshold notifies the owner
- **WHEN** spending in the resource group approaches the configured budget
- **THEN** Azure sends an alert to the configured recipients

### Requirement: Static asset delivery configuration

The static web app SHALL serve the built assets with correct content types and cache behavior, apply a restrictive content security policy, and keep the installable web app manifest and icons reachable.

#### Scenario: Built assets load with correct headers
- **WHEN** a browser requests the production JavaScript, CSS, manifest, and icons
- **THEN** each response has the expected content type and the SPA can install as a web app

#### Scenario: Content security policy is applied
- **WHEN** a page is served in production
- **THEN** the response includes a content security policy that allows the app's own scripts, styles, and API origin
