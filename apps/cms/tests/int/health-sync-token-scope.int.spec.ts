import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { DailyHealthTotal, User, WeightReading } from '@/payload-types'
import { createSessionCookie } from '@/lib/auth/sessions'
import { cookiePair, graphqlCall, restCall, type CallOptions } from './helpers/rest'

// wellness#56: the sync token authenticates the ingest endpoint and nothing
// else. Every other /api route treats a request carrying only the token as
// signed out. Each probe is paired with the same call on the member's passkey
// cookie, which succeeds, so a refusal here is the token being ignored and not
// a dead route. The last test proves the token stayed valid through every
// probe.

let payload: Payload
let sam: User
let samCookie: string
let token: string
let reading: WeightReading
let dailyTotal: DailyHealthTotal

const asToken: CallOptions = {}
const asCookie: CallOptions = {}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Scope Sam', email: 'sync-scope-sam@example.com', role: 'admin' },
  })
  samCookie = cookiePair(await createSessionCookie(payload, sam))
  token = (await restCall('POST', 'health-sync/token', { cookie: samCookie })).body.token
  asToken.bearer = token
  asToken.origin = null
  asCookie.cookie = samCookie
  reading = await payload.create({
    collection: 'weight-readings',
    data: {
      member: sam.id,
      recordedAt: '2026-12-21T07:00:00.000Z',
      weightKg: 61.123456,
      source: 'manual',
    },
    user: sam,
    overrideAccess: false,
  })
  dailyTotal = await payload.create({
    collection: 'daily-health-totals',
    data: {
      member: sam.id,
      date: '2026-12-21',
      activeEnergyKcal: 432.1,
      steps: 8765,
      timeZone: 'America/New_York',
    },
    user: sam,
    overrideAccess: false,
    context: { dailyTotalsIngest: true },
  })
})

describe('a request carrying only a sync token', () => {
  it('is signed out on GET /api/users/me', async () => {
    expect((await restCall('GET', 'users/me', asCookie)).body.user.id).toBe(sam.id)
    expect((await restCall('GET', 'users/me', asToken)).body.user).toBeNull()
  })

  it.each([
    ['list weight-readings', 'GET', (): string => 'weight-readings'],
    ['read a weight reading by id', 'GET', (): string => `weight-readings/${reading.id}`],
    ['list daily-health-totals', 'GET', (): string => 'daily-health-totals'],
    ['read a daily health total by id', 'GET', (): string => `daily-health-totals/${dailyTotal.id}`],
    ['list users', 'GET', (): string => 'users'],
    ['read a user by id', 'GET', (): string => `users/${sam.id}`],
  ] as const)('is refused when it tries to %s over REST', async (_label, method, path) => {
    expect((await restCall(method, path(), asCookie)).status).toBe(200)
    const res = await restCall(method, path(), asToken)
    expect(res.status).toBe(403)
    expect(JSON.stringify(res.body)).not.toContain(String(reading.weightKg))
    expect(JSON.stringify(res.body)).not.toContain(String(dailyTotal.steps))
  })

  it('is refused when it tries to create or delete daily-health-totals over REST', async () => {
    const created = await restCall('POST', 'daily-health-totals', {
      ...asToken,
      body: {
        member: sam.id,
        date: '2026-12-22',
        activeEnergyKcal: 300,
        steps: 4000,
        timeZone: 'America/New_York',
      },
    })
    const deleted = await restCall('DELETE', `daily-health-totals/${dailyTotal.id}`, asToken)

    expect(created.status).toBe(403)
    expect(deleted.status).toBe(403)
    const totals = await payload.find({
      collection: 'daily-health-totals',
      where: { member: { equals: sam.id } },
    })
    expect(totals.docs.map((d) => d.id)).toEqual([dailyTotal.id])
  })

  it('is refused when it tries to create a weight reading or edit a user over REST', async () => {
    const created = await restCall('POST', 'weight-readings', {
      ...asToken,
      body: { member: sam.id, recordedAt: '2026-12-22T07:00:00.000Z', weightKg: 61, source: 'manual' },
    })
    const patched = await restCall('PATCH', `users/${sam.id}`, {
      ...asToken,
      body: { name: 'Taken Over' },
    })

    expect(created.status).toBe(403)
    expect(patched.status).toBe(403)
    const row = (await payload.findByID({ collection: 'users', id: sam.id, depth: 0 })) as User
    expect(row.name).toBe('Scope Sam')
    const readings = await payload.find({
      collection: 'weight-readings',
      where: { member: { equals: sam.id } },
    })
    expect(readings.docs.map((d) => d.id)).toEqual([reading.id])
  })

  it.each([
    ['GET', 'weight/summary'],
    ['GET', 'daily/quick-recent'],
  ] as const)('gets 401 from the custom endpoint %s /api/%s', async (method, path) => {
    expect((await restCall(method, path, asCookie)).status).toBe(200)
    expect((await restCall(method, path, asToken)).status).toBe(401)
  })

  it('gets 401 from POST /api/weight/readings and writes nothing', async () => {
    const res = await restCall('POST', 'weight/readings', {
      ...asToken,
      body: { weightLbs: 150 },
    })
    expect(res.status).toBe(401)
    const readings = await payload.find({
      collection: 'weight-readings',
      where: { member: { equals: sam.id } },
    })
    expect(readings.docs.map((d) => d.id)).toEqual([reading.id])
  })

  it('cannot mint, rotate or revoke a sync token', async () => {
    expect((await restCall('POST', 'health-sync/token', asToken)).status).toBe(401)
    expect((await restCall('DELETE', 'health-sync/token', asToken)).status).toBe(401)
  })

  it('reads no weight readings or daily health totals over GraphQL', async () => {
    const weightQuery = 'query { WeightReadings { docs { id weightKg } } }'
    const withCookie = await graphqlCall(weightQuery, asCookie)
    expect(withCookie.body.data.WeightReadings.docs.map((d: { id: number }) => d.id)).toEqual([
      reading.id,
    ])

    const withToken = await graphqlCall(weightQuery, asToken)
    expect(withToken.body.data?.WeightReadings ?? null).toBeNull()
    expect(JSON.stringify(withToken.body)).not.toContain(String(reading.weightKg))

    const totalsQuery = 'query { DailyHealthTotals { docs { id steps activeEnergyKcal } } }'
    const totalsWithCookie = await graphqlCall(totalsQuery, asCookie)
    expect(
      totalsWithCookie.body.data.DailyHealthTotals.docs.map((d: { id: number }) => d.id),
    ).toEqual([dailyTotal.id])

    const totalsWithToken = await graphqlCall(totalsQuery, asToken)
    expect(totalsWithToken.body.data?.DailyHealthTotals ?? null).toBeNull()
    expect(JSON.stringify(totalsWithToken.body)).not.toContain(String(dailyTotal.steps))
  })

  it('was a live token for every probe above: the ingest still accepts it', async () => {
    expect((await restCall('POST', 'health-sync/ingest', { ...asToken, body: {} })).status).toBe(200)
  })
})
