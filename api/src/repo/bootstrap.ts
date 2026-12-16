import type { BootstrapData } from '@subs/shared'
import { query, withTransaction } from '../lib/db'
import { mapGame, mapPlayer, mapSegment, mapShift, mapShiftSplit, mapTeam, type Row } from '../lib/mappers'

const TEAMS_QUERY = `
SELECT id, name, created_at AS "createdAt", updated_at AS "updatedAt",
       default_lineup_template_json AS "defaultLineupTemplateJson",
       default_lineup_priority AS "defaultLineupPriority"
FROM dbo.teams
ORDER BY name
`

const PLAYERS_QUERY = `
SELECT id, team_id AS "teamId", name, number, position,
       is_archived AS "isArchived", updated_at AS "updatedAt"
FROM dbo.players
ORDER BY name
`

const GAMES_QUERY = `
SELECT id, team_id AS "teamId", name, active_player_ids_json AS "activePlayerIdsJson",
       injured_player_ids_json AS "injuredPlayerIdsJson", structure,
       duration_minutes AS "durationMinutes", substitution_interval_minutes AS "substitutionIntervalMinutes",
       max_consecutive_shifts AS "maxConsecutiveShifts", status,
       created_at AS "createdAt", updated_at AS "updatedAt",
       started_at AS "startedAt", completed_at AS "completedAt",
       lineup_template_json AS "lineupTemplateJson", lineup_priority AS "lineupPriority"
FROM dbo.games
ORDER BY created_at
`

const SEGMENTS_QUERY = `
SELECT id, game_id AS "gameId", number, label, status
FROM dbo.segments
ORDER BY game_id, number
`

const SHIFTS_QUERY = `
SELECT id, game_id AS "gameId", segment_id AS "segmentId", start_minute AS "startMinute",
       end_minute AS "endMinute", lineup_json AS "lineupJson", status
FROM dbo.shifts
ORDER BY game_id, start_minute
`

const SHIFT_SPLITS_QUERY = `
SELECT ss.id, ss.shift_id AS "shiftId", ss.minute, ss.player_out_id AS "playerOutId",
       ss.player_in_id AS "playerInId"
FROM dbo.shift_splits ss
INNER JOIN dbo.shifts s ON s.id = ss.shift_id
ORDER BY ss.shift_id, ss.minute
`

export async function getBootstrap(): Promise<BootstrapData> {
  return withTransaction(async client => {
    // Sequential: a single pg client can only run one query at a time within the transaction.
    const teamsResult = await query<Row>(client, TEAMS_QUERY)
    const playersResult = await query<Row>(client, PLAYERS_QUERY)
    const gamesResult = await query<Row>(client, GAMES_QUERY)
    const segmentsResult = await query<Row>(client, SEGMENTS_QUERY)
    const shiftsResult = await query<Row>(client, SHIFTS_QUERY)
    const splitsResult = await query<Row>(client, SHIFT_SPLITS_QUERY)

    return {
      teams: teamsResult.rows.map(mapTeam),
      players: playersResult.rows.map(mapPlayer),
      games: gamesResult.rows.map(mapGame),
      segments: segmentsResult.rows.map(mapSegment),
      shifts: shiftsResult.rows.map(mapShift),
      shiftSplits: splitsResult.rows.map(mapShiftSplit),
    }
  }, 'REPEATABLE READ')
}
