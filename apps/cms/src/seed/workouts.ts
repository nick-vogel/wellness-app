// Workout seed import (AC 15). Run via `pnpm --filter @wellness/cms
// seed:workouts`. Idempotent: upserts by name (unique on every workout
// collection), so re-runs after fixes are safe. Day templates seed ONCE and
// are shared by the programs that reuse them (C/D weeks reuse A/B's
// templates; the scheme lives on the program). Throws on any exercise name
// that isn't in the library after canonicalization (fail loud; resolve with
// Alex and extend the alias map in workout-names.ts). System-level Local API
// on purpose, matching the other seeds: Alex-as-operator work.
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

// --- categories -------------------------------------------------------------
let categoriesCreated = 0
const categoryIdByName = new Map<string, number>()
for (const category of parsed.categories) {
  const existing = await payload.find({
    collection: 'exercise-categories',
    where: { name: { equals: category.name } },
    limit: 1,
    depth: 0,
  })
  if (existing.docs.length > 0) {
    categoryIdByName.set(category.name, existing.docs[0].id)
    continue
  }
  const created = await payload.create({
    collection: 'exercise-categories',
    data: { name: category.name },
  })
  categoryIdByName.set(category.name, created.id)
  categoriesCreated++
}

// --- exercises ---------------------------------------------------------------
let exercisesCreated = 0
let exercisesUpdated = 0
let exercisesUnchanged = 0
const exerciseIdByName = new Map<string, number>()
for (const category of parsed.categories) {
  const categoryId = categoryIdByName.get(category.name)!
  for (const name of category.exercises) {
    const existing = await payload.find({
      collection: 'exercises',
      where: { name: { equals: name } },
      limit: 1,
      depth: 0,
    })
    if (existing.docs.length === 0) {
      const created = await payload.create({
        collection: 'exercises',
        data: { name, category: categoryId },
      })
      exerciseIdByName.set(name, created.id)
      exercisesCreated++
      continue
    }
    const doc = existing.docs[0]
    exerciseIdByName.set(name, doc.id)
    const storedCategory = typeof doc.category === 'object' ? doc.category.id : doc.category
    if (storedCategory !== categoryId) {
      await payload.update({ collection: 'exercises', id: doc.id, data: { category: categoryId } })
      exercisesUpdated++
    } else {
      exercisesUnchanged++
    }
  }
}

const requireExercise = (name: string, where: string): number => {
  const id = exerciseIdByName.get(name)
  if (id === undefined) {
    throw new Error(
      `${where}: exercise "${name}" not in the Sheet1 library after canonicalization. ` +
        `Resolve with Alex and extend the alias map in workout-names.ts.`,
    )
  }
  return id
}

// --- day templates (seeded once; exercise order preserved) -------------------
let templatesCreated = 0
let templatesUpdated = 0
let templatesUnchanged = 0
const templateIdByName = new Map<string, number>()
const templateSummary: string[] = []
for (const template of parsed.dayTemplates) {
  const exercises = template.exercises.map((name) => ({
    exercise: requireExercise(name, `Sheet1 day template "${template.name}"`),
  }))
  const existing = await payload.find({
    collection: 'workout-day-templates',
    where: { name: { equals: template.name } },
    limit: 1,
    depth: 0,
  })
  if (existing.docs.length === 0) {
    const created = await payload.create({
      collection: 'workout-day-templates',
      data: { name: template.name, exercises },
    })
    templateIdByName.set(template.name, created.id)
    templatesCreated++
  } else {
    const doc = existing.docs[0]
    templateIdByName.set(template.name, doc.id)
    const stored = (doc.exercises ?? []).map((row) =>
      typeof row.exercise === 'object' ? row.exercise.id : row.exercise,
    )
    const incoming = exercises.map((row) => row.exercise)
    if (JSON.stringify(stored) !== JSON.stringify(incoming)) {
      await payload.update({
        collection: 'workout-day-templates',
        id: doc.id,
        data: { exercises },
      })
      templatesUpdated++
    } else {
      templatesUnchanged++
    }
  }
  templateSummary.push(`  ${template.name}: ${template.exercises.length} exercises`)
}

// --- week programs -----------------------------------------------------------
let programsCreated = 0
let programsUpdated = 0
let programsUnchanged = 0
const programSummary: string[] = []
for (const program of parsed.programs) {
  const days = program.days.map((day) => {
    const templateId = templateIdByName.get(day.templateName)
    if (templateId === undefined) {
      throw new Error(
        `Sheet2 program "${program.name}": day template "${day.templateName}" is not on Sheet1.`,
      )
    }
    // Sheet2 repeats each template's exercises; a mismatch against Sheet1's
    // definition is name drift between the sheets - fail loud, never guess.
    const canonical = parsed.dayTemplates.find((t) => t.name === day.templateName)!
    if (JSON.stringify(canonical.exercises) !== JSON.stringify(day.exercises)) {
      throw new Error(
        `Sheet2 program "${program.name}" / "${day.templateName}": exercises differ from ` +
          `Sheet1's template definition (Sheet1: ${canonical.exercises.join(', ')} | ` +
          `Sheet2: ${day.exercises.join(', ')}). Resolve with Alex.`,
      )
    }
    return { day: templateId }
  })

  const existing = await payload.find({
    collection: 'week-programs',
    where: { name: { equals: program.name } },
    limit: 1,
    depth: 0,
  })
  if (existing.docs.length === 0) {
    await payload.create({
      collection: 'week-programs',
      data: { name: program.name, days, scheme: program.scheme },
    })
    programsCreated++
  } else {
    const doc = existing.docs[0]
    const storedDays = (doc.days ?? []).map((row) =>
      typeof row.day === 'object' ? row.day.id : row.day,
    )
    const incomingDays = days.map((row) => row.day)
    const changed =
      JSON.stringify(storedDays) !== JSON.stringify(incomingDays) ||
      doc.scheme?.sets !== program.scheme.sets ||
      doc.scheme?.reps !== program.scheme.reps
    if (changed) {
      await payload.update({
        collection: 'week-programs',
        id: doc.id,
        data: { days, scheme: program.scheme },
      })
      programsUpdated++
    } else {
      programsUnchanged++
    }
  }
  programSummary.push(
    `  ${program.name}: ${program.days.map((d) => d.templateName).join(', ')} @ ` +
      `${program.scheme.sets}x${program.scheme.reps}`,
  )
}

// --- cardio extras (2026-07-09 request; not in the spreadsheet) --------------
// Walk and run log distance + time and are loggable ad hoc, outside any
// program. Same idempotent upsert shape as the sheet-driven imports.
const CARDIO_CATEGORY = 'Cardio'
const CARDIO_EXERCISES = ['Walk', 'Run']
let cardioCreated = 0

const existingCardioCategory = await payload.find({
  collection: 'exercise-categories',
  where: { name: { equals: CARDIO_CATEGORY } },
  limit: 1,
  depth: 0,
})
const cardioCategoryId =
  existingCardioCategory.docs[0]?.id ??
  (await payload.create({ collection: 'exercise-categories', data: { name: CARDIO_CATEGORY } }))
    .id
for (const name of CARDIO_EXERCISES) {
  const existing = await payload.find({
    collection: 'exercises',
    where: { name: { equals: name } },
    limit: 1,
    depth: 0,
  })
  if (existing.docs.length === 0) {
    await payload.create({
      collection: 'exercises',
      data: { name, category: cardioCategoryId, kind: 'cardio' },
    })
    cardioCreated++
  } else if (existing.docs[0].kind !== 'cardio') {
    await payload.update({
      collection: 'exercises',
      id: existing.docs[0].id,
      data: { kind: 'cardio', category: cardioCategoryId },
    })
  }
}

// --- summary (eyeball confirmation surface) ----------------------------------
const libraryCount = parsed.categories.reduce((sum, c) => sum + c.exercises.length, 0)
console.log('=== workout seed summary ===')
console.log(
  `categories: ${parsed.categories.length} in sheet (${categoriesCreated} created this run)`,
)
console.log(
  `exercises: ${libraryCount} in library (${exercisesCreated} created, ` +
    `${exercisesUpdated} updated, ${exercisesUnchanged} unchanged)`,
)
console.log(`day templates: ${parsed.dayTemplates.length} in sheet (${templatesCreated} created, ` +
  `${templatesUpdated} updated, ${templatesUnchanged} unchanged)`)
templateSummary.forEach((line) => console.log(line))
console.log(`week programs: ${parsed.programs.length} in sheet (${programsCreated} created, ` +
  `${programsUpdated} updated, ${programsUnchanged} unchanged)`)
programSummary.forEach((line) => console.log(line))
console.log('alias applied: "BB Squat" -> "BB Back Squat" (confirmed 2026-07-09)')
console.log(
  `cardio extras: ${CARDIO_CATEGORY} category with ${CARDIO_EXERCISES.join(', ')} ` +
    `(${cardioCreated} created this run)`,
)

process.exit(0)
