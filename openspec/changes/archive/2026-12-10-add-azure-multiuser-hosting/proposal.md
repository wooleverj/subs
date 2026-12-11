# Proposal

## Why

Subs currently stores every team, player, and game in the browser's IndexedDB. Data is stranded on one device, there is no central backup, and two coaches cannot work with the same league data. We already have an Azure pay-as-you-go subscription; hosting the app there gives the league one shared dataset and a repeatable, automated release process.

## What Changes

- Add a cloud-hosted data service backed by Azure SQL and exposed through an Azure Functions HTTP API. The server becomes the source of truth for teams, players, games, segments, shifts, and shift splits.
- Move lineup generation to the server so every client sees the same schedule, while keeping the existing algorithm behavior (rested-first greedy round-robin, soft max-consecutive limit, re-shuffle randomization).
- Allow every visitor to view and edit all teams. **No authentication or user accounts in v1.** Anyone with the app URL has full read/write access.
- Make the client online-only: replace direct Dexie reads and writes with API-backed data access. Remove offline editing and offline data guarantees; the PWA shell remains installable but does not cache roster data.
- **BREAKING**: Existing IndexedDB data is not migrated. Cloud accounts start with an empty dataset.
- Add Bicep infrastructure for Azure Static Web Apps (Standard), managed Azure Functions API, Azure SQL serverless, Application Insights, and Key Vault-backed configuration.
- Add GitHub Actions YAML for pull-request quality gates and for main-branch build, infrastructure deployment, SQL migration, and release with smoke tests.
- Update project documentation and configuration so local development, deployment, and the new online-only behavior are explicit.

## Capabilities

### New Capabilities

- `cloud-data-service`: Cloud persistence and HTTP API for all roster and game data, server-side lineup generation, shared unauthenticated access, and online-only client behavior.
- `azure-hosting`: Reproducible Azure infrastructure (Static Web Apps, Functions, Azure SQL, observability, secrets, networking) and runtime configuration for development and production environments.
- `release-pipeline`: GitHub Actions build/release workflows, infrastructure deployment, database migrations, quality gates, smoke checks, and rollback/runbook expectations.

### Modified Capabilities

None. `openspec/specs/` is empty, so every capability in this change is new.

## Impact

- **Client code**: `src/db/schema.ts` and `src/db/repositories/*` are replaced by API-backed data access; `src/routes/*` move off `useLiveQuery`/Dexie; `src/algorithm/lineup.ts` becomes shared server/client code; PWA service-worker caching is narrowed.
- **New backend**: `api/` Azure Functions (Node/TypeScript), SQL schema and migrations, request validation, error handling, health endpoint.
- **New infrastructure**: `infra/` Bicep templates, environment parameter files, Static Web Apps configuration.
- **CI/CD**: new `.github/workflows/*.yml` workflows, OIDC federation to Azure, GitHub environment secrets, SQL migration step.
- **Dependencies**: adds a SQL driver and API runtime libraries; removes Dexie as the runtime source of truth (may remain as a local read cache or be removed).
- **Operations**: monthly Azure cost target under roughly US$30 at low usage; SQL serverless auto-pause; Application Insights logging; documented backup/restore and rollback.
- **Security posture**: explicitly weaker in v1 because there is no sign-in. This is recorded as an accepted risk with a future `user-auth` capability path.
