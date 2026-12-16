# Subs: Render + Neon migration

## Decision record

- The Azure deployment has already been decommissioned.
- Start with a **fresh, empty Neon database**. No Azure data export/import is planned.
- Keep the existing React 19 + Vite + Tailwind client and shared lineup domain logic.
- Replace Azure Functions with a conventional Node.js HTTP server hosted by Render.
- Replace SQL Server access and migrations with PostgreSQL on Neon.
- Google OAuth is the only sign-in method.
- A Neon `approved_users` table is the sign-in allowlist. It grants authentication eligibility only; all signed-in users have the same app capabilities and share the application data.
- Store opaque server-side sessions in Neon and deliver them in Secure, HttpOnly, SameSite cookies.
- Use a single Render web service to serve both the built Vite SPA and the API, keeping the browser and API same-origin.
- Keep work on `migration/render-neon-google-auth`; do not change `main` until the migration is reviewed.

## New database

The initial fresh PostgreSQL schema is in [`db/postgres/001_initial_schema.sql`](../../db/postgres/001_initial_schema.sql). It creates the application tables under the `dbo` schema (to make the SQL Server-to-PostgreSQL mapping easier to audit) and the three authentication tables under `public`.

The database starts empty. The first approved email must be inserted manually by the owner after Neon is provisioned. Do not add an unauthenticated endpoint for managing the allowlist.

## Render service shape

One Render Web Service (configured by [`render.yaml`](../../render.yaml)) will:
1. install the npm workspaces (`npm ci`);
2. build the Vite frontend (`npm run build`);
3. bundle/start the Node API server (`npm run build:api`, `npm start`);
4. serve the Vite `dist/` directory and route `/api/*` to API handlers.

Runtime configuration (secrets are configured in the Render dashboard, never committed):
- `DATABASE_URL` — Neon pooled connection string, with TLS enabled.
- `DIRECT_DATABASE_URL` — optional unpooled Neon connection string used only when running migrations locally.
- `GOOGLE_CLIENT_ID` — Google OAuth web client ID. Served to the browser via `GET /api/auth/config`.
- `APP_ORIGIN` — canonical Render URL (or custom domain later), e.g. `https://subs.onrender.com`. Used for CSRF origin validation and Secure cookie decisions.
- `NODE_ENV=production`.
- `NODE_VERSION=22.12.0` (set in `render.yaml`).

The server binds to `0.0.0.0` and `process.env.PORT`.
`SESSION_SECRET` is not required: sessions are 256-bit random opaque tokens and only their SHA-256 hashes are stored in the database.

## Authentication contract

1. The client starts Google Identity Services sign-in (`index.html` loads the GIS script; the login screen renders the Google button using the client ID from `/api/auth/config`).
2. The backend independently verifies the Google ID token signature, issuer, audience, expiration, and `email_verified`.
3. Normalize the verified email with trim + lowercase and check `public.approved_users`.
4. Upsert the user by stable Google `sub` in `public.users`, update `last_login_at`, and create a random opaque session token.
5. Store only a cryptographic hash of that token in `public.sessions`; set the raw token in a Secure, HttpOnly, SameSite=Lax cookie named `subs_session` (30-day lifetime).
6. Check the session on every API request except `/api/health`, `/api/auth/config`, `/api/auth/google`, and `/api/auth/logout`.
7. Revoke the session row on sign-out. Expired sessions are rejected and cleaned up on sign-in.
8. Do not implement roles, team membership permissions, or admin authorization in this migration. Allowlist membership controls sign-in only.

Because the frontend and API share one origin, CORS is unnecessary. State-changing cookie-authenticated requests are protected by strict `Origin` validation plus the SameSite=Lax cookie. The production CSP allows only the Google Identity Services script/frame origins alongside `'self'`.

## One-time setup

1. **Neon**: create a free project and database. Copy the pooled connection string into Render's `DATABASE_URL`; copy the direct connection string for running migrations locally.
2. **Google Cloud**: create a Google OAuth **Web** client ID with authorized JavaScript origins for your Render URL (`https://<service>.onrender.com`) and `http://localhost:5173` for local development. No client secret is needed for the Google Identity Services ID-token flow.
3. **Schema**: run migrations against the empty Neon database using the direct connection string:
   ```sh
   DIRECT_DATABASE_URL="postgres://...neon.tech/subs?sslmode=require" npm run db:migrate:postgres
   # preview first if desired:
   DIRECT_DATABASE_URL="..." npm run db:dry-run:postgres
   ```
4. **Allowlist**: insert the first approved email in the Neon SQL console:
   ```sql
   INSERT INTO public.approved_users (id, email)
   VALUES (gen_random_uuid(), lower(trim('owner@example.com')));
   ```
5. **Render**: create a Blueprint from `render.yaml` (or a Web Service with the same build/start/health settings) and set `DATABASE_URL`, `GOOGLE_CLIENT_ID`, and `APP_ORIGIN` in the dashboard.
6. **Verify**: sign in, then exercise team creation, roster management, game creation, game-day actions, and PWA behavior.

## Implementation checklist

- [x] Replace `mssql` / Azure Functions with PostgreSQL driver and Node HTTP server.
- [x] Port repository queries and transaction boundaries to PostgreSQL.
- [x] Add a PostgreSQL migration runner (`npm run db:migrate:postgres`, or `npm run db:dry-run:postgres` to preview); it records applied versions in `public.schema_migrations` and runs each file in a transaction.
- [ ] Execute the runner against the provisioned empty Neon database and verify the schema.
- [x] Add Google ID-token verification and allowlist gate.
- [x] Add session creation, lookup, expiration, and revocation.
- [x] Add a sign-in screen and authenticated app bootstrap.
- [x] Protect every existing API route with the session middleware.
- [x] Keep health check public; remove the old migration-key endpoint.
- [x] Add Render deployment configuration and health check.
- [x] Remove Azure-only workflows, Bicep, and SQL Server local-development assumptions.
- [ ] Run lint, type-check, unit tests, API integration tests against disposable PostgreSQL, and production build (CI workflow updated; run in GitHub Actions or locally with `docker compose up -d postgres`).
- [ ] Deploy the first empty Neon schema and Render service.
- [ ] Add the initial approved email directly to Neon using a secure SQL session.
- [ ] Verify sign-in, team creation, roster management, game creation, game-day actions, and PWA behavior.

## Operational caveats

Render's free web service sleeps after inactivity and can have a cold-start delay. Neon Free has usage limits and compute suspends when idle. This is acceptable for the current hobby-app budget, but neither free tier should be treated as a high-availability production service.

The old Azure SQL data is intentionally not migrated. Starting fresh means existing teams, rosters, games, and history will not appear in the new deployment.
