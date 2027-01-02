// Diffs the imported workout data against a fresh parse of Workout Plans.xlsx:
// the library, every day template and every week program. Each program's days
// are compared by template id, so programs that share a template are proved to
// share the one document. An edit made in the app shows as a mismatch. Run via
// `pnpm --filter @wellness/cms verify:workouts`. Exits nonzero on any diff.
import path from 'path'

import { getPayload } from 'payload'
import config from '@payload-config'

import { findByName } from './lookup'
import { describeSeedDataDir, resolveSeedDataDir } from './seed-data'
import { parseWorkoutWorkbook } from './workouts-parser'

const dataDir = resolveSeedDataDir()
const WORKBOOK = path.join(dataDir.dir, 'Workout Plans.xlsx')
console.log(`seed data: ${describeSeedDataDir(dataDir)}`)

const parsed = parseWorkoutWorkbook(WORKBOOK)
const payload = await getPayload({ config })

const failures: string[] = []
let checks = 0
const check = (label: string, ok: boolean, detail?: string) => {
  checks++
  if (ok) {
    console.log(`  ok: ${label}`)
  } else {
    failures.push(`${label}${detail ? ` - ${detail}` : ''}`)
    console.log(`  FAIL: ${label}${detail ? ` - ${detail}` : ''}`)
  }
}

const exerciseNameById = new Map<number, string>()
const exerciseCategoryById = new Map<number, number>()
const allExercises = await payload.find({ collection: 'exercises', limit: 1000, depth: 0 })
for (const doc of allExercises.docs) {
  exerciseNameById.set(doc.id, doc.name)
  exerciseCategoryById.set(
    doc.id,
    typeof doc.category === 'object' ? doc.category.id : doc.category,
  )
}
const exerciseIdByName = new Map(
  [...exerciseNameById.entries()].map(([id, name]) => [name, id]),
)
console.log('categories and their exercises:')
for (const category of parsed.categories) {
  const categoryId = (await findByName(payload, 'exercise-categories', category.name))?.id
  check(`category "${category.name}" exists`, categoryId !== undefined)
  for (const name of category.exercises) {
    const id = exerciseIdByName.get(name)
    check(
      `exercise "${name}" exists under "${category.name}"`,
      id !== undefined && exerciseCategoryById.get(id) === categoryId,
    )
  }
}

console.log('day templates (exercises, order):')
const templateIdByName = new Map<string, number>()
for (const template of parsed.dayTemplates) {
  const doc = await findByName(payload, 'workout-day-templates', template.name)
  if (!doc) {
    check(`day template "${template.name}" exists`, false)
    continue
  }
  templateIdByName.set(template.name, doc.id)
  const stored = (doc.exercises ?? []).map((row) =>
    exerciseNameById.get(typeof row.exercise === 'object' ? row.exercise.id : row.exercise),
  )
  check(
    `day template "${template.name}" matches the sheet (order included)`,
    JSON.stringify(stored) === JSON.stringify(template.exercises),
    `db: [${stored.join(', ')}] sheet: [${template.exercises.join(', ')}]`,
  )
}

console.log('week programs (days, order, scheme):')
for (const program of parsed.programs) {
  const doc = await findByName(payload, 'week-programs', program.name)
  if (!doc) {
    check(`week program "${program.name}" exists`, false)
    continue
  }
  const storedDays = (doc.days ?? []).map((row) =>
    typeof row.day === 'object' ? row.day.id : row.day,
  )
  const expectedDays = program.days.map((day) => templateIdByName.get(day.templateName))
  check(
    `program "${program.name}" day list matches the sheet (order included)`,
    JSON.stringify(storedDays) === JSON.stringify(expectedDays),
  )
  check(
    `program "${program.name}" scheme is ${program.scheme.sets}x${program.scheme.reps}`,
    doc.scheme?.sets === program.scheme.sets && doc.scheme?.reps === program.scheme.reps,
  )
}

console.log('cardio extras:')
for (const name of ['Walk', 'Run']) {
  const exercise = await findByName(payload, 'exercises', name)
  check(`cardio exercise "${name}" exists with kind cardio`, exercise?.kind === 'cardio')
}

console.log(`=== verify-workouts: ${checks - failures.length}/${checks} checks clean ===`)
if (failures.length > 0) {
  console.error(`${failures.length} mismatch(es):`)
  failures.forEach((f) => console.error(`  ${f}`))
  process.exit(1)
}
process.exit(0)
