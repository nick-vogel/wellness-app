// AC 15 spot-check: diff the imported workout data against a FRESH parse of
// Workout Plans.xlsx (same canonicalization module as the seed, so no false
// mismatches). Covers all six day templates and all four week programs -
// stronger than the gate's 2+2 floor - and explicitly proves the
// shared-template case: "A Legs" under "A week 5x5" and "C week 3x8-12" must
// reference the SAME template doc while the schemes differ. Run via
// `pnpm --filter @wellness/cms verify:workouts`. Exits nonzero on any diff.
import path from 'path'

import { getPayload } from 'payload'
import config from '@payload-config'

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

// --- categories + library ----------------------------------------------------
console.log('categories:')
for (const category of parsed.categories) {
  const found = await payload.find({
    collection: 'exercise-categories',
    where: { name: { equals: category.name } },
    limit: 1,
    depth: 0,
  })
  check(`category "${category.name}" exists`, found.docs.length === 1)
}

console.log('exercise library:')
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
for (const category of parsed.categories) {
  const categoryDoc = await payload.find({
    collection: 'exercise-categories',
    where: { name: { equals: category.name } },
    limit: 1,
    depth: 0,
  })
  const categoryId = categoryDoc.docs[0]?.id
  for (const name of category.exercises) {
    const id = exerciseIdByName.get(name)
    check(
      `exercise "${name}" exists under "${category.name}"`,
      id !== undefined && exerciseCategoryById.get(id) === categoryId,
    )
  }
}

// --- day templates: exercises AND order --------------------------------------
console.log('day templates (exercises, order):')
const templateIdByName = new Map<string, number>()
for (const template of parsed.dayTemplates) {
  const found = await payload.find({
    collection: 'workout-day-templates',
    where: { name: { equals: template.name } },
    limit: 1,
    depth: 0,
  })
  if (found.docs.length === 0) {
    check(`day template "${template.name}" exists`, false)
    continue
  }
  const doc = found.docs[0]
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

// --- week programs: day lists (order) AND scheme ------------------------------
console.log('week programs (days, order, scheme):')
const programDocByName = new Map<string, { days: number[]; sets?: number; reps?: string }>()
for (const program of parsed.programs) {
  const found = await payload.find({
    collection: 'week-programs',
    where: { name: { equals: program.name } },
    limit: 1,
    depth: 0,
  })
  if (found.docs.length === 0) {
    check(`week program "${program.name}" exists`, false)
    continue
  }
  const doc = found.docs[0]
  const storedDays = (doc.days ?? []).map((row) =>
    typeof row.day === 'object' ? row.day.id : row.day,
  )
  programDocByName.set(program.name, {
    days: storedDays,
    sets: doc.scheme?.sets,
    reps: doc.scheme?.reps,
  })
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

// --- the shared-template proof (gate requirement) ------------------------------
console.log('shared template under two programs:')
const aWeek = programDocByName.get('A week 5x5')
const cWeek = programDocByName.get('C week 3x8-12')
const aLegsId = templateIdByName.get('A Legs')
check(
  '"A Legs" is the SAME doc in "A week 5x5" and "C week 3x8-12"',
  aWeek !== undefined &&
    cWeek !== undefined &&
    aLegsId !== undefined &&
    aWeek.days.includes(aLegsId) &&
    cWeek.days.includes(aLegsId),
)
check(
  'the two programs carry DIFFERENT schemes (per-program, not per-template)',
  aWeek?.sets === 5 && aWeek?.reps === '5' && cWeek?.sets === 3 && cWeek?.reps === '8-12',
)

// --- cardio extras ------------------------------------------------------------
console.log('cardio extras:')
for (const name of ['Walk', 'Run']) {
  const found = await payload.find({
    collection: 'exercises',
    where: { name: { equals: name } },
    limit: 1,
    depth: 0,
  })
  check(`cardio exercise "${name}" exists with kind cardio`, found.docs[0]?.kind === 'cardio')
}

// --- result -------------------------------------------------------------------
console.log(`=== verify-workouts: ${checks - failures.length}/${checks} checks clean ===`)
if (failures.length > 0) {
  console.error(`${failures.length} mismatch(es):`)
  failures.forEach((f) => console.error(`  ${f}`))
  process.exit(1)
}
process.exit(0)
