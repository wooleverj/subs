# Tasks

## 1. Topology spike and repository scaffolding

- [x] 1.1 Create `api/`, `shared/`, `db/migrations/`, and `infra/` directories and add npm workspaces for `shared` and `api`; verify `npm install` completes and `npm ls --workspaces --depth=0` lists both workspaces.
- [ ] 1.2 Spike the chosen topology: deploy a minimal Static Web Apps Standard resource linked to a Flex Consumption Functions app that reaches Azure SQL through a private endpoint; record the supported region and any linkage limitation in `docs/azure-topology.md`.
- [x] 1.3 Add API and client dependencies (`@azure/functions`, `mssql`, `zod`, `@tanstack/react-query`, `esbuild`) and remove `dexie`/`dexie-react-hooks` only after the client migration in group 7; verify `npm install` and `npm run build` still succeed.
- [x] 1.4 Add root scripts `dev:api`, `build:api`, `test:api`, `db:migrate`, and `db:dry-run`; verify each script runs and fails with a clear message when its prerequisites are missing.

## 2. Shared domain workspace

- [x] 2.1 Move domain types from `src/types.ts` into `shared/src/types.ts`, export them from `@subs/shared`, and update imports across `src/`; verify `npx tsc -b` passes.
- [x] 2.2 Move `src/algorithm/lineup.ts` and `src/algorithm/lineup.test.ts` into `shared/src/algorithm/`, update imports, and expose them from `@subs/shared`; verify all existing lineup tests pass from the shared workspace.
- [x] 2.3 Add an optional injected random source to `generateLineups` and `shuffle` (defaulting to `Math.random`), and add deterministic tests for tiebreaking; verify `npm run test` passes.
- [x] 2.4 Add Zod schemas for team, player, game-creation, roster-update, injury-sub, and id parameters in `shared/src/schemas.ts`; verify schema unit tests accept valid payloads and reject empty names, out-of-range jersey numbers, fewer than five active players, and interval greater than segment duration.
- [x] 2.5 Remove the transitional `src/types.ts` and `src/algorithm/lineup.ts` re-exports once all imports resolve to `@subs/shared`; verify no source file imports the removed paths and `npx tsc -b` passes.

## 3. Database schema and migrations

- [x] 3.1 Write `db/migrations/001_initial_schema.sql` creating `Teams`, `Players`, `Games`, `Segments`, `Shifts`, `ShiftSplits`, and `SchemaVersions` with foreign keys and cascade deletes; verify it applies to an empty SQL Server database.
- [x] 3.2 Implement the Node migration runner in `db/migrate.ts` using `mssql`, with `--dry-run`, transaction-per-migration, and `SchemaVersions` tracking; verify a fresh run applies version 001 and a second run skips it without error.
- [x] 3.3 Add `docker-compose.yml` for a local SQL Server instance and an `api/local.settings.example.json`; verify a developer can start SQL, run `npm run db:migrate`, and connect without editing tracked files.
- [x] 3.4 Add migration-runner tests covering ordering, idempotency, and rollback on a failing migration; verify `npm run test:api` passes.

## 4. API foundation and read endpoints

- [x] 4.1 Scaffold the Azure Functions v4 app in `api/` with a health function and shared request/response helpers; verify `GET /api/health` returns healthy when the database is reachable and `503` when it is not.
- [x] 4.2 Implement the SQL connection pool singleton with Key Vault/app-setting configuration and graceful startup failure; verify the API logs a clear configuration error when `SQL_CONNECTION_STRING` is absent.
- [x] 4.3 Implement the consistent `GET /api/bootstrap` read returning teams, players, games, segments, shifts, and shift splits in one transaction; verify an empty database returns empty collections and a seeded database returns the same snapshot twice.
- [x] 4.4 Implement the shared error contract `{ error: { code, message, fields? } }` and map validation, not-found, and database failures to 400/404/500; verify tests assert the shape and status for each case.
- [x] 4.5 Add API integration tests that run the bootstrap and health handlers against a disposable test database; verify they pass locally and are skipped when no test connection string is configured.

## 5. API commands for teams and players

- [x] 5.1 Implement `POST /api/teams`, `PATCH /api/teams/{id}`, and `DELETE /api/teams/{id}` with name validation and cascading delete; verify tests cover creation, rename, deletion, and that deleting a team removes its players, games, segments, shifts, and splits.
- [x] 5.2 Implement player create, update, archive, unarchive, and delete endpoints with jersey-number and duplicate-name validation; verify tests accept 0–99 and reject negative, 100+, and empty names.
- [x] 5.3 Add read-after-write tests: create a team and player, then call bootstrap and assert both appear; verify the test passes against the disposable database.
- [x] 5.4 Document the team and player endpoints in `docs/api.md`; verify each documented request/response matches an automated test.

## 6. API commands for games, lineups, and lifecycle

- [x] 6.1 Implement `POST /api/teams/{id}/games` to create the game, segments, and generated shifts in one transaction using `@subs/shared`; verify tests assert the segment count, shift count, and that at least five active players are required.
- [x] 6.2 Implement `POST /api/games/{id}/reshuffle` for draft games by replacing generated shifts transactionally; verify tests assert a new schedule and a playtime spread within one interval.
- [x] 6.3 Implement `POST /api/games/{id}/start`, `advance`, and `uncomplete`, including segment and game status transitions; verify tests walk a full game to completion, undo the last shift, and assert the restored current shift.
- [x] 6.4 Implement `POST /api/games/{id}/injury-sub` with the 50/50 split, active/injured roster update, and recalculation of only current and future shifts; verify tests assert completed shifts are unchanged and later lineups exclude the injured player.
- [x] 6.5 Implement `PUT /api/games/{id}/roster` to replace the active roster during an active game and recalculate only current and future shifts; verify tests assert completed shifts and prior playtime are preserved.
- [ ] 6.6 Add transaction-rollback tests for each game command by forcing a mid-operation failure; verify no partial games, segments, or shifts remain.
- [x] 6.7 Document the game and lifecycle endpoints, including the last-write-wins behavior, in `docs/api.md`; verify each documented example has a matching test.

## 7. Client API layer

- [x] 7.1 Implement `src/api/client.ts` with typed `getBootstrap`, team/player/game command functions, timeout handling, and `ApiError` parsing; verify unit tests cover success, 4xx field errors, and network failure.
- [x] 7.2 Add a TanStack Query provider and bootstrap query in `src/main.tsx`/`src/App.tsx` with focus refetch and a manual refresh action; verify the app renders from a mocked bootstrap response.
- [x] 7.3 Add query hooks for teams, team detail, games, and bootstrap-derived selectors; verify hooks return data, loading, and error states without importing Dexie.
- [x] 7.4 Delete `src/db/schema.ts`, `src/db/repositories/*`, and the Dexie hook in `src/hooks/usePlayers.ts`, and remove Dexie dependencies; verify `grep` finds no Dexie imports and `npm run build` passes.

## 8. Client route migration and offline behavior

- [ ] 8.1 Migrate `TeamList` and `RosterList` to the API hooks and commands; verify create, rename, delete, add player, edit player, and archive flows against the local API.
- [ ] 8.2 Migrate `GameSetup` and `ActivePlayerSelect` to API-backed reads and the create/update-roster commands; verify game creation and mid-game roster editing navigate to the correct screens and persist after reload.
- [ ] 8.3 Migrate `LineupDisplay` and `GamedayMode` to display server-returned lineups and call `start`, `reshuffle`, `advance`, `uncomplete`, and `injury-sub`; verify a full game can be run from a second browser and both see the same state after refresh.
- [x] 8.4 Add a global offline/unreachable banner that disables mutations and offers retry, driven by query/mutation network errors and `navigator.onLine`; verify a stopped API shows the banner and blocks saves without writing local data.
- [x] 8.5 Update `vite.config.ts` to exclude `/api/*` from navigation fallback and runtime caching while keeping asset precache and installability; verify an installed PWA deep link and API call work without a stale shell.
- [x] 8.6 Remove the now-unused local `PlannedPlaytime` type and any remaining local-persistence code; verify `npm run lint`, `npx tsc -b`, and `npm run test` pass.

## 9. Azure infrastructure as code

- [x] 9.1 Create `infra/main.bicep` and modules for monitoring, Key Vault, SQL, networking, Functions, Static Web Apps, and budget; verify `az bicep build --file infra/main.bicep` succeeds.
- [x] 9.2 Add `infra/environments/dev.bicepparam` and `prod.bicepparam` with region, names, SKUs, retention, and alert recipients; verify `az deployment group what-if` produces the expected resources without secret values in the file.
- [x] 9.3 Configure the SQL serverless database, private endpoint, private DNS zone, and Functions VNet integration; verify a connection attempt from outside the VNet is refused and the Function can run `SELECT 1`.
- [x] 9.4 Configure the Functions managed identity, Key Vault reference for the SQL connection string, Application Insights, and Static Web App linked backend; verify the deployed API reads its secret without a committed credential.
- [x] 9.5 Add `public/staticwebapp.config.json` with SPA fallback excluding `/api/*`, HTTPS, and the CSP/security headers; verify a deployed deep link loads the SPA and `/api/health` reaches the function.
- [x] 9.6 Add SQL auto-pause, PITR retention, and a resource-group budget alert; verify the budget and auto-pause settings appear in the deployment output and the portal.

## 10. CI and release pipelines

- [x] 10.1 Replace the GitHub Pages workflow with `.github/workflows/ci.yml` running install, lint, type-check, client tests, API tests, client build, and API bundle on pull requests; verify the workflow passes on a pull request and fails when a test is intentionally broken.
- [x] 10.2 Add `.github/workflows/deploy.yml` with OIDC Azure login and ordered stages for infrastructure, migrations, API deploy, SPA deploy, and smoke checks using `needs:`; verify YAML lint passes and a failed migration stage stops later stages.
- [ ] 10.3 Configure the production GitHub environment with required reviewers and document the one-time federated credential, environment secret, and resource-group bootstrap steps; verify a production run waits for approval and a pull-request run does not.
- [x] 10.4 Add post-deploy smoke checks for `GET /api/health` and `GET /api/bootstrap`, upload client/API artifacts with retention, and print commit/environment traceability; verify a successful run retains artifacts and a broken health endpoint fails the run.
- [ ] 10.5 Add rollback steps that redeploy the previous retained artifacts and verify health; rehearse the rollback in the dev environment and record the result in `docs/runbook.md`.

## 11. Local development, documentation, and operations

- [x] 11.1 Configure the Vite dev proxy for `/api` and document `npm run dev` with `npm run dev:api`; verify a UI action reaches the local Functions host without CORS errors.
- [x] 11.2 Rewrite `README.md` for the cloud architecture, prerequisites, local setup, migration commands, and the online-only behavior; verify every command as written runs successfully.
- [x] 11.3 Write `docs/runbook.md` covering deployment, smoke checks, backup/restore, PITR, data reset, cost monitoring, and rollback; verify each procedure names the exact command or portal action and its success signal.
- [x] 11.4 Document the accepted no-auth risk and the future `user-auth` path in `docs/security.md`; verify the document names the exposed data, mitigations, and the boundary of v1.

## 12. Integration verification and release readiness

- [ ] 12.1 Deploy the full stack to the dev resource group from a pull request merge and run the smoke checks; verify health, bootstrap, and a complete game lifecycle succeed against the deployed URLs.
- [ ] 12.2 Run a two-browser test against the deployed app: create a team and game in one browser, observe it in the second, run shifts and an injury sub, and confirm both converge after refresh; record the result in `docs/runbook.md`.
- [ ] 12.3 Verify the installed PWA loads deep links, shows the offline banner when the API is unreachable, and does not serve stale roster data; record the result in `docs/runbook.md`.
- [ ] 12.4 Confirm the monthly cost estimate and budget alert, and verify SQL auto-pause occurs after the configured idle period; record actual costs and any SKU changes in `docs/runbook.md`.

## Workflow follow-up

- Archive the change after implementation and review requirements are satisfied.
- Re-run `openspec validate add-azure-multiuser-hosting --strict` before archiving and confirm no open tasks remain.
