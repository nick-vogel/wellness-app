// Operator command: fill in `gramsPerServing` from the food's name, once.
// Usage: pnpm --filter @wellness/cms backfill:grams
//
// Takes NO arguments on purpose. `payload run` rebuilds process.argv from
// minimist positionals only, so a `--dry-run` flag would silently never arrive
// (see issue-enrollment.ts). Instead the script is simply SAFE TO RE-RUN: it
// skips any food that already has a weight, so a second run is a no-op and can
// never clobber a value someone typed by hand.
//
// The work itself lives in lib/backfillGrams.ts so it can be exercised by an
// int test rather than only in production. See that file and
// lib/parseServingWeight.ts for why ounce names are never auto-converted.
import { getPayload } from 'payload'
import config from '@payload-config'

import { backfillGrams } from '../lib/backfillGrams'

const payload = await getPayload({ config })
const report = await backfillGrams(payload)

const list = (title: string, items: string[]) => {
  console.log(`\n${title}: ${items.length}`)
  for (const item of items) console.log(`  ${item}`)
}

console.log('=== backfill gramsPerServing ===')
list(
  'SET from the name',
  report.set.map((f) => `${f.name} -> ${f.grams} g`),
)
list(
  'AMBIGUOUS, left empty ON PURPOSE (set by hand if you want them)',
  report.ambiguous.map((f) => `${f.name} (${f.reason})`),
)
list('No weight in the name, servings-only (correct)', report.noWeight)
list('Combos, skipped', report.combos)
list(
  'Already had a weight, untouched',
  report.alreadySet.map((f) => `${f.name} -> ${f.grams} g`),
)
if (report.failed.length) {
  list(
    'FAILED',
    report.failed.map((f) => `${f.name}: ${f.error}`),
  )
}

console.log(
  `\n${report.set.length} set, ${report.ambiguous.length} left ambiguous, ${report.noWeight.length} servings-only, ${report.combos.length} combos, ${report.alreadySet.length} already set, ${report.failed.length} failed.`,
)
if (report.failed.length) process.exit(1)
