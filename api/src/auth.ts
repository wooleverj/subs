import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { OAuth2Client } from 'google-auth-library'
import { getPool, query } from './lib/db'
import { ApiError } from './lib/errors'

export const SESSION_COOKIE = 'subs_session'
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export interface AuthUser {
  id: string
  email: string
}

export interface SessionUser extends AuthUser {
  sessionId: string
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: SessionUser
    }
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function sessionCookieOptions(maxAge?: number) {
  const origin = process.env.APP_ORIGIN ?? ''
  const secure = origin.startsWith('https://') || process.env.NODE_ENV === 'production'
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
    ...(maxAge === undefined ? {} : { maxAge }),
  }
}

function allowedOrigins(): string[] {
  const configured = process.env.APP_ORIGIN?.trim().replace(/\/$/, '')
  if (configured) return [configured]
  if (process.env.NODE_ENV === 'production') return []
  return ['http://localhost:5173', 'http://127.0.0.1:5173']
}

export function originGuard(request: Request, _response: Response, next: NextFunction): void {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') {
    next()
    return
  }

  const origin = request.get('origin')
  if (!origin || !allowedOrigins().includes(origin)) {
    next(new ApiError(403, 'forbidden_origin', 'Request origin is not allowed'))
    return
  }

  next()
}

export function getSessionToken(request: Request): string | undefined {
  const cookies = (request.cookies ?? {}) as Record<string, string | undefined>
  return cookies[SESSION_COOKIE]
}

export async function verifyGoogleCredential(credential: string): Promise<{ googleSub: string; email: string }> {
  const googleClientId = process.env.GOOGLE_CLIENT_ID
  if (!googleClientId) {
    throw new ApiError(503, 'unavailable', 'Google sign-in is not configured')
  }

  const client = new OAuth2Client(googleClientId)
  let payload
  try {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: googleClientId })
    payload = ticket.getPayload()
  } catch {
    throw new ApiError(401, 'invalid_google_token', 'Google sign-in could not be verified')
  }

  if (!payload?.sub || !payload.email || payload.email_verified !== true) {
    throw new ApiError(401, 'invalid_google_token', 'Google sign-in could not be verified')
  }

  return { googleSub: payload.sub, email: normalizeEmail(payload.email) }
}

export async function isApprovedEmail(email: string): Promise<boolean> {
  const result = await query(
    getPool(),
    'SELECT 1 AS found FROM public.approved_users WHERE email = $1',
    [email],
  )
  return result.rowCount !== 0
}

export async function createSessionForGoogleCredential(
  credential: string,
): Promise<{ user: AuthUser; token: string; expiresAt: Date }> {
  const { googleSub, email } = await verifyGoogleCredential(credential)

  if (!(await isApprovedEmail(email))) {
    throw new ApiError(
      403,
      'not_approved',
      'This Google account is not approved for Subs. Ask the owner to add your email.',
    )
  }

  const pool = getPool()
  const userResult = await query<{ id: string; email: string }>(
    pool,
    `INSERT INTO public.users (id, google_sub, email, last_login_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (google_sub) DO UPDATE
       SET email = EXCLUDED.email, last_login_at = now()
     RETURNING id, email`,
    [randomUUID(), googleSub, email],
  )
  const user = userResult.rows[0]

  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)
  await query(
    pool,
    `INSERT INTO public.sessions (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), user.id, hashSessionToken(token), expiresAt],
  )
  await query(pool, 'DELETE FROM public.sessions WHERE expires_at < now()')

  return { user: { id: user.id, email: user.email }, token, expiresAt }
}

export async function findSessionByToken(token: string): Promise<SessionUser | undefined> {
  const result = await query<{ sessionId: string; userId: string; email: string }>(
    getPool(),
    `SELECT s.id AS "sessionId", s.user_id AS "userId", u.email
     FROM public.sessions s
     INNER JOIN public.users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashSessionToken(token)],
  )
  const row = result.rows[0]
  if (!row) return undefined
  return { sessionId: row.sessionId, id: row.userId, email: row.email }
}

export async function revokeSessionToken(token: string): Promise<void> {
  await query(getPool(), 'DELETE FROM public.sessions WHERE token_hash = $1', [hashSessionToken(token)])
}

export const requireSession: RequestHandler = (request, response, next) => {
  const token = getSessionToken(request)
  if (!token) {
    next(new ApiError(401, 'unauthenticated', 'Sign in required'))
    return
  }

  findSessionByToken(token)
    .then(user => {
      if (!user) {
        response.clearCookie(SESSION_COOKIE, { path: '/' })
        next(new ApiError(401, 'unauthenticated', 'Your session has expired. Sign in again.'))
        return
      }
      request.auth = user
      next()
    })
    .catch(next)
}
