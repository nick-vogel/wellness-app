import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, User, WeekProgram, WorkoutDayTemplate } from '@/payload-types'

import { todayInHousehold } from '@/lib/day'

// AC 16's access rule and AC 9's session-log clause: household-shared read,
// own-only create/update/delete, server-side date, and delete blocking extended
// to log references.

let payload: Payload
let alex: User
let sam: User
let squat: Exercise
let press: Exercise
let template: WorkoutDayTemplate
let program: WeekProgram

const logData = (member: User['id'], exercise: Exercise['id']) => ({
  member,
  program: program.id,
  programDay: template.id,
  entries: [
    {
      exercise,
      sets: [
        { reps: 5, weight: 185 },
        { reps: 4, weight: 190 },
      ],
    },
    { exercise: press.id, sets: [{ reps: 8, weight: 95 }] },
  ],
})

describe('session logs', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-session-logs@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-session-logs@example.com' },
    })
    const legs = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Logs Legs' },
    })
    squat = await payload.create({
      collection: 'exercises',
      data: { name: 'Logs BB Back Squat', category: legs.id },
    })
    press = await payload.create({
      collection: 'exercises',
      data: { name: 'Logs Overhead Press', category: legs.id },
    })
    template = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Logs A Legs', exercises: [{ exercise: squat.id }] },
    })
    program = await payload.create({
      collection: 'week-programs',
      data: { name: 'Logs A Week', days: [{ day: template.id }], scheme: { sets: 5, reps: '5' } },
    })
  })

  it('A creates an own log; date is server-computed even against a client-supplied value', async () => {
    const settings = await payload.findGlobal({ slug: 'household-settings', depth: 0 })
    const expected = todayInHousehold(settings.timezone ?? 'America/New_York')
    const log = await payload.create({
      collection: 'session-logs',
      data: { ...logData(alex.id, squat.id), date: '2020-01-01' },
      user: alex,
      overrideAccess: false,
    })
    expect(log.date).toBe(expected)
    expect(log.date).not.toBe('2020-01-01')
  })

  it('reads back to its member with the program, the day and every set in order', async () => {
    const created = await payload.create({
      collection: 'session-logs',
      data: logData(alex.id, squat.id),
      user: alex,
      overrideAccess: false,
    })
    const log = await payload.findByID({
      collection: 'session-logs',
      id: created.id,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    expect(log.member).toBe(alex.id)
    expect(log.program).toBe(program.id)
    expect(log.programDay).toBe(template.id)
    expect(
      log.entries?.map((entry) => [entry.exercise, entry.sets?.map((s) => [s.reps, s.weight])]),
    ).toEqual([
      [
        squat.id,
        [
          [5, 185],
          [4, 190],
        ],
      ],
      [press.id, [[8, 95]]],
    ])
  })

  it('rejects A creating a log with member: B (boolean create rule)', async () => {
    await expect(
      payload.create({
        collection: 'session-logs',
        data: logData(sam.id, squat.id),
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('B reads A logs (household-shared read)', async () => {
    const seenBySam = await payload.find({
      collection: 'session-logs',
      where: { member: { equals: alex.id } },
      user: sam,
      overrideAccess: false,
    })
    expect(seenBySam.docs.length).toBeGreaterThan(0)
  })

  it('rejects A updating or deleting B log; own update and delete pass', async () => {
    const samLog = await payload.create({
      collection: 'session-logs',
      data: logData(sam.id, squat.id),
      user: sam,
      overrideAccess: false,
    })

    await expect(
      payload.update({
        collection: 'session-logs',
        id: samLog.id,
        data: { entries: [] },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    await expect(
      payload.delete({
        collection: 'session-logs',
        id: samLog.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()

    // Sam's own update corrects the date (create-only override: a supplied
    // date on update sticks - the fixture mechanism for backdating too).
    const backdated = await payload.update({
      collection: 'session-logs',
      id: samLog.id,
      data: { date: '2026-01-01' },
      user: sam,
      overrideAccess: false,
    })
    expect(backdated.date).toBe('2026-01-01')

    const deleted = await payload.delete({
      collection: 'session-logs',
      id: samLog.id,
      user: sam,
      overrideAccess: false,
    })
    expect(deleted.id).toBe(samLog.id)
  })

  it('rejects reassigning an own log to the other member', async () => {
    const log = await payload.create({
      collection: 'session-logs',
      data: logData(alex.id, squat.id),
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.update({
        collection: 'session-logs',
        id: log.id,
        data: { member: sam.id },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/cannot be reassigned/)
    // A member-free update still passes (the backdate test's path).
    const touched = await payload.update({
      collection: 'session-logs',
      id: log.id,
      data: { date: '2026-02-01' },
      user: alex,
      overrideAccess: false,
    })
    expect(touched.date).toBe('2026-02-01')
    await payload.delete({
      collection: 'session-logs',
      id: log.id,
      user: alex,
      overrideAccess: false,
    })
  })

  it('rejects deleting an exercise, a day template, or a week program referenced by a log', async () => {
    // The beforeAll fixtures reference squat/template/program via Alex's log
    // from the first test; assert all three blocks.
    await expect(
      payload.delete({
        collection: 'exercises',
        id: squat.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/logged workout sessions/)
    await expect(
      payload.delete({
        collection: 'workout-day-templates',
        id: template.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/logged workout sessions/)
    await expect(
      payload.delete({
        collection: 'week-programs',
        id: program.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/logged workout sessions/)
  })

  it('rejects anonymous reads and writes', async () => {
    await expect(
      payload.find({ collection: 'session-logs', overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.create({
        collection: 'session-logs',
        data: logData(alex.id, squat.id),
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })
})
