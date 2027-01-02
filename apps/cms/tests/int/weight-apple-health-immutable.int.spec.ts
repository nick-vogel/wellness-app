import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { User, WeightReading } from '@/payload-types'
import { graphqlCall, restCall, signedInUser } from './helpers/rest'

// wellness#56 (decided 2026-12-24): an Apple Health reading can't be edited
// anywhere, /admin and the generic API included, admin role included, and no
// reading's source can change. /admin renders a document read-only from the
// permission POST /api/<slug>/access/:id returns, so that endpoint stands in
// for the admin screen here. The custom PATCH /api/weight/readings/:id refusal
// is covered by weight-endpoints.int.spec.ts.

let payload: Payload
let adminAlex: User
let sam: User
let alexCookie: string
let samCookie: string

const reading = (source: WeightReading['source'], member: User, recordedAt: string) =>
  payload.create({
    collection: 'weight-readings',
    data: { member: member.id, recordedAt, weightKg: 70.5, source },
    user: member,
    overrideAccess: false,
    depth: 0,
  })

const stored = async (id: number) =>
  (await payload.findByID({ collection: 'weight-readings', id, depth: 0 })) as WeightReading

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  ;({ user: adminAlex, cookie: alexCookie } = await signedInUser(payload, {
    name: 'Immutable Alex',
    email: 'immutable-alex@example.com',
    role: 'admin',
  }))
  ;({ user: sam, cookie: samCookie } = await signedInUser(payload, {
    name: 'Immutable Sam',
    email: 'immutable-sam@example.com',
    role: 'member',
  }))
})

describe('an Apple Health reading', () => {
  it.each([
    ['a member', () => sam, () => samCookie, '2026-12-10T07:00:00.000Z'],
    ['the admin role', () => adminAlex, () => alexCookie, '2026-12-10T07:00:00.000Z'],
  ])('is refused when %s edits their own over REST PATCH', async (_label, owner, cookie, at) => {
    const row = await reading('apple-health', owner(), at)

    const res = await restCall('PATCH', `weight-readings/${row.id}`, {
      cookie: cookie(),
      body: { weightKg: 50 },
    })

    expect(res.status).toBeGreaterThanOrEqual(400)
    expect((await stored(row.id)).weightKg).toBe(70.5)
  })

  it('is refused on the GraphQL update mutation', async () => {
    const row = await reading('apple-health', sam, '2026-12-11T07:00:00.000Z')

    const res = await graphqlCall(
      `mutation { updateWeightReading(id: ${row.id}, data: { weightKg: 50 }) { id } }`,
      { cookie: samCookie },
    )

    expect(res.body.errors?.length ?? 0).toBeGreaterThan(0)
    expect((await stored(row.id)).weightKg).toBe(70.5)
  })

  it('is read-only in /admin: its doc permission says no update, a manual one says yes', async () => {
    const health = await reading('apple-health', adminAlex, '2026-12-12T07:00:00.000Z')
    const manual = await reading('manual', adminAlex, '2026-12-12T08:00:00.000Z')

    const healthAccess = await restCall('POST', `weight-readings/access/${health.id}`, {
      cookie: alexCookie,
    })
    const manualAccess = await restCall('POST', `weight-readings/access/${manual.id}`, {
      cookie: alexCookie,
    })

    // Payload drops a denied operation from this response entirely.
    expect(healthAccess.body.update?.permission ?? false).toBe(false)
    expect(manualAccess.body.update.permission).toBe(true)
  })
})

describe('a reading’s source', () => {
  it('is refused with 403 when a member changes a manual reading to Apple Health over REST', async () => {
    const row = await reading('manual', sam, '2026-12-14T07:00:00.000Z')

    const res = await restCall('PATCH', `weight-readings/${row.id}`, {
      cookie: samCookie,
      body: { source: 'apple-health' },
    })

    expect(res.status).toBe(403)
    expect((await stored(row.id)).source).toBe('manual')
  })

  it('is refused even through the Local API with access overridden', async () => {
    const row = await reading('manual', adminAlex, '2026-12-14T08:00:00.000Z')

    await expect(
      payload.update({
        collection: 'weight-readings',
        id: row.id,
        data: { source: 'apple-health' },
        overrideAccess: true,
      }),
    ).rejects.toMatchObject({ status: 403 })
    expect((await stored(row.id)).source).toBe('manual')
  })

  it('leaves a manual reading editable when the source is not changed', async () => {
    const row = await reading('manual', sam, '2026-12-15T07:00:00.000Z')

    const res = await restCall('PATCH', `weight-readings/${row.id}`, {
      cookie: samCookie,
      body: { weightKg: 69.9, source: 'manual' },
    })

    expect(res.status).toBe(200)
    expect((await stored(row.id)).weightKg).toBe(69.9)
  })
})
