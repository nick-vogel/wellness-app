// Pure row-state operations for the meal-builder grid.
//
// The grid holds an ORDERED list of rows; order is what the admin sees and what
// gets saved, so it is data, not a render detail. These functions are pure and
// key-based (never index-based for identity) so a unit test can pin add / remove
// / reorder / update without a browser, and so a reorder can never lose or
// duplicate a row. The React component owns key generation and calls these.
//
// A row's `qty` stays a SERVING MULTIPLIER end to end (the lib/units.ts
// contract); `foodId` is undefined until a food is picked. Both are optional so
// a freshly added row is a valid, empty row rather than a half-built object.

export type BuilderRow = {
  /** Stable identity for React keys and reorder; NOT the array index. */
  readonly key: string
  /** Meal slot '1'..'6', matching the collection's select options. */
  mealSlot: string
  /** Undefined until a food is picked. */
  foodId?: string
  /** Serving multiplier; undefined until a quantity is entered. */
  qty?: number
  /** A food was picked here and then cleared, so a save must not drop the row without asking. */
  foodCleared?: boolean
}

/** Rows that arrive with data only, such as copied ones, each given an identity of its own. */
export const toBuilderRows = (rows: readonly Omit<BuilderRow, 'key'>[]): BuilderRow[] =>
  rows.map((row) => ({ ...row, key: crypto.randomUUID() }))

/** Append a row. Never mutates the input array. */
export const addRow = (rows: readonly BuilderRow[], row: BuilderRow): BuilderRow[] => [
  ...rows,
  row,
]

/** Drop the row with this key. A missing key is a no-op (returns a copy). */
export const removeRow = (rows: readonly BuilderRow[], key: string): BuilderRow[] =>
  rows.filter((row) => row.key !== key)

/** Patch one row by key; other rows pass through by identity. */
export const updateRow = (
  rows: readonly BuilderRow[],
  key: string,
  patch: Partial<Omit<BuilderRow, 'key'>>,
): BuilderRow[] => rows.map((row) => (row.key === key ? { ...row, ...patch } : row))

/** Give one row this food, or clear the one it has. */
export const setRowFood = (
  rows: readonly BuilderRow[],
  key: string,
  foodId: string | undefined,
): BuilderRow[] =>
  rows.map((row) =>
    row.key === key
      ? { ...row, foodId, foodCleared: !foodId && Boolean(row.foodId || row.foodCleared) }
      : row,
  )

/**
 * Move the row with `key` by `delta` positions (negative = up, positive =
 * down), clamped to the ends. A move past an edge is a no-op, so a repeated
 * "move up" on the top row leaves the list stable rather than throwing or
 * wrapping. Preserves every row exactly once (a reorder must never lose data).
 */
export const moveRow = (rows: readonly BuilderRow[], key: string, delta: number): BuilderRow[] => {
  const from = rows.findIndex((row) => row.key === key)
  if (from === -1) return [...rows]
  const to = from + delta
  if (to < 0 || to >= rows.length) return [...rows]
  const next = [...rows]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/**
 * Collapse the rows named in `keysToCollapse` into a single `comboRow`, placed
 * at the position and in the meal slot of the TOPMOST collapsed row.
 * Every non-collapsed row passes through unchanged, by identity and in order.
 * If no key matches, returns a copy unchanged.
 */
export const collapseRows = (
  rows: readonly BuilderRow[],
  keysToCollapse: readonly string[],
  comboRow: Omit<BuilderRow, 'mealSlot'>,
): BuilderRow[] => {
  const keySet = new Set(keysToCollapse)
  const topIndex = rows.findIndex((row) => keySet.has(row.key))
  if (topIndex === -1) return [...rows]
  const result: BuilderRow[] = []
  rows.forEach((row, index) => {
    if (index === topIndex) result.push({ ...comboRow, mealSlot: row.mealSlot })
    if (!keySet.has(row.key)) result.push(row)
  })
  return result
}
