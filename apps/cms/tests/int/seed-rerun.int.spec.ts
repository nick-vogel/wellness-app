import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { importMembers } from '@/seed/import-members'
import { importNutrition } from '@/seed/import-nutrition'
import { importCardio, importWorkouts } from '@/seed/import-workouts'
import type { ParsedRow, ParsedWorkbook } from '@/seed/nutrition-parser'
import type { SeedMember } from '@/seed/seed-data'
import { oneSeedAtATime, startSeedRun } from '@/seed/seed-run'
import type { ParsedWorkoutWorkbook } from '@/seed/workouts-parser'

// wellness#129: the setup service runs the seeds on every `docker compose up`,
// so a rerun must leave the household's edits, deletions and renames alone.
// The workbooks here are already parsed; seed-data.unit.spec.ts covers reading
// them. The compose service itself is checked by hand (`docker compose up`).

let payload: Payload

beforeAll(async () => {
  payload = await getPayload({ config: await config })
})

// The household has one gating food. Every test seeds its own, and the other
// spec files on this database expect none.
const clearGatingFlag = () =>
  payload.update({
    collection: 'foods',
    where: { isGatingFood: { equals: true } },
    data: { isGatingFood: false },
  })
beforeEach(clearGatingFlag)
afterAll(clearGatingFlag)

type Files = { members: SeedMember[]; nutrition: ParsedWorkbook; workouts: ParsedWorkoutWorkbook }

const row = (mealSlot: ParsedRow['mealSlot'], food: string, qty = 1): ParsedRow => ({
  mealSlot,
  food,
  qty,
  blankQty: false,
  carriedSlot: false,
})
const food = (name: string, calories: number) => ({
  name,
  calories,
  protein: 10,
  carbs: 20,
  fat: 5,
  fiber: 2,
})

// Every name carries the test's own prefix, so tests share a database and
// nothing else.
const household = (p: string): Files => ({
  members: [
    {
      name: `${p} Pat`,
      email: `${p}-pat@example.com`,
      macroTargets: { calories: 2000, protein: 150, carbs: 200, fat: 60 },
    },
  ],
  nutrition: {
    foods: [food(`${p} oats`, 190), food(`${p} eggs`, 70), food(`${p} rice`, 200)],
    sheetTargets: null,
    gatingFood: `${p} oats`,
    sheets: [
      {
        sheetName: 'with',
        member: `${p} Pat`,
        withGate: true,
        dinners: [{ name: `${p} tacos`, rows: [row('1', `${p} oats`), row('4', `${p} rice`)] }],
      },
      {
        sheetName: 'without',
        member: `${p} Pat`,
        withGate: false,
        dinners: [{ name: `${p} tacos`, rows: [row('1', `${p} eggs`, 2), row('4', `${p} rice`)] }],
      },
    ],
    skippedSheets: [],
    warnings: [],
  },
  workouts: {
    categories: [
      { name: `${p} Legs`, exercises: [`${p} Squat`, `${p} Lunge`] },
      { name: `${p} Push`, exercises: [`${p} Press`] },
    ],
    dayTemplates: [{ name: `${p} Day`, exercises: [`${p} Squat`, `${p} Press`] }],
    programs: [
      {
        name: `${p} week 5x5`,
        scheme: { sets: 5, reps: '5' },
        days: [{ templateName: `${p} Day`, exercises: [`${p} Squat`, `${p} Press`] }],
      },
    ],
  },
})

// The meals never read the workouts, so a test that checks only meals
// leaves them out.
const seedMeals = async (source: string, files: Files, overwrite = false) => {
  const run = () => startSeedRun(payload, source, overwrite)
  await importMembers(await run(), files.members)
  await importNutrition(await run(), files.nutrition, files.members, 'members.json')
}
const seed = async (source: string, files: Files, overwrite = false) => {
  await seedMeals(source, files, overwrite)
  await importWorkouts(await startSeedRun(payload, source, overwrite), files.workouts)
}

type Named = 'foods' | 'dinners' | 'exercises' | 'workout-day-templates' | 'week-programs'
const named = async (collection: Named, name: string) =>
  (await payload.find({ collection, where: { name: { equals: name } }, depth: 0 })).docs[0]
const foodNamed = async (name: string) =>
  (await payload.find({ collection: 'foods', where: { name: { equals: name } } })).docs[0]
const account = async (email: string) =>
  (await payload.find({ collection: 'users', where: { email: { equals: email } } })).docs[0]

const templatesOf = async (email: string) => {
  const { docs } = await payload.find({
    collection: 'meal-day-templates',
    where: { member: { equals: (await account(email)).id } },
    sort: 'withGate',
    depth: 1,
  })
  return docs.map((doc) => ({
    id: doc.id,
    withGate: doc.withGate,
    rows: (doc.rows ?? []).map((r) => [(r.food as { name: string }).name, r.qty]),
  }))
}
const programOf = async (name: string) => {
  const { docs } = await payload.find({
    collection: 'week-programs',
    where: { name: { equals: name } },
    depth: 2,
  })
  return docs.map(({ scheme, days }) => ({
    scheme: `${scheme.sets}x${scheme.reps}`,
    days: (days ?? []).map(({ day }) => {
      const { name, exercises } = day as { name: string; exercises: { exercise: unknown }[] }
      return [name, ...exercises.map((e) => (e.exercise as { name: string }).name)]
    }),
  }))
}
const flagged = async () =>
  (await payload.find({ collection: 'foods', where: { isGatingFood: { equals: true } } })).docs.map(
    (doc) => doc.name,
  )

// Every edit H-B01 names, made the way the app makes it.
const editEverything = async (p: string) => {
  const pat = await account(`${p}-pat@example.com`)
  await payload.update({
    collection: 'users',
    id: pat.id,
    data: { name: 'Patricia', macroTargets: { calories: 1800, protein: 140, carbs: 180, fat: 50 } },
  })
  const eggs = await foodNamed(`${p} eggs`)
  await payload.update({
    collection: 'foods',
    id: eggs.id,
    data: { macros: { ...eggs.macros, calories: 78 } },
  })
  const [without] = await templatesOf(pat.email)
  await payload.update({
    collection: 'meal-day-templates',
    id: without.id,
    data: { rows: [{ mealSlot: '2', food: eggs.id, qty: 3 }] },
  })
  const oats = await foodNamed(`${p} oats`)
  await payload.update({ collection: 'foods', id: oats.id, data: { isGatingFood: false } })

  const lunge = (await named('exercises', `${p} Lunge`))!
  const push = await payload.find({
    collection: 'exercise-categories',
    where: { name: { equals: `${p} Push` } },
  })
  await payload.update({
    collection: 'exercises',
    id: lunge.id,
    data: { category: push.docs[0].id },
  })
  await payload.update({
    collection: 'workout-day-templates',
    id: (await named('workout-day-templates', `${p} Day`)).id,
    data: { exercises: [{ exercise: lunge.id }] },
  })
  await payload.update({
    collection: 'week-programs',
    id: (await named('week-programs', `${p} week 5x5`)).id,
    data: { scheme: { sets: 3, reps: '8-12' } },
  })
}

const snapshot = async (p: string) => {
  const pat = await account(`${p}-pat@example.com`)
  const lunge = await payload.find({
    collection: 'exercises',
    where: { name: { equals: `${p} Lunge` } },
    depth: 1,
  })
  return {
    name: pat.name,
    targets: pat.macroTargets,
    eggCalories: (await foodNamed(`${p} eggs`)).macros?.calories,
    templates: (await templatesOf(pat.email)).map((t) => t.rows),
    flagged: await flagged(),
    lungeCategory: (lunge.docs[0].category as { name: string }).name,
    program: await programOf(`${p} week 5x5`),
  }
}
const asSeeded = (p: string) => ({
  name: `${p} Pat`,
  targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 },
  eggCalories: 70,
  templates: [
    [
      [`${p} eggs`, 2],
      [`${p} rice`, 1],
    ],
    [
      [`${p} oats`, 1],
      [`${p} rice`, 1],
    ],
  ],
  flagged: [`${p} oats`],
  lungeCategory: `${p} Legs`,
  program: [{ scheme: '5x5', days: [[`${p} Day`, `${p} Squat`, `${p} Press`]] }],
})

describe('the seeds on an empty database', () => {
  it('import the whole household', async () => {
    await seed('fresh', household('fresh'))
    expect(await snapshot('fresh')).toEqual(asSeeded('fresh'))
  })
})

describe('a plain rerun', () => {
  // A run that loses its connection when it turns the daily question on.
  const failToFlag = async (source: string, files: Files) => {
    const update = payload.update.bind(payload)
    const spy = vi
      .spyOn(payload, 'update')
      .mockImplementation(((options: Parameters<typeof update>[0]) =>
        options.collection === 'foods'
          ? Promise.reject(new Error('connection lost'))
          : update(options)) as typeof payload.update)
    try {
      await expect(seedMeals(source, files)).rejects.toThrow('connection lost')
    } finally {
      spy.mockRestore()
    }
  }

  it('leaves everything the household edited as it is', async () => {
    await seed('edits', household('edits'))
    await editEverything('edits')
    await seed('edits', household('edits'))
    expect(await snapshot('edits')).toEqual({
      name: 'Patricia',
      targets: { calories: 1800, protein: 140, carbs: 180, fat: 50 },
      eggCalories: 78,
      templates: [
        [['edits eggs', 3]],
        [
          ['edits oats', 1],
          ['edits rice', 1],
        ],
      ],
      flagged: [],
      lungeCategory: 'edits Push',
      program: [{ scheme: '3x8-12', days: [['edits Day', 'edits Lunge']] }],
    })
  })

  it('does not bring back what the household deleted', async () => {
    const files = household('gone')
    await seed('gone', files)
    for (const { id } of await templatesOf('gone-pat@example.com')) {
      await payload.delete({ collection: 'meal-day-templates', id })
    }
    const doomed: [Named, string][] = [
      ['dinners', 'gone tacos'],
      ['foods', 'gone rice'],
      ['week-programs', 'gone week 5x5'],
      ['workout-day-templates', 'gone Day'],
      ['exercises', 'gone Lunge'],
    ]
    for (const [collection, name] of doomed) {
      await payload.delete({ collection, id: (await named(collection, name)).id })
    }

    await seed('gone', files)

    expect(await templatesOf('gone-pat@example.com')).toEqual([])
    for (const [collection, name] of doomed) {
      expect(await named(collection, name), `${collection} ${name}`).toBeUndefined()
    }
  })

  it('does not bring back the old name of what the household renamed', async () => {
    const files = household('renamed')
    await seed('renamed', files)
    const renames: [Named, string][] = [
      ['dinners', 'renamed tacos'],
      ['foods', 'renamed rice'],
      ['week-programs', 'renamed week 5x5'],
      ['workout-day-templates', 'renamed Day'],
      ['exercises', 'renamed Squat'],
    ]
    for (const [collection, name] of renames) {
      const { id } = await named(collection, name)
      await payload.update({ collection, id, data: { name: `${name} (new)` } })
    }
    const pat = await account('renamed-pat@example.com')
    await payload.update({
      collection: 'users',
      id: pat.id,
      data: { email: 'renamed-pat2@example.com' },
    })

    await seed('renamed', files)

    for (const [collection, name] of renames) {
      expect(await named(collection, name), `${collection} ${name}`).toBeUndefined()
    }
    expect(await account('renamed-pat@example.com')).toBeUndefined()
    expect(await templatesOf('renamed-pat2@example.com')).toHaveLength(2)
  })

  it('keeps cleared targets cleared', async () => {
    await seedMeals('cleared', household('cleared'))
    const { id } = await account('cleared-pat@example.com')
    const macroTargets = { calories: null, protein: null, carbs: null, fat: null }
    await payload.update({ collection: 'users', id, data: { macroTargets } })
    await seedMeals('cleared', household('cleared'))
    expect((await account('cleared-pat@example.com')).macroTargets).toEqual(macroTargets)
  })

  it('leaves the edits of a household seeded before there was a record', async () => {
    await seed('before', household('before'))
    await editEverything('before')
    const edited = await snapshot('before')
    for (const key of await payload.kv.keys()) await payload.kv.delete(key)
    await seed('before', household('before'))
    expect(await snapshot('before')).toEqual(edited)
  })

  it('leaves the daily question off after such a household renamed its oats and cleared their templates', async () => {
    await seedMeals('old-oats', household('old-oats'))
    await payload.update({
      collection: 'foods',
      id: (await foodNamed('old-oats oats')).id,
      data: { name: 'old-oats porridge', isGatingFood: false },
    })
    for (const { id, withGate } of await templatesOf('old-oats-pat@example.com')) {
      if (withGate) await payload.delete({ collection: 'meal-day-templates', id })
    }
    for (const key of await payload.kv.keys()) await payload.kv.delete(key)
    await seedMeals('old-oats', household('old-oats'))
    expect(await flagged()).toEqual([])
  })

  it('turns the daily question on for a household that adds its template sheets later', async () => {
    const files = household('later')
    await seedMeals('later', {
      ...files,
      nutrition: { ...files.nutrition, gatingFood: null, sheets: [] },
    })
    expect(await flagged()).toEqual([])
    await seedMeals('later', files)
    expect(await flagged()).toEqual(['later oats'])
  })

  it.each([
    ['at once', 'hand', 'hand', false],
    ['after a run that failed to', 'hand-retry', 'hand-retry', true],
    ['in a renamed folder', 'hand-moved', 'hand-moved-to', false],
  ])('turns it on for sheets added after a template built by hand, %s', async (_, p, folder, failsFirst) => {
    // No folder has recorded the question yet, only its foods.
    await payload.kv.delete('seed-import:gating flag')
    const files = household(p)
    await seedMeals(p, {
      ...files,
      nutrition: {
        ...files.nutrition,
        foods: files.nutrition.foods.filter(({ name }) => name !== `${p} oats`),
        gatingFood: null,
        sheets: [],
      },
    })
    const dinner = await payload.create({ collection: 'dinners', data: { name: `${p} stew` } })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: (await account(`${p}-pat@example.com`)).id,
        dinner: dinner.id,
        withGate: false,
        rows: [{ mealSlot: '4', food: (await foodNamed(`${p} rice`)).id, qty: 1 }],
      },
    })
    if (failsFirst) await failToFlag(folder, files)
    await seedMeals(folder, files)
    expect(await flagged()).toEqual([`${p} oats`])
  })

  it('turns the daily question on for new oats after the old ones were deleted', async () => {
    const files = household('swap')
    await seedMeals('swap', files)
    for (const { id, withGate } of await templatesOf('swap-pat@example.com')) {
      if (withGate) await payload.delete({ collection: 'meal-day-templates', id })
    }
    await payload.delete({ collection: 'foods', id: (await foodNamed('swap oats')).id })
    await seedMeals('swap', JSON.parse(JSON.stringify(files).replaceAll('swap oats', 'swap big oats')))
    expect(await flagged()).toEqual(['swap big oats'])
  })

  it('leaves the daily question off when the workbook gives the oats a new name', async () => {
    const files = household('relabel')
    await seedMeals('relabel', files)
    const { id } = await foodNamed('relabel oats')
    await payload.update({ collection: 'foods', id, data: { isGatingFood: false } })
    await seedMeals('relabel', JSON.parse(JSON.stringify(files).replaceAll('relabel oats', 'relabel bran')))
    expect(await flagged()).toEqual([])
  })

  it('turns the daily question on after a run that failed to', async () => {
    const files = household('failed')
    await failToFlag('failed', files)
    await seedMeals('failed', files)
    expect(await flagged()).toEqual(['failed oats'])
  })

  it('adds a new dinner with its whole template, from renamed and deleted foods alike', async () => {
    const files = household('added')
    await seedMeals('added', files)
    for (const { id } of await templatesOf('added-pat@example.com')) {
      await payload.delete({ collection: 'meal-day-templates', id })
    }
    await payload.delete({ collection: 'foods', id: (await foodNamed('added rice')).id })
    const eggs = await foodNamed('added eggs')
    await payload.update({ collection: 'foods', id: eggs.id, data: { name: 'added large eggs' } })

    files.nutrition.sheets[1].dinners.push({
      name: 'added curry',
      rows: [row('1', 'added eggs', 2), row('4', 'added rice', 3)],
    })
    await seedMeals('added', files)

    expect((await templatesOf('added-pat@example.com')).map((t) => t.rows)).toEqual([
      [
        ['added large eggs', 2],
        ['added rice', 3],
      ],
    ])
  })
})

describe('two seeds started at once', () => {
  const nutrition = (source: string, { nutrition: parsed, members }: Files) =>
    oneSeedAtATime(payload, async () =>
      importNutrition(await startSeedRun(payload, source, false), parsed, members, 'members.json'),
    )
  const workouts = (source: string, files: Files) =>
    oneSeedAtATime(payload, async () =>
      importWorkouts(await startSeedRun(payload, source, false), files.workouts),
    )

  it('import the household once when they are the same seed', async () => {
    const files = household('twice')
    await importMembers(await startSeedRun(payload, 'twice', false), files.members)
    await workouts('twice', files)
    await Promise.all([nutrition('twice', files), nutrition('twice', files)])
    expect(await snapshot('twice')).toEqual(asSeeded('twice'))
  })

  it('both remember what they delivered, so neither brings back a deletion', async () => {
    const files = household('at-once')
    await importMembers(await startSeedRun(payload, 'at-once', false), files.members)
    await Promise.all([nutrition('at-once', files), workouts('at-once', files)])
    const program = await named('week-programs', 'at-once week 5x5')
    await payload.delete({ collection: 'week-programs', id: program.id })
    for (const { id } of await templatesOf('at-once-pat@example.com')) {
      await payload.delete({ collection: 'meal-day-templates', id })
    }

    await seed('at-once', files)

    expect(await named('week-programs', 'at-once week 5x5')).toBeUndefined()
    expect(await templatesOf('at-once-pat@example.com')).toEqual([])
  })
})

describe('another folder after the first', () => {
  it('brings its own household and overwrites nothing of the first', async () => {
    await seed('demo', household('demo'))
    await editEverything('demo')
    const edited = await snapshot('demo')

    const own = household('own')
    own.members.push(...household('demo').members)
    own.nutrition.foods.push(food('demo eggs', 999))
    await seed('own', own)

    expect(await snapshot('demo')).toEqual({ ...edited, flagged: ['own oats'] })
    expect(await snapshot('own')).toEqual(asSeeded('own'))
  })

  it('leaves the daily question on the food the household already uses', async () => {
    await seedMeals('flag-a', household('flag-a'))
    await seedMeals('flag-b', household('flag-b'))
    expect(await flagged()).toEqual(['flag-a oats'])
  })

  it('leaves the daily question off when it lists the same oats', async () => {
    await seedMeals('off-demo', household('off'))
    await payload.update({
      collection: 'foods',
      id: (await foodNamed('off oats')).id,
      data: { isGatingFood: false },
    })
    await seedMeals('off-own', household('off'))
    expect(await flagged()).toEqual([])
  })

  it("brings an item it lists even when the first folder's was deleted", async () => {
    const files = household('cleaned')
    await seed('cleaned-demo', files)
    const program = await named('week-programs', 'cleaned week 5x5')
    await payload.delete({ collection: 'week-programs', id: program.id })
    await seed('cleaned-own', files)
    expect(await programOf('cleaned week 5x5')).toHaveLength(1)
  })

  it('does not bring back a deleted Walk, which no folder lists', async () => {
    const cardio = async () => importCardio(await startSeedRun(payload, 'test cardio', false))
    await cardio()
    await payload.delete({ collection: 'exercises', id: (await named('exercises', 'Walk')).id })
    await cardio()
    expect(await named('exercises', 'Walk')).toBeUndefined()
  })
})

describe('SEED_OVERWRITE', () => {
  it("puts the file's values back over every edit", async () => {
    await seed('again', household('again'))
    await editEverything('again')
    await seed('again', household('again'), true)
    expect(await snapshot('again')).toEqual(asSeeded('again'))
  })

  it('creates again what was deleted', async () => {
    await seed('revive', household('revive'))
    const program = await named('week-programs', 'revive week 5x5')
    await payload.delete({ collection: 'week-programs', id: program.id })
    await seed('revive', household('revive'), true)
    expect(await programOf('revive week 5x5')).toHaveLength(1)
  })

  it('turns a food the household made a combo back into the plain food of the file', async () => {
    const { members, nutrition } = household('combo')
    await seed('combo', household('combo'))
    const rice = await foodNamed('combo rice')
    const eggs = await foodNamed('combo eggs')
    await payload.update({
      collection: 'foods',
      id: rice.id,
      data: { isCombo: true, components: [{ food: eggs.id, qty: 5 }], unitNote: '1 bowl' },
    })

    const run = await startSeedRun(payload, 'combo', true)
    const summary = await importNutrition(run, nutrition, members, 'members.json')

    const { isCombo, components, macros, unitNote } = await foodNamed('combo rice')
    expect({ isCombo, components, calories: macros?.calories, unitNote }).toEqual({
      isCombo: false,
      components: [],
      calories: 200,
      unitNote: '1 bowl',
    })
    expect(summary[0]).toBe('foods: 0 created, 1 overwritten, 2 left as they are')
  })

  const categoryAndKind = async (name: string) => {
    const { docs } = await payload.find({
      collection: 'exercises',
      where: { name: { equals: name } },
      depth: 1,
    })
    return [(docs[0].category as { name: string }).name, docs[0].kind]
  }
  const editExercise = async (name: string, data: { category?: number; kind?: 'cardio' }) =>
    payload.update({ collection: 'exercises', id: (await named('exercises', name)).id, data })
  const categoryId = async (name: string) =>
    (await payload.find({ collection: 'exercise-categories', where: { name: { equals: name } } }))
      .docs[0].id

  it('puts back the kind of an exercise and the category of the built-in Walk', async () => {
    await seed('kinds', household('kinds'))
    const cardio = async () => importCardio(await startSeedRun(payload, 'kinds cardio', true))
    await cardio()
    await editExercise('kinds Squat', { kind: 'cardio' })
    await editExercise('Walk', { category: await categoryId('kinds Legs') })

    await seed('kinds', household('kinds'), true)
    await cardio()

    expect(await categoryAndKind('kinds Squat')).toEqual(['kinds Legs', 'strength'])
    expect(await categoryAndKind('Walk')).toEqual(['Cardio', 'cardio'])
  })

  it('keeps a Walk the workbook lists in the category the workbook gives it', async () => {
    const files = household('listed')
    files.workouts.categories.push({ name: 'listed Outdoors', exercises: ['Walk'] })
    await seed('listed', files, true)
    await importCardio(await startSeedRun(payload, 'listed cardio', true), new Set(['Walk']))
    expect(await categoryAndKind('Walk')).toEqual(['listed Outdoors', 'cardio'])
  })
})
