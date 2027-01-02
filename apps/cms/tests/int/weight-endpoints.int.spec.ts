import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { User, WeightReading } from '@/payload-types'
import { callEndpoint } from './helpers/endpoint'

// wellness#53 custom weight endpoints: /weight/summary, /weight/readings,
// and /weight/readings/:id (PATCH, DELETE).

let payload: Payload
let alex: User
let sam: User

const call = (
  path: string,
  method: Parameters<typeof callEndpoint>[1],
  user: User | null,
  body?: unknown,
  routeParams?: Record<string, string>,
) => callEndpoint<Record<string, unknown>>(path, method, user, body, { routeParams })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Endpoint Alex', email: 'weight-ep-alex@example.com', role: 'admin' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Endpoint Sam', email: 'weight-ep-sam@example.com', role: 'member' },
  })
})

beforeEach(async () => {
  await payload.delete({
    collection: 'weight-readings',
    where: { member: { in: [alex.id, sam.id] } },
  })
})

describe('POST /weight/readings', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await call('/weight/readings', 'post', null, { weightLbs: 170 })
    expect(res.status).toBe(401)
  })

  it('records a manual reading in kg with default now timestamp and returns formatted pounds', async () => {
    const before = Date.now()
    const res = await call('/weight/readings', 'post', alex, { weightLbs: 175.4 })
    const after = Date.now()

    expect(res.status).toBe(201)
    expect(res.body.weightLbs).toBe(175.4)
    expect(res.body.weightInputLbs).toBe('175.4')
    expect(res.body.source).toBe('manual')
    const recordedMs = new Date(res.body.recordedAt as string).getTime()
    expect(recordedMs).toBeGreaterThanOrEqual(before - 1000)
    expect(recordedMs).toBeLessThanOrEqual(after + 1000)

    const stored = (await payload.findByID({
      collection: 'weight-readings',
      id: res.body.id as number,
      depth: 0,
    })) as WeightReading
    expect(stored.member).toBe(alex.id)
    expect(stored.weightKg).toBe(79.560102)
    expect(stored.source).toBe('manual')
  })

  it('accepts an explicit recordedAt timestamp and rejects invalid inputs or duplicates with 400', async () => {
    const ts = '2026-12-20T12:00:00.000Z'
    const ok = await call('/weight/readings', 'post', alex, { weightLbs: 168.5, recordedAt: ts })
    expect(ok.status).toBe(201)
    expect(ok.body.recordedAt).toBe(ts)

    const dup = await call('/weight/readings', 'post', alex, { weightLbs: 169, recordedAt: ts })
    expect(dup).toEqual({
      status: 400,
      body: { error: 'You already have a weight at that date and time, so nothing was changed.' },
    })

    const badWeight = await call('/weight/readings', 'post', alex, { weightLbs: -5 })
    expect(badWeight.status).toBe(400)

    const stringWeight = await call('/weight/readings', 'post', alex, { weightLbs: '170' })
    expect(stringWeight.status).toBe(400)

    const badDate = await call('/weight/readings', 'post', alex, {
      weightLbs: 170,
      recordedAt: 'not-a-timestamp',
    })
    expect(badDate.status).toBe(400)
  })

  it('rejects a reading dated more than 5 minutes in the future and accepts one inside the 5-minute allowance', async () => {
    const insideSkew = new Date(Date.now() + 4 * 60 * 1000).toISOString()
    const accepted = await call('/weight/readings', 'post', alex, {
      weightLbs: 170.2,
      recordedAt: insideSkew,
    })
    expect(accepted.status).toBe(201)
    expect(accepted.body.recordedAt).toBe(insideSkew)

    const tooFarAhead = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    const rejectedEndpoint = await call('/weight/readings', 'post', alex, {
      weightLbs: 170.2,
      recordedAt: tooFarAhead,
    })
    expect(rejectedEndpoint.status).toBe(400)
    expect(String(rejectedEndpoint.body.error)).toMatch(/future/i)

    // Same rule applies through the collection hook (REST / Local API / /admin).
    await expect(
      payload.create({
        collection: 'weight-readings',
        data: {
          member: alex.id,
          recordedAt: tooFarAhead,
          weightKg: 77,
          source: 'manual',
        },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 400 })
  })
})

describe('a weight the member cannot have meant', () => {
  it('a year typed one digit short is refused, and the weight and day pages still load', async () => {
    const year202 = '0202-12-20T13:00:00.000Z'
    const save = await call('/weight/readings', 'post', alex, { weightLbs: 170, recordedAt: year202 })
    const weight = await call('/weight/summary', 'get', alex)
    const day = await call('/daily/state', 'get', { ...alex, weightTrackerEnabled: true })
    expect([save.status, weight.status, day.status]).toEqual([400, 200, 200])

    const kept = await call('/weight/readings', 'post', alex, {
      weightLbs: 170,
      recordedAt: '1900-01-01T00:00:00.000Z',
    })
    expect(kept.status).toBe(201)
    const id = kept.body.id as number
    const moved = await call(
      '/weight/readings/:id',
      'patch',
      alex,
      { recordedAt: '1899-12-31T23:59:59.999Z' },
      { id: String(id) },
    )
    expect(moved.status).toBe(400)
    await expect(
      payload.update({
        collection: 'weight-readings',
        id,
        data: { recordedAt: year202 },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 400 })
  })

  it.each(['saved at', 'moved to'])(
    'the second of two weights %s the same time at once is refused in plain words',
    async (how) => {
      const moved = how === 'moved to'
      const add = (weightLbs: number, recordedAt: string) =>
        call('/weight/readings', 'post', alex, { weightLbs, recordedAt })
      const refusals = new Set<unknown>()
      for (let hour = 10; hour < 20; hour++) {
        const recordedAt = `2026-12-20T${hour}:00:00.000Z`
        const ids = moved
          ? [
              (await add(170, `2026-12-20T${hour}:10:00.000Z`)).body.id,
              (await add(171, `2026-12-20T${hour}:20:00.000Z`)).body.id,
            ]
          : []
        const both = await Promise.all(
          moved
            ? ids.map((id) =>
                call('/weight/readings/:id', 'patch', alex, { recordedAt }, { id: String(id) }),
              )
            : [add(170, recordedAt), add(171, recordedAt)],
        )
        expect(both.map((res) => res.status).sort()).toEqual([moved ? 200 : 201, 400])
        refusals.add(both.find((res) => res.status === 400)!.body.error)
      }
      expect([...refusals]).toEqual([
        'You already have a weight at that date and time, so nothing was changed.',
      ])
    },
  )
})

describe('PATCH and DELETE /weight/readings/:id', () => {
  it('edits own manual reading and preserves exact stored kg when weightLbs is omitted', async () => {
    // Raw kg value that does not correspond to a clean 1-dp pound value.
    const rawKg = 79.123456
    const created = await payload.create({
      collection: 'weight-readings',
      data: {
        member: alex.id,
        recordedAt: '2026-12-20T12:00:00.000Z',
        weightKg: rawKg,
        source: 'manual',
      },
      user: alex,
      overrideAccess: false,
    })

    // Timestamp-only edit must not drift weightKg.
    const timeOnly = await call(
      '/weight/readings/:id',
      'patch',
      alex,
      { recordedAt: '2026-12-20T13:15:00.000Z' },
      { id: String(created.id) },
    )
    expect(timeOnly.status).toBe(200)
    const afterTimeEdit = await payload.findByID({
      collection: 'weight-readings',
      id: created.id,
      depth: 0,
    })
    expect(afterTimeEdit.weightKg).toBe(rawKg)
    expect(afterTimeEdit.recordedAt).toBe('2026-12-20T13:15:00.000Z')

    // Weight edit updates weightKg cleanly.
    const weightEdit = await call(
      '/weight/readings/:id',
      'patch',
      alex,
      { weightLbs: 172.25 },
      { id: String(created.id) },
    )
    expect(weightEdit.status).toBe(200)
    expect(weightEdit.body.weightInputLbs).toBe('172.25')
    const afterWeightEdit = await payload.findByID({
      collection: 'weight-readings',
      id: created.id,
      depth: 0,
    })
    expect(afterWeightEdit.weightKg).toBe(78.131286)

    // Delete removes the manual reading.
    const del = await call('/weight/readings/:id', 'delete', alex, undefined, {
      id: String(created.id),
    })
    expect(del.status).toBe(200)
    expect(del.body.deleted).toBe(true)

    const remaining = await payload.find({
      collection: 'weight-readings',
      where: { id: { equals: created.id } },
      depth: 0,
    })
    expect(remaining.totalDocs).toBe(0)
  })

  it('rejects editing or deleting an apple-health reading with 400', async () => {
    const health = await payload.create({
      collection: 'weight-readings',
      data: {
        member: alex.id,
        recordedAt: '2026-12-21T12:00:00.000Z',
        weightKg: 80,
        source: 'apple-health',
      },
      user: alex,
      overrideAccess: false,
    })

    const patch = await call(
      '/weight/readings/:id',
      'patch',
      alex,
      { weightLbs: 170 },
      { id: String(health.id) },
    )
    expect(patch.status).toBe(400)

    const del = await call('/weight/readings/:id', 'delete', alex, undefined, {
      id: String(health.id),
    })
    expect(del.status).toBe(400)

    const stillThere = await payload.findByID({
      collection: 'weight-readings',
      id: health.id,
      depth: 0,
    })
    expect(stillThere.weightKg).toBe(80)
  })

  it('returns 404 for the other member’s reading, non-existent id, or non-numeric id', async () => {
    const samRow = await payload.create({
      collection: 'weight-readings',
      data: {
        member: sam.id,
        recordedAt: '2026-12-22T12:00:00.000Z',
        weightKg: 60,
        source: 'manual',
      },
      user: sam,
      overrideAccess: false,
    })

    expect(
      (await call('/weight/readings/:id', 'patch', alex, { weightLbs: 120 }, { id: String(samRow.id) }))
        .status,
    ).toBe(404)
    expect(
      (await call('/weight/readings/:id', 'delete', alex, undefined, { id: String(samRow.id) })).status,
    ).toBe(404)
    expect(
      (await call('/weight/readings/:id', 'patch', alex, { weightLbs: 120 }, { id: 'not-an-id' }))
        .status,
    ).toBe(404)
    expect(
      (await call('/weight/readings/:id', 'delete', alex, undefined, { id: '99999999' })).status,
    ).toBe(404)
  })

  it('rejects changing recordedAt beyond 5 minutes in the future on update, and accepts inside 5 minutes', async () => {
    const existing = await payload.create({
      collection: 'weight-readings',
      data: {
        member: alex.id,
        recordedAt: '2026-12-20T12:00:00.000Z',
        weightKg: 78,
        source: 'manual',
      },
      user: alex,
      overrideAccess: false,
    })

    const tooFarAhead = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    const rejected = await call(
      '/weight/readings/:id',
      'patch',
      alex,
      { recordedAt: tooFarAhead },
      { id: String(existing.id) },
    )
    expect(rejected.status).toBe(400)
    expect(String(rejected.body.error)).toMatch(/future/i)

    const insideSkew = new Date(Date.now() + 4 * 60 * 1000).toISOString()
    const accepted = await call(
      '/weight/readings/:id',
      'patch',
      alex,
      { recordedAt: insideSkew },
      { id: String(existing.id) },
    )
    expect(accepted.status).toBe(200)
    expect(accepted.body.recordedAt).toBe(insideSkew)
  })
})

describe('GET /weight/summary', () => {
  it('returns the member’s own summary and timezone while excluding the other member’s readings', async () => {
    const now = new Date()
    const daysAgoIso = (days: number, hourUtc = 12) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days, hourUtc))
      return d.toISOString()
    }

    await call('/weight/readings', 'post', alex, { weightLbs: 170, recordedAt: daysAgoIso(10, 12) })
    await call('/weight/readings', 'post', alex, { weightLbs: 168, recordedAt: daysAgoIso(5, 12) })
    await call('/weight/readings', 'post', alex, { weightLbs: 166, recordedAt: daysAgoIso(1, 12) })
    // Later same-day reading should appear in readings list with isDaysFirst: false
    // without skewing the average or 90-day change.
    await call('/weight/readings', 'post', alex, { weightLbs: 176, recordedAt: daysAgoIso(1, 20) })
    // Sam's reading must never appear in Alex's summary.
    await call('/weight/readings', 'post', sam, { weightLbs: 120, recordedAt: daysAgoIso(2, 12) })

    const res = await call('/weight/summary', 'get', alex)
    expect(res.status).toBe(200)
    expect(res.body.timezone).toBe('America/New_York')
    expect(res.body.recentAverage).toEqual({
      averageLbs: 168,
      count: 3,
      spanDays: 10,
      label: 'last 3 weigh-ins, over 10 days',
    })
    const change = res.body.change90d as { deltaLbs: number; countInWindow: number }
    expect(change.deltaLbs).toBe(-4)
    expect(change.countInWindow).toBe(3)
    const readings = res.body.readings as { weightLbs: number; isDaysFirst: boolean }[]
    expect(readings).toHaveLength(4)
    expect(readings[0]).toMatchObject({ weightLbs: 176, isDaysFirst: false })
    expect(readings[1]).toMatchObject({ weightLbs: 166, isDaysFirst: true })
  })
})
