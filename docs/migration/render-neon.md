# Subs: Render + Neon migration

## Decision record

- The Azure deployment has already been decommissioned.
- Start with a **fresh, empty Neon database**. No Azure data export/import is planned.
- Keep the existing React 19 + Vite + Tailwind client and shared lineup domain logic.
- Replace Azure Functions with a conventional Node.js HTTP server hosted by Render.
- Replace SQL Server access and migrations with PostgreSQL on Neon.
- Google OAuth is the only sign-in method.
- A Neon `approved_users` table is the sign-in allowlist. It grants authentication eligibility only; all signed-in users have the same app capabilities.
- Store opaque server-side sessions in Neon and deliver them in Secure, HttpOnly, SameSite cookies.
- Use a single Render web service to serve both the built Vite SPA and the API, keeping the browser and API same-origin.
- Keep work on `migration/render-neon-google-auth`; do not change `main` until the migration is reviewed.

## New database

The initial fresh PostgreSQL schema is in [`db/postgres/001_initial_schema.sql`](../../db/postgres/001_initial_schema.sql). It creates the application tables under the `dbo` schema (to make the SQL Server-to-PostgreSQL mapping easier to audit) and the three authentication tables under `public`.

The database starts empty. The first approved email must be inserted manually by the owner after Neon is provisioned. Do not add an unauthenticated endpoint for managing the allowlist.

## Render service shape

One Render Web Service will:
1. install the npm workspaces;
2. build the Vite frontend;
3. build/start the Node API server;
4. serve the Vite `dist/` directory and route `/api/*` to API handlers.

Expected runtime configuration (secrets are configured in the Render dashboard, never committed):
- `DATABASE_URL` — Neon pooled connection string, with TLS enabled.
- `GOOGLE_CLIENT_ID` — Google OAuth web client ID.
- `SESSION_SECRET` — high-entropy secret used to sign/derive session tokens if needed.
- `APP_ORIGIN` — canonical Render URL (or custom domain later).
- `NODE_ENV=production`.

The server must bind to `0.0.0.0` and `process.env.PORT`.

## Authentication contract

1. The client starts Google Identity Services sign-in.
2. The backend independently verifies the Google ID token signature, issuer, audience, expiration, and `email_verified`.
3. Normalize the verified email with trim + lowercase and check `public.approved_users`.
4. Upsert the user by stable Google `sub`, update `last_login_at`, and create a random opaque session token.
5. Store only a cryptographic hash of that token in `public.sessions`; set the raw token in a Secure, HttpOnly, SameSite=Lax cookie.
6. Check the session on every API request except health and the OAuth sign-in callback.
7. Revoke the session row on sign-out. Expired sessions are rejected and can be periodically cleaned up.
8. Do not implement roles, team membership permissions, or admin authorization in this migration. Allowlist membership controls sign-in only.

Because the frontend and API share one origin, CORS is unnecessary. State-changing cookie-authenticated requests still need CSRF protection (Origin validation plus a CSRF token or equivalent robust same-site strategy).

## Implementation checklist

- [ ] Replace `mssql` / Azure Functions with PostgreSQL driver and Node HTTP server.
- [ ] Port repository queries and transaction boundaries to PostgreSQL.
- [x] Add a PostgreSQL migration runner (`npm run db:migrate:postgres`, or `-- --dry-run` to preview); it records applied versions in `public.schema_migrations` and runs each file in a transaction.
- [ ] Execute the runner against the provisioned empty Neon database and verify the schema.
- [ ] Add Google ID-token verification and allowlist gate.
- [ ] Add session creation, lookup, expiration, and revocation.
- [ ] Add a sign-in screen and authenticated app bootstrap.
- [ ] Protect every existing API route with the session middleware.
- [ ] Keep health check public; remove the old migration-key endpoint.
- [ ] Add Render deployment configuration and health check.
- [ ] Remove Azure-only workflows, Bicep, and SQL Server local-development assumptions once replacement CI passes.
- [ ] Run lint, type-check, unit tests, API integration tests against disposable PostgreSQL, and production build.
- [ ] Deploy the first empty Neon schema and Render service.
- [ ] Add the initial approved email directly to Neon using a secure SQL session.
- [ ] Verify sign-in, team creation, roster management, game creation, game-day actions, and PWA behavior.

## Operational caveats

Render's free web service sleeps after inactivity and can have a cold-start delay. Neon Free has usage limits and compute suspends when idle. This is acceptable for the current hobby-app budget, but neither free tier should be treated as a high-availability production service.

The old Azure SQL data is intentionally not migrated. Starting fresh means existing teams, rosters, games, and history will not appear in the new deployment.
