// Workout seed import. Run via `pnpm --filter @wellness/cms seed:workouts`.
// A rerun creates what the folder has not delivered before and overwrites
// nothing (seed-run.ts); SEED_OVERWRITE=1 puts the workbook's values back.
import path from 'path'

import { getPayload } from 'payload'
import config from '@payload-config'

import { CARDIO_SOURCE, importCardio, importWorkouts } from './import-workouts'
import {
  describeSeedDataDir,
  OVERWRITE_NOTICE,
  resolveSeedDataDir,
  seedOverwrites,
  seedSource,
} from './seed-data'
import { oneSeedAtATime, startSeedRun } from './seed-run'
import { parseWorkoutWorkbook } from './workouts-parser'

const dataDir = resolveSeedDataDir()
const overwrite = seedOverwrites()
const parsed = parseWorkoutWorkbook(path.join(dataDir.dir, 'Workout Plans.xlsx'))

console.log('=== workout seed summary ===')
console.log(`seed data: ${describeSeedDataDir(dataDir)}`)
if (overwrite) console.log(OVERWRITE_NOTICE)

const payload = await getPayload({ config })
const workbookExercises = new Set(parsed.categories.flatMap((category) => category.exercises))
const summary = await oneSeedAtATime(payload, async () => [
  ...(await importWorkouts(await startSeedRun(payload, seedSource(dataDir), overwrite), parsed)),
  ...(await importCardio(await startSeedRun(payload, CARDIO_SOURCE, overwrite), workbookExercises)),
])
summary.forEach((line) => console.log(line))

console.log('in the workbook:')
parsed.dayTemplates.forEach((template) =>
  console.log(`  ${template.name}: ${template.exercises.length} exercises`),
)
parsed.programs.forEach(({ name, days, scheme }) =>
  console.log(
    `  ${name}: ${days.map((d) => d.templateName).join(', ')} @ ${scheme.sets}x${scheme.reps}`,
  ),
)

process.exit(0)
