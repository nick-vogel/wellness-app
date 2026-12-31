import { describe, expect, it } from 'vitest'

import type { MacroSet } from '@/lib/macros'
import { perUnitKey, resolutionState } from '@/lib/perUnitResolution'

const macro: MacroSet = { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 }

const mapOf = (...ids: string[]) => new Map(ids.map((id) => [id, macro]))

describe('perUnitKey', () => {
  it('is sorted, unique, comma-joined (order-independent)', () => {
    expect(perUnitKey(['3', '1', '2', '1'])).toBe('1,2,3')
    expect(perUnitKey(['a'])).toBe('a')
    expect(perUnitKey([])).toBe('')
  })
})

// The states TemplateTotals produces from the same inputs are the oracle here:
// this pins the extraction to that documented behavior so the builder and the
// v2 panel cannot drift.
describe('resolutionState', () => {
  it('outstanding fetch (id missing, key not yet answered) => loading, not failed', () => {
    const s = resolutionState({
      requestedIds: ['1', '2'],
      requestedKey: '1,2',
      resolvedKey: null,
      perUnitById: mapOf('1'),
      perUnitFailed: false,
    })
    expect(s).toMatchObject({ answered: false, loading: true, missingAfterAnswer: false, failed: false })
  })

  it('answered and complete => neither loading nor failed', () => {
    const s = resolutionState({
      requestedIds: ['1', '2'],
      requestedKey: '1,2',
      resolvedKey: '1,2',
      perUnitById: mapOf('1', '2'),
      perUnitFailed: false,
    })
    expect(s).toMatchObject({ answered: true, loading: false, missingAfterAnswer: false, failed: false })
  })

  it('answered but an id is STILL absent => missingAfterAnswer => failed (a wrong total, not a spinner)', () => {
    const s = resolutionState({
      requestedIds: ['1', '2'],
      requestedKey: '1,2',
      resolvedKey: '1,2',
      perUnitById: mapOf('1'),
      perUnitFailed: false,
    })
    expect(s).toMatchObject({ loading: false, missingAfterAnswer: true, failed: true })
  })

  it('fetch error => failed even if the map happens to be complete', () => {
    const s = resolutionState({
      requestedIds: ['1'],
      requestedKey: '1',
      resolvedKey: '1',
      perUnitById: mapOf('1'),
      perUnitFailed: true,
    })
    expect(s.failed).toBe(true)
  })

  it('empty row set is answered, not loading, not failed', () => {
    const s = resolutionState({
      requestedIds: [],
      requestedKey: '',
      resolvedKey: '',
      perUnitById: new Map(),
      perUnitFailed: false,
    })
    expect(s).toMatchObject({ answered: true, loading: false, failed: false })
  })
})
