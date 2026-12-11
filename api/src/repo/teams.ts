import sql from 'mssql'
import type { CreateTeamInput, Team, UpdateTeamInput } from '@subs/shared'
import { getPool, requestFor } from '../lib/db'
import { ApiError } from '../lib/errors'
import { mapTeam } from '../lib/mappers'

const TEAM_COLUMNS = `
  Id AS id, Name AS name, CreatedAt AS createdAt, UpdatedAt AS updatedAt,
  DefaultLineupTemplateJson AS defaultLineupTemplateJson,
  DefaultLineupPriority AS defaultLineupPriority
`

// SQL Server requires OUTPUT column references to be qualified with the
// INSERTED pseudo-table; unqualified names raise "Invalid column name".
const TEAM_OUTPUT_COLUMNS = `
  INSERTED.Id AS id, INSERTED.Name AS name, INSERTED.CreatedAt AS createdAt, INSERTED.UpdatedAt AS updatedAt,
  INSERTED.DefaultLineupTemplateJson AS defaultLineupTemplateJson,
  INSERTED.DefaultLineupPriority AS defaultLineupPriority
`

export async function createTeam(input: CreateTeamInput): Promise<Team> {
  const pool = await getPool()
  const id = crypto.randomUUID()

  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .input('name', sql.NVarChar(200), input.name)
    .query(`
      INSERT INTO dbo.Teams (Id, Name)
      OUTPUT ${TEAM_OUTPUT_COLUMNS}
      VALUES (@id, @name)
    `)

  return mapTeam(result.recordset[0])
}

export async function updateTeam(id: string, input: UpdateTeamInput): Promise<Team> {
  const pool = await getPool()
  const request = requestFor(pool).input('id', sql.UniqueIdentifier, id)
  const sets = ['UpdatedAt = SYSUTCDATETIME()']

  if (input.name !== undefined) {
    request.input('name', sql.NVarChar(200), input.name)
    sets.push('Name = @name')
  }
  if (input.defaultLineupTemplate !== undefined) {
    request.input(
      'defaultLineupTemplateJson',
      sql.NVarChar(sql.MAX),
      input.defaultLineupTemplate === null ? null : JSON.stringify(input.defaultLineupTemplate),
    )
    sets.push('DefaultLineupTemplateJson = @defaultLineupTemplateJson')
  }
  if (input.defaultLineupPriority !== undefined) {
    request.input('defaultLineupPriority', sql.NVarChar(20), input.defaultLineupPriority)
    sets.push('DefaultLineupPriority = @defaultLineupPriority')
  }

  const result = await request.query(`
    UPDATE dbo.Teams
    SET ${sets.join(', ')}
    OUTPUT ${TEAM_OUTPUT_COLUMNS}
    WHERE Id = @id
  `)

  if (!result.recordset[0]) {
    throw ApiError.notFound('Team')
  }

  return mapTeam(result.recordset[0])
}

export async function deleteTeam(id: string): Promise<void> {
  const pool = await getPool()
  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .query('DELETE FROM dbo.Teams WHERE Id = @id')

  if (result.rowsAffected[0] === 0) {
    throw ApiError.notFound('Team')
  }
}

export async function getTeam(id: string): Promise<Team> {
  const pool = await getPool()
  const result = await requestFor(pool)
    .input('id', sql.UniqueIdentifier, id)
    .query(`SELECT ${TEAM_COLUMNS} FROM dbo.Teams WHERE Id = @id`)

  if (!result.recordset[0]) {
    throw ApiError.notFound('Team')
  }

  return mapTeam(result.recordset[0])
}
