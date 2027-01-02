// Nutrition seed import. Run via `pnpm --filter @wellness/cms seed:nutrition`.
// A rerun creates what the folder has not delivered before and overwrites
// nothing (seed-run.ts); SEED_OVERWRITE=1 puts the workbook's values back.
import path from 'path'

import { getPayload } from 'payload'
import config from '@payload-config'

import { importNutrition } from './import-nutrition'
import { parseNutritionWorkbook } from './nutrition-parser'
import {
  describeSeedDataDir,
  loadMembers,
  OVERWRITE_NOTICE,
  resolveSeedDataDir,
  seedOverwrites,
  seedSource,
} from './seed-data'
import { oneSeedAtATime, startSeedRun } from './seed-run'

const dataDir = resolveSeedDataDir()
const { members, file: membersFile } = loadMembers(dataDir)
const overwrite = seedOverwrites()
const parsed = parseNutritionWorkbook(path.join(dataDir.dir, 'Nutrition.xlsx'), members)

console.log('=== nutrition seed summary ===')
console.log(`seed data: ${describeSeedDataDir(dataDir)}`)
if (overwrite) console.log(OVERWRITE_NOTICE)

const payload = await getPayload({ config })
const summary = await oneSeedAtATime(payload, async () => {
  const run = await startSeedRun(payload, seedSource(dataDir), overwrite)
  return importNutrition(run, parsed, members, membersFile)
})
summary.forEach((line) => console.log(line))

console.log('sheets (the oatmeal one is found by its food):')
for (const sheet of parsed.sheets) {
  console.log(
    `  ${sheet.sheetName} -> ${sheet.member}, ${sheet.withGate ? 'WITH' : 'WITHOUT'} oatmeal: ` +
      `${sheet.dinners.length} dinners`,
  )
}
parsed.skippedSheets.forEach((name) => console.log(`skipped sheet: "${name}" (no member names it)`))

const rowsWhere = (flag: 'blankQty' | 'carriedSlot') =>
  parsed.sheets.flatMap((sheet) =>
    sheet.dinners.flatMap((dinner) =>
      dinner.rows
        .filter((row) => row[flag])
        .map((row) => `${sheet.sheetName} / ${dinner.name} / Meal ${row.mealSlot}: "${row.food}"`),
    ),
  )
const printList = (title: string, lines: string[]) => {
  console.log(`${title} (${lines.length}):`)
  lines.forEach((line) => console.log(`  ${line}`))
}
printList('blank-qty rows, read as qty 0', rowsWhere('blankQty'))
printList(
  'carried-forward slot rows (label blank in sheet, counted by its formulas)',
  rowsWhere('carriedSlot'),
)
if (parsed.warnings.length > 0) printList('parser warnings', parsed.warnings)

process.exit(0)
