import { describe, expect, it } from 'vitest'
import { PRESET_TEMPLATES, setTemplateSlot } from './positions'

describe('setTemplateSlot', () => {
  it('starts from a complete Balanced template when no template is set', () => {
    const next = setTemplateSlot(undefined, 2, 'G')
    expect(next).toEqual(['G', 'G', 'G', 'F', 'C'])
    expect(next).toHaveLength(5)
    expect(next.every(slot => slot === 'G' || slot === 'F' || slot === 'C')).toBe(true)
  })

  it('changes only the tapped slot of an existing template', () => {
    const next = setTemplateSlot(PRESET_TEMPLATES.Balanced, 4, 'G')
    expect(next).toEqual(['G', 'G', 'F', 'F', 'G'])
    expect(PRESET_TEMPLATES.Balanced).toEqual(['G', 'G', 'F', 'F', 'C'])
  })

  it('never emits holes even for a malformed stored template', () => {
    const malformed = ['G', 'F'] as unknown as (typeof PRESET_TEMPLATES.Balanced)
    const next = setTemplateSlot(malformed, 0, 'C')
    expect(next).toHaveLength(5)
    expect(next.every(slot => slot === 'G' || slot === 'F' || slot === 'C')).toBe(true)
  })
})
