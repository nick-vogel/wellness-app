import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Exercise, User } from '@/payload-types'

// Ad-hoc cardio sessions (2026-07-09): walk/run entries log distance +
// time, with NO program/programDay; program and programDay must otherwise
// travel together.

let payload: Payload
let alex: User
let walk: Exercise

describe('cardio session logs', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-cardio@example.com' },
    })
    const cardio = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Cardio Test' },
    })
    walk = await payload.create({
      collection: 'exercises',
      data: { name: 'Cardio Test Walk', category: cardio.id, kind: 'cardio' },
    })
  })

  it('reads back an ad-hoc cardio session with distance + time and no program', async () => {
    const { id } = await payload.create({
      collection: 'session-logs',
      data: {
        member: alex.id,
        entries: [{ exercise: walk.id, distance: 2.1, durationSeconds: 1920 }],
      },
      user: alex,
      overrideAccess: false,
    })
    const log = await payload.findByID({
      collection: 'session-logs',
      id,
      user: alex,
      overrideAccess: false,
    })
    expect(log.program ?? null).toBeNull()
    expect(log.programDay ?? null).toBeNull()
    expect(log.date).toBeTruthy()
    expect(log.entries?.[0].distance).toBe(2.1)
    expect(log.entries?.[0].durationSeconds).toBe(1920)
  })

  it('rejects program without programDay (and vice versa)', async () => {
    const template = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Cardio Test Day', exercises: [{ exercise: walk.id }] },
    })
    const program = await payload.create({
      collection: 'week-programs',
      data: { name: 'Cardio Test Week', days: [{ day: template.id }], scheme: { sets: 3, reps: '8' } },
    })
    await expect(
      payload.create({
        collection: 'session-logs',
        data: {
          member: alex.id,
          program: program.id,
          entries: [{ exercise: walk.id, distance: 1 }],
        },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/must be set together/)
    await expect(
      payload.create({
        collection: 'session-logs',
        data: {
          member: alex.id,
          programDay: template.id,
          entries: [{ exercise: walk.id, distance: 1 }],
        },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/must be set together/)
  })

  it('the last-session lookup returns the cardio entry across ad-hoc sessions', async () => {
    const newer = await payload.create({
      collection: 'session-logs',
      data: {
        member: alex.id,
        entries: [{ exercise: walk.id, distance: 3, durationSeconds: 2712 }],
      },
      user: alex,
      overrideAccess: false,
    })
    const found = await payload.find({
      collection: 'session-logs',
      where: {
        and: [{ member: { equals: alex.id } }, { 'entries.exercise': { equals: walk.id } }],
      },
      sort: ['-date', '-createdAt'],
      limit: 1,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    expect(found.docs[0].id).toBe(newer.id)
    expect(found.docs[0].entries?.[0].distance).toBe(3)
    expect(found.docs[0].entries?.[0].durationSeconds).toBe(2712)
  })
})
