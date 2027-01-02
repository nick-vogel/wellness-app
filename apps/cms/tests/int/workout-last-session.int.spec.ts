import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, SessionLog, User, WeekProgram, WorkoutDayTemplate } from '@/payload-types'
import { restCall, signedInUser } from './helpers/rest'

// AC 17: the member's most recent PRIOR session for an exercise, across ALL
// programs.

let payload: Payload
let alex: User
let cookie: string
let squat: Exercise
let template: WorkoutDayTemplate
let programA: WeekProgram
let programC: WeekProgram

// The request the site sends: lastSessionFor in apps/site/src/lib/workouts.ts.
// This is a copy, because the cms image type-checks these tests without
// apps/site, so a change to the site's request turns nothing red here. It
// proves that the cms answers that request by these rules. The site's half is
// tests/e2e/workout-logging.e2e.spec.ts, which CI does not run.
const lastSession = async (excludeLogId?: number): Promise<SessionLog> => {
  const params = new URLSearchParams({
    limit: '1',
    depth: '1',
    sort: '-date,-createdAt',
    pagination: 'false',
    'select[member]': 'false',
    'populate[week-programs][name]': 'true',
    'populate[workout-day-templates][name]': 'true',
    'populate[exercises][name]': 'true',
    'where[member][equals]': String(alex.id),
    'where[entries.exercise][equals]': String(squat.id),
  })
  if (excludeLogId !== undefined) params.set('where[id][not_equals]', String(excludeLogId))
  return (await restCall('GET', `session-logs?${params}`, { cookie })).body.docs[0]
}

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
  // The server sets the date on create, so a fixture backdates with an update.
  return payload.update({
    collection: 'session-logs',
    id: created.id,
    data: { date: backdateTo },
    user: alex,
    overrideAccess: false,
  })
}

describe('last-session lookup (AC 17)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    ;({ user: alex, cookie } = await signedInUser(payload, {
      name: 'Alex',
      email: 'alex-last-session@example.com',
      role: 'member',
    }))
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

  it('returns the more recent session, whichever program each ran under', async () => {
    const newer = await logSession(programC, 190, '2026-07-05')
    await logSession(programA, 185, '2026-07-01')

    const found = await lastSession()
    expect(found.id).toBe(newer.id)
    expect(found.entries?.[0]?.sets?.[0]?.weight).toBe(190)
  })

  it('breaks a same-date tie by creation order (later-created wins)', async () => {
    await logSession(programA, 195, '2026-07-06')
    const second = await logSession(programC, 200, '2026-07-06')

    expect((await lastSession()).id).toBe(second.id)
  })

  it("from a session's own view, returns the PRIOR session, not the viewed one", async () => {
    const prior = await logSession(programA, 205, '2026-07-07')
    const viewed = await logSession(programC, 210, '2026-07-08')

    expect((await lastSession(viewed.id)).id).toBe(prior.id)
  })
})
