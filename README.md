# Subs

Lineup planning for youth basketball. Coaches create a team and roster, configure a
game, and Subs generates fair playing-time shifts. During games you can advance
shifts, make emergency injury substitutions, and rebalance the roster while
completed shifts stay untouched.

This version is **cloud-hosted and multi-user**: every team, roster, and game is
shared through a central API. There are no user accounts in v1, so anyone with the
URL can view and edit the shared data. See `docs/security.md`.

## Architecture

| Layer | Technology |
| --- | --- |
| Web app | React 19 + Vite 8 + Tailwind v4, hosted on Azure Static Web Apps (Standard) |
| API | Azure Functions v4 (Node 20, Flex Consumption) linked to the Static Web App |
| Data | Azure SQL Database serverless, reached through a private endpoint |
| Secrets | Azure Key Vault referenced by the Function's managed identity |
| Shared code | npm workspace `shared/` (types, Zod schemas, lineup algorithm) |
| Monitoring | Application Insights + Log Analytics |
| Infrastructure | Bicep in `infra/`, deployed by GitHub Actions with OIDC |

Data lives only on the server. The app is **online-only for edits**: reads are
fetched from the API and writes require connectivity. The PWA still installs and
precaches its shell, but it never serves stale API data.

Repository layout:

```
src/            React client
shared/         @subs/shared domain types, schemas, lineup algorithm
api/            Azure Functions HTTP API (@subs/api)
db/             SQL migrations and migration runner
infra/          Bicep modules and environment parameters
.github/        CI, deploy, and rollback workflows
docs/           API reference, runbook, security, topology notes
openspec/       Change proposal, design, specs, and tasks
```

## Prerequisites

- Node.js 20
- npm 10+
- Docker Desktop (optional, for local SQL Server)
- Azure Functions Core Tools v4 (`func`) for running the API locally
- An Azure subscription for deployment

## Local development

Install dependencies once from the repository root:

```bash
npm install
```

Start SQL Server, apply migrations, then run the API and client in separate
terminals.

```bash
# 1. Local SQL Server
docker compose up -d

# 2. Connection string for local work
#    PowerShell
$env:SQL_CONNECTION_STRING = "Server=localhost,1433;Database=subs;User Id=sa;Password=Your_password123;TrustServerCertificate=true;Encrypt=false"

# 3. Apply migrations
npm run db:migrate

# 4. API (http://localhost:7071)
cp api/local.settings.example.json api/local.settings.json   # first time only
npm run dev:api

# 5. Client (http://localhost:5173)
npm run dev
```

The Vite dev server proxies `/api` to `http://localhost:7071`, so no CORS
configuration is needed.

Useful commands:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite client dev server |
| `npm run dev:api` | Azure Functions host |
| `npm test` | Client + shared unit tests |
| `npm run test:api` | API and migration tests |
| `npm run lint` | ESLint |
| `npx tsc -b` | Client/shared type-check |
| `npx tsc -p api/tsconfig.json` | API type-check |
| `npm run build` | Production client build |
| `npm run build:api` | Bundle the API into `api/deploy` |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:dry-run` | List pending migrations without applying |

### Integration tests

API integration tests need a disposable SQL database. They are skipped when no
connection string is present.

```bash
$env:TEST_SQL_CONNECTION_STRING = "Server=localhost,1433;Database=subs_test;User Id=sa;Password=Your_password123;TrustServerCertificate=true;Encrypt=false"
npm run test:api
```

## Configuration

| Variable | Where | Purpose |
| --- | --- | --- |
| `SQL_CONNECTION_STRING` | API app settings / `api/local.settings.json` | SQL connection. In Azure this is a Key Vault reference. |
| `MIGRATE_KEY` | API app settings / pipeline secret | Shared secret for the in-VNet migration endpoint. |
| `VITE_API_BASE_URL` | Client build (optional) | Overrides the API base URL. Leave unset when the API is linked to the Static Web App. |

Never commit `api/local.settings.json` or real secrets.

## How it works

### Game structure

A game is a fixed set of records generated once at creation time, so the whole plan
is reviewable before tip-off:

```
Game
└── Segment  (2 for halves, 4 for quarters; labelled H1/H2 or Q1–Q4)
    └── Shift  (ceil(segmentDuration / interval); the last may be shorter)
        └── ShiftSplit  (injury substitutions within a shift)
```

Each shift stores its lineup as a JSON array of player IDs in `shift.lineupJson`
rather than as join rows. Names are not snapshotted: every screen resolves them
from the roster at render time, so renaming a player also updates past games.

### The lineup algorithm

`shared/src/algorithm/lineup.ts`. This is a **deterministic greedy round-robin**,
not the weighted-random algorithm described in `design.md`.

`generateLineups` walks shifts in chronological order, carrying a per-player
timeline of `totalPlaytime`, `consecutivePlayed`, and `lastShiftPlayed`. For each
shift it sorts the active players by rested first, then least cumulative playtime,
then a tiebreaker, and takes the first five who have not hit
`maxConsecutiveShifts`.

Randomization is deliberately narrow. A shuffled ordering is used only for the
tiebreaker, and only when every player starts level, so a fresh game or Re-shuffle
varies while a mid-game recalculation stays deterministic for the same inputs.
The consecutive limit is a soft bound: if too few players are eligible, the
skipped players are appended anyway rather than failing to field five.

### Positions and lineup templates

A player may have a position (`G`, `F`, `C`) or none. **No position means flex** —
eligible for any template slot. That is the default, so an unpositioned roster
keeps working exactly as before.

A game may carry a **lineup template**: five slot labels, one per player on court
(`[G,G,F,F,C]`, `[G,G,G,F,F]`, and so on). It is picked in Game Setup, snapshotted
onto the game at creation, and can pre-fill from the team's default. With no
template the greedy above runs unchanged.

With a template, filling five labelled slots is an assignment problem, so
`shared/src/algorithm/positions.ts` solves it as min-cost bipartite matching. Three
priorities vary only the cost of a position mismatch:

- **`EQUAL_TIME`** — no solver; the template is ignored and playtime wins.
- **`BALANCED`** — the template holds unless breaking it costs less than one shift
  of fairness.
- **`TEMPLATE`** — a hard constraint; fairness and the consecutive limit yield.

`shouldUseSolver` falls back to greedy when there is no template, when the priority
is `EQUAL_TIME`, or when a `BALANCED` template cannot be satisfied at creation time.
Mid-game those rules do not apply: an injury that makes the template unsatisfiable
keeps it as a soft constraint and flags the shift rather than silently going
position-blind. `templateDiagnostics` reports unsatisfiability arithmetically so a
locked-out position group is caught.

### Mid-game recalculation

Both injury subs and roster edits recalculate the rest of the game the same way:

1. Lock in playtime already earned — completed shifts, plus the current shift's
   split time.
2. Rebuild consecutive-play state from completed and current shifts via
   `computeTimelineState`.
3. Flatten every remaining shift across all future segments into one call to
   `generateLineups`, passing that playtime and state.
4. Write the generated lineups back over the existing shift rows.

Flattening is load-bearing: regenerating segment by segment would reset consecutive
tracking at every boundary. Playtime is always derived from shifts, never
snapshotted.

### Game history

`/teams/:teamId/games` lists every game for a team, newest first, including drafts
and in-progress games, so an abandoned draft stays reachable. Ordering is
`completedAt ?? startedAt ?? createdAt`, not `createdAt`. Rows show metadata only;
the playtime summary lives on the detail screen.

### Playtime is derived, and derived correctly

`gamePlaytime` (`shared/src/algorithm/playtime.ts`) is the single place the UI
totals playtime from stored shifts, and it is split-aware. It credits a substituted
player for the portion of the shift they actually played. `totalMinutes` is the sum
of durations actually played, not the configured maximum.

### Emergency substitution

An emergency sub moves the outgoing player to `game.injuredPlayerIds`, swaps them in
the current shift's lineup only, records a `ShiftSplit` at the shift's true midpoint,
and recalculates later shifts against the reduced pool. The split is stored as a
position within the period and converted to a duration by `shiftPlaytime`.

## Deployment

Deployment runs from `.github/workflows/deploy.yml` on pushes to `main` (or
manually). It builds once, then releases the same artifacts to **dev** and, after
dev's smoke checks pass, to **production**. Each environment runs
`.github/workflows/deploy-env.yml`: infrastructure → API → migrations → SPA →
smoke checks. Production uses a protected GitHub environment, so it waits for
reviewer approval; dev does not.

Infrastructure (`infra/main.bicep` with `infra/environments/<env>.bicepparam`)
deploys to an environment only when `infra/` changed since that environment's
last successful infrastructure deployment, or on its first deploy, or when a
manual run ticks **deploy_infra**. Otherwise the release reuses the existing
resources.

One-time setup (federated credentials, environment secrets, resource groups) and
rollback (`rollback.yml`, for either environment) are documented in
`docs/runbook.md`.

## More documentation

- `docs/api.md` — HTTP endpoints and payloads
- `docs/runbook.md` — deploy, smoke checks, backup/restore, rollback, cost
- `docs/security.md` — accepted v1 risks and the future auth path
- `docs/azure-topology.md` — hosting topology and regional notes
