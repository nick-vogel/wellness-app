// AC 8 spot-check: for every (member, dinner, gate) triple, print the
// imported template rows next to the sheet's column group parsed fresh from
// the xlsx, and diff them at the per-ingredient row level (multi-food slots
// = N flat rows; blank-qty sheet rows compare as qty 0). Run via
// `pnpm --filter @wellness/cms verify:nutrition`. Exits nonzero on any diff.
import path from 'path'

import { getPayload } from 'payload'
import config from '@payload-config'

import { parseNutritionWorkbook } from './nutrition-parser'
import { describeSeedDataDir, loadMembers, resolveSeedDataDir } from './seed-data'

const dataDir = resolveSeedDataDir()
const WORKBOOK = path.join(dataDir.dir, 'Nutrition.xlsx')
const GATING_FOOD_NAME = 'Protein oats (48g)'

type RowTuple = { slot: string; food: string; qty: number }
const fmt = (row: RowTuple) => `Meal ${row.slot} | ${row.food} | qty ${row.qty}`

const { members } = loadMembers(dataDir)
const parsed = parseNutritionWorkbook(WORKBOOK, members)
console.log(`seed data: ${describeSeedDataDir(dataDir)}`)
const payload = await getPayload({ config })

const memberIds = new Map<string, number>()
for (const member of members) {
  const found = await payload.find({
    collection: 'users',
    where: { email: { equals: member.email } },
    limit: 1,
  })
  if (found.docs.length === 0) throw new Error(`Member ${member.email} not found.`)
  memberIds.set(member.name, found.docs[0].id)
}

// Every dinner on every member's sheets.
const SPOT_CHECKS = parsed.sheets.flatMap((sheet) =>
  sheet.dinners.map((dinner) => ({ member: sheet.member, sheet, sheetDinner: dinner })),
)

let checkedDays = 0
let cleanDays = 0
const failures: string[] = []

for (const { member, sheet, sheetDinner } of SPOT_CHECKS) {
  const check = { member, dinner: sheetDinner.name.toLowerCase() }
  const expected: RowTuple[] = sheetDinner.rows.map((row) => ({
    slot: row.mealSlot,
    food: row.food,
    qty: row.qty,
  }))

  const dinnersFound = await payload.find({
    collection: 'dinners',
    where: { name: { like: check.dinner } },
    limit: 5,
    depth: 0,
  })
  const dinnerDoc = dinnersFound.docs.find((d) => d.name.toLowerCase() === check.dinner)
  if (!dinnerDoc) {
    failures.push(`${check.member} / ${check.dinner}: dinner missing from the database`)
    continue
  }

  const templates = await payload.find({
    collection: 'meal-day-templates',
    where: {
      and: [
        { member: { equals: memberIds.get(check.member)! } },
        { dinner: { equals: dinnerDoc.id } },
        { withGate: { equals: sheet.withGate } },
      ],
    },
    limit: 1,
    depth: 1,
  })
  const label = `${check.member} / ${dinnerDoc.name} / ${sheet.withGate ? 'WITH' : 'WITHOUT'} oatmeal (sheet "${sheet.sheetName}")`
  checkedDays++
  if (templates.docs.length === 0) {
    failures.push(`${label}: template missing from the database`)
    continue
  }
  const actual: RowTuple[] = (templates.docs[0].rows ?? []).map((row) => ({
    slot: row.mealSlot,
    food: typeof row.food === 'object' ? row.food.name : String(row.food),
    qty: row.qty,
  }))

  const width = Math.max(...expected.map((r) => fmt(r).length), 30)
  console.log(`\n=== ${label} ===`)
  console.log(`${'SHEET'.padEnd(width)}  DATABASE`)
  const len = Math.max(expected.length, actual.length)
  let mismatches = 0
  for (let i = 0; i < len; i++) {
    const sheetRow = expected[i] ? fmt(expected[i]) : '(no row)'
    const dbRow = actual[i] ? fmt(actual[i]) : '(no row)'
    const same = sheetRow === dbRow
    if (!same) mismatches++
    console.log(`${sheetRow.padEnd(width)}  ${dbRow}${same ? '' : '   <-- MISMATCH'}`)
  }
  if (mismatches === 0) {
    cleanDays++
    console.log(`diff-clean (${expected.length} rows)`)
  } else {
    failures.push(`${label}: ${mismatches} mismatched rows`)
  }
}

// Gating flag: exactly one flagged food, and it is the oatmeal food.
const flagged = await payload.find({
  collection: 'foods',
  where: { isGatingFood: { equals: true } },
  depth: 0,
})
const flagOk = flagged.docs.length === 1 && flagged.docs[0].name === GATING_FOOD_NAME
if (!flagOk) {
  failures.push(
    `gating flag check: expected exactly ["${GATING_FOOD_NAME}"], got [${flagged.docs.map((d) => `"${d.name}"`).join(', ')}]`,
  )
}

console.log('\n=== verify-nutrition summary ===')
console.log(`resolved days checked: ${checkedDays}, diff-clean: ${cleanDays}`)
console.log(
  `gating flag: ${flagOk ? `exactly one, on "${GATING_FOOD_NAME}"` : 'WRONG, see failures'}`,
)
if (failures.length > 0) {
  console.log(`FAILURES (${failures.length}):`)
  failures.forEach((f) => console.log(`  ${f}`))
  process.exit(1)
}
console.log('all spot-checks diff-clean')
process.exit(0)
