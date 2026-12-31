import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import type { CheckOff, Dinner, Food, MemberDay, User } from '@/payload-types'
import { MEAL_SLOT_OPTIONS } from '../collections/CheckOffs'
import type { SetMemberDayStamp } from '../collections/MemberDays'
import { calorieLogRows, isCaloriesOnly } from '../lib/calorieLog'
import { isDateString, todayInHousehold } from '../lib/day'
import {
  comboPerUnit,
  netCarbs,
  plainPerUnit,
  rowMacros,
  sumDay,
  zeroMacros,
  type DayTotals,
  type MacroSet,
} from '../lib/macros'
import { isUnit, roundQty, supportsRealUnits, toQty } from '@wellness/units'
import { loadOwnWeightReadings } from '../lib/ownWeightReadings'
import { proteinGuideGrams } from '../lib/proteinGuide'
import { parseQuickEntryBody, recentQuickEntries, type Coverage } from '../lib/quickEntry'
import { RECENT_AVERAGE_COUNT, summarizeWeightReadings } from '../lib/weight'
import {
  worstAllergenStatus,
  type Allergen,
  type AllergenStatus,
} from '../lib/openFoodFacts'

const json = (data: unknown, status = 200) => Response.json(data, { status })

const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    return ((await req.json?.()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

// One place that turns a request body into the stored `qty` (v2 AC 13, 15), so
// /daily/add, /daily/swap and /daily/amount cannot drift apart on what
// { amount, unit } means. Conversion happens HERE, server-side, at the write
// edge - the browser never converts, so there is no second implementation to
// keep in step with lib/units.ts.
//
// `qty` stays the canonical serving multiplier. Passing BOTH qty and amount is
// an error rather than a silent precedence rule: a caller that sends both does
// not know what it wants, and guessing would write one of two different numbers.
type QtyResolution = { qty: number } | { error: string; status: number }

const resolveQty = (
  body: Record<string, unknown>,
  food: Pick<Food, 'gramsPerServing'>,
  fallback?: number,
): QtyResolution => {
  const hasQty = body.qty !== undefined && body.qty !== null
  const hasAmount = body.amount !== undefined && body.amount !== null

  if (hasQty && hasAmount) {
    return { error: 'Send either qty or { amount, unit }, not both.', status: 400 }
  }

  if (!hasAmount) {
    const qty = Number(hasQty ? body.qty : fallback)
    if (!Number.isFinite(qty) || qty <= 0) {
      return { error: 'qty must be a positive number.', status: 400 }
    }
    return { qty: roundQty(qty) }
  }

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

  try {
    return { qty: toQty(amount, unit, food.gramsPerServing) }
  } catch (error) {
    return { error: (error as Error).message, status: 400 }
  }
}

type GateAnswer = 'yes' | 'no' | null

// ---------------------------------------------------------------------------
// Shared lookups (every call threads req: user-scoped, and inside the
// regeneration transaction the shared transactionID keeps them atomic).
// ---------------------------------------------------------------------------

const householdTz = async (req: PayloadRequest): Promise<string> => {
  const settings = await req.payload.findGlobal({
    slug: 'household-settings',
    depth: 0,
    req,
    overrideAccess: false,
  })
  return settings.timezone ?? 'America/New_York'
}

const findGatingFood = async (req: PayloadRequest): Promise<Food | null> => {
  const found = await req.payload.find({
    collection: 'foods',
    where: { isGatingFood: { equals: true } },
    limit: 1,
    depth: 0,
    req,
    overrideAccess: false,
  })
  return found.docs[0] ?? null
}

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
 * a few lines below.
 *
 * Getting this wrong would be the app's signature failure: swap the wheat bread
 * out of a combo for today and the row would still read "contains gluten"
 * (merely annoying), or swap it IN and the row would keep saying nothing
 * (not annoying at all).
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
      // whichever components happened to resolve.
      //
      // DEFENSIVE, and known to be. Mutation testing flagged this branch as
      // untested; the chase found guards rather than a gap. An override may not
      // contain a combo, and a food referenced by an override may not be
      // deleted, so every component id resolves. Both guards are already pinned
      // by daily-combo-override.int.spec.ts ("rejects an override on a non-combo
      // row and a combo inside an override" and "rejects deleting a food
      // referenced only by a day-of override"). It stays because it costs
      // nothing and fails in the safe direction.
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

/**
 * The day's totals, carrying both bases (v2 Phase 1). The flat macro keys keep
 * their v1 meaning - the PLANNED day, every row whether eaten or not - so
 * existing callers and assertions are untouched; `consumed` (checked rows only)
 * and `planned` (an explicit alias of the flat keys) hang off it as siblings.
 */
export type DayTotalsByBasis = DayTotals & { consumed: DayTotals; planned: DayTotals }

const isQuickRow = (row: CheckOff): row is CheckOff & { quickCalories: number } =>
  row.quickCalories != null

const buildRowViews = async (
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
  return { rows: views, totals: { ...planned, consumed, planned }, macroCoverage }
}

/**
 * One of the CALLER's own rows, or null. check-offs' READ access is
 * household-shared (either member may see the other's day), so a successful
 * read does NOT prove ownership: the write after it would be refused by the
 * own-only UPDATE access anyway, but checking here makes the refusal a clear
 * 404 rather than a leaked update error.
 */
const findOwnRow = async (req: PayloadRequest, rowId: unknown): Promise<CheckOff | null> => {
  let row: CheckOff
  try {
    row = await req.payload.findByID({
      collection: 'check-offs',
      id: rowId as CheckOff['id'],
      depth: 0,
      req,
      overrideAccess: false,
    })
  } catch {
    return null
  }
  return String(idOf(row.member)) === String(req.user!.id) ? row : null
}

const TARGET_KEYS = ['calories', 'protein', 'carbs', 'fat'] as const

/**
 * The `carbs` target is a NET-carb target (Alex, 2026-07-16): the daily view
 * shows net carbs and the plan is built to a net number, so both comparisons
 * read `netCarbs` for the carbs key. Comparing raw carbs here put a gross
 * delta under a net figure (target 206, plan 204 net, "over by 66").
 */
const comparisonBasis = (totals: DayTotals, key: (typeof TARGET_KEYS)[number]): number =>
  key === 'carbs' ? totals.netCarbs : totals[key]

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

// ---------------------------------------------------------------------------
// Regeneration (per-viewer, pull-based; AC 11 semantics carried from v1).
// Single-writer now: only the caller ever writes their member-day, so the
// mutex below guards against the caller's OWN concurrent requests (two
// devices, double-fired GETs), not the other member.
// ---------------------------------------------------------------------------

const identityKey = (mealSlot: unknown, foodId: unknown) => `${mealSlot}::${String(foodId)}`

/**
 * FOR UPDATE mutex on the caller's member-day row. Regeneration takes it
 * inside its transaction BEFORE reading originalDoc state, so two concurrent
 * state GETs from the same member serialize: the second re-checks staleness
 * under the lock and finds the first already stamped.
 * Exported for the concurrency regression test.
 */
export const lockMemberDayRow = async (
  req: PayloadRequest,
  dayId: MemberDay['id'],
): Promise<void> => {
  const db = (
    req.payload.db as unknown as {
      sessions?: Record<string, { db: { execute: (q: unknown) => Promise<unknown> } }>
    }
  ).sessions?.[String(await req.transactionID)]?.db
  if (!db) {
    // The lock is load-bearing; never fall through to an unlocked write.
    throw new Error('member-day lock: no transaction session for FOR UPDATE')
  }
  await db.execute(sql`select id from member_days where id = ${dayId} for update`)
}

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

/**
 * Regenerates the CALLING member's rows for the given day when their stamp
 * is stale. Manual transaction: initTransaction + FOR UPDATE on the caller's
 * own member-day row, staleness re-checked under the lock, AC 11
 * delete/insert semantics, stamp written via req.context.setMemberDayStamp.
 */
const regenerateIfStale = async (
  req: PayloadRequest,
  day: MemberDay,
  gatingFood: Food | null,
): Promise<void> => {
  const gateRelevant = Boolean(gatingFood)
  if (!answersComplete(day, gateRelevant)) return
  if (!isStale(day, gateRelevant)) return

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
      return
    }

    const withGate = gateRelevant ? lockedDay.gateAnswer === 'yes' : false
    const template = await req.payload.find({
      collection: 'meal-day-templates',
      where: {
        and: [
          { member: { equals: req.user!.id } },
          { dinner: { equals: idOf(lockedDay.dinner) } },
          { withGate: { equals: withGate } },
        ],
      },
      limit: 1,
      depth: 0,
      req,
      overrideAccess: false,
    })
    // Missing template -> incoming list is empty: unchecked rows are cleared,
    // checked rows survive and keep counting; the state response carries the
    // noTemplate marker.
    // Templates import the sheets FLAT and may legitimately repeat a
    // (mealSlot, food) pair (Sam's Tacos day lists honey twice in Meal 1);
    // check-off identity is (mealSlot, food) per spec AC 11, so duplicates
    // merge into one generated row with the quantities summed - same macros,
    // one checkbox.
    const incoming = [
      ...(template.docs[0]?.rows ?? [])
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

    // A row logged in calories mode has a null slot, so it never matches a
    // template identity: the template's own row for that food is still
    // inserted beside it. Both are true, one was planned and one was logged.
    const existing = await memberRows(req, lockedDay.date)
    const checkedByIdentity = new Map(
      existing
        .filter((row) => row.checked)
        .map((row) => [identityKey(row.mealSlot, idOf(row.food)), row]),
    )

    // AC 11: delete the member's unchecked rows...
    await req.payload.delete({
      collection: 'check-offs',
      where: {
        and: [
          { member: { equals: req.user!.id } },
          { date: { equals: lockedDay.date } },
          { checked: { not_equals: true } },
        ],
      },
      req,
      overrideAccess: false,
    })

    // ...insert incoming items except where an existing CHECKED row matches
    // the identity (that row stays and satisfies it, no duplicate). Checked
    // rows with no match in the new variant also stay - they were eaten.
    for (const item of incoming) {
      if (checkedByIdentity.has(identityKey(item.mealSlot, item.food))) continue
      await req.payload.create({
        collection: 'check-offs',
        data: {
          member: req.user!.id,
          date: lockedDay.date,
          mealSlot: item.mealSlot as CheckOff['mealSlot'],
          food: item.food as Food['id'],
          qty: item.qty,
          checked: false,
        },
        req,
        overrideAccess: false,
      })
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
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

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
      const dateParam = req.query?.date
      if (dateParam !== undefined && !isDateString(dateParam)) {
        return json({ error: 'date must be YYYY-MM-DD.' }, 400)
      }
      const date = (dateParam as string | undefined) ?? todayInHousehold(tz)

      const gatingFood = await findGatingFood(req)
      let day = await findMyDay(req, date)
      // The caller's own mode, so one member switching never changes the
      // other's day. A calories-only day (wellness#50) never generates, and
      // shows only checked rows in the order added: unchecked plan rows stay
      // stored and come back on a switch to macros. The filter is here, not in
      // the site, because every total is computed from the returned rows.
      const caloriesOnly = isCaloriesOnly(req.user as unknown as User)

      if (day && !caloriesOnly) {
        await regenerateIfStale(req, day, gatingFood)
        // Re-read: regeneration may have stamped.
        day = await findMyDay(req, date)
      }

      const stored = await memberRows(req, date)
      const rows = caloriesOnly ? calorieLogRows(stored) : stored
      const { rows: rowViews, totals, macroCoverage } = await buildRowViews(req, rows)
      const { targets, deltas, remaining } = targetsAndDeltas(
        req.user as unknown as User,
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
        const withGate = gateRelevant ? day.gateAnswer === 'yes' : false
        const template = await req.payload.find({
          collection: 'meal-day-templates',
          where: {
            and: [
              { member: { equals: req.user.id } },
              { dinner: { equals: idOf(day.dinner) } },
              { withGate: { equals: withGate } },
            ],
          },
          limit: 1,
          depth: 0,
          req,
          overrideAccess: false,
        })
        if (template.docs.length === 0) {
          noTemplate = {
            dinner: dinnerDoc?.name ?? 'Unknown dinner',
            gateAnswer: gateRelevant ? ((day.gateAnswer ?? null) as GateAnswer) : null,
          }
        }
      }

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
        proteinGuideGrams: await proteinGuide(req, req.user as unknown as User, tz),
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

      const id = req.routeParams?.id
      let food: Food
      try {
        food = await req.payload.findByID({
          collection: 'foods',
          id: id as Food['id'],
          depth: 0,
          req,
          overrideAccess: false,
        })
      } catch {
        return json({ error: 'No such food.' }, 404)
      }

      if (!food.isCombo) {
        // Not an error: an explicit state the UI renders, never a blank page.
        return json({ id: food.id, name: food.name, isCombo: false })
      }

      // An override, when the caller opened this from a day row that has one.
      const rowId = (req.query as { rowId?: string } | undefined)?.rowId
      let override: NonNullable<CheckOff['comboOverride']> = []
      if (rowId) {
        try {
          const row = await req.payload.findByID({
            collection: 'check-offs',
            id: Number(rowId) as CheckOff['id'],
            depth: 0,
            req,
            overrideAccess: false,
          })
          if (String(idOf(row.food)) === String(food.id)) {
            override = row.comboOverride ?? []
          }
        } catch {
          // A bad rowId falls back to the shared definition rather than 404ing
          // the whole page.
        }
      }

      const overridden = override.length > 0
      const source = overridden
        ? override.map((component) => ({ food: component.food, qty: component.qty ?? 0 }))
        : (food.components ?? []).map((component) => ({
            food: component.food,
            qty: component.qty ?? 0,
          }))

      const componentIds = source.flatMap((component) => {
        const componentId = idOf(component.food)
        return componentId == null ? [] : [String(componentId)]
      })
      const byId = await perUnitByFoodId(req, [...new Set(componentIds)])

      const components = source.flatMap((component) => {
        const entry = byId.get(String(idOf(component.food)))
        if (!entry || entry.food.isCombo) return []
        const qty = component.qty ?? 0
        return [
          {
            food: { id: entry.food.id, name: entry.food.name },
            qty,
            // The contribution: five additive macros, NO netCarbs.
            macros: rowMacros(entry.perUnit, qty),
          },
        ]
      })

      const perUnit = comboPerUnit(
        food,
        source.flatMap((component) => {
          const entry = byId.get(String(idOf(component.food)))
          return entry && !entry.food.isCombo
            ? [{ food: entry.food, qty: component.qty ?? 0 }]
            : []
        }),
      )

      return json({
        id: food.id,
        name: food.name,
        isCombo: true,
        overridden,
        components,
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
      // the fixed MACRO_KEYS, so the extra key is inert to the math.
      return json(
        Object.fromEntries(
          [...byId].map(([id, entry]) => [id, { ...entry.perUnit, name: entry.food.name }]),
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
      const caloriesOnly = isCaloriesOnly(req.user as unknown as User)

      if (foodId == null) return json({ error: 'foodId is required.' }, 400)
      // MEAL_SLOT_OPTIONS is a Payload select list of { label, value }.
      if (!caloriesOnly && !MEAL_SLOT_OPTIONS.some((option) => option.value === String(mealSlot))) {
        // meal_slot is a Postgres enum: an unknown value would be a 500 from
        // the raw insert, so reject it here as a friendly 400.
        return json({ error: 'mealSlot must be one of 1 to 6.' }, 400)
      }

      let food: Food
      try {
        food = await req.payload.findByID({
          collection: 'foods',
          id: foodId as Food['id'],
          depth: 0,
          req,
          overrideAccess: false,
        })
      } catch {
        return json({ error: 'No such food.' }, 404)
      }

      // v2 AC 13: an OPTIONAL { amount, unit }. Omitting it keeps today's
      // behavior byte-for-byte (qty, defaulting to 1), so phase 2's shipped
      // caller and its tests are untouched.
      const resolved = resolveQty(body, food, 1)
      if ('error' in resolved) return json({ error: resolved.error }, resolved.status)
      const qty = resolved.qty

      const tz = await householdTz(req)
      const date = todayInHousehold(tz)

      await initTransaction(req)
      try {
        // Serialize against REGENERATION, not just against another add. The
        // upsert alone makes add-vs-add safe, but regeneration DELETEs this
        // member's unchecked rows and re-creates the template's rows under the
        // member-day lock. Without taking that same lock, an add can commit
        // between regeneration's DELETE (which cannot see the uncommitted row
        // under READ COMMITTED) and its re-create, whose duplicate guard then
        // throws and 500s the daily view. Every other writer in this file takes
        // the lock first; so does this one.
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

        const db = (
          req.payload.db as unknown as {
            sessions?: Record<string, { db: { execute: (q: unknown) => Promise<unknown> } }>
          }
        ).sessions?.[String(await req.transactionID)]?.db
        if (!db) {
          // The upsert is load-bearing; never fall through to a non-atomic path.
          throw new Error('daily/add: no transaction session for the upsert')
        }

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
        return json({ error: (error as Error).message || 'Add failed.' }, 500)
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
      if (!owned) return json({ error: 'No such row.' }, 404)
      // The invariant hook would refuse a row with both a food and a calorie
      // number too; this says what to do instead.
      if (owned.quickCalories != null) {
        return json({ error: 'A quick entry has no food to swap. Change its calories instead.' }, 400)
      }

      // The food must exist (and be readable by the member).
      let food: Food
      try {
        food = await req.payload.findByID({
          collection: 'foods',
          id: foodId as Food['id'],
          depth: 0,
          req,
          overrideAccess: false,
        })
      } catch {
        return json({ error: 'No such food.' }, 404)
      }

      // v2 AC 13: a swap MAY also set the amount, in the NEW food's units. With
      // no amount the swap preserves the row's qty exactly as it always has, so
      // every existing caller and test is unaffected.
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
            ...(isCaloriesOnly(req.user as unknown as User) ? { mealSlot: null } : {}),
          },
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json({ row })
      } catch (error) {
        const status = (error as { status?: number }).status
        // A row removed since the read above is a 404 from the own-only query
        // access; a duplicate (member, date, mealSlot, food) identity is a 400
        // from the compound-uniqueness hook.
        return json(
          { error: (error as Error).message || 'Swap failed.' },
          status === 400 ? 400 : 404,
        )
      }
    },
  },
  {
    // Change the amount on one of MY rows (v2 AC 22, AC 23). This did not exist:
    // a row took its quantity from the template and nothing could change it, so
    // real-unit entry had no home on the daily view.
    //
    // Goes through req.payload.update, NOT raw SQL. /daily/add's raw path exists
    // only because a concurrent identity-based UPSERT cannot be made atomic any
    // other way under READ COMMITTED; an amount edit is a single id-based UPDATE
    // with no such race. Going through the Local API inherits check-offs'
    // own-only update access AND the member pin for free, rather than
    // hand-rolling both - which is exactly the mistake the raw path has to be
    // careful about.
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
      if (!row) return json({ error: 'No such row.' }, 404)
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

      const foodId = idOf(row.food)
      let food: Food
      try {
        food = await req.payload.findByID({
          collection: 'foods',
          id: foodId as Food['id'],
          depth: 0,
          req,
          overrideAccess: false,
        })
      } catch {
        return json({ error: 'No such food.' }, 404)
      }

      const resolved = resolveQty(body, food)
      if ('error' in resolved) return json({ error: resolved.error }, resolved.status)

      try {
        const updated = await req.payload.update({
          collection: 'check-offs',
          id: rowId as CheckOff['id'],
          // ONLY qty. The food, the checked state, the combo override and the
          // generation stamp all stay exactly as they were: this is an amount
          // edit, not a re-plan.
          data: { qty: resolved.qty },
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json({ row: updated })
      } catch (error) {
        const status = (error as { status?: number }).status
        return json(
          { error: (error as Error).message || 'Amount edit failed.' },
          status === 400 ? 400 : 404,
        )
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
      const caloriesOnly = isCaloriesOnly(req.user as unknown as User)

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
        const status = (error as { status?: number }).status
        return json(
          { error: (error as Error).message || 'Quick entry failed.' },
          status === 400 ? 400 : 500,
        )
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
      if (!row) return json({ error: 'No such row.' }, 404)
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
        const status = (error as { status?: number }).status
        return json(
          { error: (error as Error).message || 'Quick entry edit failed.' },
          status === 400 ? 400 : 404,
        )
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
