import sql from 'mssql'
import type { BootstrapData } from '@subs/shared'
import { getPool, requestFor, withTransaction } from '../lib/db'
import { mapGame, mapPlayer, mapSegment, mapShift, mapShiftSplit, mapTeam, type Row } from '../lib/mappers'

const { ISOLATION_LEVEL } = sql

const BOOTSTRAP_QUERY = `
SELECT Id AS id, Name AS name, CreatedAt AS createdAt, UpdatedAt AS updatedAt,
       DefaultLineupTemplateJson AS defaultLineupTemplateJson,
       DefaultLineupPriority AS defaultLineupPriority
FROM dbo.Teams
ORDER BY Name;

SELECT Id AS id, TeamId AS teamId, Name AS name, Number AS number, Position AS position,
       IsArchived AS isArchived, UpdatedAt AS updatedAt
FROM dbo.Players
ORDER BY Name;

SELECT Id AS id, TeamId AS teamId, Name AS name, ActivePlayerIdsJson AS activePlayerIdsJson,
       InjuredPlayerIdsJson AS injuredPlayerIdsJson, Structure AS structure, DurationMinutes AS durationMinutes,
       SubstitutionIntervalMinutes AS substitutionIntervalMinutes, MaxConsecutiveShifts AS maxConsecutiveShifts,
       Status AS status, CreatedAt AS createdAt, UpdatedAt AS updatedAt,
       StartedAt AS startedAt, CompletedAt AS completedAt,
       LineupTemplateJson AS lineupTemplateJson, LineupPriority AS lineupPriority
FROM dbo.Games
ORDER BY CreatedAt;

SELECT Id AS id, GameId AS gameId, Number AS number, Label AS label, Status AS status
FROM dbo.Segments
ORDER BY GameId, Number;

SELECT Id AS id, GameId AS gameId, SegmentId AS segmentId, StartMinute AS startMinute, EndMinute AS endMinute,
       LineupJson AS lineupJson, Status AS status
FROM dbo.Shifts
ORDER BY GameId, StartMinute;

SELECT ss.Id AS id, ss.ShiftId AS shiftId, ss.Minute AS minute, ss.PlayerOutId AS playerOutId, ss.PlayerInId AS playerInId
FROM dbo.ShiftSplits ss
INNER JOIN dbo.Shifts s ON s.Id = ss.ShiftId
ORDER BY ss.ShiftId, ss.Minute;
`

export async function getBootstrap(): Promise<BootstrapData> {
  const pool = await getPool()

  return withTransaction(
    pool,
    async transaction => {
      const result = await requestFor(transaction).query(BOOTSTRAP_QUERY)
      const [teams, players, games, segments, shifts, shiftSplits] =
        result.recordsets as Row[][]

      return {
        teams: teams.map(mapTeam),
        players: players.map(mapPlayer),
        games: games.map(mapGame),
        segments: segments.map(mapSegment),
        shifts: shifts.map(mapShift),
        shiftSplits: shiftSplits.map(mapShiftSplit),
      }
    },
    ISOLATION_LEVEL.REPEATABLE_READ,
  )
}
