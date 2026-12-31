// Nutrition seed import. Run via `pnpm --filter @wellness/cms seed:nutrition`.
// Idempotent: upserts by natural key (food name, dinner name, (member,
// dinner, gate) for templates), so re-runs after fixes are safe. Ignores the
// sheets' denormalized macro copies and row-1 delta rows (computed live by
// lib/macros). System-level Local API on purpose, matching seed:users: the
// seed is operator work, not a user-scoped request.
import path from 'path'

import { getPayload } from 'payload'
import config from '@payload-config'

import { parseNutritionWorkbook } from './nutrition-parser'
import { describeSeedDataDir, loadMembers, resolveSeedDataDir } from './seed-data'

const dataDir = resolveSeedDataDir()
const WORKBOOK = path.join(dataDir.dir, 'Nutrition.xlsx')
const { members, file: membersFile } = loadMembers(dataDir)

// Gating flag target (seed-mapping confirmation 5): the sheet's only oat
// food. The daily question text derives from the stored name at runtime.
const GATING_FOOD_NAME = 'Protein oats (48g)'

// Seed-mapping answer 4 (2026-07-08): a member with macroTargets in
// members.json is seeded with those; the one member without takes the
// targets written in Sheet1 L2/N2.
//
// `macroTargets.carbs` is a NET-carb figure app-wide (see comparisonBasis in
// apps/cms/src/endpoints/daily.ts, 2026-07-16): the daily view compares this
// target against net carbs, not gross. The sheet's carbs figure carries no
// net-or-gross label, so it is re-flagged on every seed run until confirmed.
const parsed = parseNutritionWorkbook(WORKBOOK, members)
const fromSheet = members.filter((member) => !member.macroTargets)
if (fromSheet.length > 1) {
  throw new Error(
    `Sheet1 L2/N2 holds one set of targets, but ${fromSheet.map((m) => m.name).join(', ')} ` +
      `have none in ${membersFile}. Give all but one of them macroTargets. Refusing to guess.`,
  )
}
if (fromSheet.length === 1 && !parsed.sheetTargets) {
  throw new Error(
    `${fromSheet[0].name} has no macroTargets in ${membersFile}, and Sheet1 L2/N2 is empty.`,
  )
}
const targetsFor = (member: (typeof members)[number]) =>
  member.macroTargets ?? parsed.sheetTargets!

const payload = await getPayload({ config })

// --- members (must exist; seed:users is the only account source) ---------
const memberIds = new Map<string, number>()
for (const member of members) {
  const found = await payload.find({
    collection: 'users',
    where: { email: { equals: member.email } },
    limit: 1,
  })
  if (found.docs.length === 0) {
    throw new Error(`Member ${member.email} not found. Run seed:users first.`)
  }
  memberIds.set(member.name, found.docs[0].id)
}

// --- foods ----------------------------------------------------------------
let foodsCreated = 0
let foodsUpdated = 0
let foodsUnchanged = 0
const foodIdByName = new Map<string, number>()

for (const food of parsed.foods) {
  const macros = {
    calories: food.calories,
    protein: food.protein,
    carbs: food.carbs,
    fat: food.fat,
    fiber: food.fiber,
  }
  const existing = await payload.find({
    collection: 'foods',
    where: { name: { equals: food.name } },
    limit: 1,
    depth: 0,
  })
  if (existing.docs.length === 0) {
    const created = await payload.create({
      collection: 'foods',
      data: { name: food.name, macros },
    })
    foodIdByName.set(food.name, created.id)
    foodsCreated++
    continue
  }
  const doc = existing.docs[0]
  foodIdByName.set(food.name, doc.id)
  const stored = doc.macros
  const changed = (Object.keys(macros) as (keyof typeof macros)[]).some(
    (key) => (stored?.[key] ?? 0) !== macros[key],
  )
  if (changed) {
    await payload.update({ collection: 'foods', id: doc.id, data: { macros } })
    foodsUpdated++
  } else {
    foodsUnchanged++
  }
}

// --- gating flag -----------------------------------------------------------
const gatingId = foodIdByName.get(GATING_FOOD_NAME)
if (gatingId === undefined) {
  throw new Error(`Gating food "${GATING_FOOD_NAME}" was not in the imported foods.`)
}
const flagged = await payload.find({
  collection: 'foods',
  where: { isGatingFood: { equals: true } },
  limit: 2,
  depth: 0,
})
if (flagged.docs.length === 0 || String(flagged.docs[0].id) !== String(gatingId)) {
  for (const doc of flagged.docs) {
    await payload.update({ collection: 'foods', id: doc.id, data: { isGatingFood: false } })
  }
  await payload.update({ collection: 'foods', id: gatingId, data: { isGatingFood: true } })
}

// --- macro targets ----------------------------------------------------------
for (const member of members) {
  await payload.update({
    collection: 'users',
    id: memberIds.get(member.name)!,
    data: { macroTargets: targetsFor(member) },
  })
}

// --- dinners (household-shared; names normalized case-insensitively so one
// sheet's "Turkey Burgers" and another's "Turkey burgers" are ONE dinner) ---
const dinnerIdByKey = new Map<string, number>()
let dinnersCreated = 0
const dinnerKey = (name: string) => name.toLowerCase()

// Load every existing dinner once and match case-insensitively in memory:
// exact, no substring surprises, no pagination edge (household scale).
const existingDinners = await payload.find({ collection: 'dinners', limit: 1000, depth: 0 })
for (const doc of existingDinners.docs) dinnerIdByKey.set(dinnerKey(doc.name), doc.id)

for (const sheet of parsed.sheets) {
  for (const dinner of sheet.dinners) {
    const key = dinnerKey(dinner.name)
    if (dinnerIdByKey.has(key)) continue
    const created = await payload.create({ collection: 'dinners', data: { name: dinner.name } })
    dinnerIdByKey.set(key, created.id)
    dinnersCreated++
  }
}

// --- day templates ----------------------------------------------------------
let templatesCreated = 0
let templatesUpdated = 0
const templateCounts: string[] = []
const blankQtyRows: string[] = []
const carriedSlotRows: string[] = []

for (const sheet of parsed.sheets) {
  let sheetTemplates = 0
  for (const dinner of sheet.dinners) {
    const rows = dinner.rows.map((row) => {
      const food = foodIdByName.get(row.food)
      if (food === undefined) {
        throw new Error(`${sheet.sheetName} / ${dinner.name}: food "${row.food}" not in Sheet1.`)
      }
      const where = `${sheet.sheetName} / ${dinner.name} / Meal ${row.mealSlot}: "${row.food}"`
      if (row.blankQty) blankQtyRows.push(where)
      if (row.carriedSlot) carriedSlotRows.push(where)
      return { mealSlot: row.mealSlot, food, qty: row.qty }
    })

    const dinnerId = dinnerIdByKey.get(dinnerKey(dinner.name))!
    const existing = await payload.find({
      collection: 'meal-day-templates',
      where: {
        and: [
          { member: { equals: memberIds.get(sheet.member)! } },
          { dinner: { equals: dinnerId } },
          { withGate: { equals: sheet.withGate } },
        ],
      },
      limit: 1,
      depth: 0,
    })
    if (existing.docs.length > 0) {
      await payload.update({
        collection: 'meal-day-templates',
        id: existing.docs[0].id,
        data: { rows },
      })
      templatesUpdated++
    } else {
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: memberIds.get(sheet.member)!,
          dinner: dinnerId,
          withGate: sheet.withGate,
          rows,
        },
      })
      templatesCreated++
    }
    sheetTemplates++
  }
  templateCounts.push(
    `  ${sheet.sheetName} -> ${sheet.member}, ${sheet.withGate ? 'WITH' : 'WITHOUT'} oatmeal: ${sheetTemplates} templates`,
  )
}

// --- summary (eyeball confirmation surface) ---------------------------------
console.log('=== nutrition seed summary ===')
console.log(`seed data: ${describeSeedDataDir(dataDir)}`)
console.log(`foods: ${foodsCreated} created, ${foodsUpdated} updated, ${foodsUnchanged} unchanged`)
console.log(`gating flag on: "${GATING_FOOD_NAME}"`)
console.log(`dinners: ${dinnerIdByKey.size} total (${dinnersCreated} created this run)`)
console.log('gate mapping (empirical, per the oatmeal probe):')
templateCounts.forEach((line) => console.log(line))
console.log(`templates: ${templatesCreated} created, ${templatesUpdated} updated`)
console.log('macro targets:')
for (const member of members) {
  const source = member.macroTargets ? `from ${membersFile}` : 'parsed from Sheet1 L2/N2'
  console.log(`  ${member.name} (${source}): ${JSON.stringify(targetsFor(member))}`)
}
if (fromSheet.length === 1) {
  console.log(`  WARNING: ${fromSheet[0].name}'s carbs figure above is UNCONFIRMED net vs. gross - the sheet`)
  console.log("  carries no such label. Confirm it before trusting it against the app's")
  console.log('  net-carb comparison (see daily.ts comparisonBasis).')
}
console.log(`  (Sheet1 L1 raw note, NOT used: ${JSON.stringify(parsed.targetNoteRaw)})`)
parsed.skippedSheets.forEach((name) => console.log(`skipped sheet: "${name}" (no member names it)`))
console.log(`blank-qty rows imported as qty 0 (${blankQtyRows.length}):`)
blankQtyRows.forEach((line) => console.log(`  ${line}`))
console.log(`carried-forward slot rows (label blank in sheet, counted by its formulas) (${carriedSlotRows.length}):`)
carriedSlotRows.forEach((line) => console.log(`  ${line}`))
if (parsed.warnings.length > 0) {
  console.log(`parser warnings (${parsed.warnings.length}):`)
  parsed.warnings.forEach((w) => console.log(`  ${w}`))
}

process.exit(0)
