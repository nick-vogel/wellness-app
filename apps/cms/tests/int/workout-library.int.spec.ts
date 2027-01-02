import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, ExerciseCategory, User, WorkoutDayTemplate } from '@/payload-types'

// Library collections are member-editable (shared, like foods) and
// delete-blocked while referenced. References from session logs are covered by
// workout-session-logs.int.spec.ts.

let payload: Payload
let alex: User
let legs: ExerciseCategory
let squat: Exercise
let benched: Exercise
let template: WorkoutDayTemplate

describe('workout library collections', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-workout-lib@example.com' },
    })
    legs = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Lib Legs' },
      user: alex,
      overrideAccess: false,
    })
    squat = await payload.create({
      collection: 'exercises',
      data: { name: 'Lib BB Back Squat', category: legs.id },
      user: alex,
      overrideAccess: false,
    })
    benched = await payload.create({
      collection: 'exercises',
      data: { name: 'Lib Bench Press', category: legs.id },
      user: alex,
      overrideAccess: false,
    })
    template = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Lib A Legs', exercises: [{ exercise: squat.id }] },
      user: alex,
      overrideAccess: false,
    })
  })

  it('rejects deleting an exercise referenced by a day template', async () => {
    await expect(
      payload.delete({
        collection: 'exercises',
        id: squat.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/referenced by day templates/)
  })

  it('rejects deleting a day template referenced by a week program', async () => {
    const program = await payload.create({
      collection: 'week-programs',
      data: {
        name: 'Lib A Week',
        days: [{ day: template.id }],
        scheme: { sets: 5, reps: '5' },
      },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.delete({
        collection: 'workout-day-templates',
        id: template.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/referenced by week programs/)
    // Cleanup so later suites (and the unreferenced-delete case) see a
    // consistent library.
    await payload.delete({
      collection: 'week-programs',
      id: program.id,
      user: alex,
      overrideAccess: false,
    })
  })

  it('rejects deleting a category in use, naming five of its exercises, and allows an empty one', async () => {
    const [used, empty] = await Promise.all(
      ['Lib Used Cat', 'Lib Empty Cat'].map((name) =>
        payload.create({ collection: 'exercise-categories', data: { name } }),
      ),
    )
    // More than Payload's default page of 10, so the count is of all of them.
    for (let i = 1; i <= 11; i++) {
      const data = { name: `Lib Cat Exercise ${i}`, category: used.id }
      await payload.create({ collection: 'exercises', data })
    }

    const refusal = await payload
      .delete({ collection: 'exercise-categories', id: used.id, user: alex, overrideAccess: false })
      .then(
        () => null,
        (error: { status?: number; message: string }) => error,
      )
    expect(refusal?.status).toBe(400)
    expect(refusal?.message).toMatch(
      /^Cannot delete this exercise category: referenced by exercises: ("Lib Cat Exercise \d+"(, )?){5} and 6 more\.$/,
    )

    await payload.delete({
      collection: 'exercise-categories',
      id: empty.id,
      user: alex,
      overrideAccess: false,
    })
    const left = await payload.find({
      collection: 'exercise-categories',
      where: { id: { in: [used.id, empty.id] } },
      depth: 0,
    })
    expect(left.docs.map((doc) => doc.id)).toEqual([used.id])
  })

  it('allows deleting an unreferenced exercise', async () => {
    const deleted = await payload.delete({
      collection: 'exercises',
      id: benched.id,
      user: alex,
      overrideAccess: false,
    })
    expect(deleted.id).toBe(benched.id)
  })

  it('preserves exercise order on a day template', async () => {
    const [first, second] = [
      await payload.create({
        collection: 'exercises',
        data: { name: 'Lib Order First', category: legs.id },
      }),
      await payload.create({
        collection: 'exercises',
        data: { name: 'Lib Order Second', category: legs.id },
      }),
    ]
    const day = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Lib Order Day', exercises: [{ exercise: second.id }, { exercise: first.id }] },
      user: alex,
      overrideAccess: false,
    })

    const readBack = await payload.findByID({
      collection: 'workout-day-templates',
      id: day.id,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    expect(readBack.exercises?.map((row) => row.exercise)).toEqual([second.id, first.id])
  })

  it('rejects a duplicate exercise name (unique index)', async () => {
    await expect(
      payload.create({
        collection: 'exercises',
        data: { name: 'Lib BB Back Squat', category: legs.id },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  /** One document in each library collection, each referencing the one before. */
  const createLibrary = async (prefix: string) => {
    const category = await payload.create({
      collection: 'exercise-categories',
      data: { name: `${prefix} Cat` },
      user: alex,
      overrideAccess: false,
    })
    const exercise = await payload.create({
      collection: 'exercises',
      data: { name: `${prefix} Exercise`, category: category.id },
      user: alex,
      overrideAccess: false,
    })
    const day = await payload.create({
      collection: 'workout-day-templates',
      data: { name: `${prefix} Day`, exercises: [{ exercise: exercise.id }] },
      user: alex,
      overrideAccess: false,
    })
    const program = await payload.create({
      collection: 'week-programs',
      data: { name: `${prefix} Week`, days: [{ day: day.id }], scheme: { sets: 5, reps: '5' } },
      user: alex,
      overrideAccess: false,
    })

    return [
      ['exercise-categories', category.id],
      ['exercises', exercise.id],
      ['workout-day-templates', day.id],
      ['week-programs', program.id],
    ] as const
  }

  it('lets a member update every library collection', async () => {
    for (const [collection, id] of await createLibrary('Lib Update')) {
      const updated = await payload.update({
        collection,
        id,
        data: { name: `${collection} renamed` },
        user: alex,
        overrideAccess: false,
      })
      expect(updated.name).toBe(`${collection} renamed`)
      // The write reached the DATABASE, not just the returned document.
      const readBack = await payload.findByID({
        collection,
        id,
        depth: 0,
        user: alex,
        overrideAccess: false,
      })
      expect(readBack.name).toBe(`${collection} renamed`)
    }
  })

  it('rejects a duplicate exercise category name (unique index)', async () => {
    await expect(
      payload.create({
        collection: 'exercise-categories',
        data: { name: 'Lib Legs' },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('rejects anonymous reads and writes on every library collection', async () => {
    const refused = { status: 403 }
    const library = await createLibrary('Lib Anon')
    for (const [collection, id] of library) {
      await expect(
        payload.find({ collection, overrideAccess: false }),
        `read ${collection}`,
      ).rejects.toMatchObject(refused)
      await expect(
        payload.update({
          collection,
          id,
          data: { name: 'anon rename' },
          overrideAccess: false,
        }),
        `update ${collection}`,
      ).rejects.toMatchObject(refused)
      await expect(
        payload.delete({ collection, id, overrideAccess: false }),
        `delete ${collection}`,
      ).rejects.toMatchObject(refused)
    }

    // Valid data, so only the access rule can refuse it.
    const [[, category], [, exercise], [, day]] = library
    await expect(
      payload.create({
        collection: 'exercise-categories',
        data: { name: 'Anon Cat' },
        overrideAccess: false,
      }),
      'create exercise-categories',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.create({
        collection: 'exercises',
        data: { name: 'Anon Exercise', category },
        overrideAccess: false,
      }),
      'create exercises',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.create({
        collection: 'workout-day-templates',
        data: { name: 'Anon Day', exercises: [{ exercise }] },
        overrideAccess: false,
      }),
      'create workout-day-templates',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.create({
        collection: 'week-programs',
        data: { name: 'Anon Week', days: [{ day }], scheme: { sets: 5, reps: '5' } },
        overrideAccess: false,
      }),
      'create week-programs',
    ).rejects.toMatchObject(refused)
  })
})
