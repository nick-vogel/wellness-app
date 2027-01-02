// Writes a parsed Workout Plans.xlsx to the database, by the rule in
// seed-run.ts, with every item keyed by its name. Day templates are shared by
// the programs that reuse them (C/D weeks reuse A/B's templates; the scheme
// lives on the program). System-level Local API on purpose: the seed is
// operator work, not a user-scoped request.
import { findByName } from './lookup'
import { SeedItems, type SeedRun } from './seed-run'
import type { ParsedWorkoutWorkbook } from './workouts-parser'

const idOf = (value: number | { id: number }): number =>
  typeof value === 'object' ? value.id : value

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

// Fails on any name that doesn't resolve, before the first write: a template
// or program must never quietly lose an exercise.
const checkNames = ({ categories, dayTemplates, programs }: ParsedWorkoutWorkbook): void => {
  const library = new Set(categories.flatMap((category) => category.exercises))
  for (const template of dayTemplates) {
    const unknown = template.exercises.find((name) => !library.has(name))
    if (unknown) {
      throw new Error(
        `Sheet1 day template "${template.name}": exercise "${unknown}" not in the Sheet1 ` +
          `library after canonicalization. Fix the name, or extend the alias map in ` +
          `workout-names.ts.`,
      )
    }
  }
  for (const program of programs) {
    for (const day of program.days) {
      const template = dayTemplates.find((t) => t.name === day.templateName)
      if (!template) {
        throw new Error(
          `Sheet2 program "${program.name}": day template "${day.templateName}" is not on Sheet1.`,
        )
      }
      // Sheet2 repeats each template's exercises; a mismatch against Sheet1's
      // definition is name drift between the sheets.
      if (!same(template.exercises, day.exercises)) {
        throw new Error(
          `Sheet2 program "${program.name}" / "${day.templateName}": exercises differ from ` +
            `Sheet1's template definition (Sheet1: ${template.exercises.join(', ')} | ` +
            `Sheet2: ${day.exercises.join(', ')}).`,
        )
      }
    }
  }
}

export const importWorkouts = async (
  run: SeedRun,
  parsed: ParsedWorkoutWorkbook,
): Promise<string[]> => {
  checkNames(parsed)
  const { payload } = run

  const categories = new SeedItems(run, 'exercise-categories', {
    find: async (name) => (await findByName(payload, 'exercise-categories', name))?.id,
    create: async (name) =>
      (await payload.create({ collection: 'exercise-categories', data: { name } })).id,
  })
  for (const { name } of parsed.categories) await categories.import(name)

  const categoryOf = new Map(
    parsed.categories.flatMap((category) =>
      category.exercises.map((name) => [name, category.name]),
    ),
  )
  const kindOf = (name: string) => (CARDIO_EXERCISES.includes(name) ? 'cardio' : 'strength')
  const exercises = new SeedItems(run, 'exercises', {
    find: async (name) => (await findByName(payload, 'exercises', name))?.id,
    create: async (name) => {
      const category = await categories.need(categoryOf.get(name)!)
      const data = { name, category, kind: kindOf(name) } as const
      return (await payload.create({ collection: 'exercises', data })).id
    },
    overwrite: async (name, id) => {
      const category = await categories.need(categoryOf.get(name)!)
      const kind = kindOf(name)
      const stored = await payload.findByID({ collection: 'exercises', id, depth: 0 })
      if (idOf(stored.category) === category && stored.kind === kind) return false
      await payload.update({ collection: 'exercises', id, data: { category, kind } })
      return true
    },
  })
  for (const name of categoryOf.keys()) await exercises.import(name)

  const exercisesOf = new Map(parsed.dayTemplates.map(({ name, exercises }) => [name, exercises]))
  const exerciseRows = async (template: string) => {
    const rows = []
    for (const name of exercisesOf.get(template)!) {
      rows.push({ exercise: await exercises.need(name) })
    }
    return rows
  }
  const dayTemplates = new SeedItems(run, 'workout-day-templates', {
    find: async (name) => (await findByName(payload, 'workout-day-templates', name))?.id,
    create: async (name) => {
      const data = { name, exercises: await exerciseRows(name) }
      return (await payload.create({ collection: 'workout-day-templates', data })).id
    },
    overwrite: async (name, id) => {
      const rows = await exerciseRows(name)
      const stored = await payload.findByID({ collection: 'workout-day-templates', id, depth: 0 })
      const storedRows = (stored.exercises ?? []).map((row) => ({ exercise: idOf(row.exercise) }))
      if (same(storedRows, rows)) return false
      await payload.update({ collection: 'workout-day-templates', id, data: { exercises: rows } })
      return true
    },
  })
  for (const name of exercisesOf.keys()) await dayTemplates.import(name)

  const programOf = new Map(parsed.programs.map((program) => [program.name, program]))
  const programData = async (name: string) => {
    const program = programOf.get(name)!
    const days = []
    for (const { templateName } of program.days) {
      days.push({ day: await dayTemplates.need(templateName) })
    }
    return { days, scheme: program.scheme }
  }
  const programs = new SeedItems(run, 'week-programs', {
    find: async (name) => (await findByName(payload, 'week-programs', name))?.id,
    create: async (name) => {
      const data = { name, ...(await programData(name)) }
      return (await payload.create({ collection: 'week-programs', data })).id
    },
    overwrite: async (name, id) => {
      const data = await programData(name)
      const stored = await payload.findByID({ collection: 'week-programs', id, depth: 0 })
      const storedDays = (stored.days ?? []).map((row) => ({ day: idOf(row.day) }))
      if (
        same(storedDays, data.days) &&
        stored.scheme.sets === data.scheme.sets &&
        stored.scheme.reps === data.scheme.reps
      ) {
        return false
      }
      await payload.update({ collection: 'week-programs', id, data })
      return true
    },
  })
  for (const name of programOf.keys()) await programs.import(name)

  await run.save()
  return [
    ...categories.summary('categories'),
    ...exercises.summary('exercises'),
    ...dayTemplates.summary('day templates'),
    ...programs.summary('week programs'),
  ]
}

// Walk and run log distance + time and are loggable ad hoc, outside any
// program. Their run is keyed to CARDIO_SOURCE and not to a folder: a household
// that deleted Walk keeps it deleted when it points the seeds at another
// folder. One that a workbook does list keeps the workbook's category.
export const CARDIO_SOURCE = 'built-in cardio'
const CARDIO_CATEGORY = 'Cardio'
const CARDIO_EXERCISES = ['Walk', 'Run']

export const importCardio = async (
  run: SeedRun,
  workbookExercises: ReadonlySet<string> = new Set(),
): Promise<string[]> => {
  const { payload } = run
  const categories = new SeedItems(run, 'exercise-categories', {
    find: async (name) => (await findByName(payload, 'exercise-categories', name))?.id,
    create: async (name) =>
      (await payload.create({ collection: 'exercise-categories', data: { name } })).id,
  })
  await categories.import(CARDIO_CATEGORY)
  const exercises = new SeedItems(run, 'exercises', {
    find: async (name) => (await findByName(payload, 'exercises', name))?.id,
    create: async (name) => {
      const category = await categories.need(CARDIO_CATEGORY)
      const data = { name, category, kind: 'cardio' as const }
      return (await payload.create({ collection: 'exercises', data })).id
    },
    overwrite: async (name, id) => {
      const stored = await payload.findByID({ collection: 'exercises', id, depth: 0 })
      const category = workbookExercises.has(name)
        ? idOf(stored.category)
        : await categories.need(CARDIO_CATEGORY)
      if (stored.kind === 'cardio' && idOf(stored.category) === category) return false
      await payload.update({ collection: 'exercises', id, data: { kind: 'cardio', category } })
      return true
    },
  })
  for (const name of CARDIO_EXERCISES) await exercises.import(name)
  await run.save()
  return exercises.summary(`cardio extras (${CARDIO_EXERCISES.join(', ')})`)
}
