import sql from 'mssql'
import type { CreatePlayerInput, Player, UpdatePlayerInput } from '@subs/shared'
import { getPool, requestFor } from '../lib/db'
import { ApiError } from '../lib/errors'
import { mapPlayer } from '../lib/mappers'

const PLAYER_COLUMNS =
  'Id AS id, TeamId AS teamId, Name AS name, Number AS number, Position AS position, IsArchived AS isArchived, UpdatedAt AS updatedAt'

// SQL Server requires OUTPUT column references to be qualified with the
// INSERTED pseudo-table; unqualified names raise "Invalid column name".
const PLAYER_OUTPUT_COLUMNS =
  'INSERTED.Id AS id, INSERTED.TeamId AS teamId, INSERTED.Name AS name, INSERTED.Number AS number, INSERTED.Position AS position, INSERTED.IsArchived AS isArchived, INSERTED.UpdatedAt AS updatedAt'

async function ensureTeamExists(teamId: string): Promise<void> {
  const pool = await getPool()
  const result = await requestFor(pool)
    .input('teamId', sql.UniqueIdentifier, teamId)
    .query('SELECT 1 AS found FROM dbo.Teams WHERE Id = @teamId')

  if (!result.recordset[0]) {
    throw ApiError.notFound('Team')
  }
}

async function ensureUniqueName(teamId: string, name: string, excludeId?: string): Promise<void> {
  const pool = await getPool()
  const request = requestFor(pool)
    .input('teamId', sql.UniqueIdentifier, teamId)
    .input('name', sql.NVarChar(100), name)
  let where = 'TeamId = @teamId AND LOWER(Name) = LOWER(@name)'
  if (excludeId) {
    request.input('excludeId', sql.UniqueIdentifier, excludeId)
    where += ' AND Id <> @excludeId'
  }

  const result = await request.query(`SELECT 1 AS found FROM dbo.Players WHERE ${where}`)
  if (result.recordset[0]) {
    throw new ApiError(409, 'duplicate_player', 'A player with that name already exists on this team', {
      name: 'Player name must be unique on this team',
    })
  }
}

export async function getPlayer(id: string): Promise<Player> {
  const pool = await getPool()
  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .query(`SELECT ${PLAYER_COLUMNS} FROM dbo.Players WHERE Id = @id`)

  if (!result.recordset[0]) {
    throw ApiError.notFound('Player')
  }

  return mapPlayer(result.recordset[0])
}

export async function createPlayer(teamId: string, input: CreatePlayerInput): Promise<Player> {
  await ensureTeamExists(teamId)
  await ensureUniqueName(teamId, input.name)

  const pool = await getPool()
  const id = crypto.randomUUID()

  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .input('teamId', sql.UniqueIdentifier, teamId)
    .input('name', sql.NVarChar(100), input.name)
    .input('number', sql.TinyInt, input.number ?? null)
    .input('position', sql.NVarChar(1), input.position ?? null)
    .query(`
      INSERT INTO dbo.Players (Id, TeamId, Name, Number, Position, IsArchived)
      OUTPUT ${PLAYER_OUTPUT_COLUMNS}
      VALUES (@id, @teamId, @name, @number, @position, 0)
    `)

  return mapPlayer(result.recordset[0])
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

  const pool = await getPool()
  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .input('name', sql.NVarChar(100), nextName)
    .input('number', sql.TinyInt, nextNumber)
    .input('position', sql.NVarChar(1), nextPosition)
    .input('isArchived', sql.Bit, nextArchived)
    .query(`
      UPDATE dbo.Players
      SET Name = @name, Number = @number, Position = @position,
          IsArchived = @isArchived, UpdatedAt = SYSUTCDATETIME()
      OUTPUT ${PLAYER_OUTPUT_COLUMNS}
      WHERE Id = @id
    `)

  return mapPlayer(result.recordset[0])
}

export async function deletePlayer(id: string): Promise<void> {
  const pool = await getPool()
  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .query('DELETE FROM dbo.Players WHERE Id = @id')

  if (result.rowsAffected[0] === 0) {
    throw ApiError.notFound('Player')
  }
}
