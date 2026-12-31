import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, User, WeekProgram, WorkoutDayTemplate } from '@/payload-types'

// Phase 4 Step 4 gate: the /workouts flow's exact payload (member + chosen
// program + programDay + multi-exercise, multi-set entries) creates the
// member's log and round-trips intact.

let payload: Payload
let alex: User
let squat: Exercise
let press: Exercise
let template: WorkoutDayTemplate
let program: WeekProgram

describe('workout logging flow payload (Phase 4 Step 4)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-logging-flow@example.com' },
    })
    const legs = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Flow Legs' },
    })
    squat = await payload.create({
      collection: 'exercises',
      data: { name: 'Flow BB Back Squat', category: legs.id },
    })
    press = await payload.create({
      collection: 'exercises',
      data: { name: 'Flow Overhead Press', category: legs.id },
    })
    template = await payload.create({
      collection: 'workout-day-templates',
      data: {
        name: 'Flow A Legs',
        exercises: [{ exercise: squat.id }, { exercise: press.id }],
      },
    })
    program = await payload.create({
      collection: 'week-programs',
      data: { name: 'Flow A Week', days: [{ day: template.id }], scheme: { sets: 5, reps: '5' } },
    })
  })

  it('creates the member log with the chosen program, day, and entries', async () => {
    const created = await payload.create({
      collection: 'session-logs',
      data: {
        member: alex.id,
        program: program.id,
        programDay: template.id,
        entries: [
          {
            exercise: squat.id,
            sets: [
              { reps: 5, weight: 185 },
              { reps: 5, weight: 185 },
              { reps: 4, weight: 190 },
            ],
          },
          { exercise: press.id, sets: [{ reps: 8, weight: 95 }] },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    const readBack = await payload.findByID({
      collection: 'session-logs',
      id: created.id,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    expect(readBack.member).toBe(alex.id)
    expect(readBack.program).toBe(program.id)
    expect(readBack.programDay).toBe(template.id)
    expect(readBack.entries).toHaveLength(2)
    expect(readBack.entries?.[0].exercise).toBe(squat.id)
    expect(readBack.entries?.[0].sets?.map((s) => [s.reps, s.weight])).toEqual([
      [5, 185],
      [5, 185],
      [4, 190],
    ])
    expect(readBack.entries?.[1].exercise).toBe(press.id)
    expect(readBack.entries?.[1].sets?.map((s) => [s.reps, s.weight])).toEqual([[8, 95]])
  })
})
