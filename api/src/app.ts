import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cookieParser from 'cookie-parser'
import express, { type Express } from 'express'
import { z } from 'zod'
import {
  createGameSchema,
  createPlayerSchema,
  createTeamSchema,
  injurySubSchema,
  updatePlayerSchema,
  updateRosterSchema,
  updateTeamSchema,
} from '@subs/shared'
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  createSessionForGoogleCredential,
  getSessionToken,
  originGuard,
  requireSession,
  revokeSessionToken,
  sessionCookieOptions,
} from './auth'
import { getPool, query } from './lib/db'
import { ApiError } from './lib/errors'
import { asyncHandler, errorHandler, readJson, routeParam } from './lib/http'
import { getBootstrap } from './repo/bootstrap'
import {
  advanceShift,
  createGame,
  injurySub,
  reshuffleGame,
  startGame,
  uncompleteShift,
  updateActiveRoster,
} from './repo/games'
import { createPlayer, deletePlayer, updatePlayer } from './repo/players'
import { createTeam, deleteTeam, updateTeam } from './repo/teams'

const signInSchema = z.object({
  credential: z.string().min(1).max(8192),
})

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https://accounts.google.com/gsi/",
  'frame-src https://accounts.google.com/gsi/',
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

const distDirectory = fileURLToPath(new URL('../../dist', import.meta.url))

export function createApp(): Express {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1)

  app.use((_request, response, next) => {
    response.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    next()
  })
  app.use(express.json({ limit: '100kb' }))
  app.use(cookieParser())

  const api = express.Router()
  api.use(originGuard)

  api.get(
    '/health',
    asyncHandler(async (_request, response) => {
      try {
        await query(getPool(), 'SELECT 1 AS ok')
        response.json({ status: 'ok', database: 'ok' })
      } catch (error) {
        console.error('Health check failed', error)
        response.status(503).json({
          error: { code: 'unavailable', message: 'The data service is unavailable' },
        })
      }
    }),
  )

  api.get('/auth/config', (_request, response) => {
    response.json({ googleClientId: process.env.GOOGLE_CLIENT_ID ?? '' })
  })

  api.post(
    '/auth/google',
    asyncHandler(async (request, response) => {
      const { credential } = readJson(request, signInSchema)
      const { user, token } = await createSessionForGoogleCredential(credential)
      response.cookie(SESSION_COOKIE, token, sessionCookieOptions(SESSION_TTL_MS))
      response.json({ user: { email: user.email } })
    }),
  )

  api.post(
    '/auth/logout',
    asyncHandler(async (request, response) => {
      const token = getSessionToken(request)
      if (token) {
        await revokeSessionToken(token)
      }
      response.clearCookie(SESSION_COOKIE, { path: '/' })
      response.status(204).end()
    }),
  )

  api.get(
    '/auth/me',
    requireSession,
    asyncHandler(async (request, response) => {
      response.json({ user: { email: request.auth?.email ?? '' } })
    }),
  )

  api.use(requireSession)

  api.get(
    '/bootstrap',
    asyncHandler(async (_request, response) => {
      response.json(await getBootstrap())
    }),
  )

  api.post(
    '/teams',
    asyncHandler(async (request, response) => {
      response.status(201).json(await createTeam(readJson(request, createTeamSchema)))
    }),
  )

  api.patch(
    '/teams/:id',
    asyncHandler(async (request, response) => {
      response.json(await updateTeam(routeParam(request), readJson(request, updateTeamSchema)))
    }),
  )

  api.delete(
    '/teams/:id',
    asyncHandler(async (request, response) => {
      await deleteTeam(routeParam(request))
      response.status(204).end()
    }),
  )

  api.post(
    '/teams/:id/players',
    asyncHandler(async (request, response) => {
      response
        .status(201)
        .json(await createPlayer(routeParam(request), readJson(request, createPlayerSchema)))
    }),
  )

  api.patch(
    '/players/:id',
    asyncHandler(async (request, response) => {
      response.json(await updatePlayer(routeParam(request), readJson(request, updatePlayerSchema)))
    }),
  )

  api.delete(
    '/players/:id',
    asyncHandler(async (request, response) => {
      await deletePlayer(routeParam(request))
      response.status(204).end()
    }),
  )

  api.post(
    '/teams/:id/games',
    asyncHandler(async (request, response) => {
      response.status(201).json(await createGame(routeParam(request), readJson(request, createGameSchema)))
    }),
  )

  api.post(
    '/games/:id/reshuffle',
    asyncHandler(async (request, response) => {
      response.json(await reshuffleGame(routeParam(request)))
    }),
  )

  api.post(
    '/games/:id/start',
    asyncHandler(async (request, response) => {
      response.json(await startGame(routeParam(request)))
    }),
  )

  api.post(
    '/games/:id/advance',
    asyncHandler(async (request, response) => {
      response.json(await advanceShift(routeParam(request)))
    }),
  )

  api.post(
    '/games/:id/uncomplete',
    asyncHandler(async (request, response) => {
      response.json(await uncompleteShift(routeParam(request)))
    }),
  )

  api.post(
    '/games/:id/injury-sub',
    asyncHandler(async (request, response) => {
      response.json(await injurySub(routeParam(request), readJson(request, injurySubSchema)))
    }),
  )

  api.put(
    '/games/:id/roster',
    asyncHandler(async (request, response) => {
      response.json(await updateActiveRoster(routeParam(request), readJson(request, updateRosterSchema)))
    }),
  )

  api.use((_request, _response, next) => {
    next(ApiError.notFound('API route'))
  })
  app.use('/api', api)

  const indexFile = path.join(distDirectory, 'index.html')
  app.use(
    express.static(distDirectory, {
      index: false,
      setHeaders: response => {
        // Keep the service worker and shell fresh so deploys roll out promptly.
        response.setHeader('Cache-Control', 'no-cache')
      },
    }),
  )
  app.use((request, response, next) => {
    if (request.method !== 'GET' || request.path.startsWith('/api/')) {
      next()
      return
    }
    response.setHeader('Cache-Control', 'no-cache')
    response.sendFile(indexFile, error => {
      if (error) next(error)
    })
  })

  app.use(errorHandler)
  return app
}
