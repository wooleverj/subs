import type {
  Game,
  LineupPriority,
  LineupTemplate,
  Player,
  Position,
  Segment,
  Shift,
  ShiftSplit,
  Team,
} from '@subs/shared'

export type Row = Record<string, unknown>

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? '')
}

function optionalIso(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : iso(value)
}

function parseIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  if (typeof value !== 'string' || value.length === 0) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function jsonText(value: unknown, fallback: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value ?? fallback)
}

const POSITIONS: Position[] = ['G', 'F', 'C']
const PRIORITIES: LineupPriority[] = ['BALANCED', 'EQUAL_TIME', 'TEMPLATE']

function parsePosition(value: unknown): Position | undefined {
  return POSITIONS.find(position => position === value)
}

function parsePriority(value: unknown): LineupPriority | undefined {
  return PRIORITIES.find(priority => priority === value)
}

function parseTemplate(value: unknown): LineupTemplate | undefined {
  const slots = parseIds(value)
  if (slots.length !== 5) return undefined
  const template = slots.map(parsePosition)
  return template.every((slot): slot is Position => slot !== undefined) ? template : undefined
}

export function mapTeam(row: Row): Team {
  return {
    id: String(row.id),
    name: String(row.name),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    defaultLineupTemplate: parseTemplate(row.defaultLineupTemplateJson),
    defaultLineupPriority: parsePriority(row.defaultLineupPriority),
  }
}

export function mapPlayer(row: Row): Player {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    name: String(row.name),
    number: row.number === null || row.number === undefined ? undefined : Number(row.number),
    isArchived: Boolean(row.isArchived),
    position: parsePosition(row.position),
    updatedAt: iso(row.updatedAt),
  }
}

export function mapGame(row: Row): Game {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    name: String(row.name),
    activePlayerIds: parseIds(row.activePlayerIdsJson ?? row.activePlayerIds),
    injuredPlayerIds: parseIds(row.injuredPlayerIdsJson ?? row.injuredPlayerIds),
    structure: String(row.structure) as Game['structure'],
    durationMinutes: Number(row.durationMinutes),
    substitutionIntervalMinutes: Number(row.substitutionIntervalMinutes),
    maxConsecutiveShifts: Number(row.maxConsecutiveShifts),
    status: String(row.status) as Game['status'],
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    startedAt: optionalIso(row.startedAt),
    completedAt: optionalIso(row.completedAt),
    lineupTemplate: parseTemplate(row.lineupTemplateJson),
    lineupPriority: parsePriority(row.lineupPriority),
  }
}

export function mapSegment(row: Row): Segment {
  return {
    id: String(row.id),
    gameId: String(row.gameId),
    number: Number(row.number),
    label: String(row.label),
    status: String(row.status) as Segment['status'],
  }
}

export function mapShift(row: Row): Shift {
  return {
    id: String(row.id),
    gameId: String(row.gameId),
    segmentId: String(row.segmentId),
    startMinute: Number(row.startMinute),
    endMinute: Number(row.endMinute),
    lineupJson: jsonText(row.lineupJson, []),
    status: String(row.status) as Shift['status'],
  }
}

export function mapShiftSplit(row: Row): ShiftSplit {
  return {
    id: String(row.id),
    shiftId: String(row.shiftId),
    minute: Number(row.minute),
    playerOutId: String(row.playerOutId),
    playerInId: String(row.playerInId),
  }
}
