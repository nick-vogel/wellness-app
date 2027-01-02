import type { Allergen, AllergenReading, AllergenSource, AllergenStatus, ScanPrefill } from './openFoodFacts'
import { UNKNOWN_READING } from './openFoodFacts'

// A stored `scans` row, read back as the thing the confirm form takes (#32).
//
// It lives in the cms because `apps/site` has no test runner. The site imports it
// as `@wellness/scan-record`.
//
// NOTHING IS RE-DERIVED HERE. The row already holds the reading the member acted
// on; re-reading the raw product would let a later change to `mapProduct` or to
// the ingredient heuristic rewrite what a two month old entry says, which is the
// exact defect the event log exists to prevent.

// The row shape is written out here, not taken from the generated `Scan` type.
// The site imports this file and has no `payload` dependency, and
// `payload-types.ts` declares `module 'payload'`, so even a type-only import
// fails its typecheck with TS2664. A check in `tests/int/scan-to-food.int.spec.ts`
// fails `pnpm typecheck` in the cms when a column is renamed.

/** One allergen as the row stores it. Structural, so a `Scan` doc satisfies it. */
export type StoredReading = {
  status?: AllergenStatus | null
  source?: AllergenSource | null
}

/** A `scans` row, structurally. Only the fields the form needs are named. */
export type ScanRow = {
  barcode: string
  productName?: string | null
  readings?: Partial<Record<Allergen, StoredReading | undefined>> | null
  macros?: {
    calories?: number | null
    protein?: number | null
    carbs?: number | null
    fat?: number | null
    fiber?: number | null
    gramsPerServing?: number | null
    servingFromLabel?: boolean | null
  } | null
}

/**
 * A stored reading, back in the shape `AllergenNote` renders.
 *
 * `matched` comes back empty rather than narrowed. The column is `json`, so its
 * generated type is the whole json union, and nothing that renders a reading
 * looks at the ingredient ids: they are evidence on the row, not a claim. The
 * STATUS and the SOURCE are what must survive, because the screen words a
 * heuristic `contains` more weakly than a tag-backed one (ADR 0001) and losing
 * the source would strengthen every old reading the next time it is shown.
 */
export const storedReading = (stored: StoredReading | null | undefined): AllergenReading =>
  stored?.status
    ? { status: stored.status, source: stored.source ?? 'none', matched: [] }
    : UNKNOWN_READING

/**
 * The 100 g basis, which is what `mapProduct` falls back to when the packet gave
 * no serving weight. `POST /api/scan` always stores a weight on a hit. This
 * covers a row created another way.
 */
const FALLBACK_BASIS = 100

export type RecordedScan = {
  /** Null on a miss: there is no product data, so there is nothing to prefill. */
  prefill: ScanPrefill | null
  barcode: string
  /** `miss` reuses the form's existing empty-with-an-explanation branch. */
  reason: 'miss' | null
}

/**
 * A history entry, as the confirm-and-correct form takes it.
 *
 * A row with NO NAME AND NO SERVING WEIGHT is a miss: Open Food Facts answered and
 * had no data for the barcode. The name alone does not say so, because it has
 * products nobody has named, and every hit records a weight (`mapProduct` falls
 * back to 100 g). A miss still gets a prefill of `null` and a reason of `miss`,
 * which is the branch the form already handles, so the member types the numbers
 * off the packet and the BARCODE is kept rather than retyped. A rate limited
 * lookup never reaches here at all, because it writes no row.
 */
export const recordedScan = (row: ScanRow): RecordedScan => {
  const macros = row.macros
  if (!row.productName && (macros?.gramsPerServing ?? null) === null) {
    return { prefill: null, barcode: row.barcode, reason: 'miss' }
  }

  return {
    barcode: row.barcode,
    reason: null,
    prefill: {
      name: row.productName ?? '',
      // `?? null` and never `?? 0`. A zero is a claim, an empty figure is an
      // honest gap, and the form is what turns the gap into a visible,
      // correctable 0 the member can see it filled in.
      macros: {
        calories: macros?.calories ?? null,
        protein: macros?.protein ?? null,
        carbs: macros?.carbs ?? null,
        fat: macros?.fat ?? null,
        fiber: macros?.fiber ?? null,
      },
      gramsPerServing: macros?.gramsPerServing ?? FALLBACK_BASIS,
      servingFromLabel: macros?.servingFromLabel ?? false,
      allergens: {
        gluten: storedReading(row.readings?.gluten),
        dairy: storedReading(row.readings?.dairy),
      },
    },
  }
}

/**
 * What a food may claim, from a prefill. THE ONE DEFINITION.
 *
 * The STATUS only. The source and the matched ingredient ids live on the `scans`
 * row, which is the record; a food stores what may be claimed about it.
 *
 * `undefined` with no prefill, so the caller sends no `allergens` key at all. A
 * hand typed food has no source, and writing `unknown` explicitly would be the
 * same claim as the column default anyway.
 */
export const allergensForFood = (
  prefill: ScanPrefill | null | undefined,
): Record<Allergen, AllergenStatus> | undefined =>
  prefill
    ? { gluten: prefill.allergens.gluten.status, dairy: prefill.allergens.dairy.status }
    : undefined
