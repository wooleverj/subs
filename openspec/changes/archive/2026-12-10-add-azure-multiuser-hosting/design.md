# Design

## Context

See `proposal.md` - Why. The current app is a Vite SPA whose only persistence is Dexie/IndexedDB (`src/db/schema.ts`), read directly by routes through `useLiveQuery`. All domain logic lives in `src/db/repositories/games.ts` and `src/algorithm/lineup.ts`. IDs are client-generated UUID strings, array fields (`activePlayerIds`, `injuredPlayerIds`) and shift lineups are stored as JSON strings, and `plannedPlaytimes` exists in the schema but is unused by any route.

Constraints that shape this design:

- The v1 product has **no authentication** and shared read/write access, so the design must be cheap, simple, and easy to reset rather than hardened for untrusted tenants.
- The existing fairness algorithm is the product's core behavior and is covered by `src/algorithm/lineup.test.ts`; it must move server-side without changing its fairness guarantees.
- Azure Static Web Apps Standard is the chosen host, with Functions as the API and Azure SQL as storage.
- The repo currently deploys the SPA to GitHub Pages via `.github/workflows/deploy.yml`; that workflow is replaced by the Azure release pipeline.
- Low-usage cost target is roughly US$30/month or less, with SQL serverless auto-pause.

## Goals / Non-Goals

**Goals:**

- One shared cloud dataset that every visitor reads and writes through a single API.
- Server-authoritative lineup generation and game lifecycle transitions, so two browsers cannot diverge.
- A reproducible Azure environment and a single ordered release path from `main`.
- A local development loop that does not require Azure access for every UI change.
- Preserve the existing algorithm's behavior and tests while relocating them.

**Non-Goals:**

- User accounts, roles, ownership, audit trails, or per-tenant isolation. These are a future `user-auth` capability.
- Migrating existing IndexedDB data, offline editing, or conflict resolution beyond last-write-wins.
- Horizontal scale beyond a small league, multi-region, or high availability SLAs.
- Normalizing every array/JSON field into relational child tables in v1.
- Real-time push (SignalR/WebSockets). Clients refresh and refetch on focus.

## Decisions

### 1. Topology: Static Web Apps Standard + linked Azure Functions + Azure SQL serverless

The SPA is built by Vite and deployed to Azure Static Web Apps Standard. The API is a separate Azure Functions app (Node.js 20, Functions v4 programming model, Flex Consumption) linked to the Static Web App as a bring-your-own backend. Azure SQL is a serverless General Purpose database.

Why: it matches the selected hosting shape, keeps the SPA and API on one origin (`/api/*` is proxied by Static Web Apps, so no CORS and a simple CSP), and a dedicated Functions app can use VNet outbound integration to reach Azure SQL through a private endpoint. Managed functions inside Static Web Apps were rejected because they cannot be VNet-integrated for the private SQL endpoint.

Alternatives considered:

- **Managed functions in Static Web Apps**: simplest, but forces SQL to accept public/Azure-services connections, which conflicts with the network requirement.
- **App Service serving SPA + API**: one deploy unit, but loses Static Web Apps' global static edge and built-in SPA routing.
- **Container Apps API**: viable and VNet-friendly, but adds container build/registry overhead for a small API.

The linked-backend support for Flex Consumption must be validated in an early spike (see Risks). Fallback is a Functions Premium/App Service plan, or managed functions plus a restricted SQL firewall rule with the trade-off documented.

### 2. API shape: bootstrap snapshot plus small REST command endpoints

The client loads `GET /api/bootstrap`, which returns teams, players, games, segments, shifts, shift splits, and a schema/version marker in one consistent read. Writes are explicit commands rather than generic CRUD, so multi-table invariants stay server-side:

- `POST /api/teams`, `PATCH /api/teams/{id}`, `DELETE /api/teams/{id}`
- `POST /api/teams/{id}/players`, `PATCH /api/players/{id}`, `DELETE /api/players/{id}` (archive/unarchive via PATCH)
- `POST /api/teams/{id}/games` (create + generate), `POST /api/games/{id}/reshuffle`
- `POST /api/games/{id}/start`, `POST /api/games/{id}/advance`, `POST /api/games/{id}/uncomplete`
- `POST /api/games/{id}/injury-sub`, `PUT /api/games/{id}/roster`
- `GET /api/health`

Why: every existing repository operation is transactional across games, segments, and shifts. A generic resource API would either duplicate that logic in the client or allow partial writes. The bootstrap endpoint matches the spec's consistent-snapshot requirement and keeps the first paint to one request.

Server generates all UUIDs and timestamps. Array fields and lineup JSON remain `NVARCHAR(MAX)` JSON strings to match the existing model; core relationships (team, player, game, segment, shift, shift split) are real foreign keys. `plannedPlaytimes` is not created in v1 because nothing uses it.

Each command runs in a SQL transaction and bumps an `UpdatedAt` column. There is no optimistic concurrency check; overlapping writes resolve last-write-wins, matching the spec.

### 3. Shared domain package: npm workspace `shared/`

Create a `shared/` workspace containing:

- Domain types (moved from `src/types.ts`)
- The lineup algorithm (moved from `src/algorithm/lineup.ts`, tests moved with it)
- Zod request/response schemas used by both API validation and client form validation

The root client and `api/` both depend on `@subs/shared` through npm workspaces. The API is bundled with esbuild into a self-contained `api/dist` before deployment, so the Functions zip contains the shared code and no workspace resolution is required at runtime. `src/types.ts` and `src/algorithm/lineup.ts` become thin re-exports during the transition, then are removed once imports are updated.

The algorithm gains an optional injected random source (defaulting to `Math.random`) so server tests and deterministic cases do not depend on global randomness. The fairness behavior and existing test assertions stay unchanged.

Alternatives considered: duplicating types/algorithm (drift risk), TypeScript path aliases without a package (fragile API deployment), or a full monorepo move of the Vite app (unnecessary churn).

### 4. Persistence: `mssql` driver and a small versioned migration runner

Use the `mssql` package with a shared connection pool per Functions instance. Schema changes are forward-only `.sql` files under `db/migrations/`, applied by a Node runner that records versions in `dbo.SchemaVersions` inside a transaction. The runner is idempotent, supports `--dry-run`, and is invoked by the release pipeline and by local development scripts.

Why: the team already runs Node/TypeScript, so a small runner avoids adding Flyway (JVM), EF Core (.NET), or Prisma's generated-client workflow. Alternatives such as Prisma were rejected for v1 because the data model is small and the API needs explicit multi-statement transactions.

Schema outline:

- `Teams(Id uniqueidentifier PK, Name nvarchar(200), CreatedAt, UpdatedAt)`
- `Players(Id PK, TeamId FK, Name, Number tinyint null, IsArchived bit, UpdatedAt)`
- `Games(Id PK, TeamId FK, Name, ActivePlayerIdsJson, InjuredPlayerIdsJson, Structure, DurationMinutes, SubstitutionIntervalMinutes, MaxConsecutiveShifts, Status, CreatedAt, UpdatedAt)`
- `Segments(Id PK, GameId FK, Number, Label, Status)`
- `Shifts(Id PK, GameId FK, SegmentId FK, StartMinute, EndMinute, LineupJson, Status)`
- `ShiftSplits(Id PK, ShiftId FK, Minute, PlayerOutId, PlayerInId)`
- `SchemaVersions(Version PK, AppliedAt)`

`ON DELETE CASCADE` covers team → players/games → segments/shifts → splits, so team deletion remains one statement.

### 5. Client data layer: TanStack Query, no Dexie

Replace `useLiveQuery`/`db.*` with a typed `src/api/` client and TanStack Query:

- A `bootstrap` query seeds a normalized client cache.
- Command mutations invalidate the bootstrap query (or apply the returned snapshot), then navigate.
- `refetchOnWindowFocus` and a manual refresh surface changes made by other visitors.
- A shared `ApiError` type renders the API's `{ error: { code, message, fields? } }` contract.

Why TanStack Query over a hand-rolled store: the app now has shared, externally changing server state; focus refetch, request deduplication, and mutation invalidation are exactly the behaviors needed, and the library is small. Alternatives: SWR (similar, less mutation tooling), RTK Query (heavier), or keeping Dexie as a cache (contradicts online-only and creates sync ambiguity).

Remove `dexie` and `dexie-react-hooks` from runtime dependencies, delete `src/db/schema.ts` and `src/db/repositories/*`, and delete or rewrite `src/hooks/usePlayers.ts`.

### 6. Online-only behavior with an installable shell

The PWA remains installable but stops caching roster data:

- Workbox precaches only built app assets; no runtime caching for `/api/*`.
- `navigateFallbackDenylist` excludes `/api/*` so deep links to the API are not answered with `index.html`.
- The client shows an offline/unreachable banner when `navigator.onLine` is false or a request fails with a network error, disables save actions, and offers retry.
- No write queue, optimistic local persistence, or background sync.

This is a deliberate reduction from the current offline-first promise and is called out in the proposal as breaking.

### 7. Security posture: unauthenticated by decision, private database, no committed secrets

- No sign-in in v1. This is an accepted risk: anyone with the URL can read and destroy shared data.
- Azure SQL has no public endpoint; it is reachable only through a private endpoint from the Functions VNet.
- The Functions app uses a system-assigned managed identity to read the SQL connection string from Key Vault via a Key Vault reference in app settings. No secret is committed or stored in workflow YAML.
- Static Web Apps serves HTTPS only with a restrictive CSP (`default-src 'self'`; `connect-src 'self'`; `img-src 'self' data:`; no framing).
- Application Insights records request failures without logging connection strings or full request bodies.

Mitigations for the missing auth: short SQL point-in-time-restore retention, budget alerts, a documented "reset data" procedure, and a named future `user-auth` capability. A shared access key was considered and rejected because it adds friction without real security and would need to be embedded in the public SPA.

### 8. Infrastructure: Bicep modules with environment parameter files

`infra/main.bicep` composes modules: `staticWebApp`, `functions`, `sql`, `networking`, `monitoring`, `keyVault`, and `budget`. `infra/environments/dev.bicepparam` and `prod.bicepparam` supply names, region, SKUs, and alert recipients. Deployments use a resource-group scope and are safe to re-run.

Key settings:

- SQL serverless `GP_S_Gen5_1`, auto-pause after 60 minutes, 32 GB max, PITR retention 7 days (dev) / 35 days (prod), private endpoint and private DNS zone.
- Functions Flex Consumption, Node 20, `WEBSITE_RUN_FROM_PACKAGE`/zip deploy, VNet integration subnet, Key Vault reference for `SQL_CONNECTION_STRING`, App Insights connection string.
- Static Web Apps Standard with a custom domain optional; linked backend points at the Functions app.
- Budget alert on the resource group.

Alternatives considered: Terraform (fine, but Bicep is Azure-native and has no state backend), manual portal setup (not reproducible), and Azure Container Apps (more moving parts).

### 9. Pipelines: CI on pull requests, ordered release on main

Two GitHub Actions workflows replace the GitHub Pages deploy:

- `ci.yml` (pull request): install, lint, type-check, unit tests, API tests, production client build, API bundle. Uploads build artifacts on success.
- `deploy.yml` (`push` to `main` and `workflow_dispatch`): build once, then deploy infrastructure with OIDC (`azure/login` + `azure/arm-deploy`), run database migrations, deploy the Functions zip, deploy the SPA to Static Web Apps, then smoke-test `GET /api/health` and `GET /api/bootstrap`.

Ordering is enforced with `needs:` so a failed migration or API deploy stops the client release. Production uses a protected GitHub environment with required reviewers; pull-request CI uses no environment approval. Azure authentication is OIDC federated credentials only; no client secret. Artifacts retain the client `dist`, API bundle, and deploy manifests for traceability.

Rollback re-runs the workflow from the previous known-good commit (or redeploys its retained artifacts) and verifies health. Migrations are forward-only with a compensating migration for regressions; catastrophic cases use SQL PITR.

### 10. Local development

- `npm run dev` runs Vite with a `/api` proxy to `http://localhost:7071`.
- `npm run dev:api` runs the Functions host against local settings.
- `api/local.settings.example.json` documents `SQL_CONNECTION_STRING`; the real file is gitignored.
- A Docker Compose file can start SQL Server for fully local work; otherwise developers point at the dev database.
- `npm run db:migrate` applies migrations locally.

No Static Web Apps CLI is required for normal UI work.

### 11. Observability and health

Application Insights receives Functions requests, exceptions, and dependency calls. `GET /api/health` runs `SELECT 1` and returns `200` with `{ status: "healthy", database: "up" }` or `503` with a degraded status. The release smoke step asserts both health and a bootstrap read, so a running but misconfigured API fails the deployment.

## Risks / Trade-offs

- **[Static Web Apps may not link a Flex Consumption Functions app in every region]** → Validate with a spike before building the full pipeline; fall back to a supported Functions plan or managed functions with a documented SQL firewall trade-off.
- **[No authentication means anyone can delete all data]** → Accepted for v1; mitigate with PITR, budget alerts, a reset runbook, and a follow-up `user-auth` change.
- **[Private endpoint and VNet integration raise cost and setup complexity]** → Budget alert and documented SKUs; if the cost target is strict, fall back to a restricted SQL firewall rule and record the weaker isolation.
- **[Last-write-wins can silently discard a concurrent edit]** → Small user count, refetch on focus, `UpdatedAt` for ordering, and a visible refresh affordance.
- **[Moving generation to the server changes schedules users saw locally]** → Explicit fresh-start policy and no IndexedDB migration; the algorithm's fairness tests still pass.
- **[Server-side randomness can make tests flaky]** → Inject the random source and keep fairness assertions statistical, as the existing tests already are.
- **[SQL serverless cold starts add first-request latency]** → Accept for v1; consider a higher minimum capacity if latency is unacceptable.
- **[Service worker can serve stale shells or intercept API routes]** → Exclude `/api/*` from navigation fallback and runtime caching, and test an installed PWA against the deployed API.
- **[Duplicate team/game names and unauthenticated ID guessing]** → IDs are server-generated UUIDs; duplicate names remain allowed by design.
- **[One-time OIDC/federated credential and GitHub environment setup is manual]** → Document bootstrap steps in the runbook; pipeline changes after that are code-only.

## Migration Plan

1. Spike the topology: Static Web Apps Standard linked to a Flex Consumption Functions app that reaches Azure SQL through a private endpoint.
2. Introduce the `shared/` workspace and move types, algorithm, and tests; confirm the existing fairness suite passes.
3. Build the SQL schema, migration runner, and API commands against the moved algorithm.
4. Replace client Dexie access with the API client and TanStack Query; add offline/unreachable states.
5. Add Bicep modules, parameter files, and both workflows; replace the GitHub Pages workflow.
6. Deploy to a development resource group, run smoke checks, exercise the full game lifecycle, then promote to production behind the protected environment.
7. Document local setup, Azure bootstrap, cost, backup/restore, and rollback in the README and a runbook.

Rollback: redeploy the previous retained SPA and API artifacts, verify `/api/health` and a bootstrap read, and apply a compensating migration if the bad release changed the schema. Use SQL PITR only when forward recovery is not possible.

## Open Questions

- Which Azure region should be the default for dev and prod (needs Flex Consumption, Static Web Apps Standard, and SQL serverless availability)? Answer during the topology spike.
- Should the old GitHub Pages deployment be deleted outright or kept as a manual static demo? Default in tasks: delete it to avoid two sources of truth.
- Who receives budget alerts and production deployment approvals? Fill in the `prod.bicepparam` and GitHub environment settings during provisioning.
