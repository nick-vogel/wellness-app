import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, SessionLog, User, WeekProgram, WorkoutDayTemplate } from '@/payload-types'

// Phase 4 Step 5 gate (AC 17): the most recent PRIOR session for an
// exercise, across ALL programs (Decision 2's query: sort
// ['-date', '-createdAt'], viewed-session exclusion via id not_equals).

let payload: Payload
let alex: User
let squat: Exercise
let template: WorkoutDayTemplate
let programA: WeekProgram
let programC: WeekProgram

// The UI's query, verbatim (workouts.tsx lastSessionFor).
const lookup = (exerciseId: number, memberId: number, excludeLogId?: number) =>
  payload.find({
    collection: 'session-logs',
    where: {
      and: [
        { member: { equals: memberId } },
        { 'entries.exercise': { equals: exerciseId } },
        ...(excludeLogId !== undefined ? [{ id: { not_equals: excludeLogId } }] : []),
      ],
    },
    sort: ['-date', '-createdAt'],
    limit: 1,
    depth: 0,
    user: alex,
    overrideAccess: false,
  })

const logSession = async (program: WeekProgram, weight: number, backdateTo?: string) => {
  const created = await payload.create({
    collection: 'session-logs',
    data: {
      member: alex.id,
      program: program.id,
      programDay: template.id,
      entries: [{ exercise: squat.id, sets: [{ reps: 5, weight }] }],
    },
    user: alex,
    overrideAccess: false,
  })
  if (backdateTo === undefined) return created
  // Decision 2's fixture mechanism: the create-only date hook means
  // fixtures backdate via a follow-up own-only update.
  return payload.update({
    collection: 'session-logs',
    id: created.id,
    data: { date: backdateTo },
    user: alex,
    overrideAccess: false,
  })
}

describe('last-session lookup (Phase 4 Step 5, AC 17)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-last-session@example.com' },
    })
    const legs = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Last Legs' },
    })
    squat = await payload.create({
      collection: 'exercises',
      data: { name: 'Last BB Back Squat', category: legs.id },
    })
    template = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Last A Legs', exercises: [{ exercise: squat.id }] },
    })
    programA = await payload.create({
      collection: 'week-programs',
      data: { name: 'Last A Week 5x5', days: [{ day: template.id }], scheme: { sets: 5, reps: '5' } },
    })
    programC = await payload.create({
      collection: 'week-programs',
      data: {
        name: 'Last C Week 3x8-12',
        days: [{ day: template.id }],
        scheme: { sets: 3, reps: '8-12' },
      },
    })
  })

  it('returns the more recent session across programs, regardless of the current one', async () => {
    const older = await logSession(programA, 185, '2026-07-01')
    const newer = await logSession(programC, 190, '2026-07-05')

    // "Currently selected program" plays no part in the query: the lookup
    // returns the C-week session even when the member is logging under A.
    const found = await lookup(squat.id, alex.id)
    expect(found.docs[0].id).toBe(newer.id)
    expect(found.docs[0].id).not.toBe(older.id)
    expect(found.docs[0].entries?.[0].sets?.[0].weight).toBe(190)
  })

  it('breaks a same-date tie by creation order (later-created wins)', async () => {
    const first = await logSession(programA, 195, '2026-07-06')
    const second = await logSession(programC, 200, '2026-07-06')
    expect(first.date).toBe(second.date)

    const found = await lookup(squat.id, alex.id)
    expect(found.docs[0].id).toBe(second.id)
  })

  it('from a session own view, the lookup returns the PRIOR session, not the viewed one', async () => {
    const all = await payload.find({
      collection: 'session-logs',
      where: {
        and: [{ member: { equals: alex.id } }, { 'entries.exercise': { equals: squat.id } }],
      },
      sort: ['-date', '-createdAt'],
      limit: 2,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    const [viewed, prior] = all.docs as SessionLog[]

    const found = await lookup(squat.id, alex.id, viewed.id)
    expect(found.docs[0].id).toBe(prior.id)
    expect(found.docs[0].id).not.toBe(viewed.id)
  })
})
