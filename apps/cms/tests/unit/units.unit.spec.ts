import { describe, it, expect } from 'vitest'

import {
  GRAMS_PER_OUNCE,
  defaultUnitFor,
  describeAmount,
  fromQty,
  isUnit,
  roundQty,
  supportsRealUnits,
  toQty,
} from '@wellness/units'

// v2 AC 13, 14, 15: the ONE conversion module.
//
// The two rules that matter most:
//   AC 14 - a food with no gramsPerServing NEVER gets a fabricated weight. It is
//           servings-only, and asking for grams is an error, not a guess.
//   AC 15 - qty stays a serving multiplier, stored at 4 dp, so re-entering the
//           same displayed amount does not drift the stored value.

describe('toQty (v2 AC 15)', () => {
  it("the spec's worked example: 4 oz of a 100 g/serving food -> 1.1340", () => {
    // 4 x 28.3495 = 113.398 g; 113.398 / 100 = 1.13398 -> 1.1340 at 4 dp.
    expect(toQty(4, 'oz', 100)).toBe(1.134)
  })

  it('grams divide by the serving weight', () => {
    expect(toQty(30, 'g', 20)).toBe(1.5)
    expect(toQty(48, 'g', 48)).toBe(1)
    expect(toQty(0, 'g', 48)).toBe(0)
  })

  it('servings pass straight through, rounded to 4 dp', () => {
    expect(toQty(1.5, 'servings')).toBe(1.5)
    expect(toQty(0.123456, 'servings')).toBe(0.1235)
  })

  it('rejects a negative or non-numeric amount', () => {
    expect(() => toQty(-1, 'g', 100)).toThrow(/negative/i)
    expect(() => toQty(Number.NaN, 'g', 100)).toThrow(/number/i)
  })
})

describe('no serving weight = servings only, never a fabricated one (v2 AC 14)', () => {
  it('supportsRealUnits is false for null, undefined, zero, and negatives', () => {
    expect(supportsRealUnits(null)).toBe(false)
    expect(supportsRealUnits(undefined)).toBe(false)
    expect(supportsRealUnits(0)).toBe(false)
    expect(supportsRealUnits(-5)).toBe(false)
    expect(supportsRealUnits(48)).toBe(true)
  })

  it('THROWS rather than inventing a weight when asked for grams', () => {
    // The whole point of AC 14. A silent fallback (treating grams as servings,
    // or defaulting the weight to 100) would write a wrong qty that looks fine.
    expect(() => toQty(30, 'g', null)).toThrow(/no serving weight/i)
    expect(() => toQty(30, 'oz', undefined)).toThrow(/no serving weight/i)
    expect(() => fromQty(1, 'g', null)).toThrow(/no serving weight/i)
  })

  it('still converts servings for such a food, because that path needs no weight', () => {
    expect(toQty(2, 'servings', null)).toBe(2)
  })

  it('offers no "30 g = 1.5 servings" label for a servings-only food', () => {
    expect(describeAmount(1.5, 'g', null)).toBeNull()
    expect(describeAmount(1.5, 'servings', 20)).toBeNull()
    expect(describeAmount(1.5, 'g', 20)).toBe('30 g = 1.5 servings')
  })
})

describe('round trips do not drift (v2 AC 15)', () => {
  it('servings -> grams -> servings returns the original', () => {
    for (const qty of [0.5, 1, 1.5, 2.25, 3]) {
      const grams = fromQty(qty, 'g', 48)
      expect(toQty(grams, 'g', 48)).toBe(qty)
    }
  })

  it('re-entering the DISPLAYED amount leaves the stored qty identical', () => {
    // This is the real-world loop: store 4 dp, show 1 dp, the member re-saves
    // what they see. If the stored value moved a little each time, a row's
    // amount would creep. Do it three times and demand byte-equality.
    const gramsPerServing = 48
    let qty = toQty(30, 'g', gramsPerServing)
    for (let i = 0; i < 3; i++) {
      const shown = fromQty(qty, 'g', gramsPerServing)
      const next = toQty(shown, 'g', gramsPerServing)
      expect(next).toBe(qty)
      qty = next
    }
  })

  it('ounces round-trip through the single 28.3495 constant', () => {
    expect(GRAMS_PER_OUNCE).toBe(28.3495)
    const qty = toQty(4, 'oz', 100)
    expect(fromQty(qty, 'oz', 100)).toBe(4)
  })
})

// The bug this guards shipped once and was caught in review: switching the unit
// picker from g to oz kept the NUMBER and only swapped the label, so 96 g became
// 96 oz. For a 48 g/serving food that is 2 servings turning into 56.7 - a 28x
// jump in what the row counts, with nothing on screen to hint at it.
//
// convertUnit lives in the site's AmountField, but the ARITHMETIC it must do is
// exactly this, so it is pinned here against the shared module.
describe('switching units converts the amount, it does not reinterpret it', () => {
  it('96 g of a 48 g/serving food is 3.4 oz, NOT 96 oz', () => {
    const qty = toQty(96, 'g', 48)
    expect(qty).toBe(2)

    // What the display must show after the switch.
    expect(fromQty(qty, 'oz', 48)).toBeCloseTo(3.4, 1)

    // What the bug produced: reading the same "96" as ounces.
    expect(toQty(96, 'oz', 48)).toBeCloseTo(56.7, 1)
    expect(toQty(96, 'oz', 48)).not.toBe(qty)
  })

  it('a converted amount round-trips back to the same stored qty', () => {
    const qty = toQty(96, 'g', 48)
    const asOz = fromQty(qty, 'oz', 48)
    // Re-entering the ounce figure the UI now shows must land on the same row.
    expect(toQty(asOz, 'oz', 48)).toBeCloseTo(qty, 2)
  })

  // The SERVINGS leg had the same disease as the g/oz one, one round of review
  // later: a serving multiplier is a SMALL number (4 g of a 100 g serving is
  // 0.04), so rounding it for display the way grams are rounded turned it into
  // "0" and destroyed the amount on a unit switch.
  it('a small servings multiplier survives being displayed', () => {
    const qty = toQty(4, 'g', 100) // 0.04 servings
    expect(qty).toBe(0.04)

    // The editable servings value keeps full stored precision. Rounding this to
    // 1 dp would show "0", and switching back to grams would give 0 g: the
    // member's amount, silently gone.
    expect(fromQty(qty, 'servings', 100)).toBe(0.04)
    expect(fromQty(qty, 'servings', 100)).not.toBe(0)
  })

  it('never labels a real quantity "0 servings"', () => {
    // 1 g of a 240 g serving is 0.0042 servings, which rounds to 0 at 2 dp. The
    // row counts, so the label must not say it does not. This label is the whole
    // affordance that makes a unit not a guess.
    expect(describeAmount(toQty(1, 'g', 240), 'g', 240)).toBe('1 g = under 0.01 servings')
    expect(describeAmount(toQty(1, 'g', 240), 'g', 240)).not.toContain('= 0 servings')
  })

  it('grams -> servings -> grams does not rescale the row', () => {
    // 30 g of a 240 g serving is 0.125 servings. Rounded to 1 dp that is 0.1,
    // and back to grams that is 24 g: a silent 20% cut from two clicks.
    const qty = toQty(30, 'g', 240)
    const servings = fromQty(qty, 'servings', 240)
    expect(fromQty(toQty(servings, 'servings', 240), 'g', 240)).toBe(30)
  })
})

describe('isUnit', () => {
  it('accepts only the three real units', () => {
    expect(isUnit('servings')).toBe(true)
    expect(isUnit('g')).toBe(true)
    expect(isUnit('oz')).toBe(true)
    expect(isUnit('kg')).toBe(false)
    expect(isUnit('')).toBe(false)
    expect(isUnit(undefined)).toBe(false)
  })
})

describe('roundQty', () => {
  it('rounds to 4 dp', () => {
    expect(roundQty(1.13398)).toBe(1.134)
    expect(roundQty(0.00004)).toBe(0)
  })
})

// The picker reset rule, shared by QtyInput and QtyWithUnits. Its oracle is the
// behaviour those two components had before issue #28 moved the decision here.
describe('defaultUnitFor', () => {
  it('a food with a real serving weight opens in grams', () => {
    expect(defaultUnitFor(true)).toBe('g')
  })

  it('a food with no serving weight opens in servings, the only unit it has', () => {
    expect(defaultUnitFor(false)).toBe('servings')
  })
})
