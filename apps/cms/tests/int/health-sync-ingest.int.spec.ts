import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DailyHealthTotal, User, WeightReading } from '@/payload-types'
import { createSessionCookie } from '@/lib/auth/sessions'
import { cookiePair, restCall, type CallOptions } from './helpers/rest'

// wellness#56 POST /api/health-sync/ingest: a member's sync token posts
// weight samples as Apple Health readings, idempotently, for that member only,
// and a reading its owner deleted stays deleted on the next sync.

let payload: Payload
let alex: User
let sam: User
let alexCookie: string
let samCookie: string

const BATCH = [
  { recordedAt: '2026-12-22T07:01:40.000Z', weightKg: 61.2 },
  { recordedAt: '2026-12-23T07:00:02.000Z', weightKg: 61.0 },
  { recordedAt: '2026-12-24T02:02:11-05:00', weightKg: 60.8 },
]
const BATCH_KEYS = [
  '2026-12-22T07:01:40.000Z',
  '2026-12-23T07:00:02.000Z',
  '2026-12-24T07:02:11.000Z',
]

const ingest = (token: string | null, body: unknown, extra: CallOptions = {}) =>
  restCall('POST', 'health-sync/ingest', { bearer: token, body, origin: null, ...extra })

const newToken = async (cookie: string): Promise<string> =>
  (await restCall('POST', 'health-sync/token', { cookie })).body.token

const readingsOf = async (memberId: number) =>
  (
    await payload.find({
      collection: 'weight-readings',
      where: { member: { equals: memberId } },
      sort: 'recordedAt',
      pagination: false,
      depth: 0,
    })
  ).docs as WeightReading[]

const totalsOf = async (memberId: number) =>
  (
    await payload.find({
      collection: 'daily-health-totals',
      where: { member: { equals: memberId } },
      sort: 'date',
      pagination: false,
      depth: 0,
    })
  ).docs as DailyHealthTotal[]

const lastSyncedAtOf = async (memberId: number) =>
  ((await payload.findByID({ collection: 'users', id: memberId, depth: 0 })) as User).syncToken
    ?.lastSyncedAt ?? null

// System-level deletes have no req.user, so they record no deletion.
const clearMember = async (memberId: number) => {
  await payload.delete({
    collection: 'weight-readings',
    where: { member: { equals: memberId } },
  })
  await payload.delete({
    collection: 'weight-reading-deletions',
    where: { member: { equals: memberId } },
  })
  await payload.delete({
    collection: 'daily-health-totals',
    where: { member: { equals: memberId } },
  })
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Ingest Alex', email: 'ingest-alex@example.com', role: 'admin' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Ingest Sam', email: 'ingest-sam@example.com', role: 'member' },
  })
  alexCookie = cookiePair(await createSessionCookie(payload, alex))
  samCookie = cookiePair(await createSessionCookie(payload, sam))
})

beforeEach(async () => {
  await clearMember(alex.id)
  await clearMember(sam.id)
})

describe('a batch of weight samples', () => {
  it('lands as Apple Health readings for the token’s member, and /me shows the sync time', async () => {
    const token = await newToken(samCookie)

    const res = await ingest(token, { weights: BATCH })

    expect(res.status).toBe(200)
    const rows = await readingsOf(sam.id)
    expect(rows.map((r) => [r.recordedAt, r.weightKg, r.source])).toEqual([
      [BATCH_KEYS[0], 61.2, 'apple-health'],
      [BATCH_KEYS[1], 61.0, 'apple-health'],
      [BATCH_KEYS[2], 60.8, 'apple-health'],
    ])
    expect(res.body.weights).toMatchObject({ received: 3, created: 3, rejected: 0 })

    const me = await restCall('GET', 'users/me', { cookie: samCookie })
    expect(me.body.user.syncToken.lastSyncedAt).toBe(res.body.syncedAt)
  })

  it('posted twice leaves the same rows, each reported unchanged', async () => {
    const token = await newToken(samCookie)
    await ingest(token, { weights: BATCH })
    const firstIds = (await readingsOf(sam.id)).map((r) => r.id)

    const again = await ingest(token, { weights: BATCH })

    expect(again.status).toBe(200)
    expect((await readingsOf(sam.id)).map((r) => r.id)).toEqual(firstIds)
    expect(again.body.weights.results.map((r: { status: string }) => r.status)).toEqual([
      'unchanged',
      'unchanged',
      'unchanged',
    ])
  })

  it('re-sent at the same timestamp with a new weight updates that row instead of adding one', async () => {
    const token = await newToken(samCookie)
    await ingest(token, { weights: BATCH })
    const before = await readingsOf(sam.id)

    const res = await ingest(token, {
      weights: [{ recordedAt: BATCH_KEYS[1], weightKg: 60.95 }],
    })

    expect(res.body.weights.results).toEqual([
      { index: 0, recordedAt: BATCH_KEYS[1], status: 'updated' },
    ])
    const after = await readingsOf(sam.id)
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id))
    expect(after[1]!.weightKg).toBe(60.95)
  })

  it('rejects only the bad samples and stores the good ones beside them', async () => {
    const token = await newToken(samCookie)
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()

    const res = await ingest(token, {
      weights: [
        BATCH[0],
        { recordedAt: future, weightKg: 61 },
        { recordedAt: '2026-12-23T07:00:02', weightKg: 61 },
        { recordedAt: BATCH_KEYS[1], weightKg: 0 },
        BATCH[2],
      ],
    })

    expect(res.status).toBe(200)
    expect(res.body.weights.results.map((r: { status: string }) => r.status)).toEqual([
      'created',
      'rejected',
      'rejected',
      'rejected',
      'created',
    ])
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([
      BATCH_KEYS[0],
      BATCH_KEYS[2],
    ])
  })

  it('rejects a weight under the 0.1 kg floor as one sample, and the rest of the batch still lands', async () => {
    const token = await newToken(samCookie)

    const res = await ingest(token, {
      weights: [{ recordedAt: BATCH_KEYS[0], weightKg: 0.045359 }, BATCH[1]],
    })

    expect(res.status).toBe(200)
    expect(res.body.weights.results.map((r: { status: string }) => r.status)).toEqual([
      'rejected',
      'created',
    ])
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([BATCH_KEYS[1]])
    expect(await lastSyncedAtOf(sam.id)).toBe(res.body.syncedAt)
  })

  it('with no samples still records the sync, so a quiet phone shows as syncing', async () => {
    const token = await newToken(samCookie)

    const res = await ingest(token, {})

    expect(res.status).toBe(200)
    expect(res.body.weights).toMatchObject({ received: 0, results: [] })
    expect(res.body.dailyTotals).toEqual({
      received: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
      rejected: 0,
      results: [],
    })
    expect(await lastSyncedAtOf(sam.id)).toBe(res.body.syncedAt)
  })

  it.each([
    ['more than 500 samples', { weights: Array.from({ length: 501 }, () => BATCH[0]) }],
    ['a weights value that is not an array', { weights: BATCH[0] }],
    ['an explicit null weights value', { weights: null }],
    ['a body that is an array', BATCH],
  ])('is refused with 400 for %s, writing nothing', async (_label, body) => {
    const token = await newToken(samCookie)
    const before = await lastSyncedAtOf(sam.id)

    const res = await ingest(token, body)

    expect(res.status).toBe(400)
    expect(await readingsOf(sam.id)).toEqual([])
    expect(await lastSyncedAtOf(sam.id)).toBe(before)
  })

  it('is refused with 400 for a body that is not JSON', async () => {
    const token = await newToken(samCookie)
    const res = await ingest(token, undefined, { rawBody: 'weights=1' })
    expect(res.status).toBe(400)
  })
})

describe('a refused token', () => {
  it('missing, malformed, wrong, rotated or revoked gets one identical 401 and writes nothing', async () => {
    const rotated = await newToken(samCookie)
    await newToken(samCookie)
    const revokedOwner = alexCookie
    const revoked = await newToken(revokedOwner)
    await restCall('DELETE', 'health-sync/token', { cookie: revokedOwner })
    const before = { sam: await lastSyncedAtOf(sam.id), alex: await lastSyncedAtOf(alex.id) }

    const attempts = {
      missing: await ingest(null, { weights: BATCH }),
      malformed: await ingest('not-a-sync-token', { weights: BATCH }),
      wrong: await ingest(`wsync_${'Z'.repeat(43)}`, { weights: BATCH }),
      rotated: await ingest(rotated, { weights: BATCH }),
      revoked: await ingest(revoked, { weights: BATCH }),
    }

    const seen = Object.entries(attempts).map(([label, res]) => ({
      label,
      status: res.status,
      challenge: res.headers.get('WWW-Authenticate'),
      body: res.body,
    }))
    const expected = {
      status: 401,
      challenge: 'Bearer',
      body: { error: 'Sync token missing, wrong or revoked.' },
    }
    expect(seen).toEqual(Object.keys(attempts).map((label) => ({ label, ...expected })))
    expect(await readingsOf(sam.id)).toEqual([])
    expect(await readingsOf(alex.id)).toEqual([])
    expect({ sam: await lastSyncedAtOf(sam.id), alex: await lastSyncedAtOf(alex.id) }).toEqual(
      before,
    )
  })
})

describe('the token’s member', () => {
  it('is the only member written, even with the other member’s session cookie and a member field in the body', async () => {
    const samToken = await newToken(samCookie)
    const alexSyncBefore = await lastSyncedAtOf(alex.id)

    const res = await ingest(
      samToken,
      { member: alex.id, weights: [{ ...BATCH[0], member: alex.id }] },
      { cookie: alexCookie, origin: undefined },
    )

    expect(res.status).toBe(200)
    expect(await readingsOf(alex.id)).toEqual([])
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([BATCH_KEYS[0]])
    expect(await lastSyncedAtOf(alex.id)).toBe(alexSyncBefore)
  })
})

describe('an insert that fails', () => {
  type CreateArgs = Parameters<Payload['create']>[0]
  const isIngestInsert = (args: CreateArgs) =>
    args.collection === 'weight-readings' &&
    Boolean(args.req) &&
    (args.data as { source?: string }).source === 'apple-health'

  // Wraps the real create, so every write the ingest makes still runs
  // Payload's hooks, access and database; onInsert sees only its inserts.
  const wrapIngestInserts = (
    onInsert: (args: CreateArgs, realCreate: Payload['create']) => Promise<unknown>,
  ) => {
    const realCreate = payload.create.bind(payload) as Payload['create']
    vi.spyOn(payload, 'create').mockImplementation(((args: CreateArgs) =>
      isIngestInsert(args) ? onInsert(args, realCreate) : realCreate(args)) as Payload['create'])
  }

  // The other sync's insert of the same sample lands just before this one,
  // so this insert fails for real on the duplicate check.
  const concurrentSyncWins = (winnerKg: number) => {
    let inserts = 0
    wrapIngestInserts(async (args, realCreate) => {
      inserts += 1
      if (inserts === 1) {
        await realCreate({
          collection: 'weight-readings',
          data: { member: sam.id, recordedAt: BATCH_KEYS[0], weightKg: winnerKg, source: 'apple-health' },
        })
      }
      return realCreate(args)
    })
    return () => inserts
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('because a concurrent sync inserted the same sample is compared with that row, and a repeat in the batch is not inserted again', async () => {
    const token = await newToken(samCookie)
    const insertCount = concurrentSyncWins(BATCH[0].weightKg)

    const res = await ingest(token, { weights: [BATCH[0], BATCH[0]] })

    expect(res.status).toBe(200)
    expect(res.body.weights.results.map((r: { status: string }) => r.status)).toEqual([
      'unchanged',
      'unchanged',
    ])
    expect((await readingsOf(sam.id)).map((r) => [r.recordedAt, r.weightKg])).toEqual([
      [BATCH_KEYS[0], BATCH[0].weightKg],
    ])
    expect(insertCount()).toBe(1)
  })

  it('because a concurrent sync inserted the same sample with another weight updates that row to the sent weight', async () => {
    const token = await newToken(samCookie)
    concurrentSyncWins(60.5)

    const res = await ingest(token, { weights: [BATCH[0]] })

    expect(res.status).toBe(200)
    expect(res.body.weights.results.map((r: { status: string }) => r.status)).toEqual(['updated'])
    expect((await readingsOf(sam.id)).map((r) => [r.recordedAt, r.weightKg])).toEqual([
      [BATCH_KEYS[0], BATCH[0].weightKg],
    ])
  })

  it('with no concurrent row fails the request with that insert’s own error, keeps the samples before it, and a retry finishes the batch', async () => {
    const token = await newToken(samCookie)
    const insertError = new Error('insert failed')
    wrapIngestInserts(async (args, realCreate) => {
      if ((args.data as { recordedAt?: string }).recordedAt === BATCH_KEYS[1]) throw insertError
      return realCreate(args)
    })
    const logged = vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    const syncedBefore = await lastSyncedAtOf(sam.id)

    const res = await ingest(token, { weights: BATCH })

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Sync failed. Try again.' })
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ err: insertError, msg: 'health-sync ingest failed' }),
    )
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([BATCH_KEYS[0]])
    expect(await lastSyncedAtOf(sam.id)).toBe(syncedBefore)

    vi.restoreAllMocks()
    const retry = await ingest(token, { weights: BATCH })

    expect(retry.body.weights.results.map((r: { status: string }) => r.status)).toEqual([
      'unchanged',
      'created',
      'created',
    ])
    expect(await lastSyncedAtOf(sam.id)).toBe(retry.body.syncedAt)
  })

  it('whose re-read for a concurrent row also fails still reports the insert’s own error', async () => {
    const token = await newToken(samCookie)
    const insertError = new Error('insert failed')
    const rereadError = new Error('re-read failed')
    let insertFailed = false
    wrapIngestInserts(async () => {
      insertFailed = true
      throw insertError
    })
    const realFind = payload.find.bind(payload) as Payload['find']
    vi.spyOn(payload, 'find').mockImplementation(((args: Parameters<Payload['find']>[0]) => {
      if (insertFailed && args.collection === 'weight-readings') throw rereadError
      return realFind(args)
    }) as Payload['find'])
    const logged = vi.spyOn(payload.logger, 'error').mockImplementation(() => {})

    const res = await ingest(token, { weights: [BATCH[0]] })

    expect(res.status).toBe(500)
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ err: insertError, msg: 'health-sync ingest failed' }),
    )
  })
})

describe('an Apple Health reading its owner deleted', () => {
  it('stays deleted on the next sync while the rest of the batch still arrives', async () => {
    const token = await newToken(samCookie)
    await ingest(token, { weights: BATCH })
    const victim = (await readingsOf(sam.id))[1]!

    const del = await restCall('DELETE', `weight-readings/${victim.id}`, { cookie: samCookie })
    expect(del.status).toBe(200)

    const newSample = { recordedAt: '2026-12-24T12:00:00.000Z', weightKg: 60.7 }
    const res = await ingest(token, { weights: [...BATCH, newSample] })

    expect(res.body.weights.results.map((r: { status: string }) => r.status)).toEqual([
      'unchanged',
      'deleted',
      'unchanged',
      'created',
    ])
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([
      BATCH_KEYS[0],
      BATCH_KEYS[2],
      newSample.recordedAt,
    ])
  })

  it('can be deleted again at the same timestamp after a REST-created copy', async () => {
    const make = () =>
      restCall('POST', 'weight-readings', {
        cookie: samCookie,
        body: { member: sam.id, recordedAt: BATCH_KEYS[0], weightKg: 61, source: 'apple-health' },
      })
    const first = await make()
    expect((await restCall('DELETE', `weight-readings/${first.body.doc.id}`, { cookie: samCookie })).status).toBe(200)
    const second = await make()

    const del = await restCall('DELETE', `weight-readings/${second.body.doc.id}`, {
      cookie: samCookie,
    })

    expect(del.status).toBe(200)
    expect(await readingsOf(sam.id)).toEqual([])
  })

  it('is remembered only for Apple Health: a deleted manual reading records nothing', async () => {
    const manual = await restCall('POST', 'weight-readings', {
      cookie: samCookie,
      body: { member: sam.id, recordedAt: BATCH_KEYS[0], weightKg: 61, source: 'manual' },
    })
    await restCall('DELETE', `weight-readings/${manual.body.doc.id}`, { cookie: samCookie })

    const records = await payload.find({
      collection: 'weight-reading-deletions',
      where: { member: { equals: sam.id } },
    })
    expect(records.totalDocs).toBe(0)
  })

  it('leaves a record no other member can read and no client can create', async () => {
    const token = await newToken(samCookie)
    await ingest(token, { weights: [BATCH[0]] })
    const victim = (await readingsOf(sam.id))[0]!
    await restCall('DELETE', `weight-readings/${victim.id}`, { cookie: samCookie })

    const samSees = await restCall('GET', 'weight-reading-deletions', { cookie: samCookie })
    const alexSees = await restCall('GET', 'weight-reading-deletions', { cookie: alexCookie })
    const forged = await restCall('POST', 'weight-reading-deletions', {
      cookie: alexCookie,
      body: { member: alex.id, recordedAt: BATCH_KEYS[1] },
    })

    expect(samSees.body.docs.map((d: { recordedAt: string }) => d.recordedAt)).toEqual([
      BATCH_KEYS[0],
    ])
    expect(alexSees.body.docs).toEqual([])
    expect(forged.status).toBe(403)
  })

  it('comes back on the next sync once its owner deletes the record', async () => {
    const token = await newToken(samCookie)
    await ingest(token, { weights: [BATCH[0]] })
    const victim = (await readingsOf(sam.id))[0]!
    await restCall('DELETE', `weight-readings/${victim.id}`, { cookie: samCookie })
    const record = await restCall('GET', 'weight-reading-deletions', { cookie: samCookie })

    await restCall('DELETE', `weight-reading-deletions/${record.body.docs[0].id}`, {
      cookie: samCookie,
    })
    const res = await ingest(token, { weights: [BATCH[0]] })

    expect(res.body.weights.results[0].status).toBe('created')
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([BATCH_KEYS[0]])
  })
})

describe('a batch of daily active energy and step totals', () => {
  it('stores active energy and steps for the token’s member and day, ignoring a member field or other cookie', async () => {
    const token = await newToken(samCookie)
    const alexSyncBefore = await lastSyncedAtOf(alex.id)

    const res = await ingest(
      token,
      {
        member: alex.id,
        timeZone: 'America/New_York',
        dailyTotals: [
          {
            member: alex.id,
            dayStart: '2026-12-23T05:00:00.000Z',
            activeEnergyKcal: 420.5,
            steps: 8412,
          },
          {
            dayStart: '2026-12-24T05:00:00.000Z',
            activeEnergyKcal: 315.25,
            steps: 6100,
          },
        ],
      },
      { cookie: alexCookie, origin: undefined },
    )

    expect(res.status).toBe(200)
    expect(res.body.dailyTotals).toEqual({
      received: 2,
      created: 2,
      updated: 0,
      unchanged: 0,
      rejected: 0,
      results: [
        { index: 0, date: '2026-12-23', status: 'created' },
        { index: 1, date: '2026-12-24', status: 'created' },
      ],
    })
    expect(await totalsOf(alex.id)).toEqual([])
    expect(await lastSyncedAtOf(alex.id)).toBe(alexSyncBefore)
    expect(
      (await totalsOf(sam.id)).map((r) => [r.date, r.activeEnergyKcal, r.steps, r.timeZone]),
    ).toEqual([
      ['2026-12-23', 420.5, 8412, 'America/New_York'],
      ['2026-12-24', 315.25, 6100, 'America/New_York'],
    ])
    const me = await restCall('GET', 'users/me', { cookie: samCookie })
    expect(me.body.user.syncToken.lastSyncedAt).toBe(res.body.syncedAt)
  })

  it('replaces totals on a later post (including downward revisions) and reports unchanged on identical repeats', async () => {
    const token = await newToken(samCookie)
    const first = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 420.5, steps: 8412 },
      ],
    })
    expect(first.status).toBe(200)
    const initialId = (await totalsOf(sam.id))[0]!.id

    const repeat = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 420.5, steps: 8412 },
      ],
    })
    expect(repeat.body.dailyTotals).toMatchObject({
      received: 1,
      created: 0,
      updated: 0,
      unchanged: 1,
      rejected: 0,
    })

    const revisedUp = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 610.75, steps: 10200 },
      ],
    })
    expect(revisedUp.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-23', status: 'updated' },
    ])
    const afterUp = await totalsOf(sam.id)
    expect(afterUp.map((r) => [r.id, r.activeEnergyKcal, r.steps])).toEqual([
      [initialId, 610.75, 10200],
    ])

    const revisedDown = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 500, steps: 9500 },
      ],
    })
    expect(revisedDown.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-23', status: 'updated' },
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.id, r.activeEnergyKcal, r.steps]),
    ).toEqual([[initialId, 500, 9500]])
  })

  it('preserves the omitted metric on partial updates and resolves duplicate dates in one batch in order', async () => {
    const token = await newToken(samCookie)

    const energyOnly = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [{ dayStart: '2026-12-22T05:00:00.000Z', activeEnergyKcal: 300 }],
    })
    expect(energyOnly.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-22', status: 'created' },
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.date, r.activeEnergyKcal, r.steps]),
    ).toEqual([['2026-12-22', 300, null]])

    const stepsOnly = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [{ dayStart: '2026-12-22T05:00:00.000Z', steps: 7500 }],
    })
    expect(stepsOnly.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-22', status: 'updated' },
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.date, r.activeEnergyKcal, r.steps]),
    ).toEqual([['2026-12-22', 300, 7500]])

    const dupInBatch = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-21T05:00:00.000Z', activeEnergyKcal: 100, steps: 2000 },
        { dayStart: '2026-12-21T05:00:00.000Z', activeEnergyKcal: 250 },
        { dayStart: '2026-12-21T05:00:00.000Z', activeEnergyKcal: 250, steps: 2000 },
      ],
    })
    expect(dupInBatch.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-21', status: 'created' },
      { index: 1, date: '2026-12-21', status: 'updated' },
      { index: 2, date: '2026-12-21', status: 'unchanged' },
    ])
    expect(
      (await totalsOf(sam.id))
        .filter((r) => r.date === '2026-12-21')
        .map((r) => [r.activeEnergyKcal, r.steps]),
    ).toEqual([[250, 2000]])
  })

  it('cuts days in the batch local time zone rather than UTC, including midnight edges and DST transitions', async () => {
    const token = await newToken(samCookie)

    // 2026-12-23T15:00:00Z is Dec 24 midnight in Asia/Tokyo (Dec 23 in UTC).
    const tokyoRes = await ingest(token, {
      timeZone: 'Asia/Tokyo',
      dailyTotals: [
        { dayStart: '2026-12-23T15:00:00.000Z', activeEnergyKcal: 400, steps: 7000 },
      ],
    })
    expect(tokyoRes.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-24', status: 'created' },
    ])

    // 2026-12-21T03:30:00Z is Dec 20 22:30 in America/New_York, but Dec 21 in UTC.
    const nyRes = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-21T03:30:00.000Z', activeEnergyKcal: 310, steps: 5100 },
        { dayStart: '2026-03-08T05:00:00.000Z', steps: 4100 },
        { dayStart: '2026-11-02T04:30:00.000Z', steps: 4200 },
      ],
    })
    expect(nyRes.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-20', status: 'created' },
      { index: 1, date: '2026-03-08', status: 'created' },
      { index: 2, date: '2026-11-01', status: 'created' },
    ])

    const utcRes = await ingest(token, {
      timeZone: 'UTC',
      dailyTotals: [
        { dayStart: '2026-12-21T03:30:00.000Z', activeEnergyKcal: 310, steps: 5100 },
      ],
    })
    expect(utcRes.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-21', status: 'created' },
    ])

    expect((await totalsOf(sam.id)).map((r) => [r.date, r.timeZone])).toEqual([
      ['2026-03-08', 'America/New_York'],
      ['2026-11-01', 'America/New_York'],
      ['2026-12-20', 'America/New_York'],
      ['2026-12-21', 'UTC'],
      ['2026-12-24', 'Asia/Tokyo'],
    ])
  })

  it('evaluates the future-day guard in the batch time zone rather than UTC or household timezone', async () => {
    const token = await newToken(samCookie)
    // At 2026-12-24T15:00:00Z, Tokyo is already Dec 25 while UTC and New York are still Dec 24.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T15:00:00.000Z') })
    try {
      const tokyoRes = await ingest(token, {
        timeZone: 'Asia/Tokyo',
        dailyTotals: [
          { dayStart: '2026-12-24T15:00:00.000Z', steps: 500 },
          { dayStart: '2026-12-25T15:00:00.000Z', steps: 500 },
        ],
      })
      expect(tokyoRes.status).toBe(200)
      expect(tokyoRes.body.dailyTotals.results).toEqual([
        { index: 0, date: '2026-12-25', status: 'created' },
        { index: 1, date: '2026-12-26', status: 'rejected', error: "dayStart can't be in the future." },
      ])

      const nyRes = await ingest(token, {
        timeZone: 'America/New_York',
        dailyTotals: [{ dayStart: '2026-12-25T05:00:00.000Z', steps: 500 }],
      })
      expect(nyRes.status).toBe(200)
      expect(nyRes.body.dailyTotals.results).toEqual([
        { index: 0, date: '2026-12-25', status: 'rejected', error: "dayStart can't be in the future." },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('updates the single (member, date) row and its timeZone when a member travels across zones on the same day', async () => {
    const token = await newToken(samCookie)

    await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-22T05:00:00.000Z', activeEnergyKcal: 350, steps: 6000 },
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 180, steps: 3200 },
      ],
    })
    const dec23Id = (await totalsOf(sam.id)).find((r) => r.date === '2026-12-23')!.id

    const landed = await ingest(token, {
      timeZone: 'America/Los_Angeles',
      dailyTotals: [
        { dayStart: '2026-12-23T08:00:00.000Z', activeEnergyKcal: 490, steps: 9100 },
      ],
    })

    expect(landed.status).toBe(200)
    expect(landed.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-23', status: 'updated' },
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.id, r.date, r.activeEnergyKcal, r.steps, r.timeZone]),
    ).toEqual([
      [expect.any(Number), '2026-12-22', 350, 6000, 'America/New_York'],
      [dec23Id, '2026-12-23', 490, 9100, 'America/Los_Angeles'],
    ])
  })

  it('rejects bad dailyTotals items individually while storing valid siblings', async () => {
    const token = await newToken(samCookie)

    const res = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-22T05:00:00.000Z', activeEnergyKcal: 210, steps: 4200 },
        { dayStart: '2026-12-23T05:00:00', steps: 1000 },
        { dayStart: '2026-12-23T05:00:00.000Z' },
        { dayStart: '2026-12-23T05:00:00.000Z', steps: 12.5 },
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: -5 },
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 310, steps: 6400 },
      ],
    })

    expect(res.status).toBe(200)
    expect(res.body.dailyTotals).toMatchObject({
      received: 6,
      created: 2,
      updated: 0,
      unchanged: 0,
      rejected: 4,
    })
    expect(res.body.dailyTotals.results.map((r: { status: string }) => r.status)).toEqual([
      'created',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'created',
    ])
    expect(res.body.dailyTotals.results[1].date).toBeUndefined()
    expect(res.body.dailyTotals.results[2].date).toBe('2026-12-23')
    expect((await totalsOf(sam.id)).map((r) => r.date)).toEqual(['2026-12-22', '2026-12-23'])
  })

  it.each([
    [
      'non-empty dailyTotals without timeZone',
      {
        weights: [BATCH[0]],
        dailyTotals: [{ dayStart: '2026-12-23T05:00:00.000Z', steps: 1000 }],
      },
    ],
    [
      'invalid timeZone with raw offset',
      { weights: [BATCH[0]], timeZone: '-05:00', dailyTotals: [] },
    ],
    [
      'invalid timeZone with legacy abbreviation',
      { weights: [BATCH[0]], timeZone: 'EST' },
    ],
    [
      'invalid timeZone null',
      { weights: [BATCH[0]], timeZone: null },
    ],
    [
      'non-array dailyTotals',
      { weights: [BATCH[0]], timeZone: 'UTC', dailyTotals: { steps: 100 } },
    ],
    [
      'explicit null dailyTotals',
      { weights: [BATCH[0]], timeZone: 'UTC', dailyTotals: null },
    ],
    [
      'more than 500 dailyTotals',
      {
        weights: [BATCH[0]],
        timeZone: 'UTC',
        dailyTotals: Array.from({ length: 501 }, () => ({
          dayStart: '2026-12-23T00:00:00.000Z',
          steps: 100,
        })),
      },
    ],
  ])('refuses the whole request with 400 for %s without writing weights or dailyTotals', async (_label, body) => {
    const token = await newToken(samCookie)
    const before = await lastSyncedAtOf(sam.id)

    const res = await ingest(token, body)

    expect(res.status).toBe(400)
    expect(await readingsOf(sam.id)).toEqual([])
    expect(await totalsOf(sam.id)).toEqual([])
    expect(await lastSyncedAtOf(sam.id)).toBe(before)
  })

  it('recreates a day after its owner deletes the row over REST', async () => {
    const token = await newToken(samCookie)
    await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 420, steps: 8000 },
      ],
    })
    const row = (await totalsOf(sam.id))[0]!

    const del = await restCall('DELETE', `daily-health-totals/${row.id}`, { cookie: samCookie })
    expect(del.status).toBe(200)
    expect(await totalsOf(sam.id)).toEqual([])

    const resync = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 425, steps: 8100 },
      ],
    })
    expect(resync.status).toBe(200)
    expect(resync.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-23', status: 'created' },
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.date, r.activeEnergyKcal, r.steps]),
    ).toEqual([['2026-12-23', 425, 8100]])
  })

  it('ingests weights and dailyTotals together in one request', async () => {
    const token = await newToken(samCookie)

    const res = await ingest(token, {
      timeZone: 'America/New_York',
      weights: [BATCH[0], BATCH[2]],
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 450.25, steps: 9200 },
      ],
    })

    expect(res.status).toBe(200)
    expect(res.body.weights).toMatchObject({ received: 2, created: 2, rejected: 0 })
    expect(res.body.dailyTotals).toMatchObject({ received: 1, created: 1, rejected: 0 })
    expect((await readingsOf(sam.id)).map((r) => r.recordedAt)).toEqual([
      BATCH_KEYS[0],
      BATCH_KEYS[2],
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.date, r.activeEnergyKcal, r.steps]),
    ).toEqual([['2026-12-23', 450.25, 9200]])
    expect(await lastSyncedAtOf(sam.id)).toBe(res.body.syncedAt)
  })
})

describe('a daily total insert that fails', () => {
  type CreateArgs = Parameters<Payload['create']>[0]
  const isDailyTotalInsert = (args: CreateArgs) =>
    args.collection === 'daily-health-totals' && Boolean(args.req)

  const wrapDailyTotalInserts = (
    onInsert: (args: CreateArgs, realCreate: Payload['create']) => Promise<unknown>,
  ) => {
    const realCreate = payload.create.bind(payload) as Payload['create']
    vi.spyOn(payload, 'create').mockImplementation(((args: CreateArgs) =>
      isDailyTotalInsert(args) ? onInsert(args, realCreate) : realCreate(args)) as Payload['create'])
  }

  const concurrentDailyTotalWins = (winnerKcal: number, winnerSteps: number) => {
    let inserts = 0
    wrapDailyTotalInserts(async (args, realCreate) => {
      inserts += 1
      if (inserts === 1) {
        await realCreate({
          collection: 'daily-health-totals',
          data: {
            member: sam.id,
            date: '2026-12-23',
            activeEnergyKcal: winnerKcal,
            steps: winnerSteps,
            timeZone: 'America/New_York',
          },
        })
      }
      return realCreate(args)
    })
    return () => inserts
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('recovers when a concurrent sync won the insert with identical values, and updates when values differ', async () => {
    const token = await newToken(samCookie)
    const insertCount = concurrentDailyTotalWins(420, 8000)

    const same = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 420, steps: 8000 },
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 420, steps: 8000 },
      ],
    })
    expect(same.status).toBe(200)
    expect(same.body.dailyTotals.results.map((r: { status: string }) => r.status)).toEqual([
      'unchanged',
      'unchanged',
    ])
    expect(insertCount()).toBe(1)

    vi.restoreAllMocks()
    await clearMember(sam.id)
    concurrentDailyTotalWins(300, 5000)

    const updated = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [
        { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 450, steps: 8500 },
      ],
    })
    expect(updated.status).toBe(200)
    expect(updated.body.dailyTotals.results).toEqual([
      { index: 0, date: '2026-12-23', status: 'updated' },
    ])
    expect(
      (await totalsOf(sam.id)).map((r) => [r.date, r.activeEnergyKcal, r.steps]),
    ).toEqual([['2026-12-23', 450, 8500]])
  })

  it('with no concurrent row fails the request with that insert’s own error, keeps the days before it, and a retry finishes the batch', async () => {
    const token = await newToken(samCookie)
    const batch = [
      { dayStart: '2026-12-21T05:00:00.000Z', activeEnergyKcal: 400, steps: 7000 },
      { dayStart: '2026-12-22T05:00:00.000Z', activeEnergyKcal: 450, steps: 8000 },
      { dayStart: '2026-12-23T05:00:00.000Z', activeEnergyKcal: 500, steps: 9000 },
    ]
    const insertError = new Error('daily total insert failed')
    wrapDailyTotalInserts(async (args, realCreate) => {
      if ((args.data as { date?: string }).date === '2026-12-22') throw insertError
      return realCreate(args)
    })
    const logged = vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    const syncedBefore = await lastSyncedAtOf(sam.id)

    const res = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: batch,
    })

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Sync failed. Try again.' })
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ err: insertError, msg: 'health-sync ingest failed' }),
    )
    expect(logged).not.toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'health-sync dailyTotals re-read failed' }),
    )
    expect((await totalsOf(sam.id)).map((r) => r.date)).toEqual(['2026-12-21'])
    expect(await lastSyncedAtOf(sam.id)).toBe(syncedBefore)

    vi.restoreAllMocks()
    const retry = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: batch,
    })

    expect(retry.status).toBe(200)
    expect(retry.body.dailyTotals.results.map((r: { status: string }) => r.status)).toEqual([
      'unchanged',
      'created',
      'created',
    ])
    expect((await totalsOf(sam.id)).map((r) => r.date)).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
    ])
    expect(await lastSyncedAtOf(sam.id)).toBe(retry.body.syncedAt)
  })

  it('whose re-read for a concurrent row also fails logs the re-read error and reports the insert’s own error', async () => {
    const token = await newToken(samCookie)
    const insertError = new Error('daily total insert failed')
    const rereadError = new Error('daily total re-read failed')
    let insertFailed = false
    wrapDailyTotalInserts(async () => {
      insertFailed = true
      throw insertError
    })
    const realFind = payload.find.bind(payload) as Payload['find']
    vi.spyOn(payload, 'find').mockImplementation(((args: Parameters<Payload['find']>[0]) => {
      if (insertFailed && args.collection === 'daily-health-totals') throw rereadError
      return realFind(args)
    }) as Payload['find'])
    const logged = vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    const syncedBefore = await lastSyncedAtOf(sam.id)

    const res = await ingest(token, {
      timeZone: 'America/New_York',
      dailyTotals: [{ dayStart: '2026-12-23T05:00:00.000Z', steps: 1000 }],
    })

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Sync failed. Try again.' })
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ err: rereadError, msg: 'health-sync dailyTotals re-read failed' }),
    )
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ err: insertError, msg: 'health-sync ingest failed' }),
    )
    vi.restoreAllMocks()
    expect(await totalsOf(sam.id)).toEqual([])
    expect(await lastSyncedAtOf(sam.id)).toBe(syncedBefore)
  })
})
