// Parsing a serving weight out of a food NAME (v2 phase 4, D3).
//
// Pure and separate from the script that uses it, so the regex - the part that
// can silently write a WRONG number to 46 production rows - is unit-testable on
// its own, against the real names.
//
// Why the name and not `unitNote`: `unitNote` is written nowhere and is null for
// every food, so there is nothing in it to parse. The weights are in the names:
// "Turkey breast tenderloin (112g)", "Quinoa, red (45g, dry)".
//
// THE RULE: only the unambiguous gram pattern is trusted. Everything else -
// notably the five milks whose names read "(8oz)" - is left NULL and reported.
// On a milk carton "8oz" is a FLUID ounce (volume), so converting it at
// 28.3495 g/oz would store ~227 g where the truth is ~240 g. That wrong weight
// would then skew every gram-entered amount for that food forever, and nothing
// on screen would look wrong. A null is always safe: the food simply stays
// servings-only (AC 14). A wrong number is not.

/** A parenthesised gram weight: "(112g)", "(45g, dry)", "(31.5 g)". */
const GRAMS = /\((\d+(?:\.\d+)?)\s*g\b/i

/** Any parenthesised ounce weight: "(8oz)". Deliberately NOT converted. */
const OUNCES = /\((\d+(?:\.\d+)?)\s*oz\b/i

export type ServingWeight =
  | { kind: 'grams'; grams: number }
  /** An ounce name: ambiguous (fluid vs weight), so never auto-applied. */
  | { kind: 'ambiguous'; reason: string }
  /** No weight in the name at all: a scoop, an egg. Servings-only, correctly. */
  | { kind: 'none' }

export const parseServingWeight = (name: string): ServingWeight => {
  const grams = name.match(GRAMS)
  if (grams) {
    const value = Number(grams[1])
    if (Number.isFinite(value) && value > 0) return { kind: 'grams', grams: value }
  }

  if (OUNCES.test(name)) {
    return {
      kind: 'ambiguous',
      reason: 'ounces in the name are ambiguous (fluid vs weight); set it by hand if you want it',
    }
  }

  return { kind: 'none' }
}
