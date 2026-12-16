import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { runPostgresMigrations } from '../../db/postgres/migrate'
import { closePool, getPool, query } from './lib/db'
import { getBootstrap } from './repo/bootstrap'
import { createTeam, deleteTeam, updateTeam } from './repo/teams'
import { createPlayer, deletePlayer, updatePlayer } from './repo/players'
import {
  advanceShift,
  createGame,
  injurySub,
  reshuffleGame,
  startGame,
  uncompleteShift,
  updateActiveRoster,
} from './repo/games'
import type { GameState } from './repo/games'

const connectionString = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL
const describeWithDatabase = connectionString ? describe : describe.skip

if (connectionString) {
  process.env.DATABASE_URL = connectionString
}

const migrationsDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../db/postgres',
)

const createdTeamIds = new Set<string>()

async function seedTeam(name: string, playerNames: string[]): Promise<{ teamId: string; playerIds: string[] }> {
  const team = await createTeam({ name })
  createdTeamIds.add(team.id)
  const playerIds: string[] = []
  for (const [index, playerName] of playerNames.entries()) {
    const player = await createPlayer(team.id, { name: playerName, number: index + 1 })
    playerIds.push(player.id)
  }
  return { teamId: team.id, playerIds }
}

function currentShift(state: GameState) {
  const shift = state.shifts.find(candidate => candidate.status === 'CURRENT')
  if (!shift) throw new Error('Expected a current shift')
  return shift
}

describeWithDatabase('API integration against PostgreSQL', () => {
  beforeAll(async () => {
    await runPostgresMigrations({
      connectionString: connectionString as string,
      directory: migrationsDirectory,
      log: () => undefined,
    })
  }, 60_000)

  afterAll(async () => {
    for (const teamId of createdTeamIds) {
      await deleteTeam(teamId).catch(() => undefined)
    }
    await closePool()
  })

  it('reports a reachable database', async () => {
    const result = await query<{ ok: number }>(getPool(), 'SELECT 1 AS ok')
    expect(result.rows[0].ok).toBe(1)
  })

  it('returns a stable bootstrap snapshot', async () => {
    const first = await getBootstrap()
    const second = await getBootstrap()
    expect(Array.isArray(first.teams)).toBe(true)
    expect(second.teams.length).toBe(first.teams.length)
    expect(second.players.length).toBe(first.players.length)
  })

  it('persists teams and players and reads them back through bootstrap', async () => {
    const { teamId, playerIds } = await seedTeam('Integration Team', ['Ada', 'Bert', 'Cleo'])

    const renamed = await updateTeam(teamId, { name: 'Integration Team Renamed' })
    expect(renamed.name).toBe('Integration Team Renamed')

    const updated = await updatePlayer(playerIds[0], { number: 42, isArchived: true })
    expect(updated.number).toBe(42)
    expect(updated.isArchived).toBe(true)

    const bootstrap = await getBootstrap()
    expect(bootstrap.teams.some(team => team.id === teamId && team.name === 'Integration Team Renamed')).toBe(true)
    expect(bootstrap.players.filter(player => player.teamId === teamId)).toHaveLength(3)

    await deletePlayer(playerIds[2])
    const afterDelete = await getBootstrap()
    expect(afterDelete.players.filter(player => player.teamId === teamId)).toHaveLength(2)
  })

  it('runs a full game lifecycle, injury substitution, and uncomplete', async () => {
    const { teamId, playerIds } = await seedTeam('Lifecycle Team', [
      'One',
      'Two',
      'Three',
      'Four',
      'Five',
      'Six',
    ])

    const created = await createGame(teamId, {
      name: 'Integration Game',
      activePlayerIds: playerIds,
      structure: 'QUARTERS',
      durationMinutes: 8,
      substitutionIntervalMinutes: 4,
      maxConsecutiveShifts: 2,
    })
    const gameId = created.game.id
    expect(created.segments).toHaveLength(4)
    expect(created.shifts).toHaveLength(8)
    expect(created.game.status).toBe('DRAFT')

    const reshuffled = await reshuffleGame(gameId)
    expect(reshuffled.game.status).toBe('DRAFT')
    expect(reshuffled.shifts).toHaveLength(8)

    const started = await startGame(gameId)
    expect(started.game.status).toBe('ACTIVE')
    expect(started.segments[0].status).toBe('IN_PROGRESS')
    const firstShift = currentShift(started)
    expect(firstShift.status).toBe('CURRENT')

    const advanced = await advanceShift(gameId)
    const completedIds = new Set(
      advanced.shifts.filter(shift => shift.status === 'COMPLETED').map(shift => shift.id),
    )
    expect(completedIds.size).toBe(1)
    const completedBeforeInjury = new Map(
      advanced.shifts
        .filter(shift => shift.status === 'COMPLETED')
        .map(shift => [shift.id, shift.lineupJson]),
    )

    const activeShift = currentShift(advanced)
    const lineup = JSON.parse(activeShift.lineupJson) as string[]
    const playerOutId = lineup[0]
    const playerInId = playerIds.find(id => !lineup.includes(id)) as string

    const afterInjury = await injurySub(gameId, {
      shiftId: activeShift.id,
      playerOutId,
      playerInId,
    })
    expect(afterInjury.game.injuredPlayerIds).toContain(playerOutId)
    expect(afterInjury.game.activePlayerIds).not.toContain(playerOutId)
    expect(afterInjury.shiftSplits).toHaveLength(1)
    expect(afterInjury.shiftSplits[0].playerOutId).toBe(playerOutId)
    expect(afterInjury.shiftSplits[0].playerInId).toBe(playerInId)

    for (const [shiftId, lineupJson] of completedBeforeInjury) {
      const shift = afterInjury.shifts.find(candidate => candidate.id === shiftId)
      expect(shift?.lineupJson).toBe(lineupJson)
    }

    let state = afterInjury
    let guard = 0
    while (state.game.status !== 'COMPLETED' && guard < 20) {
      state = await advanceShift(gameId)
      guard += 1
    }
    expect(state.game.status).toBe('COMPLETED')
    expect(state.segments.every(segment => segment.status === 'COMPLETED')).toBe(true)

    const undone = await uncompleteShift(gameId)
    expect(undone.game.status).toBe('ACTIVE')
    expect(undone.shifts.some(shift => shift.status === 'CURRENT')).toBe(true)
    expect(undone.shifts.some(shift => shift.status !== 'COMPLETED')).toBe(true)
  })

  it('recalculates only future shifts when the active roster changes', async () => {
    const { teamId, playerIds } = await seedTeam('Roster Team', [
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
      'G',
    ])

    const created = await createGame(teamId, {
      name: 'Roster Game',
      activePlayerIds: playerIds.slice(0, 6),
      structure: 'QUARTERS',
      durationMinutes: 8,
      substitutionIntervalMinutes: 4,
      maxConsecutiveShifts: 2,
    })
    const gameId = created.game.id

    await startGame(gameId)
    const state = await advanceShift(gameId)

    const completed = state.shifts
      .filter(shift => shift.status === 'COMPLETED')
      .map(shift => ({ id: shift.id, lineupJson: shift.lineupJson }))

    const newRoster = [...playerIds.slice(0, 5), playerIds[6]]
    const updated = await updateActiveRoster(gameId, { activePlayerIds: newRoster })
    expect(updated.game.activePlayerIds).toEqual(newRoster)

    for (const before of completed) {
      const after = updated.shifts.find(shift => shift.id === before.id)
      expect(after?.lineupJson).toBe(before.lineupJson)
    }
  })

  it('cascades a team delete to players and games', async () => {
    const { teamId } = await seedTeam('Cascade Team', ['P1', 'P2', 'P3', 'P4', 'P5'])
    const bootstrapBefore = await getBootstrap()
    expect(bootstrapBefore.teams.some(team => team.id === teamId)).toBe(true)

    await deleteTeam(teamId)
    createdTeamIds.delete(teamId)

    const bootstrapAfter = await getBootstrap()
    expect(bootstrapAfter.teams.some(team => team.id === teamId)).toBe(false)
    expect(bootstrapAfter.players.some(player => player.teamId === teamId)).toBe(false)
    expect(bootstrapAfter.games.some(game => game.teamId === teamId)).toBe(false)
  })
})
