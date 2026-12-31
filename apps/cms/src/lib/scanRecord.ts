import type { Allergen, AllergenReading, AllergenSource, AllergenStatus, ScanPrefill } from './openFoodFacts'
import { UNKNOWN_READING } from './openFoodFacts'

// A stored `scans` row, read back as the thing the confirm form takes (#32).
//
// Slice two is the ONLY path by which the scanner writes to `foods`, and it goes
// through the SAME confirm-and-correct form the "Add an item" scan already uses.
// That form takes a prefill, so the history entry has to become one, and this is
// where that conversion lives.
//
// IT LIVES IN THE CMS rather than in `apps/site` for the same reason
// `openFoodFacts.ts` does: `apps/site` has no test runner, and this conversion
// is the one part of slice two an integration test can observe. The site imports
// it through the `@wellness/scan-record` path alias in `apps/site/tsconfig.json`.
//
// NOTHING IS RE-DERIVED HERE. The row already holds the reading the member acted
// on; re-reading the raw product would let a later change to `mapProduct` or to
// the ingredient heuristic rewrite what a two month old entry says, which is the
// exact defect the event log exists to prevent.

// WHY THE ROW SHAPE IS WRITTEN OUT HERE rather than derived from the generated
// `Scan` type, which is what the project's Payload rule would otherwise ask for.
//
// This module is imported by `apps/site` through the `@wellness/scan-record`
// path alias, and `apps/cms/src/payload-types.ts` declares `module 'payload'`.
// The site has no `payload` dependency, so importing it from here fails the
// site's typecheck with TS2664 even as a type-only import. That is the same
// constraint `packages/types` exists for: the site gets a .d.ts COPY, never the
// generated file.
//
// The rename risk that would otherwise follow is closed by a compile-time
// assignability check in `tests/int/scan-to-food.int.spec.ts`, where `Scan` DOES
// resolve. A column rename fails `pnpm typecheck` in the cms.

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
 * no serving weight. A stored hit always carries a weight, so this only stands
 * in for a row written before the column existed.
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
 * A row with NO PRODUCT NAME is a miss: Open Food Facts answered and had no data
 * for the barcode. It still gets a prefill of `null` and a reason of `miss`,
 * which is the branch the form already handles, so the member types the numbers
 * off the packet and the BARCODE is kept rather than retyped. A rate limited
 * lookup never reaches here at all, because it writes no row.
 */
export const recordedScan = (row: ScanRow): RecordedScan => {
  if (!row.productName) return { prefill: null, barcode: row.barcode, reason: 'miss' }

  const macros = row.macros
  return {
    barcode: row.barcode,
    reason: null,
    prefill: {
      name: row.productName,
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
