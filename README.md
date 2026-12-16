# Subs

Lineup planning for youth basketball. Coaches create a team and roster, configure a
game, and Subs generates fair playing-time shifts. During games you can advance
shifts, make emergency injury substitutions, and rebalance the roster while
completed shifts stay untouched.

This version is **cloud-hosted and multi-user**: every team, roster, and game is
shared through a central API. Sign-in is Google-only and limited to an email
allowlist in Neon (`public.approved_users`); approved users share the application
data. See `docs/security.md`.

## Architecture

| Layer | Technology |
| --- | --- |
| Web app + API | React 19 + Vite 8 + Tailwind v4 served by an Express Node server on Render |
| Data | Neon PostgreSQL |
| Auth | Google Identity Services ID tokens + opaque server-side sessions |
| Shared code | npm workspace `shared/` (types, Zod schemas, lineup algorithm) |

Data lives only on the server. The app is **online-only for edits**: reads are
fetched from the API and writes require connectivity. The PWA still installs and
precaches its shell, but it never serves stale API data.

Repository layout:

```
src/            React client (auth gate + login screen)
shared/         @subs/shared domain types, schemas, lineup algorithm
api/            Express HTTP server + PostgreSQL repositories (@subs/api)
db/postgres/    PostgreSQL schema migrations and migration runner
.github/        CI workflow
docs/           API reference, security, and Render/Neon migration notes
openspec/       Change proposal, design, specs, and tasks
render.yaml     Render Web Service blueprint
```

## Prerequisites

- Node.js 22+
- npm 10+
- Docker Desktop (optional, for local PostgreSQL)
- A Google OAuth Web client ID for sign-in (see `docs/migration/render-neon.md`)

## Local development

Install dependencies once from the repository root:

```bash
npm install
```

Start PostgreSQL, apply migrations, then run the API and client in separate
terminals.

```bash
# 1. Local PostgreSQL
docker compose up -d

# 2. Connection string for local work (copy .env.example to .env)
#    PowerShell
$env:DATABASE_URL = "postgres://subs:subs@localhost:5432/subs"
$env:GOOGLE_CLIENT_ID = "<your Google OAuth web client ID>"

# 3. Apply migrations
npm run db:migrate:postgres

# 4. Seed an approved email (first time only)
#    INSERT INTO public.approved_users (id, email)
#    VALUES (gen_random_uuid(), lower(trim('you@example.com')));

# 5. API (http://localhost:3000)
npm run dev:api

# 6. Client (http://localhost:5173)
npm run dev
```

The Vite dev server proxies `/api` to `http://localhost:3000`, so no CORS
configuration is needed. Add `http://localhost:5173` as an authorized JavaScript
origin on the Google OAuth client.

Useful commands:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite client dev server |
| `npm run dev:api` | Express API server (watch mode) |
| `npm test` | Client + shared unit tests |
| `npm run test:api` | API unit + integration tests |
| `npm run lint` | ESLint |
| `npx tsc -b` | Client/shared type-check |
| `npx tsc -p api/tsconfig.json` | API type-check |
| `npm run build` | Production client build |
| `npm run build:api` | Bundle the API into `api/dist` |
| `npm start` | Start the bundled production server |
| `npm run db:migrate:postgres` | Apply pending PostgreSQL migrations |
| `npm run db:dry-run:postgres` | List pending migrations without applying |

### Integration tests

API integration tests need a disposable PostgreSQL database. They are skipped when
no connection string is present.

```bash
$env:TEST_DATABASE_URL = "postgres://subs:subs@localhost:5432/subs_test"
npm run test:api
```

## Configuration

| Variable | Where | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | API environment | Neon pooled PostgreSQL connection string. |
| `DIRECT_DATABASE_URL` | Migration shell only | Unpooled Neon connection string used by the migration runner. |
| `GOOGLE_CLIENT_ID` | API environment | Google OAuth web client ID; also served to the login screen. |
| `APP_ORIGIN` | API environment | Canonical app origin for CSRF checks and Secure cookie decisions. |
| `NODE_ENV` | API environment | `production` on Render. |
| `PORT` | API environment | Listen port (Render sets it; defaults to 3000 locally). |
| `VITE_API_BASE_URL` | Client build (optional) | Overrides the API base URL. Leave unset for same-origin hosting. |

Never commit `.env` or real secrets.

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

Subs is deployed as a single free Render Web Service backed by a free Neon
PostgreSQL database. `render.yaml` defines the build (`npm ci`, client build, API
bundle), start command, and `/api/health` health check. Secrets and origins are
configured in the Render dashboard. See `docs/migration/render-neon.md` for the
one-time Neon, Google OAuth, allowlist, and Render setup steps.

## More documentation

- `docs/api.md` — HTTP endpoints and payloads
- `docs/migration/render-neon.md` — Render + Neon + Google auth migration plan and setup
- `docs/security.md` — security model (Google sign-in, allowlist, sessions, CSRF)
