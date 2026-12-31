import type { Allergen, AllergenReading, AllergenStatus } from '@wellness/open-food-facts'
import { UNKNOWN_READING } from '@wellness/open-food-facts'

// How gluten and dairy are SHOWN, in one place.
//
// It lives in its own module because two screens now render the same reading:
// the scan's confirm form (the full sentence) and the food picker (a chip on a
// row). Those must not be allowed to drift, and the risk is not cosmetic. If one
// surface ever renders `absent` as "gluten free" while the other says "not
// listed", the app has two different claims about the same food and the shorter,
// wronger one is the one a member will act on.
//
// The rule both surfaces obey: name the source, never state a verdict.
//
// ADR 0001 adds one thing to that rule. A `contains` derived from the INGREDIENT
// HEURISTIC is worded as a weaker claim than one backed by an allergen tag,
// because the heuristic is crude on purpose and the ADR names a false positive it
// accepts (an artificial cheese flavour read as dairy). A member who learns the
// check overstates will stop reading it, which costs the readings that matter.

export const ALLERGEN_LABEL: Record<Allergen, string> = { gluten: 'Gluten', dairy: 'Dairy' }

/** The order they render in, so both surfaces list them the same way. */
export const ALLERGENS: Allergen[] = ['gluten', 'dairy']

/**
 * How each state is PHRASED, and the phrasing is the feature.
 *
 * `absent` is the one that has to be worded carefully: the database not listing
 * an allergen is evidence, not proof, and a member with a real intolerance
 * reading "gluten free" off a crowd-sourced record they have never seen is the
 * harm this whole check exists to avoid causing.
 *
 * `unknown` renders nothing anywhere. A line reading "unknown" on every food
 * without data would train the member to skim past the row that sometimes says
 * "contains gluten", which is the one that must never be skimmed. Silence is
 * also the correct default here: most foods in this database were seeded from
 * the spreadsheet and were never scanned, so a placeholder would be on almost
 * every row.
 */
export const ALLERGEN_STATE: Record<
  AllergenStatus,
  {
    /** The full sentence, for the confirm form. */
    text: (label: string) => string
    /** The chip, for a picker row where a sentence per allergen will not fit. */
    short: (label: string) => string
    className: string
    chipClassName: string
  } | null
> = {
  contains: {
    text: (label) => `${label}: listed as an ingredient, per Open Food Facts.`,
    short: (label) => `Contains ${label.toLowerCase()}`,
    className: 'text-red-700',
    chipClassName: 'bg-red-50 text-red-700 ring-1 ring-red-200',
  },
  traces: {
    text: (label) => `${label}: may be present in traces, per Open Food Facts.`,
    short: (label) => `May contain ${label.toLowerCase()}`,
    className: 'text-amber-700',
    chipClassName: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200',
  },
  absent: {
    text: (label) => `${label}: not listed in Open Food Facts. Check the packet to be sure.`,
    // NOT "gluten free". The chip has no room to qualify itself, so it states
    // the source's silence rather than turning that silence into a claim.
    short: (label) => `No ${label.toLowerCase()} listed`,
    className: 'text-neutral-600',
    chipClassName: 'bg-neutral-100 text-neutral-600 ring-1 ring-neutral-200',
  },
  unknown: null,
}

export type FoodAllergens = Partial<Record<Allergen, AllergenStatus | null>> | null | undefined

const shown = (allergens: FoodAllergens) =>
  ALLERGENS.map((allergen) => ({
    allergen,
    status: allergens?.[allergen] ?? 'unknown',
  })).filter(({ status }) => ALLERGEN_STATE[status] !== null)

/** What a scan read, per allergen. The full reading, not the bare status. */
export type ScanReadings = Partial<Record<Allergen, AllergenReading>> | null | undefined

/**
 * The sentence for a `contains` the INGREDIENT HEURISTIC produced.
 *
 * It says "looks like" and names the ingredient list as the source, so a member
 * can tell it apart from a tag-backed reading at a glance. It is still red and
 * still shown first: the heuristic only ever fires where the tags are silent, so
 * suppressing it would put the reading back to `unknown`, which renders nothing.
 */
const heuristicText = (label: string) =>
  `${label}: an ingredient looks like ${label.toLowerCase()}, per Open Food Facts. That is read off the ingredient list, not a listed allergen.`

/** The full-sentence block, used on the scan confirm form and the scan screen. */
export function AllergenNote({ readings }: { readings: ScanReadings }) {
  const lines = ALLERGENS.map((allergen) => ({
    allergen,
    reading: readings?.[allergen] ?? UNKNOWN_READING,
  })).filter(({ reading }) => ALLERGEN_STATE[reading.status] !== null)

  if (lines.length === 0) return null

  return (
    <div className="mt-2 rounded-lg bg-neutral-50 p-2" data-testid="scan-allergens">
      {lines.map(({ allergen, reading }) => (
        <p
          key={allergen}
          className={`text-sm ${ALLERGEN_STATE[reading.status]!.className}`}
          data-testid={`scan-allergen-${allergen}`}
          data-status={reading.status}
          data-source={reading.source}
        >
          {reading.source === 'ingredients'
            ? heuristicText(ALLERGEN_LABEL[allergen])
            : ALLERGEN_STATE[reading.status]!.text(ALLERGEN_LABEL[allergen])}
        </p>
      ))}
    </div>
  )
}

/**
 * The compact form, for a food row in the picker.
 *
 * Rendered as plain spans rather than anything focusable: in the picker a tap
 * means "choose this food", and a chip that swallowed the gesture would make the
 * row harder to use than it was before the allergen data existed. Same reasoning
 * as the combo badge next to it.
 */
export function AllergenChips({ allergens }: { allergens: FoodAllergens }) {
  const chips = shown(allergens)
  if (chips.length === 0) return null

  return (
    <span className="mt-1 flex flex-wrap gap-1" data-testid="food-allergens">
      {chips.map(({ allergen, status }) => (
        <span
          key={allergen}
          className={`rounded px-1.5 py-0.5 text-xs ${ALLERGEN_STATE[status]!.chipClassName}`}
          data-testid={`food-allergen-${allergen}`}
          data-status={status}
        >
          {ALLERGEN_STATE[status]!.short(ALLERGEN_LABEL[allergen])}
        </span>
      ))}
    </span>
  )
}
