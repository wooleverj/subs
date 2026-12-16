import type { CreatePlayerInput, Player, UpdatePlayerInput } from '@subs/shared'
import { getPool, query } from '../lib/db'
import { ApiError } from '../lib/errors'
import { mapPlayer, type Row } from '../lib/mappers'

const PLAYER_COLUMNS = `
  id, team_id AS "teamId", name, number, position,
  is_archived AS "isArchived", updated_at AS "updatedAt"
`

async function ensureTeamExists(teamId: string): Promise<void> {
  const result = await query(getPool(), 'SELECT 1 AS found FROM dbo.teams WHERE id = $1', [teamId])
  if (!result.rows[0]) {
    throw ApiError.notFound('Team')
  }
}

async function ensureUniqueName(teamId: string, name: string, excludeId?: string): Promise<void> {
  const params: unknown[] = [teamId, name]
  let sql = 'SELECT 1 AS found FROM dbo.players WHERE team_id = $1 AND lower(name) = lower($2)'
  if (excludeId) {
    params.push(excludeId)
    sql += ` AND id <> $${params.length}`
  }

  const result = await query(getPool(), sql, params)
  if (result.rows[0]) {
    throw new ApiError(409, 'duplicate_player', 'A player with that name already exists on this team', {
      name: 'Player name must be unique on this team',
    })
  }
}

export async function getPlayer(id: string): Promise<Player> {
  const result = await query<Row>(getPool(), `SELECT ${PLAYER_COLUMNS} FROM dbo.players WHERE id = $1`, [id])
  if (!result.rows[0]) {
    throw ApiError.notFound('Player')
  }
  return mapPlayer(result.rows[0])
}

export async function createPlayer(teamId: string, input: CreatePlayerInput): Promise<Player> {
  await ensureTeamExists(teamId)
  await ensureUniqueName(teamId, input.name)

  const id = crypto.randomUUID()
  const result = await query<Row>(
    getPool(),
    `INSERT INTO dbo.players (id, team_id, name, number, position, is_archived)
     VALUES ($1, $2, $3, $4, $5, false)
     RETURNING ${PLAYER_COLUMNS}`,
    [id, teamId, input.name, input.number ?? null, input.position ?? null],
  )
  return mapPlayer(result.rows[0])
}

export async function updatePlayer(id: string, input: UpdatePlayerInput): Promise<Player> {
  const existing = await getPlayer(id)
  const nextName = input.name ?? existing.name
  const nextNumber = input.number === undefined ? existing.number ?? null : input.number
  const nextPosition = input.position === undefined ? existing.position ?? null : input.position
  const nextArchived = input.isArchived ?? existing.isArchived

  if (nextName.toLowerCase() !== existing.name.toLowerCase()) {
    await ensureUniqueName(existing.teamId, nextName, id)
  }

  const result = await query<Row>(
    getPool(),
    `UPDATE dbo.players
     SET name = $2, number = $3, position = $4, is_archived = $5, updated_at = now()
     WHERE id = $1
     RETURNING ${PLAYER_COLUMNS}`,
    [id, nextName, nextNumber, nextPosition, nextArchived],
  )
  if (!result.rows[0]) {
    throw ApiError.notFound('Player')
  }
  return mapPlayer(result.rows[0])
}

export async function deletePlayer(id: string): Promise<void> {
  const result = await query(getPool(), 'DELETE FROM dbo.players WHERE id = $1', [id])
  if (result.rowCount === 0) {
    throw ApiError.notFound('Player')
  }
}
