import { describe, expect, it } from 'vitest'

import {
  macroExclusionLine,
  macroFigure,
  parseCaloriesInput,
  parseQuickEntryBody,
  quickEntryLabel,
  recentQuickEntries,
  validateQuickCalories,
} from '@/lib/quickEntry'

// wellness#52: a quick entry is a calorie number with an optional name and no
// food. These rules are shared by the endpoints, the collection field and the
// site, so they live here where a test runner can reach them.
//
// Not covered here: the vitest configs run `environment: 'node'`, so the "-"
// figures, the excludes line and the recents list on screen are proven only by
// quick-entry.e2e.spec.ts under `pnpm test:e2e` in apps/cms, a local gate CI
// does not run.

const CALORIES_ERROR = 'calories must be a whole number from 1 to 10000.'

describe('parseQuickEntryBody', () => {
  it.each([
    ['the smallest allowed value', 1],
    ['a typical value', 250],
    ['the largest allowed value', 10000],
  ])('accepts %s as the calorie number', (_label, calories) => {
    expect(parseQuickEntryBody({ calories })).toEqual({ calories, name: undefined })
  })

  it.each([
    ['a missing key', {}],
    ['null', { calories: null }],
    ['a numeric string', { calories: '300' }],
    ['an array', { calories: [300] }],
    ['zero', { calories: 0 }],
    ['a negative number', { calories: -5 }],
    ['a fraction', { calories: 12.5 }],
    ['one over the cap', { calories: 10001 }],
    ['a huge number', { calories: 1e9 }],
    ['infinity', { calories: Number.POSITIVE_INFINITY }],
    ['NaN', { calories: Number.NaN }],
  ])('refuses %s as the calorie number, never rounding or clamping it', (_label, body) => {
    expect(parseQuickEntryBody(body)).toEqual({ error: CALORIES_ERROR })
  })

  it('a name is trimmed', () => {
    expect(parseQuickEntryBody({ calories: 120, name: '  Latte  ' })).toEqual({
      calories: 120,
      name: 'Latte',
    })
  })

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['whitespace', '   '],
  ])('a name given as %s is stored as no name', (_label, name) => {
    expect(parseQuickEntryBody({ calories: 120, name })).toEqual({ calories: 120, name: null })
  })

  it('a name of 60 characters after trimming is kept whole', () => {
    const name = 'a'.repeat(60)
    expect(parseQuickEntryBody({ calories: 120, name: ` ${name} ` })).toEqual({
      calories: 120,
      name,
    })
  })

  it('a name over 60 characters is refused, never truncated', () => {
    expect(parseQuickEntryBody({ calories: 120, name: 'a'.repeat(61) })).toEqual({
      error: 'name must be 60 characters or fewer.',
    })
  })

  it('a name that is not text is refused', () => {
    expect(parseQuickEntryBody({ calories: 120, name: 42 })).toEqual({
      error: 'name must be text.',
    })
  })
})

describe('parseCaloriesInput', () => {
  it('a typed whole number is the calorie number', () => {
    expect(parseCaloriesInput('250')).toBe(250)
    expect(parseCaloriesInput(' 300 ')).toBe(300)
  })

  it.each(['', '   ', 'abc', '0', '-5', '12.5', '10001'])(
    'the text %j gives no calorie number, so Add stays off',
    (text) => {
      expect(parseCaloriesInput(text)).toBeNull()
    },
  )
})

describe('validateQuickCalories', () => {
  it('a row with no quick calories passes, since a food row has none', () => {
    expect(validateQuickCalories(null)).toBe(true)
    expect(validateQuickCalories(undefined)).toBe(true)
  })

  it('a whole number in range passes', () => {
    expect(validateQuickCalories(1)).toBe(true)
    expect(validateQuickCalories(10000)).toBe(true)
  })

  it.each([0, -5, 12.5, 10001])('%s is refused on the collection field too', (value) => {
    expect(validateQuickCalories(value)).toBe(CALORIES_ERROR)
  })
})

describe('the macro labels for a basis that holds quick entries', () => {
  it('the exclusion line has nothing to say when no quick entry is on the basis', () => {
    expect(macroExclusionLine(0)).toBeNull()
  })

  it('the exclusion line uses the singular for one quick entry', () => {
    expect(macroExclusionLine(1)).toBe('Protein, net carbs and fat exclude 1 quick entry')
  })

  it('the exclusion line uses the plural for several quick entries', () => {
    expect(macroExclusionLine(3)).toBe('Protein, net carbs and fat exclude 3 quick entries')
  })

  it('a basis made only of quick entries shows "-" for a macro, never 0', () => {
    expect(macroFigure(0, { foodRows: 0, quickEntries: 2 })).toBe('-')
  })

  it('a basis with food rows shows the rounded known part beside quick entries', () => {
    expect(macroFigure(37.6, { foodRows: 1, quickEntries: 1 })).toBe('38')
  })

  it('an empty basis shows a real 0, since nothing was eaten', () => {
    expect(macroFigure(0, { foodRows: 0, quickEntries: 0 })).toBe('0')
  })
})

describe('quickEntryLabel', () => {
  it('a named quick entry shows its name', () => {
    expect(quickEntryLabel('Latte')).toBe('Latte')
  })

  it('a nameless quick entry shows as "Quick entry"', () => {
    expect(quickEntryLabel(null)).toBe('Quick entry')
  })
})

describe('recentQuickEntries', () => {
  it('recents are newest first and distinct by name, ignoring case, and calories', () => {
    // Newest first, as the endpoint reads them: Latte 120, Bar 200, latte 120,
    // Latte 190 were logged in that order.
    const rows = [
      { name: 'Latte', calories: 190 },
      { name: 'latte', calories: 120 },
      { name: 'Bar', calories: 200 },
      { name: 'Latte', calories: 120 },
    ]
    expect(recentQuickEntries(rows, 8)).toEqual([
      { name: 'Latte', calories: 190 },
      { name: 'latte', calories: 120 },
      { name: 'Bar', calories: 200 },
    ])
  })

  it('nameless entries are distinct by calories', () => {
    const rows = [
      { name: null, calories: 300 },
      { name: null, calories: 400 },
      { name: null, calories: 300 },
    ]
    expect(recentQuickEntries(rows, 8)).toEqual([
      { name: null, calories: 300 },
      { name: null, calories: 400 },
    ])
  })

  it('a nameless entry and a named one with the same calories are two recents', () => {
    const rows = [
      { name: null, calories: 300 },
      { name: 'Soup', calories: 300 },
    ]
    expect(recentQuickEntries(rows, 8)).toHaveLength(2)
  })

  it('recents stop at the limit', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ name: null, calories: 100 + i }))
    expect(recentQuickEntries(rows, 8).map((row) => row.calories)).toEqual([
      100, 101, 102, 103, 104, 105, 106, 107,
    ])
  })
})
