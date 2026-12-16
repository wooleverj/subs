import {
  computeTimelineState,
  generateLineups,
  generateLineupsForDurations,
  type CreateGameInput,
  type Game,
  type InjurySubInput,
  type Position,
  type PositionConfig,
  type Segment,
  type Shift,
  type ShiftSplit,
  type UpdateRosterInput,
} from '@subs/shared'
import type pg from 'pg'
import { getPool, query, withTransaction, type Queryable } from '../lib/db'
import { ApiError } from '../lib/errors'
import { mapGame, mapSegment, mapShift, mapShiftSplit, type Row } from '../lib/mappers'

export interface GameState {
  game: Game
  segments: Segment[]
  shifts: Shift[]
  shiftSplits: ShiftSplit[]
}

interface TeamPlayer {
  id: string
  isArchived: boolean
  position?: Position
}

interface PlannedShift {
  id: string
  gameId: string
  segmentId: string
  startMinute: number
  endMinute: number
  lineupJson: string
  status: 'PENDING' | 'CURRENT' | 'COMPLETED'
}

const GAME_COLUMNS = `
  id, team_id AS "teamId", name, active_player_ids_json AS "activePlayerIdsJson",
  injured_player_ids_json AS "injuredPlayerIdsJson", structure, duration_minutes AS "durationMinutes",
  substitution_interval_minutes AS "substitutionIntervalMinutes",
  max_consecutive_shifts AS "maxConsecutiveShifts", status,
  created_at AS "createdAt", updated_at AS "updatedAt",
  started_at AS "startedAt", completed_at AS "completedAt",
  lineup_template_json AS "lineupTemplateJson", lineup_priority AS "lineupPriority"
`

export async function getGameState(target: Queryable, gameId: string): Promise<GameState> {
  const gameResult = await query<Row>(target, `SELECT ${GAME_COLUMNS} FROM dbo.games WHERE id = $1`, [
    gameId,
  ])
  if (!gameResult.rows[0]) {
    throw ApiError.notFound('Game')
  }

  const segmentsResult = await query<Row>(
    target,
    `SELECT id, game_id AS "gameId", number, label, status
     FROM dbo.segments
     WHERE game_id = $1
     ORDER BY number`,
    [gameId],
  )

  const shiftsResult = await query<Row>(
    target,
    `SELECT s.id, s.game_id AS "gameId", s.segment_id AS "segmentId",
            s.start_minute AS "startMinute", s.end_minute AS "endMinute",
            s.lineup_json AS "lineupJson", s.status
     FROM dbo.shifts s
     INNER JOIN dbo.segments seg ON seg.id = s.segment_id
     WHERE s.game_id = $1
     ORDER BY seg.number, s.start_minute`,
    [gameId],
  )

  const splitsResult = await query<Row>(
    target,
    `SELECT ss.id, ss.shift_id AS "shiftId", ss.minute,
            ss.player_out_id AS "playerOutId", ss.player_in_id AS "playerInId"
     FROM dbo.shift_splits ss
     INNER JOIN dbo.shifts s ON s.id = ss.shift_id
     WHERE s.game_id = $1
     ORDER BY ss.shift_id, ss.minute`,
    [gameId],
  )

  return {
    game: mapGame(gameResult.rows[0]),
    segments: segmentsResult.rows.map(mapSegment),
    shifts: shiftsResult.rows.map(mapShift),
    shiftSplits: splitsResult.rows.map(mapShiftSplit),
  }
}

async function getTeamPlayers(target: Queryable, teamId: string): Promise<Map<string, TeamPlayer>> {
  const result = await query<Row>(
    target,
    'SELECT id, position, is_archived AS "isArchived" FROM dbo.players WHERE team_id = $1',
    [teamId],
  )

  return new Map(
    result.rows.map(row => {
      const position = row.position
      return [
        String(row.id),
        {
          id: String(row.id),
          isArchived: Boolean(row.isArchived),
          position: position === 'G' || position === 'F' || position === 'C' ? position : undefined,
        },
      ]
    }),
  )
}

function positionMapFor(playerMap: Map<string, TeamPlayer>): Map<string, Position | undefined> {
  return new Map([...playerMap.values()].map(player => [player.id, player.position]))
}

/**
 * Builds the solver config for one generation pass, or `undefined` when the game has
 * no template. Returning `undefined` (rather than a config with `template: undefined`)
 * is what keeps the no-template case byte-identical to the position-blind algorithm.
 */
function buildPositionConfig(
  game: Pick<Game, 'lineupTemplate' | 'lineupPriority'>,
  playerMap: Map<string, TeamPlayer>,
  phase: PositionConfig['phase'],
): PositionConfig | undefined {
  if (!game.lineupTemplate) return undefined
  return {
    positions: positionMapFor(playerMap),
    template: game.lineupTemplate,
    priority: game.lineupPriority ?? 'BALANCED',
    phase,
  }
}

function validateActivePlayers(playerMap: Map<string, TeamPlayer>, activePlayerIds: string[]): void {
  const missing = activePlayerIds.filter(id => !playerMap.has(id))
  if (missing.length > 0) {
    throw ApiError.validation('Some players do not belong to this team', {
      activePlayerIds: 'Every active player must belong to the team',
    })
  }

  const archived = activePlayerIds.filter(id => playerMap.get(id)?.isArchived)
  if (archived.length > 0) {
    throw ApiError.validation('Archived players cannot be active', {
      activePlayerIds: 'Unarchive or remove archived players before starting a game',
    })
  }
}

function buildSegments(gameId: string, structure: Game['structure']): Segment[] {
  const count = structure === 'HALVES' ? 2 : 4
  return Array.from({ length: count }, (_, index) => ({
    id: crypto.randomUUID(),
    gameId,
    number: index + 1,
    label: structure === 'HALVES' ? `H${index + 1}` : `Q${index + 1}`,
    status: 'PENDING',
  }))
}

function buildShifts(
  gameId: string,
  segments: Segment[],
  lineups: ReturnType<typeof generateLineups>,
): PlannedShift[] {
  const shifts: PlannedShift[] = []

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]
    const segmentLineups = lineups[index]
    let minute = 0

    for (const shift of segmentLineups.shifts) {
      shifts.push({
        id: crypto.randomUUID(),
        gameId,
        segmentId: segment.id,
        startMinute: minute,
        endMinute: minute + shift.shiftDuration,
        lineupJson: JSON.stringify(shift.lineup),
        status: 'PENDING',
      })
      minute += shift.shiftDuration
    }
  }

  return shifts
}

async function insertShift(client: pg.PoolClient, shift: PlannedShift): Promise<void> {
  await query(
    client,
    `INSERT INTO dbo.shifts
       (id, game_id, segment_id, start_minute, end_minute, lineup_json, status)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      shift.id,
      shift.gameId,
      shift.segmentId,
      shift.startMinute,
      shift.endMinute,
      shift.lineupJson,
      shift.status,
    ],
  )
}

async function insertSegments(client: pg.PoolClient, segments: Segment[]): Promise<void> {
  for (const segment of segments) {
    await query(
      client,
      `INSERT INTO dbo.segments (id, game_id, number, label, status)
       VALUES ($1, $2, $3, $4, $5)`,
      [segment.id, segment.gameId, segment.number, segment.label, segment.status],
    )
  }
}

async function touchGame(target: Queryable, gameId: string): Promise<void> {
  await query(target, 'UPDATE dbo.games SET updated_at = now() WHERE id = $1', [gameId])
}

export async function createGame(teamId: string, input: CreateGameInput): Promise<GameState> {
  const playerMap = await getTeamPlayers(getPool(), teamId)
  if (playerMap.size === 0) {
    throw ApiError.notFound('Team')
  }
  validateActivePlayers(playerMap, input.activePlayerIds)

  const gameId = crypto.randomUUID()
  const segments = buildSegments(gameId, input.structure)
  const positionConfig = buildPositionConfig(input, playerMap, 'create')
  const lineups = generateLineups(
    input.activePlayerIds,
    segments.length,
    input.durationMinutes,
    input.substitutionIntervalMinutes,
    undefined,
    input.maxConsecutiveShifts,
    undefined,
    positionConfig,
  )
  const shifts = buildShifts(gameId, segments, lineups)

  return withTransaction(async client => {
    await query(
      client,
      `INSERT INTO dbo.games
         (id, team_id, name, active_player_ids_json, injured_player_ids_json, structure,
          duration_minutes, substitution_interval_minutes, max_consecutive_shifts, status,
          lineup_template_json, lineup_priority)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, 'DRAFT', $10::jsonb, $11)`,
      [
        gameId,
        teamId,
        input.name,
        JSON.stringify(input.activePlayerIds),
        JSON.stringify([]),
        input.structure,
        input.durationMinutes,
        input.substitutionIntervalMinutes,
        input.maxConsecutiveShifts,
        input.lineupTemplate ? JSON.stringify(input.lineupTemplate) : null,
        input.lineupPriority ?? null,
      ],
    )

    await insertSegments(client, segments)
    for (const shift of shifts) {
      await insertShift(client, shift)
    }

    return getGameState(client, gameId)
  })
}

export async function reshuffleGame(gameId: string): Promise<GameState> {
  return withTransaction(async client => {
    const state = await getGameState(client, gameId)
    if (state.game.status !== 'DRAFT') {
      throw ApiError.conflict('Only draft games can be reshuffled')
    }

    const playerMap = await getTeamPlayers(client, state.game.teamId)
    const positionConfig = buildPositionConfig(state.game, playerMap, 'midgame')
    const lineups = generateLineups(
      state.game.activePlayerIds,
      state.segments.length,
      state.game.durationMinutes,
      state.game.substitutionIntervalMinutes,
      undefined,
      state.game.maxConsecutiveShifts,
      undefined,
      positionConfig,
    )
    const shifts = buildShifts(gameId, state.segments, lineups)

    await query(client, 'DELETE FROM dbo.shifts WHERE game_id = $1', [gameId])
    for (const shift of shifts) {
      await insertShift(client, shift)
    }
    await touchGame(client, gameId)

    return getGameState(client, gameId)
  })
}

export async function startGame(gameId: string): Promise<GameState> {
  return withTransaction(async client => {
    const state = await getGameState(client, gameId)
    if (state.game.status === 'COMPLETED') {
      throw ApiError.conflict('Completed games cannot be restarted')
    }

    if (state.game.status === 'DRAFT') {
      await query(
        client,
        `UPDATE dbo.games
         SET status = 'ACTIVE', started_at = COALESCE(started_at, now()), updated_at = now()
         WHERE id = $1`,
        [gameId],
      )

      const firstSegment = state.segments[0]
      if (firstSegment) {
        await setSegmentStatus(client, firstSegment.id, 'IN_PROGRESS')
        const firstShift = state.shifts.find(shift => shift.segmentId === firstSegment.id)
        if (firstShift) {
          await setShiftStatus(client, firstShift.id, 'CURRENT')
        }
      }
    } else if (!state.shifts.some(shift => shift.status === 'CURRENT')) {
      const firstPending = state.shifts.find(shift => shift.status === 'PENDING')
      if (firstPending) {
        await setSegmentStatus(client, firstPending.segmentId, 'IN_PROGRESS')
        await setShiftStatus(client, firstPending.id, 'CURRENT')
      }
    }

    await touchGame(client, gameId)
    return getGameState(client, gameId)
  })
}

export async function advanceShift(gameId: string): Promise<GameState> {
  return withTransaction(async client => {
    const state = await getGameState(client, gameId)
    if (state.game.status !== 'ACTIVE') {
      throw ApiError.conflict('Only active games can advance')
    }

    const current = state.shifts.find(shift => shift.status === 'CURRENT')
    if (!current) {
      throw ApiError.conflict('There is no current shift to complete')
    }

    await setShiftStatus(client, current.id, 'COMPLETED')

    const segmentShifts = state.shifts
      .filter(shift => shift.segmentId === current.segmentId)
      .sort((a, b) => a.startMinute - b.startMinute)
    const currentIndex = segmentShifts.findIndex(shift => shift.id === current.id)

    if (currentIndex < segmentShifts.length - 1) {
      await setShiftStatus(client, segmentShifts[currentIndex + 1].id, 'CURRENT')
    } else {
      await setSegmentStatus(client, current.segmentId, 'COMPLETED')
      const segmentIndex = state.segments.findIndex(segment => segment.id === current.segmentId)
      const nextSegment = state.segments[segmentIndex + 1]

      if (nextSegment) {
        await setSegmentStatus(client, nextSegment.id, 'IN_PROGRESS')
        const nextShift = state.shifts.find(shift => shift.segmentId === nextSegment.id)
        if (nextShift) {
          await setShiftStatus(client, nextShift.id, 'CURRENT')
        }
      } else {
        await query(
          client,
          `UPDATE dbo.games
           SET status = 'COMPLETED', completed_at = now(), updated_at = now()
           WHERE id = $1`,
          [gameId],
        )
      }
    }

    await touchGame(client, gameId)
    return getGameState(client, gameId)
  })
}

export async function uncompleteShift(gameId: string): Promise<GameState> {
  return withTransaction(async client => {
    const state = await getGameState(client, gameId)
    const segmentOrder = new Map(state.segments.map(segment => [segment.id, segment.number]))
    const completed = state.shifts
      .filter(shift => shift.status === 'COMPLETED')
      .sort((a, b) => {
        const segmentDiff = (segmentOrder.get(a.segmentId) ?? 0) - (segmentOrder.get(b.segmentId) ?? 0)
        return segmentDiff !== 0 ? segmentDiff : a.startMinute - b.startMinute
      })

    const lastCompleted = completed[completed.length - 1]
    if (!lastCompleted) {
      throw ApiError.conflict('There are no completed shifts to undo')
    }

    const current = state.shifts.find(shift => shift.status === 'CURRENT')
    if (current) {
      await setShiftStatus(client, current.id, 'PENDING')
    }
    await setShiftStatus(client, lastCompleted.id, 'CURRENT')

    const lastSegment = state.segments.find(segment => segment.id === lastCompleted.segmentId)
    if (lastSegment?.status === 'COMPLETED') {
      await setSegmentStatus(client, lastSegment.id, 'IN_PROGRESS')
    }

    if (current && current.segmentId !== lastCompleted.segmentId) {
      const oldSegment = state.segments.find(segment => segment.id === current.segmentId)
      if (oldSegment?.status === 'IN_PROGRESS') {
        const anyCompleted = state.shifts.some(
          shift => shift.segmentId === oldSegment.id && shift.status === 'COMPLETED',
        )
        if (!anyCompleted) {
          await setSegmentStatus(client, oldSegment.id, 'PENDING')
        }
      }
    }

    if (state.game.status === 'COMPLETED') {
      await query(
        client,
        `UPDATE dbo.games
         SET status = 'ACTIVE', completed_at = NULL, updated_at = now()
         WHERE id = $1`,
        [gameId],
      )
    }

    await touchGame(client, gameId)
    return getGameState(client, gameId)
  })
}

export async function injurySub(gameId: string, input: InjurySubInput): Promise<GameState> {
  return withTransaction(async client => {
    const state = await getGameState(client, gameId)
    if (state.game.status !== 'ACTIVE') {
      throw ApiError.conflict('Injury substitutions require an active game')
    }

    const shift = state.shifts.find(candidate => candidate.id === input.shiftId)
    if (!shift || shift.status !== 'CURRENT') {
      throw ApiError.conflict('Injury substitutions require the current shift')
    }

    const currentLineup: string[] = JSON.parse(shift.lineupJson)
    if (!currentLineup.includes(input.playerOutId)) {
      throw ApiError.validation('The injured player is not on court', {
        playerOutId: 'Choose a player who is currently on court',
      })
    }
    if (currentLineup.includes(input.playerInId)) {
      throw ApiError.validation('The replacement is already on court', {
        playerInId: 'Choose a player from the bench',
      })
    }
    if (!state.game.activePlayerIds.includes(input.playerInId)) {
      throw ApiError.validation('The replacement is not on the active roster', {
        playerInId: 'Choose an active player',
      })
    }
    if (state.game.injuredPlayerIds.includes(input.playerInId)) {
      throw ApiError.validation('The replacement is injured', {
        playerInId: 'Choose a healthy player',
      })
    }

    const newActive = state.game.activePlayerIds.filter(id => id !== input.playerOutId)
    if (!newActive.includes(input.playerInId)) {
      newActive.push(input.playerInId)
    }
    const newInjured = state.game.injuredPlayerIds.filter(id => id !== input.playerInId)
    if (!newInjured.includes(input.playerOutId)) {
      newInjured.push(input.playerOutId)
    }
    const updatedLineup = currentLineup.map(id => (id === input.playerOutId ? input.playerInId : id))

    await query(
      client,
      `UPDATE dbo.games
       SET active_player_ids_json = $2::jsonb, injured_player_ids_json = $3::jsonb, updated_at = now()
       WHERE id = $1`,
      [gameId, JSON.stringify(newActive), JSON.stringify(newInjured)],
    )

    await query(
      client,
      'UPDATE dbo.shifts SET lineup_json = $2::jsonb WHERE id = $1',
      [shift.id, JSON.stringify(updatedLineup)],
    )

    const splitMinute = (shift.startMinute + shift.endMinute) / 2
    await query(
      client,
      `INSERT INTO dbo.shift_splits (id, shift_id, minute, player_out_id, player_in_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [crypto.randomUUID(), shift.id, splitMinute, input.playerOutId, input.playerInId],
    )

    const targets = futureShifts(state, shift.id)
    if (targets.length > 0) {
      const completedIds = new Set(state.shifts.filter(candidate => candidate.status === 'COMPLETED').map(candidate => candidate.id))
      const existingPlaytime = new Map<string, number>()
      const shiftDuration = shift.endMinute - shift.startMinute

      for (const candidate of state.shifts) {
        const lineup: string[] = JSON.parse(candidate.lineupJson)
        const duration = candidate.endMinute - candidate.startMinute

        if (candidate.id === shift.id) {
          for (const playerId of currentLineup) {
            if (playerId === input.playerOutId) {
              existingPlaytime.set(playerId, (existingPlaytime.get(playerId) ?? 0) + splitMinute)
            } else {
              existingPlaytime.set(playerId, (existingPlaytime.get(playerId) ?? 0) + duration)
            }
          }
          existingPlaytime.set(input.playerInId, (existingPlaytime.get(input.playerInId) ?? 0) + (shiftDuration - splitMinute))
        } else if (completedIds.has(candidate.id)) {
          for (const playerId of lineup) {
            existingPlaytime.set(playerId, (existingPlaytime.get(playerId) ?? 0) + duration)
          }
        }
      }

      for (const playerId of newActive) {
        if (!existingPlaytime.has(playerId)) existingPlaytime.set(playerId, 0)
      }

      const stateLineups = chronologicalLineups(state, shift.id, updatedLineup)
      const existingState = computeTimelineState(newActive, stateLineups)
      const playerMap = await getTeamPlayers(client, state.game.teamId)
      const positionConfig = buildPositionConfig(state.game, playerMap, 'midgame')
      const generated = generateLineupsForDurations(
        newActive,
        targets.map(target => target.endMinute - target.startMinute),
        existingPlaytime,
        state.game.maxConsecutiveShifts,
        existingState,
        undefined,
        positionConfig,
      )

      for (let index = 0; index < targets.length; index++) {
        if (!generated[index]) continue
        await query(
          client,
          'UPDATE dbo.shifts SET lineup_json = $2::jsonb WHERE id = $1',
          [targets[index].id, JSON.stringify(generated[index])],
        )
      }
    }

    await touchGame(client, gameId)
    return getGameState(client, gameId)
  })
}

export async function updateActiveRoster(gameId: string, input: UpdateRosterInput): Promise<GameState> {
  return withTransaction(async client => {
    const state = await getGameState(client, gameId)

    if (state.game.status === 'DRAFT') {
      const draftPlayers = await getTeamPlayers(client, state.game.teamId)
      validateActivePlayers(draftPlayers, input.activePlayerIds)

      const positionConfig = buildPositionConfig(state.game, draftPlayers, 'midgame')
      const lineups = generateLineups(
        input.activePlayerIds,
        state.segments.length,
        state.game.durationMinutes,
        state.game.substitutionIntervalMinutes,
        undefined,
        state.game.maxConsecutiveShifts,
        undefined,
        positionConfig,
      )
      const shifts = buildShifts(gameId, state.segments, lineups)

      await query(
        client,
        `UPDATE dbo.games
         SET active_player_ids_json = $2::jsonb, injured_player_ids_json = '[]'::jsonb, updated_at = now()
         WHERE id = $1`,
        [gameId, JSON.stringify(input.activePlayerIds)],
      )
      await query(client, 'DELETE FROM dbo.shifts WHERE game_id = $1', [gameId])
      for (const shift of shifts) {
        await insertShift(client, shift)
      }
      await touchGame(client, gameId)
      return getGameState(client, gameId)
    }

    if (state.game.status !== 'ACTIVE') {
      throw ApiError.conflict('Only draft or active games can change rosters')
    }

    const playerMap = await getTeamPlayers(client, state.game.teamId)
    validateActivePlayers(playerMap, input.activePlayerIds)

    const current = state.shifts.find(shift => shift.status === 'CURRENT')
    if (!current) {
      throw ApiError.conflict('There is no current shift to recalculate from')
    }

    await query(
      client,
      `UPDATE dbo.games
       SET active_player_ids_json = $2::jsonb, injured_player_ids_json = '[]'::jsonb, updated_at = now()
       WHERE id = $1`,
      [gameId, JSON.stringify(input.activePlayerIds)],
    )

    const targets = futureShifts(state, current.id)
    if (targets.length > 0) {
      const completedIds = new Set(state.shifts.filter(candidate => candidate.status === 'COMPLETED').map(candidate => candidate.id))
      const existingPlaytime = new Map<string, number>()

      for (const candidate of state.shifts) {
        if (!completedIds.has(candidate.id)) continue
        const lineup: string[] = JSON.parse(candidate.lineupJson)
        const duration = candidate.endMinute - candidate.startMinute
        for (const playerId of lineup) {
          existingPlaytime.set(playerId, (existingPlaytime.get(playerId) ?? 0) + duration)
        }
      }

      for (const split of state.shiftSplits) {
        if (!completedIds.has(split.shiftId)) continue
        const candidate = state.shifts.find(shift => shift.id === split.shiftId)
        if (!candidate) continue
        const duration = candidate.endMinute - candidate.startMinute
        const existingOut = existingPlaytime.get(split.playerOutId) ?? 0
        existingPlaytime.set(split.playerOutId, existingOut - duration + split.minute)
        const existingIn = existingPlaytime.get(split.playerInId) ?? 0
        existingPlaytime.set(split.playerInId, existingIn + (duration - split.minute))
      }

      for (const playerId of input.activePlayerIds) {
        if (!existingPlaytime.has(playerId)) existingPlaytime.set(playerId, 0)
      }

      const stateLineups = chronologicalLineups(state, current.id, JSON.parse(current.lineupJson) as string[])
      const existingState = computeTimelineState(input.activePlayerIds, stateLineups)
      const positionConfig = buildPositionConfig(state.game, playerMap, 'midgame')
      const generated = generateLineupsForDurations(
        input.activePlayerIds,
        targets.map(target => target.endMinute - target.startMinute),
        existingPlaytime,
        state.game.maxConsecutiveShifts,
        existingState,
        undefined,
        positionConfig,
      )

      for (let index = 0; index < targets.length; index++) {
        if (!generated[index]) continue
        await query(
          client,
          'UPDATE dbo.shifts SET lineup_json = $2::jsonb WHERE id = $1',
          [targets[index].id, JSON.stringify(generated[index])],
        )
      }
    }

    await touchGame(client, gameId)
    return getGameState(client, gameId)
  })
}

function futureShifts(state: GameState, currentShiftId: string): Shift[] {
  const sortedSegments = [...state.segments].sort((a, b) => a.number - b.number)
  const current = state.shifts.find(shift => shift.id === currentShiftId)
  if (!current) return []

  const currentSegmentIndex = sortedSegments.findIndex(segment => segment.id === current.segmentId)
  const currentSegmentShifts = state.shifts
    .filter(shift => shift.segmentId === current.segmentId)
    .sort((a, b) => a.startMinute - b.startMinute)
  const currentIndex = currentSegmentShifts.findIndex(shift => shift.id === current.id)

  const targets: Shift[] = []
  for (let index = currentSegmentIndex; index < sortedSegments.length; index++) {
    const segmentShifts = state.shifts
      .filter(shift => shift.segmentId === sortedSegments[index].id)
      .sort((a, b) => a.startMinute - b.startMinute)
    const start = index === currentSegmentIndex ? currentIndex + 1 : 0
    targets.push(...segmentShifts.slice(start))
  }

  return targets
}

function chronologicalLineups(state: GameState, currentShiftId: string, currentLineup: string[]): string[][] {
  const lineups: string[][] = []
  for (const shift of state.shifts) {
    if (shift.status === 'COMPLETED') {
      lineups.push(JSON.parse(shift.lineupJson) as string[])
    } else if (shift.id === currentShiftId) {
      lineups.push(currentLineup)
    }
  }
  return lineups
}

async function setShiftStatus(target: Queryable, shiftId: string, status: Shift['status']): Promise<void> {
  await query(target, 'UPDATE dbo.shifts SET status = $2 WHERE id = $1', [shiftId, status])
}

async function setSegmentStatus(target: Queryable, segmentId: string, status: Segment['status']): Promise<void> {
  await query(target, 'UPDATE dbo.segments SET status = $2 WHERE id = $1', [segmentId, status])
}
