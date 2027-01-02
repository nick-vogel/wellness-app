import {
  commitTransaction,
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  Payload,
} from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { lockMemberDayRow } from '@/endpoints/daily'
import { lockRow } from '@/lib/lockRow'
import { rowsToday, today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'
import { doneOrQueued } from './helpers/overlap'

// Spec AC 10 (per-member days): regeneration serializes on a FOR UPDATE of
// the CALLER's OWN member-day row. The only concurrent writer of that row is
// the caller themself (second device, double-fired GET) - the other member
// cannot reach it at all. Two scenarios:
//   1. Two concurrent state GETs from the same member -> both 200, exactly
//      one generated set of rows (an unserialized double regeneration could
//      replace the rows one GET has just answered with).
//   2. A held lock blocks a second regeneration until commit; the blocked
//      GET then re-checks staleness under the lock and skips (no row churn).

let payload: Payload
let alex: User
let dinner: Dinner
let eggs: Food

const getState = (user: User) =>
  callEndpoint<{ rows: { id: number }[]; myDay: { loggedComplete: boolean } }>(
    '/daily/state',
    'get',
    user,
  )

const postAnswers = (user: User, body: unknown) =>
  callEndpoint('/daily/answers', 'post', user, body)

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

  it('two concurrent first GETs: both 200, one generated set, no duplicates', async () => {
    // Answer without generating (POST never generates).
    const answersRes = await postAnswers(alex, { dinner: dinner.id })
    expect(answersRes.status).toBe(200)
    expect(await rowsToday(alex)).toHaveLength(0)

    // Both GETs see the stale (never-generated) stamp and race to
    // regenerate. The row lock serializes them; the loser re-checks under
    // the lock and skips. Without the lock, the second could delete the
    // first one's rows and insert its own.
    const [a, b] = await Promise.all([getState(alex), getState(alex)])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)

    const rows = await rowsToday(alex)
    expect(rows).toHaveLength(2)
    const identities = rows.map((r) => `${r.mealSlot}::${String(r.food)}`)
    expect(new Set(identities).size).toBe(2)
    expect((await myDayInDb(alex))?.generatedFor?.generated).toBe(true)

    // Both responses served the same generated set.
    expect(a.body.rows.map((r) => r.id).sort()).toEqual(b.body.rows.map((r) => r.id).sort())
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
    const rowsBefore = await rowsToday(alex)

    // T1: regeneration-shaped transaction - take the caller's own row lock,
    // write a FRESH stamp and mark the day done, hold the transaction open.
    // The finally rolls T1 back if an assertion fails mid-flight
    // (killTransaction is a no-op post-commit) so cleanup never stalls behind
    // this test's lock.
    const req1 = await createLocalReq({ user: alex }, payload)
    await initTransaction(req1)
    let res: Awaited<ReturnType<typeof getState>>
    try {
      await lockMemberDayRow(req1, day!.id)
      await payload.update({
        collection: 'member-days',
        id: day!.id,
        data: { loggedComplete: true },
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
      const race = getState(alex)
      expect(await doneOrQueued(payload, race)).toBe(false) // waits for the lock

      await commitTransaction(req1) // stamp is now durable
      res = await race
    } finally {
      await killTransaction(req1)
    }
    expect(res.status).toBe(200)
    // T2 read the day before T1 committed, and answers with the day after it.
    expect(res.body.myDay.loggedComplete).toBe(true)

    // T2 re-checked staleness under the lock, found the fresh stamp, and
    // regenerated nothing: the same row ids survive.
    const rowsAfter = await rowsToday(alex)
    expect(rowsAfter.map((r) => r.id).sort()).toEqual(rowsBefore.map((r) => r.id).sort())
    expect((await myDayInDb(alex))?.generatedFor?.generated).toBe(true)
  })

  it('a tick that lands while the day is rebuilt is kept, and the day opens (wellness#242)', async () => {
    const day = await myDayInDb(alex)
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
    const [ticked, other] = await rowsToday(alex)

    const tick = await createLocalReq({ user: alex }, payload)
    await initTransaction(tick)
    let res: Awaited<ReturnType<typeof getState>>
    try {
      await payload.update({
        collection: 'check-offs',
        id: ticked.id,
        data: { checked: true },
        depth: 0,
        req: tick,
        overrideAccess: false,
      })
      // The rebuild still sees the row unchecked, and its delete waits for the tick.
      const rebuild = getState(alex)
      expect(await doneOrQueued(payload, rebuild)).toBe(false)
      await commitTransaction(tick)
      res = await rebuild
    } finally {
      await killTransaction(tick)
    }

    expect(res.status).toBe(200)
    expect(res.body.rows).toHaveLength(2)
    expect(res.body.rows).toContainEqual(expect.objectContaining({ id: ticked.id, checked: true }))
    expect(res.body.rows.map((r) => r.id)).not.toContain(other.id)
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
    const req1 = await createLocalReq({ user: alex }, payload)
    await initTransaction(req1)
    let res: { status: number }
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
      const race = postAnswers(alex, { dinner: dinner.id })
      expect(await doneOrQueued(payload, race)).toBe(false) // waits for the lock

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
      postAnswers(racer, { dinner: dinner.id }),
      postAnswers(racer, { dinner: dinner.id }),
    ])
    // At least one wins outright; the loser either errored on the unique
    // index (create race) or serialized into the update path - both fine.
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<{ status: number; body: unknown }> => r.status === 'fulfilled',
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
  })

  // READ COMMITTED hides an uncommitted day row from the dinner's delete check,
  // and the foreign key then blanks the dinner on that day (wellness#132).
  it('a dinner delete waits for an in-flight day that picks it, then refuses', async () => {
    const picked = await payload.create({ collection: 'dinners', data: { name: 'Conc Picked' } })
    const day = (await myDayInDb(alex))!

    const dayReq = await createLocalReq({ user: alex }, payload)
    await initTransaction(dayReq)
    try {
      await lockMemberDayRow(dayReq, day.id)
      await payload.update({
        collection: 'member-days',
        id: day.id,
        data: { dinner: picked.id },
        req: dayReq,
        overrideAccess: false,
      })

      const deletion = payload
        .delete({ collection: 'dinners', id: picked.id, user: alex, overrideAccess: false })
        .then(
          () => 'deleted',
          (error: { status?: number }) => error.status,
        )
      expect(await doneOrQueued(payload, deletion)).toBe(false)

      // The day transaction writes again while the delete waits on it, as
      // regeneration does for its stamp: a circular wait would abort one side.
      await payload.update({
        collection: 'member-days',
        id: day.id,
        data: {},
        req: dayReq,
        overrideAccess: false,
        context: {
          setMemberDayStamp: { dinner: picked.id, gateAnswer: null, generated: true },
        },
      })
      await commitTransaction(dayReq)

      expect(await deletion).toBe(400)
    } finally {
      await killTransaction(dayReq)
    }
    const stored = await myDayInDb(alex)
    expect(stored?.dinner).toBe(picked.id)
    expect(stored?.generatedFor?.dinner).toBe(picked.id)
  })

  it('a dinner delete that locks first finishes while a pick of that dinner waits, and the day keeps its dinner', async () => {
    const doomed = await payload.create({ collection: 'dinners', data: { name: 'Conc Doomed' } })
    const before = (await myDayInDb(alex))!.dinner

    const deleteReq = await createLocalReq({ user: alex }, payload)
    await initTransaction(deleteReq)
    try {
      await lockRow(deleteReq, 'dinners', doomed.id)

      // The pick holds its member-day lock while it waits for the dinner.
      const pick = postAnswers(alex, { dinner: doomed.id }).then(
        () => 'picked',
        () => 'refused',
      )
      expect(await doneOrQueued(payload, pick)).toBe(false)

      await payload.delete({
        collection: 'dinners',
        id: doomed.id,
        req: deleteReq,
        overrideAccess: false,
      })
      await commitTransaction(deleteReq)

      expect(await pick).toBe('refused')
    } finally {
      await killTransaction(deleteReq)
    }
    expect((await myDayInDb(alex))?.dinner).toBe(before)
  })

  it('a dinner delete without a transaction is refused, because it cannot lock', async () => {
    const kept = await payload.create({ collection: 'dinners', data: { name: 'Conc Kept' } })
    await expect(
      payload.delete({ collection: 'dinners', id: kept.id, disableTransaction: true }),
    ).rejects.toThrow('no transaction session')
    expect((await payload.findByID({ collection: 'dinners', id: kept.id })).id).toBe(kept.id)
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
    const body = { mealSlot: '5', foodId: eggs.id, amount: 1, unit: 'servings' }
    const results = await Promise.allSettled([
      callEndpoint('/daily/add', 'post', racer, body),
      callEndpoint('/daily/add', 'post', racer, body),
    ])

    // Neither caller sees an error: the DB serialized them.
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<{ status: number; body: unknown }> => r.status === 'fulfilled',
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
  })
})
