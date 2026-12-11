import { timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { app } from '@azure/functions'
import type { HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions'
import { loadMigrations, MssqlExecutor, runMigrations } from '../../db/migrate'
import {
  createGameSchema,
  createPlayerSchema,
  createTeamSchema,
  injurySubSchema,
  updatePlayerSchema,
  updateRosterSchema,
  updateTeamSchema,
} from '@subs/shared'
import { getPool, requestFor } from './lib/db'
import { ApiError } from './lib/errors'
import { created, json, noContent, ok, readJson, routeParam, withErrors } from './lib/http'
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

function keysMatch(provided: string, expected: string): boolean {
  const providedBuffer = Buffer.from(provided)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length) return false
  return timingSafeEqual(providedBuffer, expectedBuffer)
}

async function migrateHandler(request: HttpRequest): Promise<HttpResponseInit> {
  const expectedKey = process.env.MIGRATE_KEY
  if (!expectedKey) {
    throw ApiError.notFound('Migration endpoint')
  }

  if (!keysMatch(request.headers.get('x-migrate-key') ?? '', expectedKey)) {
    throw new ApiError(401, 'unauthorized', 'Invalid migration key')
  }

  const connectionString = process.env.SQL_CONNECTION_STRING
  if (!connectionString) {
    throw new ApiError(503, 'unavailable', 'SQL_CONNECTION_STRING is not configured')
  }

  const directory = path.join(process.cwd(), 'db', 'migrations')
  const migrations = await loadMigrations(directory)
  const executor = new MssqlExecutor(connectionString)

  await executor.connect()
  try {
    const applied = await runMigrations(executor, migrations)
    return ok({ applied: applied.map(migration => migration.version) })
  } finally {
    await executor.close()
  }
}

async function healthHandler(_request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    const pool = await getPool()
    await requestFor(pool).query('SELECT 1 AS ok')
    return ok({ status: 'ok', database: 'ok' })
  } catch (error) {
    context.warn('Health check failed', error)
    return json(503, {
      error: {
        code: 'unavailable',
        message: 'The data service is unavailable',
      },
    })
  }
}

app.http('health', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'health',
  handler: withErrors(healthHandler),
})

app.http('migrate', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'migrations/apply',
  handler: withErrors(migrateHandler),
})

app.http('bootstrap', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'bootstrap',
  handler: withErrors(async () => ok(await getBootstrap())),
})

app.http('createTeam', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'teams',
  handler: withErrors(async request => created(await createTeam(await readJson(request, createTeamSchema)))),
})

app.http('updateTeam', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'teams/{id}',
  handler: withErrors(async request =>
    ok(await updateTeam(routeParam(request), await readJson(request, updateTeamSchema))),
  ),
})

app.http('deleteTeam', {
  methods: ['DELETE'],
  authLevel: 'anonymous',
  route: 'teams/{id}',
  handler: withErrors(async request => {
    await deleteTeam(routeParam(request))
    return noContent()
  }),
})

app.http('createPlayer', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'teams/{id}/players',
  handler: withErrors(async request =>
    created(await createPlayer(routeParam(request), await readJson(request, createPlayerSchema))),
  ),
})

app.http('updatePlayer', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'players/{id}',
  handler: withErrors(async request =>
    ok(await updatePlayer(routeParam(request), await readJson(request, updatePlayerSchema))),
  ),
})

app.http('deletePlayer', {
  methods: ['DELETE'],
  authLevel: 'anonymous',
  route: 'players/{id}',
  handler: withErrors(async request => {
    await deletePlayer(routeParam(request))
    return noContent()
  }),
})

app.http('createGame', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'teams/{id}/games',
  handler: withErrors(async request =>
    created(await createGame(routeParam(request), await readJson(request, createGameSchema))),
  ),
})

app.http('reshuffleGame', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'games/{id}/reshuffle',
  handler: withErrors(async request => ok(await reshuffleGame(routeParam(request)))),
})

app.http('startGame', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'games/{id}/start',
  handler: withErrors(async request => ok(await startGame(routeParam(request)))),
})

app.http('advanceShift', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'games/{id}/advance',
  handler: withErrors(async request => ok(await advanceShift(routeParam(request)))),
})

app.http('uncompleteShift', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'games/{id}/uncomplete',
  handler: withErrors(async request => ok(await uncompleteShift(routeParam(request)))),
})

app.http('injurySub', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'games/{id}/injury-sub',
  handler: withErrors(async request => {
    const input = await readJson(request, injurySubSchema)
    return ok(await injurySub(routeParam(request), input))
  }),
})

app.http('updateRoster', {
  methods: ['PUT'],
  authLevel: 'anonymous',
  route: 'games/{id}/roster',
  handler: withErrors(async request => {
    const input = await readJson(request, updateRosterSchema)
    return ok(await updateActiveRoster(routeParam(request), input))
  }),
})

export { ApiError }
