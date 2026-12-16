# Security model

## Authentication and authorization

- **Google sign-in only.** The client uses Google Identity Services to obtain an
  ID token and POSTs it to `/api/auth/google`. The server independently verifies
  the token signature, issuer, audience (`GOOGLE_CLIENT_ID`), expiry, and
  `email_verified`.
- **Allowlist.** The normalized (trim + lowercase) Google email must match a row
  in `public.approved_users`. Allowlist membership grants sign-in only; every
  approved user shares the same data and capabilities. There are no roles,
  per-team ownership, or admin permissions.
- **Sessions.** Sign-in creates a 256-bit random opaque token, stores only its
  SHA-256 hash in `public.sessions` with a 30-day expiry, and sets the raw token
  in a `Secure`, `HttpOnly`, `SameSite=Lax` cookie (`subs_session`). Every API
  route except health, auth config, sign-in, and sign-out requires a valid
  session. Sign-out deletes the session row; expired sessions are rejected and
  cleaned up on sign-in.
- **CSRF.** Same-origin hosting removes CORS. State-changing requests require an
  `Origin` header matching `APP_ORIGIN`, in addition to the SameSite=Lax cookie.
- **Transport**: Render terminates HTTPS; production cookies are `Secure`.

## Other controls

- **No committed secrets**: `DATABASE_URL`, `DIRECT_DATABASE_URL`, and
  `GOOGLE_CLIENT_ID` live in the environment (Render dashboard / local `.env`).
- **Headers**: the Express server sets CSP (allowing only `'self'` plus Google
  Identity Services origins), `X-Frame-Options: DENY`, `X-Content-Type-Options:
  nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`.
- **Validation**: all request bodies are validated with Zod before touching the
  database. Queries use parameterized statements.
- **No migration endpoint**: schema migrations run manually with
  `npm run db:migrate:postgres`, not over HTTP.

## Residual risks

- All approved users can view and modify all shared data; there is no per-user
  ownership or role separation.
- Last-write-wins concurrency means simultaneous edits can overwrite each other.
- No audit trail of who changed what.
- Allowlist and session management have no admin UI; the owner edits Neon
  directly.
- Free-tier Render/Neon availability is not high-availability and has cold starts.

## Out of scope for this migration

- Per-user accounts beyond Google sign-in eligibility;
- per-team ownership or private teams;
- role-based permissions (coach vs. viewer);
- audit logs.
