import type { CreateTeamInput, Team, UpdateTeamInput } from '@subs/shared'
import { getPool, query } from '../lib/db'
import { ApiError } from '../lib/errors'
import { mapTeam, type Row } from '../lib/mappers'

const TEAM_COLUMNS = `
  id, name, created_at AS "createdAt", updated_at AS "updatedAt",
  default_lineup_template_json AS "defaultLineupTemplateJson",
  default_lineup_priority AS "defaultLineupPriority"
`

export async function createTeam(input: CreateTeamInput): Promise<Team> {
  const id = crypto.randomUUID()
  const result = await query<Row>(
    getPool(),
    `INSERT INTO dbo.teams (id, name) VALUES ($1, $2) RETURNING ${TEAM_COLUMNS}`,
    [id, input.name],
  )
  return mapTeam(result.rows[0])
}

export async function updateTeam(id: string, input: UpdateTeamInput): Promise<Team> {
  const sets = ['updated_at = now()']
  const params: unknown[] = []

  if (input.name !== undefined) {
    params.push(input.name)
    sets.push(`name = $${params.length}`)
  }
  if (input.defaultLineupTemplate !== undefined) {
    params.push(
      input.defaultLineupTemplate === null ? null : JSON.stringify(input.defaultLineupTemplate),
    )
    sets.push(`default_lineup_template_json = $${params.length}::jsonb`)
  }
  if (input.defaultLineupPriority !== undefined) {
    params.push(input.defaultLineupPriority)
    sets.push(`default_lineup_priority = $${params.length}`)
  }

  params.push(id)
  const result = await query<Row>(
    getPool(),
    `UPDATE dbo.teams SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING ${TEAM_COLUMNS}`,
    params,
  )

  if (!result.rows[0]) {
    throw ApiError.notFound('Team')
  }
  return mapTeam(result.rows[0])
}

export async function deleteTeam(id: string): Promise<void> {
  const result = await query(getPool(), 'DELETE FROM dbo.teams WHERE id = $1', [id])
  if (result.rowCount === 0) {
    throw ApiError.notFound('Team')
  }
}

export async function getTeam(id: string): Promise<Team> {
  const result = await query<Row>(getPool(), `SELECT ${TEAM_COLUMNS} FROM dbo.teams WHERE id = $1`, [id])
  if (!result.rows[0]) {
    throw ApiError.notFound('Team')
  }
  return mapTeam(result.rows[0])
}
