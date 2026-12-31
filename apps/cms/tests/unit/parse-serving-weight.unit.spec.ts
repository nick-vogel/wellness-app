import { describe, it, expect } from 'vitest'

import { parseServingWeight } from '@/lib/parseServingWeight'

// v2 phase 4, D3/D4. This regex decides what gets written to 46 production food
// rows, and a misparse is the worst failure mode in the phase: a WRONG serving
// weight silently skews every gram-entered amount for that food forever, and
// nothing on screen ever looks wrong. So it is tested against the REAL names
// from docs/source-data/Nutrition.xlsx, not invented ones.

describe('parseServingWeight: real names that MUST parse', () => {
  it.each([
    ['Turkey breast tenderloin (112g)', 112],
    ['Premier Protein (39g)', 39],
    ['Gold standard vanilla whey (31g)', 31],
    ['Tilapia (113g)', 113],
    ['Rotisserie chicken, plain (85g)', 85],
    ['Wegmans Greek Plain Nonfat Yogurt (150g)', 150],
    ['Cottage cheese, lactose free, lactaid (113g)', 113],
    ['Natural peanut butter, Smuckers (32g)', 32],
    ['PB2, peanut butter powder (13g)', 13],
    ['Turkey pepperoni (28g)', 28],
    // A trailing qualifier inside the parens must not defeat the match.
    ['Quinoa, red (45g, dry)', 45],
  ])('%s -> %i g', (name, grams) => {
    expect(parseServingWeight(name)).toEqual({ kind: 'grams', grams })
  })
})

describe('the five milks: ounces are AMBIGUOUS and must never be auto-converted', () => {
  it.each([
    'Chocolate milk, fairlife, (8oz)',
    '2% milk, fairlife, (8oz)',
    'Fairlife milk, fat free (8oz)',
    'Almond milk, vanilla (8oz)',
    'Fairlife milk, 2% (8oz)',
  ])('%s is left for a human', (name) => {
    const parsed = parseServingWeight(name)
    expect(parsed.kind).toBe('ambiguous')

    // The bug this guards: 8 x 28.3495 = 226.8 g, but 8 FLUID oz of milk is
    // ~240 g. Auto-converting would be wrong by ~6% on every milk entry, and
    // invisible. Assert we produce NO number at all.
    expect(parsed).not.toHaveProperty('grams')
  })
})

describe('no weight in the name = servings-only, which is correct', () => {
  it.each([
    'Premier Shake, chocolate',
    'Greek yogurt, lactose free, Fage',
    'Granola, high protein',
    'Casein',
  ])('%s -> none', (name) => {
    expect(parseServingWeight(name)).toEqual({ kind: 'none' })
  })
})

describe('does not invent a weight from a number that is not one', () => {
  it('ignores a bare number with no unit', () => {
    expect(parseServingWeight('Eggs (2)').kind).toBe('none')
  })

  it('ignores a number outside parentheses', () => {
    expect(parseServingWeight('100 calorie pack').kind).toBe('none')
  })

  it('does not match a gram-like letter inside a word', () => {
    // "(1 granola bar)" must not read as 1 g.
    expect(parseServingWeight('Snack (1 granola bar)').kind).toBe('none')
  })

  it('rejects a zero weight rather than writing an unusable one', () => {
    // A zero serving weight divides by zero at conversion.
    expect(parseServingWeight('Weird (0g)').kind).toBe('none')
  })
})
