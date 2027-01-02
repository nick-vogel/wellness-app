import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import type { CheckOff, Dinner, Food, MealDayTemplatesSelect, MemberDay, User } from '@/payload-types'
import { MEAL_SLOT_OPTIONS } from '../lib/mealSlots'
import type { SetMemberDayStamp } from '../collections/MemberDays'
import { calorieLogRows, isCaloriesOnly } from '../lib/calorieLog'
import { todayInHousehold } from '../lib/day'
import { householdTz } from '../lib/householdTz'
import { idOf } from '../lib/idOf'
import { lockRow, transactionDb } from '../lib/lockRow'
import {
  comboPerUnit,
  comparisonBasis,
  netCarbs,
  plainPerUnit,
  rowMacros,
  sumDay,
  zeroMacros,
  type DayTotals,
  type MacroSet,
} from '../lib/macros'
import { isUnit, supportsRealUnits, toQty } from '@wellness/units'
import { loadOwnWeightReadings } from '../lib/ownWeightReadings'
import { proteinGuideGrams } from '../lib/proteinGuide'
import { parseQuickEntryBody, recentQuickEntries, type Coverage } from '../lib/quickEntry'
import { RECENT_AVERAGE_COUNT, summarizeWeightReadings } from '../lib/weight'
import {
  worstAllergenStatus,
  type Allergen,
  type AllergenStatus,
} from '../lib/openFoodFacts'
import { json, orNull, readBody, writeError } from './shared'

// One place that turns a request body into the stored `qty` (v2 AC 13, 15), so
// /daily/add, /daily/swap and /daily/amount cannot drift apart on what
// { amount, unit } means. Conversion happens HERE, server-side, at the write
// edge - the browser never converts, so there is no second implementation to
// keep in step with lib/units.ts.
//
// `qty` stays the canonical serving multiplier, in storage only. A body that
// carries one is refused, never ignored: ignoring it would write another amount
// than the caller asked for.
type QtyResolution = { qty: number } | { error: string; status: number }

const resolveQty = (
  body: Record<string, unknown>,
  food: Pick<Food, 'gramsPerServing'>,
): QtyResolution => {
  if (body.qty != null) {
    return { error: 'Send { amount, unit }, not qty.', status: 400 }
  }
  if (body.amount == null) return { qty: 1 }

  const unit = body.unit
  if (!isUnit(unit)) {
    return { error: "unit must be one of 'servings', 'g', or 'oz'.", status: 400 }
  }

  const amount = Number(body.amount)
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: 'amount must be a positive number.', status: 400 }
  }

  // AC 14: a food with no serving weight can never be given one. Refusing is the
  // whole point - a fallback here (treat grams as servings, assume 100 g) would
  // write a plausible-looking, wrong qty.
  if (unit !== 'servings' && !supportsRealUnits(food.gramsPerServing)) {
    return {
      error: 'This food has no serving weight, so it can only take servings.',
      status: 400,
    }
  }

  return { qty: toQty(amount, unit, food.gramsPerServing) }
}

type GateAnswer = 'yes' | 'no' | null

// Every lookup in this file passes `overrideAccess: false`, so it reads as the
// member, and `req`, so it joins the caller's transaction when one is open. A
// find passes `pagination: false`, which keeps its limit and skips the second
// query that counts every match: nothing here reads a total.

const findGatingFood = async (req: PayloadRequest): Promise<Food | null> => {
  const found = await req.payload.find({
    collection: 'foods',
    where: { isGatingFood: { equals: true } },
    limit: 1,
    pagination: false,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return found.docs[0] ?? null
}

const findFood = (req: PayloadRequest, id: unknown): Promise<Food | null> =>
  orNull(
    req.payload.findByID({
      collection: 'foods',
      id: id as Food['id'],
      depth: 0,
      req,
      overrideAccess: false,
    }),
  )

// The CALLER's day record. Answers are per member (the 2026-07-10 lesson:
// the gate is what YOU ate, and the household does not always share one
// dinner) - nothing another member does can reach this record.
const findMyDay = async (req: PayloadRequest, date: string): Promise<MemberDay | null> => {
  const found = await req.payload.find({
    collection: 'member-days',
    where: {
      and: [{ member: { equals: req.user!.id } }, { date: { equals: date } }],
    },
    limit: 1,
    pagination: false,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return found.docs[0] ?? null
}

// The other member's day record, for the dinner SUGGESTION only (reads are
// household-shared). Two accounts by permanent constraint, so "not me" is
// exactly one member.
const findOtherDay = async (req: PayloadRequest, date: string): Promise<MemberDay | null> => {
  const found = await req.payload.find({
    collection: 'member-days',
    where: {
      and: [{ member: { not_equals: req.user!.id } }, { date: { equals: date } }],
    },
    limit: 1,
    pagination: false,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return found.docs[0] ?? null
}

const memberRows = async (req: PayloadRequest, date: string): Promise<CheckOff[]> => {
  const found = await req.payload.find({
    collection: 'check-offs',
    where: {
      and: [{ member: { equals: req.user!.id } }, { date: { equals: date } }],
    },
    sort: 'mealSlot',
    limit: 200,
    pagination: false,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return found.docs
}

// Live per-unit macros for a set of foods (Decision: macros never snapshot).
// Combos resolve through their plain components; one level of nesting is
// enforced at write time, so component foods never recurse.
const perUnitByFoodId = async (
  req: PayloadRequest,
  foodIds: (string | number)[],
): Promise<Map<string, { food: Food; perUnit: MacroSet }>> => {
  const out = new Map<string, { food: Food; perUnit: MacroSet }>()
  if (foodIds.length === 0) return out

  const foods = await req.payload.find({
    collection: 'foods',
    where: { id: { in: foodIds } },
    depth: 0,
    limit: foodIds.length,
    pagination: false,
    req,
    overrideAccess: false,
  })

  const componentIds = new Set<string>()
  for (const food of foods.docs) {
    if (food.isCombo) {
      for (const row of food.components ?? []) {
        const id = idOf(row.food)
        if (id !== undefined) componentIds.add(String(id))
      }
    }
  }
  const components = componentIds.size
    ? await req.payload.find({
        collection: 'foods',
        where: { id: { in: [...componentIds] } },
        depth: 0,
        limit: componentIds.size,
        pagination: false,
        req,
        overrideAccess: false,
      })
    : { docs: [] as Food[] }
  const componentById = new Map(components.docs.map((doc) => [String(doc.id), doc]))

  for (const food of foods.docs) {
    if (!food.isCombo) {
      out.set(String(food.id), { food, perUnit: plainPerUnit(food) })
      continue
    }
    const resolved = (food.components ?? []).flatMap((row) => {
      const component = componentById.get(String(idOf(row.food)))
      return component && !component.isCombo ? [{ food: component, qty: row.qty ?? 0 }] : []
    })
    out.set(String(food.id), { food, perUnit: comboPerUnit(food, resolved) })
  }
  return out
}

const ALLERGENS: Allergen[] = ['gluten', 'dairy']

const foodAllergens = (food: Pick<Food, 'allergens'> | undefined): Record<Allergen, AllergenStatus> =>
  Object.fromEntries(
    ALLERGENS.map((allergen) => [allergen, food?.allergens?.[allergen] ?? 'unknown']),
  ) as Record<Allergen, AllergenStatus>

/**
 * The allergen status for ONE ROW, which is not always the food's own.
 *
 * A row can carry an ephemeral combo override: its components are swapped for
 * this row only, and the shared combo definition is untouched. The stored combo
 * therefore describes a dish this row is no longer serving, so its allergens are
 * rolled up from the OVERRIDE's components instead - exactly as `perUnit` is,
 * a few lines below. Otherwise wheat bread swapped INTO a combo for today would
 * show no gluten.
 */
const rowAllergens = (
  overrideComponents: { food?: unknown }[],
  overrideFoodById: Map<string, Food>,
): Record<Allergen, AllergenStatus> => {
  const foods = overrideComponents.map((component) =>
    overrideFoodById.get(String(idOf(component.food))),
  )
  return Object.fromEntries(
    ALLERGENS.map((allergen) => [
      allergen,
      // An unresolved component counts as `unknown`, never skipped, for the same
      // reason as the combo hook: dropping it lets the row report `absent` off
      // whichever components happened to resolve. Two guards make it
      // unreachable today, both pinned by daily-combo-override.int.spec.ts: an
      // override may not contain a combo, and a food one uses may not be deleted.
      worstAllergenStatus(foods.map((food) => food?.allergens?.[allergen] ?? 'unknown')),
    ]),
  ) as Record<Allergen, AllergenStatus>
}

export type FoodRowView = {
  kind: 'food'
  id: CheckOff['id']
  // Null on a row logged in calories mode (wellness#50).
  mealSlot: string | null
  // gramsPerServing rides along (v2 AC 13, 14) so the client knows whether this
  // row can be entered in grams at all. Null means servings-only, and the UI
  // must then offer NO g/oz affordance rather than one that would fabricate a
  // weight.
  food: {
    id: Food['id']
    name: string
    isCombo: boolean
    gramsPerServing: number | null
    // What Open Food Facts said about gluten and dairy, so the day view can show
    // it on the row without a second fetch. For a row carrying a combo
    // OVERRIDE this is rolled up from the override's own components, not the
    // combo's - see rowAllergens.
    allergens: Record<Allergen, AllergenStatus>
  }
  qty: number
  checked: boolean
  hasComboOverride: boolean
  macros: MacroSet & { netCarbs: number }
}

// Unknown is null, never 0 (wellness#52): a reader that rounds a quick entry's
// protein must narrow on `kind` first, or it fails to compile instead of
// printing a plausible "0 protein".
export type QuickRowView = {
  kind: 'quick'
  id: CheckOff['id']
  mealSlot: string | null
  name: string | null
  checked: true
  macros: {
    calories: number
    protein: null
    carbs: null
    fat: null
    fiber: null
    netCarbs: null
  }
}

export type RowView = FoodRowView | QuickRowView

/**
 * What each basis's macro figures cover. Calories include every quick entry;
 * protein, carbs, net carbs, fat and fiber are the food rows' sums only, so a
 * reader must say how many quick entries they leave out.
 */
export type MacroCoverage = { consumed: Coverage; planned: Coverage }

/** `consumed` sums the checked rows, `planned` every row, eaten or not. */
export type DayTotalsByBasis = { consumed: DayTotals; planned: DayTotals }

const isQuickRow = (row: CheckOff): row is CheckOff & { quickCalories: number } =>
  row.quickCalories != null

/** One view for each row, in the order given. */
export const buildRowViews = async (
  req: PayloadRequest,
  rows: CheckOff[],
): Promise<{ rows: RowView[]; totals: DayTotalsByBasis; macroCoverage: MacroCoverage }> => {
  // Quick entries have no food, so they stay out of the food lookup: an
  // undefined id there would reach Postgres as a bad integer literal.
  const foodRows = rows.filter((row) => !isQuickRow(row))
  const foodIds = [...new Set(foodRows.map((row) => String(idOf(row.food))))]
  const macros = await perUnitByFoodId(req, foodIds)

  // Ephemeral per-row combo overrides: their component foods resolve in one
  // extra fetch, and the row's per-unit macros compute from the override
  // instead of the combo's definition (which stays untouched).
  const overrideComponentIds = new Set<string>()
  for (const row of foodRows) {
    for (const component of row.comboOverride ?? []) {
      // != null: a nulled FK (belt-and-braces; deletes are blocked) must
      // not leak the string "null" into the id-in query.
      const id = idOf(component.food)
      if (id != null) overrideComponentIds.add(String(id))
    }
  }
  const overrideFoods = overrideComponentIds.size
    ? await req.payload.find({
        collection: 'foods',
        where: { id: { in: [...overrideComponentIds] } },
        depth: 0,
        limit: overrideComponentIds.size,
        pagination: false,
        req,
        overrideAccess: false,
      })
    : { docs: [] as Food[] }
  const overrideFoodById = new Map(overrideFoods.docs.map((doc) => [String(doc.id), doc]))

  const views: RowView[] = []
  const totalRows: { perUnit: MacroSet; qty: number }[] = []
  // Consumed = the checked rows only. Collected in THIS loop because totalRows
  // carries no `checked` to filter on afterwards, and because reusing sumDay on
  // a filtered array is what keeps the per-row net-carbs floor correct without
  // a second implementation of the math.
  const consumedRows: { perUnit: MacroSet; qty: number }[] = []
  const macroCoverage: MacroCoverage = {
    consumed: { foodRows: 0, quickEntries: 0 },
    planned: { foodRows: 0, quickEntries: 0 },
  }
  for (const row of rows) {
    if (isQuickRow(row)) {
      // Its calories ride sumDay like any row, so there is one implementation
      // of the sums; its zero macros there are the unknown part, which
      // macroCoverage reports instead of letting them read as real.
      const perUnit = { ...zeroMacros, calories: row.quickCalories }
      totalRows.push({ perUnit, qty: 1 })
      macroCoverage.planned.quickEntries += 1
      if (row.checked) {
        consumedRows.push({ perUnit, qty: 1 })
        macroCoverage.consumed.quickEntries += 1
      }
      views.push({
        kind: 'quick',
        id: row.id,
        mealSlot: row.mealSlot ?? null,
        name: row.quickName ?? null,
        checked: true,
        macros: {
          calories: row.quickCalories,
          protein: null,
          carbs: null,
          fat: null,
          fiber: null,
          netCarbs: null,
        },
      })
      continue
    }
    macroCoverage.planned.foodRows += 1
    if (row.checked) macroCoverage.consumed.foodRows += 1
    const entry = macros.get(String(idOf(row.food)))
    const override = row.comboOverride ?? []
    const hasOverride = Boolean(entry?.food.isCombo) && override.length > 0
    const perUnit = hasOverride
      ? comboPerUnit(
          entry!.food,
          override.flatMap((component) => {
            const food = overrideFoodById.get(String(idOf(component.food)))
            return food && !food.isCombo ? [{ food, qty: component.qty ?? 0 }] : []
          }),
        )
      : (entry?.perUnit ?? { ...zeroMacros })
    const qty = row.qty ?? 0
    const contribution = sumDay([{ perUnit, qty }])
    totalRows.push({ perUnit, qty })
    if (row.checked) consumedRows.push({ perUnit, qty })
    views.push({
      kind: 'food',
      id: row.id,
      mealSlot: row.mealSlot ?? null,
      food: {
        id: entry?.food.id ?? (idOf(row.food) as Food['id']),
        name: entry?.food.name ?? 'Unknown food',
        isCombo: Boolean(entry?.food.isCombo),
        gramsPerServing: entry?.food.gramsPerServing ?? null,
        allergens: hasOverride
          ? rowAllergens(override, overrideFoodById)
          : foodAllergens(entry?.food),
      },
      qty,
      checked: Boolean(row.checked),
      hasComboOverride: hasOverride,
      macros: contribution,
    })
  }
  const planned = sumDay(totalRows)
  const consumed = sumDay(consumedRows)
  return { rows: views, totals: { consumed, planned }, macroCoverage }
}

/**
 * One of the CALLER's own rows, or null. check-offs' READ access is
 * household-shared (either member may see the other's day), so a successful
 * read does NOT prove ownership: the write after it would be refused by the
 * own-only UPDATE access anyway, but checking here makes the refusal a clear
 * 404 rather than a leaked update error.
 */
const findOwnRow = async (req: PayloadRequest, rowId: unknown): Promise<CheckOff | null> => {
  const row = await orNull(
    req.payload.findByID({
      collection: 'check-offs',
      id: rowId as CheckOff['id'],
      depth: 0,
      req,
      overrideAccess: false,
    }),
  )
  return row && String(idOf(row.member)) === String(req.user!.id) ? row : null
}

const NO_SUCH_ROW = 'No such row.'

const TARGET_KEYS = ['calories', 'protein', 'carbs', 'fat'] as const

/**
 * The two target comparisons. They point in OPPOSITE directions on purpose, so
 * whichever is on screen must be labelled, and the over-target red treatment
 * belongs to `deltas` alone (v2 Phase 1):
 *
 * - `deltas` (v1, unchanged): planned minus target. POSITIVE means OVER target.
 * - `remaining` (new): target minus consumed. POSITIVE means STILL TO EAT, and
 *   only a NEGATIVE value means the target has been exceeded.
 */
const targetsAndDeltas = (user: User, planned: DayTotals, consumed: DayTotals) => {
  const targets: Partial<Record<(typeof TARGET_KEYS)[number], number>> = {}
  const deltas: Partial<Record<(typeof TARGET_KEYS)[number], number>> = {}
  const remaining: Partial<Record<(typeof TARGET_KEYS)[number], number>> = {}
  for (const key of TARGET_KEYS) {
    const target = user.macroTargets?.[key]
    if (typeof target === 'number') {
      targets[key] = target
      deltas[key] = comparisonBasis(planned, key) - target
      remaining[key] = target - comparisonBasis(consumed, key)
    }
  }
  return { targets, deltas, remaining }
}

/**
 * The day page's protein reminder (wellness#119), or null for no reminder. A
 * protein target replaces it only in macros mode: calories mode hides that
 * target, so a saved one must not silently switch the reminder off.
 */
const proteinGuide = async (
  req: PayloadRequest,
  user: User,
  timezone: string,
): Promise<number | null> => {
  if (!user.weightTrackerEnabled) return null
  if (!isCaloriesOnly(user) && typeof user.macroTargets?.protein === 'number') return null
  const now = new Date()
  // One day past the average's 7, so a page boundary cannot split the 7th.
  const readings = await loadOwnWeightReadings(
    req,
    timezone,
    now,
    ({ distinctDays }) => distinctDays > RECENT_AVERAGE_COUNT,
  )
  return proteinGuideGrams(summarizeWeightReadings(readings, timezone, now))
}

const findMySteps = async (req: PayloadRequest, date: string): Promise<number | null> => {
  const found = await req.payload.find({
    collection: 'daily-health-totals',
    where: {
      and: [{ member: { equals: req.user!.id } }, { date: { equals: date } }],
    },
    limit: 1,
    pagination: false,
    depth: 0,
    req,
    overrideAccess: false,
  })
  const steps = found.docs[0]?.steps
  return typeof steps === 'number' && Number.isFinite(steps) ? steps : null
}

const identityKey = (mealSlot: unknown, foodId: unknown) => `${mealSlot}::${String(foodId)}`

/**
 * FOR UPDATE mutex on the caller's member-day row. Regeneration takes it
 * inside its transaction BEFORE reading originalDoc state, so two concurrent
 * state GETs from the same member serialize: the second re-checks staleness
 * under the lock and finds the first already stamped. An answer, an add, a
 * quick entry and a reset take the same lock. Only the caller writes their
 * member-day, so it guards against their OWN second device or double-fired GET.
 * Exported for the concurrency regression test.
 */
export const lockMemberDayRow = (req: PayloadRequest, dayId: MemberDay['id']): Promise<boolean> =>
  lockRow(req, 'member_days', dayId)

const isStale = (day: MemberDay, gateRelevant: boolean): boolean => {
  const stamp = day.generatedFor
  if (!stamp?.generated) return true
  if (String(idOf(stamp.dinner)) !== String(idOf(day.dinner))) return true
  if (!gateRelevant) return false
  return (stamp.gateAnswer ?? null) !== (day.gateAnswer ?? null)
}

// Generation waits for the caller's OWN answers: dinner always; the gate
// answer too when a gating food exists (v1 AC 10's "only after both
// answers", now both the caller's own).
const answersComplete = (day: MemberDay | null, gateRelevant: boolean): boolean =>
  Boolean(day?.dinner && (!gateRelevant || day?.gateAnswer))

// Regeneration and the noTemplate marker both read this, so the page cannot say
// "no template" for a day that was generated from one. The marker only needs to
// know that one exists, so it selects the title and the rows stay unread.
const findMyTemplate = async <TSelect extends MealDayTemplatesSelect>(
  req: PayloadRequest,
  day: MemberDay,
  gateRelevant: boolean,
  select?: TSelect,
) => {
  const found = await req.payload.find({
    collection: 'meal-day-templates',
    where: {
      and: [
        { member: { equals: req.user!.id } },
        { dinner: { equals: idOf(day.dinner) } },
        { withGate: { equals: gateRelevant && day.gateAnswer === 'yes' } },
      ],
    },
    select,
    limit: 1,
    pagination: false,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return found.docs[0] ?? null
}

/**
 * Regenerates the CALLING member's rows for the given day when their stamp
 * is stale. Manual transaction: initTransaction + FOR UPDATE on the caller's
 * own member-day row, staleness re-checked under the lock, AC 11
 * delete/insert semantics, stamp written via req.context.setMemberDayStamp.
 *
 * Answers whether it took the lock. The caller's `day` is then out of date even
 * when nothing was regenerated here: the stamp was fresh because another device
 * wrote it, and that device may have changed the answers too.
 */
const regenerateIfStale = async (
  req: PayloadRequest,
  day: MemberDay,
  gatingFood: Food | null,
): Promise<boolean> => {
  const gateRelevant = Boolean(gatingFood)
  if (!answersComplete(day, gateRelevant)) return false
  if (!isStale(day, gateRelevant)) return false

  await initTransaction(req)
  try {
    await lockMemberDayRow(req, day.id)

    const lockedDay = await req.payload.findByID({
      collection: 'member-days',
      id: day.id,
      depth: 0,
      req,
      overrideAccess: false,
    })
    if (!isStale(lockedDay, gateRelevant)) {
      await commitTransaction(req)
      return true
    }

    const template = await findMyTemplate(req, lockedDay, gateRelevant)
    // Missing template -> incoming list is empty: unchecked rows are cleared,
    // checked rows survive and keep counting; the state response carries the
    // noTemplate marker.
    // Templates import the sheets FLAT and may legitimately repeat a
    // (mealSlot, food) pair (Sam's Tacos day lists honey twice in Meal 1);
    // check-off identity is (mealSlot, food) per spec AC 11, so duplicates
    // merge into one generated row with the quantities summed - same macros,
    // one checkbox.
    const incoming = [
      ...(template?.rows ?? [])
        .reduce((merged, item) => {
          const foodId = idOf(item.food)
          if (foodId === undefined || !item.mealSlot) return merged
          const key = identityKey(item.mealSlot, foodId)
          const existing = merged.get(key)
          if (existing) {
            existing.qty += item.qty ?? 0
          } else {
            merged.set(key, { mealSlot: item.mealSlot, food: foodId, qty: item.qty ?? 0 })
          }
          return merged
        }, new Map<string, { mealSlot: string; food: string | number; qty: number }>())
        .values(),
    ]

    // AC 11: the member's unchecked rows go, and the plan's rows come in beside
    // the checked ones. Two statements, not payload.delete and payload.create,
    // which each run about five queries for every row (wellness#242). They skip
    // CheckOffs' access rules and hooks, so the member is written out in both,
    // and every row is one those hooks pass: a food, no override, a template's
    // own slot and amount.
    const db = await transactionDb(req, 'regeneration')
    await db.execute(sql`
      delete from check_offs
      where member_id = ${req.user!.id} and date = ${lockedDay.date} and checked is not true
    `)
    if (incoming.length > 0) {
      // A meal shows its newest row first, so the rows are one millisecond
      // apart: with one shared time their order would change between builds.
      const now = Date.now()
      const values = incoming.map(({ mealSlot, food, qty }, index) => {
        const addedAt = new Date(now - (incoming.length - 1 - index)).toISOString()
        return sql`(${req.user!.id}, ${lockedDay.date}, ${mealSlot}, ${food}, ${qty}, ${addedAt}, ${addedAt})`
      })
      // A row still in the plan's place was eaten, perhaps ticked a moment ago:
      // it stays and stands for the plan's row. One logged in calories mode has
      // no slot, so it never conflicts and the plan's row is added beside it.
      await db.execute(sql`
        insert into check_offs (member_id, date, meal_slot, food_id, qty, created_at, updated_at)
        values ${sql.join(values, sql`, `)}
        on conflict (member_id, date, meal_slot, food_id) do nothing
      `)
    }

    // Stamp via the out-of-band context signal. The flag is removed right
    // after: createLocalReq merges context back onto the caller's req, so a
    // leftover flag would leak into later operations (the Foods netCarbs
    // lesson).
    const stamp: SetMemberDayStamp = {
      dinner: (idOf(lockedDay.dinner) as SetMemberDayStamp['dinner']) ?? null,
      gateAnswer: gateRelevant ? ((lockedDay.gateAnswer ?? null) as GateAnswer) : null,
      generated: true,
    }
    req.context.setMemberDayStamp = stamp
    try {
      await req.payload.update({
        collection: 'member-days',
        id: lockedDay.id,
        data: {},
        depth: 0,
        req,
        overrideAccess: false,
      })
    } finally {
      delete req.context.setMemberDayStamp
    }

    await commitTransaction(req)
    return true
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

export const dailyEndpoints: Endpoint[] = [
  {
    path: '/daily/answers',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const body = await readBody(req)

      const tz = await householdTz(req)
      const date = todayInHousehold(tz)
      const gatingFood = await findGatingFood(req)

      // Only the keys present in the body are written, so marking the day done
      // never touches the answers, and answering never touches the marker.
      const data: Partial<Pick<MemberDay, 'dinner' | 'gateAnswer' | 'loggedComplete'>> = {}
      if ('dinner' in body) data.dinner = body.dinner as MemberDay['dinner']
      // No gating food -> the question does not exist; ignore any answer
      // (the without-gate template is canonical).
      if ('gateAnswer' in body && gatingFood) {
        const answer = body.gateAnswer
        if (answer !== 'yes' && answer !== 'no' && answer !== null) {
          return json({ error: 'gateAnswer must be "yes", "no", or null.' }, 400)
        }
        data.gateAnswer = answer as MemberDay['gateAnswer']
      }
      // "Done for today" (wellness#50), stored for #61's target suggestion.
      // It rides this path for the find-or-create and the row lock below.
      if ('loggedComplete' in body) {
        if (typeof body.loggedComplete !== 'boolean') {
          return json({ error: 'loggedComplete must be true or false.' }, 400)
        }
        data.loggedComplete = body.loggedComplete
      }

      // Find-or-create the CALLER's day (no native upsert). Two concurrent
      // first POSTs from the caller's own devices can both miss the find;
      // the loser's create trips the compound (member, date) unique index,
      // errors, and the client refetch recovers - same contract as v1.
      const existing = await findMyDay(req, date)
      let day: MemberDay
      if (existing) {
        // Same row lock as regeneration (v1's B1 lesson, now same-member):
        // payload.update snapshots originalDoc BEFORE its UPDATE blocks on
        // the row lock, and the hook pins generatedFor to that snapshot -
        // so an unlocked re-tap racing a regeneration on the caller's other
        // device would overwrite the freshly committed stamp with the stale
        // pre-stamp value (spurious regeneration; an unchecked day-of swap
        // silently reverts). Locking first makes the update read originalDoc
        // only after any in-flight regeneration commits.
        await initTransaction(req)
        try {
          await lockMemberDayRow(req, existing.id)
          day = await req.payload.update({
            collection: 'member-days',
            id: existing.id,
            data,
            depth: 0,
            req,
            overrideAccess: false,
          })
          await commitTransaction(req)
        } catch (error) {
          await killTransaction(req)
          throw error
        }
      } else {
        day = await req.payload.create({
          collection: 'member-days',
          data: { member: req.user.id, date, ...data },
          depth: 0,
          req,
          overrideAccess: false,
        })
      }

      return json({ memberDay: day })
    },
  },
  {
    path: '/daily/state',
    method: 'get',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)

      const tz = await householdTz(req)
      const date = todayInHousehold(tz)

      const gatingFood = await findGatingFood(req)
      let day = await findMyDay(req, date)
      // The caller's own mode, so one member switching never changes the
      // other's day. A calories-only day (wellness#50) never generates, and
      // shows only checked rows in the order added: unchecked plan rows stay
      // stored and come back on a switch to macros. The filter is here, not in
      // the site, because every total is computed from the returned rows.
      const caloriesOnly = isCaloriesOnly(req.user)

      if (day && !caloriesOnly && (await regenerateIfStale(req, day, gatingFood))) {
        day = await findMyDay(req, date)
      }

      const stored = await memberRows(req, date)
      const rows = caloriesOnly ? calorieLogRows(stored) : stored
      const { rows: rowViews, totals, macroCoverage } = await buildRowViews(req, rows)
      const { targets, deltas, remaining } = targetsAndDeltas(
        req.user,
        totals.planned,
        totals.consumed,
      )

      const gateRelevant = Boolean(gatingFood)

      let dinnerDoc: Dinner | null = null
      if (day?.dinner) {
        dinnerDoc = await req.payload.findByID({
          collection: 'dinners',
          id: idOf(day.dinner) as Dinner['id'],
          depth: 0,
          req,
          overrideAccess: false,
        })
      }

      // Dinner SUGGESTION (spec AC 5): only while the caller has not picked
      // a dinner, and only when the other member has. Named so the UI can
      // say "Sam picked Tacos". Never an answer - the caller's day stays
      // ungenerated until their own tap.
      let suggestion: { memberName: string; dinner: { id: Dinner['id']; name: string } } | null =
        null
      if (!caloriesOnly && !day?.dinner) {
        const otherDay = await findOtherDay(req, date)
        if (otherDay?.dinner) {
          const [otherMember, otherDinner] = await Promise.all([
            req.payload.findByID({
              collection: 'users',
              id: idOf(otherDay.member) as User['id'],
              depth: 0,
              req,
              overrideAccess: false,
            }),
            req.payload.findByID({
              collection: 'dinners',
              id: idOf(otherDay.dinner) as Dinner['id'],
              depth: 0,
              req,
              overrideAccess: false,
            }),
          ])
          suggestion = {
            memberName: otherMember.name,
            dinner: { id: otherDinner.id, name: otherDinner.name },
          }
        }
      }

      // The no-template marker names dinner + gate answer (carried over from
      // v1 AC 10): present when the CALLER's answers are complete but they
      // have no template for the combo (regeneration then produced an empty
      // incoming list).
      let noTemplate: { dinner: string; gateAnswer: GateAnswer } | null = null
      if (!caloriesOnly && day && answersComplete(day, gateRelevant)) {
        const template = await findMyTemplate(req, day, gateRelevant, { title: true })
        if (!template) {
          noTemplate = {
            dinner: dinnerDoc?.name ?? 'Unknown dinner',
            gateAnswer: gateRelevant ? ((day.gateAnswer ?? null) as GateAnswer) : null,
          }
        }
      }

      const [proteinGuideGrams, steps] = await Promise.all([
        proteinGuide(req, req.user, tz),
        findMySteps(req, date),
      ])

      return json({
        date,
        mode: caloriesOnly ? 'calories' : 'macros',
        myDay: day
          ? {
              id: day.id,
              date: day.date,
              dinner: dinnerDoc ? { id: dinnerDoc.id, name: dinnerDoc.name } : null,
              gateAnswer: (day.gateAnswer ?? null) as GateAnswer,
              loggedComplete: Boolean(day.loggedComplete),
            }
          : null,
        gatingFood: gatingFood ? { id: gatingFood.id, name: gatingFood.name } : null,
        suggestion,
        noTemplate,
        rows: rowViews,
        totals,
        macroCoverage,
        targets,
        deltas,
        remaining,
        proteinGuideGrams,
        steps,
      })
    },
  },
  {
    // Combo detail (v2 AC 8, AC 9): what is actually inside a combo, and what
    // each component contributes. Computed HERE, with lib/macros, because the
    // site renders numbers the API computes and never does macro math.
    //
    // NET CARBS ARE DERIVED, NOT SUMMED. They floor at zero per food, so a
    // fiber-heavy component contributes 0 rather than a negative, and summing
    // per-component net carbs gives a DIFFERENT number than flooring the combo
    // once in aggregate (5c/10f + 10c/0f sums to 0 + 10 = 10, while the combo
    // floors to max(0, 15 - 10) = 5). So net carbs is returned ONCE, on the
    // combo, exactly as the netCarbs virtual field on foods already computes
    // it; components carry only the five additive macros. Spec AC 8, amended
    // 2026-07-12 after the original wording proved unsatisfiable.
    //
    // ?rowId= resolves the components from that row's ephemeral comboOverride
    // instead of the shared definition. Reads are household-shared, so either
    // member may open the other's row.
    path: '/combos/:id',
    method: 'get',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)

      const food = await findFood(req, req.routeParams?.id)
      if (!food) return json({ error: 'No such food.' }, 404)

      if (!food.isCombo) {
        // Not an error: an explicit state the UI renders, never a blank page.
        return json({ id: food.id, name: food.name, isCombo: false })
      }

      // An override, when the caller opened this from a day row that has one.
      const rowId = (req.query as { rowId?: string } | undefined)?.rowId
      let override: NonNullable<CheckOff['comboOverride']> = []
      if (rowId) {
        // A bad rowId falls back to the shared definition rather than 404ing
        // the whole page.
        const row = await orNull(
          req.payload.findByID({
            collection: 'check-offs',
            id: Number(rowId) as CheckOff['id'],
            depth: 0,
            req,
            overrideAccess: false,
          }),
        )
        if (row && String(idOf(row.food)) === String(food.id)) {
          override = row.comboOverride ?? []
        }
      }

      const overridden = override.length > 0
      const source = overridden ? override : (food.components ?? [])

      const componentIds = source.flatMap((component) => {
        const componentId = idOf(component.food)
        return componentId == null ? [] : [String(componentId)]
      })
      const byId = await perUnitByFoodId(req, [...new Set(componentIds)])

      const resolved = source.flatMap(({ food: component, qty }) => {
        const entry = byId.get(String(idOf(component)))
        return entry && !entry.food.isCombo ? [{ ...entry, qty }] : []
      })
      const perUnit = comboPerUnit(food, resolved)

      return json({
        id: food.id,
        name: food.name,
        isCombo: true,
        overridden,
        // Each contribution is the five additive macros, NO netCarbs.
        components: resolved.map((component) => ({
          food: { id: component.food.id, name: component.food.name },
          qty: component.qty,
          macros: rowMacros(component.perUnit, component.qty),
        })),
        // Floored ONCE, on the aggregate. Never the sum of per-component values.
        perUnit: { ...perUnit, netCarbs: netCarbs(perUnit) },
      })
    },
  },
  {
    // Batch per-unit macros for a set of foods (v2 AC 10). The admin's day-
    // template totals panel runs in the browser and cannot reach
    // `perUnitByFoodId`, which is what resolves a combo through its components.
    // Without this, the panel would have to re-implement that resolution
    // client-side - a second resolution order to keep in sync with the server,
    // which is exactly the drift that produced the v2 net-carbs bug.
    //
    // The path is NOT /foods/per-unit, and that is load-bearing: Payload routes
    // /api/<slug>/* against THAT collection's endpoints array (replacing the
    // root array, not merging), so `foods` being a real slug would send this to
    // the default `GET /:id` CRUD handler looking up a food with id
    // "per-unit". There is no `daily` collection, so /daily/* is safe - the
    // same reason every other endpoint in this array lives under it.
    path: '/daily/per-unit',
    method: 'get',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)

      // Payload parses the query with qs and no `comma: true`, so `?ids=1,2,3`
      // arrives as the STRING "1,2,3". Passed unsplit, `where id in [...]`
      // would match zero foods and return an empty map: a silent wrong answer,
      // not a crash.
      // Non-numeric ids are DROPPED, not forwarded: food ids are a Postgres
      // integer PK, so `?ids=abc` would otherwise reach the adapter as a bad
      // integer literal and surface as a 500 instead of an empty result.
      const raw = (req.query as { ids?: unknown } | undefined)?.ids
      const ids =
        typeof raw === 'string'
          ? raw
              .split(',')
              .map((id) => id.trim())
              .filter((id) => /^\d+$/.test(id))
          : []
      if (ids.length === 0) return json({})

      // Unknown ids are simply absent from the map (the caller may hold a stale
      // row). Confidentiality rests on perUnitByFoodId's find, which passes `req`
      // with overrideAccess: false - so if Foods' read access ever becomes
      // per-member, this batch narrows with it and needs no change here.
      const byId = await perUnitByFoodId(req, [...new Set(ids)])
      // The food's name rides along for label consumers (the admin's array row
      // labels, the add picker's macro lines). Every summing consumer iterates
      // the fixed MACRO_KEYS, so the extra keys are inert to the math. `isCombo`
      // is for the combo editor, which leaves a nested combo out of its figures.
      return json(
        Object.fromEntries(
          [...byId].map(([id, { food, perUnit }]) => [
            id,
            { ...perUnit, name: food.name, isCombo: Boolean(food.isCombo) },
          ]),
        ),
      )
    },
  },
  {
    // Ad-hoc item (v2 AC 5, AC 6): add a food that is not in the member's
    // template. An ad-hoc item is just another check-off row, so totals count
    // it immediately and v1 AC 11 regeneration already does the right thing
    // (unchecked, it is swept; checked, it survives and keeps counting).
    //
    // Adding a food ALREADY on the day in the same slot sums into that row.
    // This is a single atomic upsert, NOT a find-then-create with a retry:
    // under READ COMMITTED the collection's beforeValidate duplicate `find`
    // cannot see a concurrent uncommitted row, so a true race surfaces only as
    // a 23505 at the unique index, and that error poisons the surrounding
    // transaction (25P02) - catching it and re-reading inside the same
    // transaction would itself fail. The database resolves the race instead.
    //
    // Raw SQL bypasses Payload's hooks AND access control, so this handler is
    // the only thing guarding the row: `member` comes from req.user, never the
    // body (the collection's member pin does NOT run on a raw path), and the
    // food and meal slot are validated before the statement runs. The
    // beforeValidate duplicate guard and the unique index stay in force for
    // every OTHER write path.
    //
    // In calories mode (wellness#50) there is no slot and no identity to merge
    // into: the row is created through the Local API with a null slot and
    // checked, since a logged food was eaten. Any body mealSlot is ignored.
    // Logging the same food twice gives two rows, each where it was added.
    path: '/daily/add',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const body = await readBody(req)
      const { mealSlot, foodId } = body as { mealSlot?: unknown; foodId?: unknown }
      const caloriesOnly = isCaloriesOnly(req.user)

      if (foodId == null) return json({ error: 'foodId is required.' }, 400)
      // MEAL_SLOT_OPTIONS is a Payload select list of { label, value }.
      if (!caloriesOnly && !MEAL_SLOT_OPTIONS.some((option) => option.value === String(mealSlot))) {
        // meal_slot is a Postgres enum: an unknown value would be a 500 from
        // the raw insert, so reject it here as a friendly 400.
        return json({ error: 'mealSlot must be one of 1 to 6.' }, 400)
      }

      const food = await findFood(req, foodId)
      if (!food) return json({ error: 'No such food.' }, 404)

      // v2 AC 13: an OPTIONAL { amount, unit }. Omitting it adds one serving.
      const resolved = resolveQty(body, food)
      if ('error' in resolved) return json({ error: resolved.error }, resolved.status)
      const qty = resolved.qty

      const tz = await householdTz(req)
      const date = todayInHousehold(tz)

      await initTransaction(req)
      try {
        // Serialize against REGENERATION, not just against another add. The
        // upsert alone makes add-vs-add safe, but regeneration DELETEs this
        // member's unchecked rows and inserts the template's rows under the
        // member-day lock. Without taking that same lock, an add can commit
        // between regeneration's DELETE (which cannot see the uncommitted row
        // under READ COMMITTED) and its INSERT, which then keeps the added row
        // and drops the plan's amount of that food.
        const day = await findMyDay(req, date)
        if (day) await lockMemberDayRow(req, day.id)

        if (caloriesOnly) {
          const row = await req.payload.create({
            collection: 'check-offs',
            data: {
              member: req.user.id,
              date,
              mealSlot: null,
              food: food.id,
              qty,
              checked: true,
            },
            depth: 0,
            req,
            overrideAccess: false,
          })
          await commitTransaction(req)
          return json({ id: row.id })
        }

        const db = await transactionDb(req, 'daily/add')

        // The conflict target is the real unique index
        // member_date_mealSlot_food_idx on (member_id, date, meal_slot, food_id).
        // Only these five columns are supplied: id is serial, checked defaults
        // false, created_at/updated_at default now().
        const result = (await db.execute(sql`
          insert into check_offs (member_id, date, meal_slot, food_id, qty)
          values (${req.user.id}, ${date}, ${String(mealSlot)}, ${foodId as number}, ${qty})
          on conflict (member_id, date, meal_slot, food_id)
          do update set qty = check_offs.qty + excluded.qty, updated_at = now()
          returning id
        `)) as { rows?: { id: number }[] }

        await commitTransaction(req)
        const id = result.rows?.[0]?.id
        return json({ id })
      } catch (error) {
        await killTransaction(req)
        return writeError(req, error, { failed: 'Could not add the item. Try again.' })
      }
    },
  },
  {
    // Day-of item swap (spec AC 20 of v1, unchanged): replaces an OWN row's
    // food ref for any other existing food, keeping meal slot, qty, and
    // checked state. A single update operation; own-only is enforced by
    // check-offs' query-shaped update access; the generation stamp is
    // untouched, so the swap persists across loads until a real answer
    // change, where the swapped ref participates in AC 11's identity
    // matching like any other row.
    //
    // In calories mode (wellness#50) the swapped row leaves its meal slot and
    // becomes a logged row. The day there has no slots, and the slot may hold
    // an unchecked plan row the member cannot see: keeping the slot would let
    // that hidden row's food refuse the swap as a duplicate, and merging into
    // it would change the plan a switch back must restore.
    path: '/daily/swap',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const body = await readBody(req)
      const rowId = body.rowId
      const foodId = body.foodId
      if (rowId == null || foodId == null) {
        return json({ error: 'rowId and foodId are required.' }, 400)
      }

      const owned = await findOwnRow(req, rowId)
      if (!owned) return json({ error: NO_SUCH_ROW }, 404)
      // The invariant hook would refuse a row with both a food and a calorie
      // number too; this says what to do instead.
      if (owned.quickCalories != null) {
        return json({ error: 'A quick entry has no food to swap. Change its calories instead.' }, 400)
      }

      // The food must exist (and be readable by the member).
      const food = await findFood(req, foodId)
      if (!food) return json({ error: 'No such food.' }, 404)

      // v2 AC 13: a swap MAY also set the amount, in the NEW food's units. With
      // no amount the row keeps its qty.
      const hasAmount = body.amount !== undefined && body.amount !== null
      let qty: number | undefined
      if (hasAmount) {
        const resolved = resolveQty(body, food)
        if ('error' in resolved) return json({ error: resolved.error }, resolved.status)
        qty = resolved.qty
      }

      try {
        const row = await req.payload.update({
          collection: 'check-offs',
          id: rowId as CheckOff['id'],
          // A swap changes the row's food, so any ephemeral combo override
          // belonged to the OLD food and is cleared with it.
          data: {
            food: foodId as Food['id'],
            comboOverride: [],
            ...(qty === undefined ? {} : { qty }),
            ...(isCaloriesOnly(req.user) ? { mealSlot: null } : {}),
          },
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json({ row })
      } catch (error) {
        // A duplicate (member, date, mealSlot, food) identity is a 400 from the
        // compound-uniqueness hook.
        return writeError(req, error, {
          failed: 'Could not swap the item. Try again.',
          gone: NO_SUCH_ROW,
        })
      }
    },
  },
  {
    // Change the amount on one of MY rows (v2 AC 22, AC 23).
    //
    // Ephemeral, like a swap: the day template and the combo definition are
    // untouched, and the row follows v1 AC 11 under a later answer change
    // (unchecked, regeneration replaces it at the template's quantity; checked,
    // it survives with the edited amount and keeps counting).
    path: '/daily/amount',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const body = await readBody(req)
      const rowId = body.rowId
      if (rowId == null) return json({ error: 'rowId is required.' }, 400)
      if (body.amount === undefined || body.amount === null) {
        return json({ error: 'amount is required.' }, 400)
      }

      const row = await findOwnRow(req, rowId)
      if (!row) return json({ error: NO_SUCH_ROW }, 404)
      if (row.quickCalories != null) {
        return json({ error: 'A quick entry has no amount. Change its calories instead.' }, 400)
      }

      // TODAY only. Check-off rows are retained, so without this a member could
      // rewrite a past day's amounts through the API and silently rewrite their
      // own history. Nothing surfaces past rows today, which is exactly why an
      // unguarded write into retained data is worth closing now rather than
      // after something starts reading them.
      const today = todayInHousehold(await householdTz(req))
      if (String(row.date) !== today) {
        return json({ error: 'You can only change an amount on today.' }, 400)
      }

      const food = await findFood(req, idOf(row.food))
      if (!food) return json({ error: 'No such food.' }, 404)

      const resolved = resolveQty(body, food)
      if ('error' in resolved) return json({ error: resolved.error }, resolved.status)

      try {
        const updated = await req.payload.update({
          collection: 'check-offs',
          id: rowId as CheckOff['id'],
          data: { qty: resolved.qty },
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json({ row: updated })
      } catch (error) {
        return writeError(req, error, {
          failed: 'Could not change the amount. Try again.',
          gone: NO_SUCH_ROW,
        })
      }
    },
  },
  {
    // Quick entry (wellness#52): a calorie number with an optional name and no
    // food, logged as eaten. It is a check-off row, so it rides every day path
    // (the member-day lock, own-only access, reset, the calories-mode order,
    // the "Logged" group), and it never touches the pantry. In calories mode
    // the slot is null and any body mealSlot is ignored, as on /daily/add.
    path: '/daily/quick',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const body = await readBody(req)
      const caloriesOnly = isCaloriesOnly(req.user)

      const parsed = parseQuickEntryBody(body)
      if ('error' in parsed) return json({ error: parsed.error }, 400)
      if (!caloriesOnly && !MEAL_SLOT_OPTIONS.some((option) => option.value === String(body.mealSlot))) {
        return json({ error: 'mealSlot must be one of 1 to 6.' }, 400)
      }

      const date = todayInHousehold(await householdTz(req))

      await initTransaction(req)
      try {
        // Same lock as /daily/add, for the same reason: regeneration deletes
        // and re-creates rows under it.
        const day = await findMyDay(req, date)
        if (day) await lockMemberDayRow(req, day.id)

        const row = await req.payload.create({
          collection: 'check-offs',
          data: {
            member: req.user.id,
            date,
            mealSlot: caloriesOnly ? null : (String(body.mealSlot) as CheckOff['mealSlot']),
            quickCalories: parsed.calories,
            quickName: parsed.name ?? null,
            qty: 1,
            checked: true,
          },
          depth: 0,
          req,
          overrideAccess: false,
        })
        await commitTransaction(req)
        return json({ id: row.id })
      } catch (error) {
        await killTransaction(req)
        return writeError(req, error, { failed: 'Could not add the quick entry. Try again.' })
      }
    },
  },
  {
    // Change a quick entry's calories or name. Only those two fields are
    // written: its slot, checked state and member stay as they were, so a
    // calories-mode edit never moves a macros-mode entry out of its meal.
    // Omitting `name` keeps it; null or "" clears it. Today only, as
    // /daily/amount: rows are retained history.
    path: '/daily/quick-edit',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const body = await readBody(req)
      if (body.rowId == null) return json({ error: 'rowId is required.' }, 400)

      const row = await findOwnRow(req, body.rowId)
      if (!row) return json({ error: NO_SUCH_ROW }, 404)
      if (row.quickCalories == null) {
        return json({ error: 'This item is not a quick entry.' }, 400)
      }
      const today = todayInHousehold(await householdTz(req))
      if (String(row.date) !== today) {
        return json({ error: 'You can only change a quick entry on today.' }, 400)
      }

      const parsed = parseQuickEntryBody(body)
      if ('error' in parsed) return json({ error: parsed.error }, 400)

      try {
        const updated = await req.payload.update({
          collection: 'check-offs',
          id: row.id,
          data: {
            quickCalories: parsed.calories,
            ...(parsed.name === undefined ? {} : { quickName: parsed.name }),
          },
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json({ row: updated })
      } catch (error) {
        return writeError(req, error, {
          failed: 'Could not change the quick entry. Try again.',
          gone: NO_SUCH_ROW,
        })
      }
    },
  },
  {
    // The caller's recent quick entries for the add dialog: their own rows
    // only, even though check-off reads are household-shared, from any date.
    // The newest 200 are enough to fill 8 distinct pairs.
    path: '/daily/quick-recent',
    method: 'get',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)
      const found = await req.payload.find({
        collection: 'check-offs',
        where: {
          and: [{ member: { equals: req.user.id } }, { quickCalories: { exists: true } }],
        },
        sort: '-id',
        limit: 200,
        pagination: false,
        depth: 0,
        req,
        overrideAccess: false,
      })
      const rows = found.docs.flatMap((row) =>
        row.quickCalories == null ? [] : [{ name: row.quickName ?? null, calories: row.quickCalories }],
      )
      return json({ recents: recentQuickEntries(rows, 8) })
    },
  },
  {
    // Reset MY day: delete the member's check-off rows for today and clear
    // their generation stamp (cleared shape through the SAME setMemberDayStamp
    // signal), so the next state GET regenerates a fresh unchecked day from
    // the template (undoing checks AND swaps). Own-only by construction; the
    // member-day record itself is never deleted (delete: false stands). Takes
    // the own-row FOR UPDATE so a concurrent regeneration from another of the
    // caller's devices cannot resurrect the stamp being cleared.
    path: '/daily/reset',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in required.' }, 401)

      const tz = await householdTz(req)
      const date = todayInHousehold(tz)

      await initTransaction(req)
      try {
        let day = await findMyDay(req, date)
        if (day) {
          await lockMemberDayRow(req, day.id)
        }
        await req.payload.delete({
          collection: 'check-offs',
          where: {
            and: [{ member: { equals: req.user.id } }, { date: { equals: date } }],
          },
          depth: 0,
          req,
          overrideAccess: false,
        })
        if (!day) {
          // Narrow the remaining race (v1's guard, kept): if the caller's
          // other device created the day and stamped it while this reset ran,
          // skipping the stamp-clear would leave a fresh stamp over zero rows
          // - an empty day every load until the next answer change.
          // Lock-ordering note: this branch acquires the member-day lock
          // AFTER the check-off delete above, inverting the day-before-rows
          // order every other writer follows. That can only matter when
          // check-off rows exist with NO member-day (impossible in normal
          // flow: regeneration requires the day and member-days are never
          // deleted; only hand-created admin rows could set it up), and the
          // worst case is one aborted transaction, not corruption.
          day = await findMyDay(req, date)
          if (day) await lockMemberDayRow(req, day.id)
        }
        if (day) {
          req.context.setMemberDayStamp = {
            dinner: null,
            gateAnswer: null,
            generated: false,
          } satisfies SetMemberDayStamp
          try {
            await req.payload.update({
              collection: 'member-days',
              id: day.id,
              data: { loggedComplete: false },
              depth: 0,
              req,
              overrideAccess: false,
            })
          } finally {
            delete req.context.setMemberDayStamp
          }
        }
        await commitTransaction(req)
      } catch (error) {
        await killTransaction(req)
        throw error
      }

      return json({ reset: true, date })
    },
  },
]
