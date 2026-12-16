# API reference

Base URL: `/api` (same origin as the Render-hosted SPA) or `http://localhost:3000/api`
locally.

All responses are JSON. Errors use a consistent shape:

```json
{
  "error": {
    "code": "validation_error",
    "message": "Select at least five active players",
    "fields": { "activePlayerIds": "Select at least five active players" }
  }
}
```

| Status | Meaning |
| --- | --- |
| 200 | Success |
| 201 | Created |
| 204 | No content (delete) |
| 400 | Validation or bad request |
| 401 | Missing, expired, or invalid session |
| 403 | Email not approved or disallowed request origin |
| 404 | Resource not found |
| 409 | Illegal state transition |
| 503 | Database or configuration unavailable |

## Authentication

All endpoints except `/api/health`, `/api/auth/config`, `/api/auth/google`, and
`/api/auth/logout` require a valid `subs_session` cookie. The cookie is set by
`POST /api/auth/google` as Secure/HttpOnly/SameSite=Lax; only a SHA-256 hash of
the opaque token is stored in `public.sessions`.

State-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) must carry an `Origin`
header matching `APP_ORIGIN`.

### `GET /api/auth/config`

Public. Returns `200 {"googleClientId":"<client-id>"}` for the Google Identity
Services button.

### `POST /api/auth/google`

Public. Body: `{"credential":"<Google ID token>"}`. Verifies the token with
Google, checks `email_verified`, normalizes the email, and requires a match in
`public.approved_users`. Returns `200 {"user":{"email":"..."}}` and sets the
session cookie. Returns `403` with code `not_approved` for unknown emails.

### `GET /api/auth/me`

Requires session. Returns `200 {"user":{"email":"..."}}`.

### `POST /api/auth/logout`

Revokes the current session row (if present) and clears the cookie. Returns `204`.

## Shared read

### `GET /api/health`

Public (used by Render's health check). Returns `200 {"status":"ok","database":"ok"}`
when PostgreSQL is reachable, otherwise `503` with an `unavailable` error.

### `GET /api/bootstrap`

Returns the full shared snapshot in one transaction. This is the only read the
client needs; refresh it after every command.

```json
{
  "teams": [],
  "players": [],
  "games": [],
  "segments": [],
  "shifts": [],
  "shiftSplits": []
}
```

`Segment.status` is `PENDING | IN_PROGRESS | COMPLETED`. `Shift.status` is
`PENDING | CURRENT | COMPLETED`. `Game.status` is `DRAFT | ACTIVE | COMPLETED`.

## Teams

### `POST /api/teams`

```json
{ "name": "Wildcats" }
```

`201` with the created team.

### `PATCH /api/teams/{id}`

```json
{ "name": "Wildcats U12" }
```

`200` with the updated team.

### `DELETE /api/teams/{id}`

`204`. Cascades to players, games, segments, shifts, and shift splits.

## Players

### `POST /api/teams/{id}/players`

```json
{ "name": "Alex Johnson", "number": 23 }
```

`name` is required (1–100 chars). `number` is optional and must be 0–99.
`201` with the created player.

### `PATCH /api/players/{id}`

Any subset of:

```json
{ "name": "Alex J.", "number": null, "isArchived": true }
```

`number: null` clears the jersey number. At least one field is required.
`200` with the updated player.

### `DELETE /api/players/{id}`

`204`.

## Games

Game commands all return the full `GameState` for that game:

```json
{ "game": {}, "segments": [], "shifts": [], "shiftSplits": [] }
```

### `POST /api/teams/{id}/games`

Creates a game, its segments, and generated shifts in one transaction.

```json
{
  "name": "vs. Falcons",
  "activePlayerIds": ["<uuid>", "<uuid>", "<uuid>", "<uuid>", "<uuid>"],
  "structure": "QUARTERS",
  "durationMinutes": 8,
  "substitutionIntervalMinutes": 4,
  "maxConsecutiveShifts": 2
}
```

- `structure`: `QUARTERS` (4 segments) or `HALVES` (2 segments)
- `durationMinutes`: 5–30
- `substitutionIntervalMinutes`: 1–10 and no greater than `durationMinutes`
- At least five active players from the team roster

`201` with the game state. Status is `DRAFT`.

### `POST /api/games/{id}/reshuffle`

Regenerates shifts for a `DRAFT` game and replaces the previous schedule.
`200` with the new game state.

### `POST /api/games/{id}/start`

Moves a `DRAFT` game to `ACTIVE`, starts the first segment, and marks the first
shift `CURRENT`. `200` with the game state.

### `POST /api/games/{id}/advance`

Completes the current shift and promotes the next one. Completing the last shift
of a segment completes the segment and starts the next; completing the last
segment completes the game. `200` with the game state.

### `POST /api/games/{id}/uncomplete`

Reverses the most recently completed shift (and any segment/game completion it
caused). `200` with the game state.

### `POST /api/games/{id}/injury-sub`

Splits the current shift 50/50, moves the injured player to the injured list,
adds the replacement to the active roster, and regenerates only the current and
future shifts.

```json
{
  "shiftId": "<uuid>",
  "playerOutId": "<uuid>",
  "playerInId": "<uuid>"
}
```

Constraints: the game must be `ACTIVE`; `shiftId` must be the current shift;
`playerOutId` must be on court; `playerInId` must be an active, healthy bench
player. `200` with the game state.

### `PUT /api/games/{id}/roster`

Replaces the active roster for a `DRAFT` or `ACTIVE` game. For draft games the
whole schedule is regenerated. For active games only the current and future
shifts are recalculated; completed shifts and prior playtime are preserved.

```json
{ "activePlayerIds": ["<uuid>", "<uuid>", "<uuid>", "<uuid>", "<uuid>"] }
```

`200` with the game state.

## Operations

Migrations run out-of-band with `npm run db:migrate:postgres` (using
`DIRECT_DATABASE_URL` / `DATABASE_URL`), not through an HTTP endpoint.

## Concurrency

Writes are last-write-wins. Two users editing the same game will overwrite each
other; refresh (`GET /api/bootstrap`) to see the current shared state. All
approved users share the same dataset; there is no per-user ownership.
