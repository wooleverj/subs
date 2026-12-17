import type { LineupTemplate, Position } from '@subs/shared'

export const ALL_POSITIONS: Position[] = ['G', 'F', 'C']

export const POSITION_LABELS: Record<Position, string> = {
  G: 'Guard',
  F: 'Forward',
  C: 'Center',
}

export const POSITION_TITLES: Record<Position, string> = POSITION_LABELS

/** One-tap starting points. Arbitrary templates stay reachable via the slot chips. */
export const PRESET_TEMPLATES: Record<string, LineupTemplate> = {
  Balanced: ['G', 'G', 'F', 'F', 'C'],
  Passing: ['G', 'G', 'G', 'F', 'F'],
  Big: ['G', 'F', 'F', 'C', 'C'],
}

/**
 * The editor shows five empty chips when no template is set, but a stored template
 * must always be a complete five-position array. Tapping an empty chip therefore
 * starts from the Balanced preset and applies the tapped position, rather than
 * emitting a partial array with holes that the API would reject.
 */
export function setTemplateSlot(
  template: LineupTemplate | undefined,
  index: number,
  position: Position,
): LineupTemplate {
  const next =
    template && template.length === PRESET_TEMPLATES.Balanced.length
      ? [...template]
      : [...PRESET_TEMPLATES.Balanced]
  next[index] = position
  return next
}

export const PRIORITY_LABELS: Record<
  'BALANCED' | 'EQUAL_TIME' | 'TEMPLATE',
  { label: string; help: string }
> = {
  BALANCED: {
    label: 'Balanced',
    help: 'Follow the template unless doing so costs more than one shift of playing time.',
  },
  EQUAL_TIME: {
    label: 'Equal time',
    help: 'Ignore the template. Everyone shares playing time as evenly as possible.',
  },
  TEMPLATE: {
    label: 'Template first',
    help: 'The template is a hard rule. Playing time and rest yield to it.',
  },
}

/** `undefined` (no position, or an empty slot) advances to G first. */
export function nextPosition(current?: Position): Position {
  return ALL_POSITIONS[(ALL_POSITIONS.indexOf(current as Position) + 1) % ALL_POSITIONS.length]
}
