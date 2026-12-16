import { afterEach, describe, expect, it } from 'vitest'
import { hashSessionToken, normalizeEmail, sessionCookieOptions } from './auth'

const originalOrigin = process.env.APP_ORIGIN
const originalNodeEnv = process.env.NODE_ENV

afterEach(() => {
  if (originalOrigin === undefined) delete process.env.APP_ORIGIN
  else process.env.APP_ORIGIN = originalOrigin
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = originalNodeEnv
})

describe('auth helpers', () => {
  it('normalizes emails with trim + lowercase', () => {
    expect(normalizeEmail('  Coach@Example.COM ')).toBe('coach@example.com')
  })

  it('hashes session tokens deterministically without storing the raw token', () => {
    const token = 'raw-session-token'
    const hash = hashSessionToken(token)
    expect(hash).toBe(hashSessionToken(token))
    expect(hash).not.toContain(token)
    expect(hash).toHaveLength(64)
  })

  it('uses secure HttpOnly SameSite cookies for https origins', () => {
    process.env.APP_ORIGIN = 'https://subs.onrender.com'
    process.env.NODE_ENV = 'production'
    expect(sessionCookieOptions(1000)).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/',
      maxAge: 1000,
    })
  })

  it('allows non-secure cookies for local http development', () => {
    delete process.env.APP_ORIGIN
    process.env.NODE_ENV = 'development'
    expect(sessionCookieOptions().secure).toBe(false)
  })
})
