import { describe, expect, it } from 'vitest'

import {
  addRow,
  collapseRows,
  moveRow,
  removeRow,
  updateRow,
  type BuilderRow,
} from '@/lib/builderRows'

const row = (key: string, patch: Partial<BuilderRow> = {}): BuilderRow => ({
  key,
  mealSlot: '1',
  ...patch,
})

const keys = (rows: readonly BuilderRow[]) => rows.map((r) => r.key)

describe('builderRows', () => {
  it('addRow appends without mutating the input', () => {
    const rows = [row('a')]
    const next = addRow(rows, row('b'))
    expect(keys(next)).toEqual(['a', 'b'])
    expect(keys(rows)).toEqual(['a']) // input untouched
  })

  it('removeRow drops by key; a missing key is a no-op copy', () => {
    const rows = [row('a'), row('b'), row('c')]
    expect(keys(removeRow(rows, 'b'))).toEqual(['a', 'c'])
    expect(keys(removeRow(rows, 'zzz'))).toEqual(['a', 'b', 'c'])
  })

  it('updateRow patches one row by key and leaves the rest by identity', () => {
    const rows = [row('a'), row('b')]
    const next = updateRow(rows, 'b', { foodId: '42', qty: 1.5 })
    expect(next[1]).toMatchObject({ key: 'b', foodId: '42', qty: 1.5 })
    expect(next[0]).toBe(rows[0]) // untouched row keeps identity
  })

  it('updateRow on a missing key changes nothing', () => {
    const rows = [row('a')]
    expect(updateRow(rows, 'nope', { qty: 9 })).toEqual(rows)
  })

  it('moveRow reorders and preserves every row exactly once', () => {
    const rows = [row('a'), row('b'), row('c')]
    expect(keys(moveRow(rows, 'c', -1))).toEqual(['a', 'c', 'b'])
    expect(keys(moveRow(rows, 'a', 2))).toEqual(['b', 'c', 'a'])
    // No row lost or duplicated on any move.
    expect(keys(moveRow(rows, 'b', -1)).sort()).toEqual(['a', 'b', 'c'])
  })

  it('moveRow past an edge is a stable no-op (no wrap, no throw)', () => {
    const rows = [row('a'), row('b'), row('c')]
    expect(keys(moveRow(rows, 'a', -1))).toEqual(['a', 'b', 'c']) // top, up
    expect(keys(moveRow(rows, 'c', 1))).toEqual(['a', 'b', 'c']) // bottom, down
    expect(keys(moveRow(rows, 'missing', -1))).toEqual(['a', 'b', 'c'])
  })

  const combo = row('combo', { foodId: '99', qty: 1 })

  it('collapseRows drops the collapsed keys and inserts the combo at the topmost position', () => {
    const rows = [row('a'), row('b'), row('c')]
    const next = collapseRows(rows, ['a', 'c'], combo)
    // combo lands where 'a' (the topmost collapsed row) was; 'b' passes through.
    expect(keys(next)).toEqual(['combo', 'b'])
    expect(next[1]).toBe(rows[1]) // untouched row keeps identity
  })

  it('collapseRows places the combo at the topmost selected slot, not the first row', () => {
    const rows = [row('a'), row('b'), row('c'), row('d')]
    // collapse b and d -> combo sits at b's position, a and c remain in order.
    expect(keys(collapseRows(rows, ['b', 'd'], combo))).toEqual(['a', 'combo', 'c'])
  })

  it('collapseRows never loses or duplicates a non-collapsed row', () => {
    const rows = [row('a'), row('b'), row('c')]
    const next = collapseRows(rows, ['b'], combo)
    expect(keys(next)).toEqual(['a', 'combo', 'c'])
    // every original non-collapsed row present exactly once
    expect(next.filter((r) => r.key === 'a')).toHaveLength(1)
    expect(next.filter((r) => r.key === 'c')).toHaveLength(1)
  })

  it('collapseRows with no matching key returns a copy unchanged', () => {
    const rows = [row('a'), row('b')]
    const next = collapseRows(rows, ['zzz'], combo)
    expect(keys(next)).toEqual(['a', 'b'])
    expect(next).not.toBe(rows) // a copy, not the same reference
  })
})
