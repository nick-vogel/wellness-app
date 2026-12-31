import {
  commitTransaction,
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  Payload,
  type PayloadRequest,
} from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints, lockMemberDayRow } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// Spec AC 10 (per-member days): regeneration serializes on a FOR UPDATE of
// the CALLER's OWN member-day row. The only concurrent writer of that row is
// the caller themself (second device, double-fired GET) - the other member
// cannot reach it at all. Two scenarios:
//   1. Two concurrent state GETs from the same member -> both 200, exactly
//      one generated set of rows (an unserialized double regeneration would
//      double-insert and trip the check-off identity index, 500ing one GET).
//   2. A held lock blocks a second regeneration until commit; the blocked
//      GET then re-checks staleness under the lock and skips (no row churn).
//
// This suite runs last (z- prefix is vestigial; the sequencer sorts by
// duration) and cleans up its own member-days.

let payload: Payload
let alex: User
let dinner: Dinner
let eggs: Food

const today = () => todayInHousehold('America/New_York')

const stateEndpoint = () => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/state' && e.method === 'get')
  if (!found) throw new Error('no state endpoint')
  return found
}

const answersEndpoint = () => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/answers' && e.method === 'post')
  if (!found) throw new Error('no answers endpoint')
  return found
}

const makeReq = async (user: User, body?: unknown): Promise<PayloadRequest> => {
  const req = (await createLocalReq({ user }, payload)) as PayloadRequest
  ;(req as { query?: unknown }).query = {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => body ?? {}
  return req
}

const rowsInDb = async (member: User) =>
  (
    await payload.find({
      collection: 'check-offs',
      where: {
        and: [{ member: { equals: member.id } }, { date: { equals: today() } }],
      },
      depth: 0,
      limit: 100,
    })
  ).docs

const myDayInDb = async (member: User) =>
  (
    await payload.find({
      collection: 'member-days',
      where: {
        and: [{ member: { equals: member.id } }, { date: { equals: today() } }],
      },
      depth: 0,
      limit: 1,
    })
  ).docs[0] ?? null

describe('same-member regeneration concurrency (spec AC 10)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Conc Alex', email: 'conc-alex@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Conc Dinner' } })
    eggs = await payload.create({
      collection: 'foods',
      data: { name: 'Conc Eggs', macros: { calories: 70, protein: 6, carbs: 0, fat: 5, fiber: 0 } },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: alex.id,
        dinner: dinner.id,
        withGate: false,
        rows: [
          { mealSlot: '1', food: eggs.id, qty: 2 },
          { mealSlot: '2', food: eggs.id, qty: 1 },
        ],
      },
    })
  })

  afterAll(async () => {
    await payload.delete({
      collection: 'check-offs',
      where: { member: { equals: alex.id } },
    })
    await payload.delete({
      collection: 'member-days',
      where: { member: { equals: alex.id } },
    })
  })

  it('two concurrent first GETs: both 200, one generated set, no duplicates', async () => {
    // Answer without generating (POST never generates).
    const answersRes = await answersEndpoint().handler(
      await makeReq(alex, { dinner: dinner.id }),
    )
    expect(answersRes.status).toBe(200)
    expect(await rowsInDb(alex)).toHaveLength(0)

    // Both GETs see the stale (never-generated) stamp and race to
    // regenerate. The row lock serializes them; the loser re-checks under
    // the lock and skips. Without the lock, both would insert and the
    // second would trip the (member, date, mealSlot, food) unique index.
    const [a, b] = await Promise.all([
      stateEndpoint().handler(await makeReq(alex)),
      stateEndpoint().handler(await makeReq(alex)),
    ])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)

    const rows = await rowsInDb(alex)
    expect(rows).toHaveLength(2)
    const identities = rows.map((r) => `${r.mealSlot}::${String(r.food)}`)
    expect(new Set(identities).size).toBe(2)
    expect((await myDayInDb(alex))?.generatedFor?.generated).toBe(true)

    // Both responses served the same generated set.
    const bodyA = (await a.json()) as { rows: { id: number }[] }
    const bodyB = (await b.json()) as { rows: { id: number }[] }
    expect(bodyA.rows.map((r) => r.id).sort()).toEqual(bodyB.rows.map((r) => r.id).sort())
  })

  it('a held row lock blocks a second regeneration; it skips after commit', async () => {
    // Make the stamp stale again so a GET wants to regenerate.
    const day = await myDayInDb(alex)
    expect(day).not.toBeNull()
    await payload.update({
      collection: 'member-days',
      id: day!.id,
      data: {},
      user: alex,
      overrideAccess: false,
      context: {
        setMemberDayStamp: { dinner: null, gateAnswer: null, generated: false },
      },
    })
    const rowsBefore = await rowsInDb(alex)

    // T1: regeneration-shaped transaction - take the caller's own row lock,
    // write a FRESH stamp, hold the transaction open. The finally rolls T1
    // back if an assertion fails mid-flight (killTransaction is a no-op
    // post-commit) so cleanup never stalls behind this test's lock.
    const req1 = (await createLocalReq({ user: alex }, payload)) as PayloadRequest
    await initTransaction(req1)
    let res: Response
    try {
      await lockMemberDayRow(req1, day!.id)
      await payload.update({
        collection: 'member-days',
        id: day!.id,
        data: {},
        depth: 0,
        req: req1,
        overrideAccess: false,
        context: {
          setMemberDayStamp: { dinner: dinner.id, gateAnswer: null, generated: true },
        },
      })

      // T2: a state GET from the same member (second device). It sees the
      // stale pre-commit stamp, enters regeneration, and must BLOCK on the
      // row lock rather than proceed.
      // Promise.resolve: the handler type is Response | Promise<Response>, and
      // the race bookkeeping below needs the promise shape either way.
      const race = Promise.resolve(stateEndpoint().handler(await makeReq(alex)))
      let raceSettled = false
      // Both callbacks: a rejection during the wait window must mark the
      // race settled (and fail the assertion) rather than surface as an
      // unhandled rejection on this derived promise.
      void race.then(
        () => {
          raceSettled = true
        },
        () => {
          raceSettled = true
        },
      )
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(raceSettled).toBe(false) // still blocked on the lock

      await commitTransaction(req1) // stamp is now durable
      res = await race
    } finally {
      await killTransaction(req1)
    }
    expect(res.status).toBe(200)

    // T2 re-checked staleness under the lock, found the fresh stamp, and
    // regenerated nothing: the same row ids survive.
    const rowsAfter = await rowsInDb(alex)
    expect(rowsAfter.map((r) => r.id).sort()).toEqual(rowsBefore.map((r) => r.id).sort())
    expect((await myDayInDb(alex))?.generatedFor?.generated).toBe(true)
  })

  it('a racing answers re-tap cannot erase a stamp committed under the lock', async () => {
    // v1's B1 regression, carried to member-days: payload.update snapshots
    // originalDoc before blocking on the row lock, and the hook pins
    // generatedFor to that snapshot - an UNLOCKED answers update racing a
    // regeneration would overwrite the freshly committed stamp with the
    // stale pre-stamp value. The answers path must take the same lock.
    const day = await myDayInDb(alex)
    expect(day).not.toBeNull()
    // Start from a cleared stamp so an erased stamp is distinguishable from
    // a preserved one.
    await payload.update({
      collection: 'member-days',
      id: day!.id,
      data: {},
      user: alex,
      overrideAccess: false,
      context: {
        setMemberDayStamp: { dinner: null, gateAnswer: null, generated: false },
      },
    })

    // T1: regeneration-shaped transaction - lock the row, write the FRESH
    // stamp, hold the transaction open.
    const req1 = (await createLocalReq({ user: alex }, payload)) as PayloadRequest
    await initTransaction(req1)
    let res: Response
    try {
      await lockMemberDayRow(req1, day!.id)
      await payload.update({
        collection: 'member-days',
        id: day!.id,
        data: {},
        depth: 0,
        req: req1,
        overrideAccess: false,
        context: {
          setMemberDayStamp: { dinner: dinner.id, gateAnswer: null, generated: true },
        },
      })

      // T2: the caller's other device re-taps the SAME dinner while T1
      // holds the lock. The locked answers path must block and only read
      // originalDoc after T1 commits.
      // Promise.resolve: same handler-type reason as the state race above.
      const race = Promise.resolve(
        answersEndpoint().handler(await makeReq(alex, { dinner: dinner.id })),
      )
      let raceSettled = false
      // Both callbacks: a rejection during the wait window must mark the
      // race settled (and fail the assertion) rather than surface as an
      // unhandled rejection on this derived promise.
      void race.then(
        () => {
          raceSettled = true
        },
        () => {
          raceSettled = true
        },
      )
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(raceSettled).toBe(false) // still blocked on the lock

      await commitTransaction(req1) // stamp is now durable
      res = await race
    } finally {
      await killTransaction(req1)
    }
    expect(res.status).toBe(200)

    // The stamp survived the re-tap.
    expect((await myDayInDb(alex))?.generatedFor?.generated).toBe(true)
  })

  it('two concurrent FIRST answers POSTs create exactly one member-day (AC 2)', async () => {
    // The find-or-create race: both misses race to create; the compound
    // (member, date) unique index makes the loser error and the client
    // refetch recovers. A dedicated member so no earlier test pre-created
    // the day.
    const racer = await payload.create({
      collection: 'users',
      data: { name: 'Conc Racer', email: 'conc-racer@example.com' },
    })
    const results = await Promise.allSettled([
      answersEndpoint().handler(await makeReq(racer, { dinner: dinner.id })),
      answersEndpoint().handler(await makeReq(racer, { dinner: dinner.id })),
    ])
    // At least one wins outright; the loser either errored on the unique
    // index (create race) or serialized into the update path - both fine.
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Response> => r.status === 'fulfilled',
    )
    expect(fulfilled.length).toBeGreaterThanOrEqual(1)
    expect(fulfilled.some((r) => r.value.status === 200)).toBe(true)

    // The contract: exactly ONE member-day row exists for (member, date).
    const days = await payload.find({
      collection: 'member-days',
      where: {
        and: [{ member: { equals: racer.id } }, { date: { equals: today() } }],
      },
      depth: 0,
      limit: 10,
    })
    expect(days.docs).toHaveLength(1)

    await payload.delete({ collection: 'member-days', where: { member: { equals: racer.id } } })
  })

  // v2 AC 6: two simultaneous adds of the SAME food must not double-count and
  // must not 500. The handler cannot win this with a find-then-create plus a
  // retry (under READ COMMITTED the duplicate guard cannot see a concurrent
  // uncommitted row, and the 23505 that follows poisons the transaction), so
  // it is a single atomic INSERT ... ON CONFLICT DO UPDATE. The database
  // resolves the race; this test is what proves it.
  it('two simultaneous adds of the same food leave ONE row with the summed qty', async () => {
    const racer = await payload.create({
      collection: 'users',
      data: { name: 'Add Racer', email: 'add-racer@example.com' },
    })
    const addEndpoint = () => {
      const found = dailyEndpoints.find((e) => e.path === '/daily/add' && e.method === 'post')
      if (!found) throw new Error('no /daily/add endpoint')
      return found
    }

    const body = { mealSlot: '5', foodId: eggs.id, qty: 1 }
    const results = await Promise.allSettled([
      addEndpoint().handler(await makeReq(racer, body)),
      addEndpoint().handler(await makeReq(racer, body)),
    ])

    // Neither caller sees an error: the DB serialized them.
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Response> => r.status === 'fulfilled',
    )
    expect(fulfilled).toHaveLength(2)
    for (const r of fulfilled) expect(r.value.status).toBe(200)

    const rows = await payload.find({
      collection: 'check-offs',
      where: {
        and: [{ member: { equals: racer.id } }, { food: { equals: eggs.id } }],
      },
      depth: 0,
      limit: 10,
    })
    // Exactly one row, carrying BOTH adds.
    expect(rows.docs).toHaveLength(1)
    expect(rows.docs[0]!.qty).toBe(2)

    await payload.delete({ collection: 'check-offs', where: { member: { equals: racer.id } } })
  })
})
