// The backfill's actual work (v2 phase 4, D2-D4), as a function rather than a
// script body, so the thing that WRITES 46 production food rows can be run in a
// test instead of only in anger.
import type { Payload } from 'payload'

import { parseServingWeight } from './parseServingWeight'

export type BackfillReport = {
  set: { name: string; grams: number }[]
  /** Ounce names. Left null on purpose: fluid vs weight is unknowable here. */
  ambiguous: { name: string; reason: string }[]
  /** No weight in the name at all. Servings-only, which is correct. */
  noWeight: string[]
  /** A combo has no serving weight of its own. */
  combos: string[]
  /** Already had a value: never clobbered, so a re-run is a no-op. */
  alreadySet: { name: string; grams: number }[]
  failed: { name: string; error: string }[]
}

export const backfillGrams = async (payload: Payload): Promise<BackfillReport> => {
  const report: BackfillReport = {
    set: [],
    ambiguous: [],
    noWeight: [],
    combos: [],
    alreadySet: [],
    failed: [],
  }

  const foods = await payload.find({
    collection: 'foods',
    limit: 1000,
    depth: 0,
    pagination: false,
  })

  for (const food of foods.docs) {
    // A combo's macros come from its components; it has no serving weight. And
    // keeping combos out of this loop is half of why the write can never fire
    // Foods' afterChange combo-override wipe.
    if (food.isCombo) {
      report.combos.push(food.name)
      continue
    }

    // Idempotent: a hand-entered value is never overwritten, so re-running is
    // safe and a wrong auto-value can be corrected in the admin permanently.
    if (food.gramsPerServing != null) {
      report.alreadySet.push({ name: food.name, grams: food.gramsPerServing })
      continue
    }

    const parsed = parseServingWeight(food.name)
    if (parsed.kind === 'ambiguous') {
      report.ambiguous.push({ name: food.name, reason: parsed.reason })
      continue
    }
    if (parsed.kind === 'none') {
      report.noWeight.push(food.name)
      continue
    }

    try {
      await payload.update({
        collection: 'foods',
        id: food.id,
        // ONLY this field. `isCombo` is deliberately absent: Foods' afterChange
        // clears comboOverride across BOTH members when a combo is demoted to a
        // plain food, and a write that never changes isCombo cannot trip it.
        data: { gramsPerServing: parsed.grams },
      })
      report.set.push({ name: food.name, grams: parsed.grams })
    } catch (error) {
      // One bad row must not abort the run.
      report.failed.push({
        name: food.name,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return report
}
