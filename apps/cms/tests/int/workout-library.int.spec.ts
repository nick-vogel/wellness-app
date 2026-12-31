import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, ExerciseCategory, User, WorkoutDayTemplate } from '@/payload-types'

// Phase 4 Step 1 gate: library collections are member-editable (shared, like
// foods) and delete-blocked while referenced. Session-log references are
// Step 2's gate.

let payload: Payload
let alex: User
let legs: ExerciseCategory
let squat: Exercise
let benched: Exercise
let template: WorkoutDayTemplate

describe('workout library collections (Phase 4 Step 1)', () => {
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
    const readBack = await payload.findByID({
      collection: 'workout-day-templates',
      id: template.id,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    expect(readBack.exercises?.map((row) => row.exercise)).toEqual([squat.id])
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

  // The `update` access rule on all four library collections used to be
  // exercised ONLY by the workout-admin browser test, which CI does not run.
  // A green pull request therefore proved nothing about it.
  it('lets a member update every library collection', async () => {
    const category = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Lib Update Cat' },
      user: alex,
      overrideAccess: false,
    })
    const exercise = await payload.create({
      collection: 'exercises',
      data: { name: 'Lib Update Exercise', category: category.id },
      user: alex,
      overrideAccess: false,
    })
    const day = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Lib Update Day', exercises: [{ exercise: exercise.id }] },
      user: alex,
      overrideAccess: false,
    })
    const program = await payload.create({
      collection: 'week-programs',
      data: { name: 'Lib Update Week', days: [{ day: day.id }], scheme: { sets: 5, reps: '5' } },
      user: alex,
      overrideAccess: false,
    })

    const renames = [
      ['exercise-categories', category.id],
      ['exercises', exercise.id],
      ['workout-day-templates', day.id],
      ['week-programs', program.id],
    ] as const

    for (const [collection, id] of renames) {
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

  it('rejects an anonymous update on every library collection', async () => {
    const category = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Lib Anon Cat' },
      user: alex,
      overrideAccess: false,
    })
    const exercise = await payload.create({
      collection: 'exercises',
      data: { name: 'Lib Anon Exercise', category: category.id },
      user: alex,
      overrideAccess: false,
    })
    const day = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Lib Anon Day', exercises: [{ exercise: exercise.id }] },
      user: alex,
      overrideAccess: false,
    })
    const program = await payload.create({
      collection: 'week-programs',
      data: { name: 'Lib Anon Week', days: [{ day: day.id }], scheme: { sets: 5, reps: '5' } },
      user: alex,
      overrideAccess: false,
    })

    const targets = [
      ['exercise-categories', category.id],
      ['exercises', exercise.id],
      ['workout-day-templates', day.id],
      ['week-programs', program.id],
    ] as const

    for (const [collection, id] of targets) {
      await expect(
        payload.update({
          collection,
          id,
          data: { name: 'anon rename' },
          overrideAccess: false,
        }),
      ).rejects.toThrow()
    }
  })

  // `exercise-categories.name` is `unique: true` with a real index. Until now
  // that was a code comment and an assumption the admin spot-check leaned on,
  // never an assertion. The equivalent case for `exercises` is above.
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
    await expect(
      payload.find({ collection: 'exercises', overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.create({
        collection: 'exercise-categories',
        data: { name: 'Anon Cat' },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    await expect(
      payload.find({ collection: 'week-programs', overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.find({ collection: 'workout-day-templates', overrideAccess: false }),
    ).rejects.toThrow()
  })
})
