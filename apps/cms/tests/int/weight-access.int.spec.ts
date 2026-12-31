import { createLocalReq, getPayload, type Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'
import { REST_DELETE, REST_GET, REST_PATCH, REST_POST, GRAPHQL_POST } from '@payloadcms/next/routes'

import { beforeAll, describe, expect, it } from 'vitest'
import type { User, WeightReading } from '@/payload-types'
import { createSessionCookie } from '@/lib/auth/sessions'

// wellness#53 privacy boundary (Option A, Alex 2026-12-24): weight readings are
// strictly owner-only across every surface, role === 'admin' included.
// Proves Local API (overrideAccess: false), REST list/by-id/count/filter/sort/
// write, GraphQL queries/count/mutations, and custom /api/weight/* endpoints.

const ORIGIN = process.env.PUBLIC_SITE_URL || 'http://localhost:3000'

let payload: Payload
let adminAlex: User
let sam: User
let samReading: WeightReading
let alexReading: WeightReading
let adminCookieHeader: string
let samCookieHeader: string

const restGet = REST_GET(config)
const restPost = REST_POST(config)
const restPatch = REST_PATCH(config)
const restDelete = REST_DELETE(config)
const graphqlPost = GRAPHQL_POST(config)

const cookiePair = (setCookie: string): string => setCookie.split(';')[0]!

const restCall = async (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  slugPath: string,
  cookie: string | null,
  body?: unknown,
) => {
  const [pathname, query] = slugPath.split('?')
  const slug = pathname!.split('/').filter(Boolean)
  const url = `http://localhost:3001/api/${slug.join('/')}${query ? `?${query}` : ''}`
  const headers: Record<string, string> = { Origin: ORIGIN }
  if (cookie) headers.Cookie = cookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const req = new Request(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const args = { params: Promise.resolve({ slug }) }
  const handler =
    method === 'GET'
      ? restGet
      : method === 'POST'
        ? restPost
        : method === 'PATCH'
          ? restPatch
          : restDelete
  const res = await handler(req, args)
  const json = await res.json().catch(() => null)
  return { status: res.status, body: json }
}

const graphqlCall = async (query: string, cookie: string | null) => {
  const headers: Record<string, string> = {
    Origin: ORIGIN,
    'Content-Type': 'application/json',
  }
  if (cookie) headers.Cookie = cookie
  const req = new Request('http://localhost:3001/api/graphql', {
    method: 'POST',
    headers,
    body: JSON.stringify({ query }),
  })
  const res = await graphqlPost(req)
  const json = await res.json().catch(() => null)
  return { status: res.status, body: json }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  adminAlex = await payload.create({
    collection: 'users',
    data: { name: 'Weight Admin Alex', email: 'weight-admin-alex@example.com', role: 'admin' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Weight Member Sam', email: 'weight-member-sam@example.com', role: 'member' },
  })

  adminCookieHeader = cookiePair(await createSessionCookie(payload, adminAlex))
  samCookieHeader = cookiePair(await createSessionCookie(payload, sam))

  samReading = await payload.create({
    collection: 'weight-readings',
    data: {
      member: sam.id,
      recordedAt: '2026-12-20T12:00:00.000Z',
      weightKg: 61.23497,
      source: 'manual',
    },
    user: sam,
    overrideAccess: false,
  })
  alexReading = await payload.create({
    collection: 'weight-readings',
    data: {
      member: adminAlex.id,
      recordedAt: '2026-12-20T12:30:00.000Z',
      weightKg: 82.553811,
      source: 'manual',
    },
    user: adminAlex,
    overrideAccess: false,
  })
})

describe('weight-readings privacy: Local API with overrideAccess: false', () => {
  it('hides the other member’s readings from an admin on find, filter, sort, count, and findByID', async () => {
    const list = await payload.find({
      collection: 'weight-readings',
      user: adminAlex,
      overrideAccess: false,
      depth: 0,
    })
    expect(list.docs.map((d) => d.id)).toEqual([alexReading.id])

    // Filter targeting Sam's exact stored kg and member id must return nothing.
    const filtered = await payload.find({
      collection: 'weight-readings',
      where: {
        and: [{ weightKg: { equals: samReading.weightKg } }, { member: { equals: sam.id } }],
      },
      sort: 'weightKg',
      user: adminAlex,
      overrideAccess: false,
      depth: 0,
    })
    expect(filtered.docs).toEqual([])
    expect(filtered.totalDocs).toBe(0)

    const counted = await payload.count({
      collection: 'weight-readings',
      where: { weightKg: { less_than: 70 } },
      user: adminAlex,
      overrideAccess: false,
    })
    expect(counted.totalDocs).toBe(0)

    await expect(
      payload.findByID({
        collection: 'weight-readings',
        id: samReading.id,
        user: adminAlex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('rejects cross-member create, update, and delete even for role admin', async () => {
    await expect(
      payload.create({
        collection: 'weight-readings',
        data: {
          member: sam.id,
          recordedAt: '2026-12-21T12:00:00.000Z',
          weightKg: 60,
          source: 'manual',
        },
        user: adminAlex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })

    await expect(
      payload.update({
        collection: 'weight-readings',
        id: samReading.id,
        data: { weightKg: 55 },
        user: adminAlex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })

    await expect(
      payload.delete({
        collection: 'weight-readings',
        id: samReading.id,
        user: adminAlex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })

    const stillSam = await payload.findByID({
      collection: 'weight-readings',
      id: samReading.id,
      depth: 0,
    })
    expect(stillSam.weightKg).toBe(samReading.weightKg)
  })

  it('rejects anonymous read, count, create, update, and delete', async () => {
    await expect(
      payload.find({ collection: 'weight-readings', overrideAccess: false }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      payload.count({ collection: 'weight-readings', overrideAccess: false }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      payload.create({
        collection: 'weight-readings',
        data: {
          member: sam.id,
          recordedAt: '2026-12-22T12:00:00.000Z',
          weightKg: 60,
          source: 'manual',
        },
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      payload.update({
        collection: 'weight-readings',
        id: samReading.id,
        data: { weightKg: 55 },
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      payload.delete({
        collection: 'weight-readings',
        id: samReading.id,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })

    const stillSam = await payload.findByID({
      collection: 'weight-readings',
      id: samReading.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(stillSam.weightKg).toBe(samReading.weightKg)
  })

  it('pins member to the owner on update so a member cannot reassign a row to the other member', async () => {
    const updated = await payload.update({
      collection: 'weight-readings',
      id: alexReading.id,
      data: { member: sam.id, weightKg: 82.100219 },
      user: adminAlex,
      overrideAccess: false,
      depth: 0,
    })
    expect(updated.member).toBe(adminAlex.id)
  })
})

describe('weight-readings privacy: REST, GraphQL, and custom endpoints', () => {
  it('hides the other member’s readings on REST list, by-id, count, filter, sort, update, delete, and create', async () => {
    const allForAdmin = await restCall('GET', 'weight-readings?sort=weightKg', adminCookieHeader)
    expect(allForAdmin.status).toBe(200)
    expect(allForAdmin.body.docs.map((d: { id: number }) => d.id)).toEqual([alexReading.id])
    expect(allForAdmin.body.totalDocs).toBe(1)

    const list = await restCall('GET', 'weight-readings?sort=weightKg&where[weightKg][less_than]=70', adminCookieHeader)
    expect(list.status).toBe(200)
    expect(list.body.docs).toEqual([])
    expect(list.body.totalDocs).toBe(0)

    const count = await restCall('GET', 'weight-readings/count?where[weightKg][less_than]=70', adminCookieHeader)
    expect(count.status).toBe(200)
    expect(count.body.totalDocs).toBe(0)

    const byId = await restCall('GET', `weight-readings/${samReading.id}`, adminCookieHeader)
    expect(byId.status).toBe(404)
    expect(JSON.stringify(byId.body)).not.toContain(String(samReading.weightKg))

    const patch = await restCall('PATCH', `weight-readings/${samReading.id}`, adminCookieHeader, {
      weightKg: 50,
    })
    expect([403, 404]).toContain(patch.status)

    const del = await restCall('DELETE', `weight-readings/${samReading.id}`, adminCookieHeader)
    expect([403, 404]).toContain(del.status)

    const createOther = await restCall('POST', 'weight-readings', adminCookieHeader, {
      member: sam.id,
      recordedAt: '2026-12-23T12:00:00.000Z',
      weightKg: 60,
      source: 'manual',
    })
    expect(createOther.status).toBe(403)

    const anon = await restCall('GET', 'weight-readings', null)
    expect(anon.status).toBe(403)

    // Plain member cannot read, update, or delete admin's reading either.
    const samReadsAlex = await restCall('GET', `weight-readings/${alexReading.id}`, samCookieHeader)
    expect(samReadsAlex.status).toBe(404)
    const samList = await restCall('GET', 'weight-readings?sort=weightKg', samCookieHeader)
    expect(samList.body.docs.map((d: { id: number }) => d.id)).toEqual([samReading.id])

    // Confirm Sam still sees her own reading unchanged.
    const samOwn = await restCall('GET', `weight-readings/${samReading.id}`, samCookieHeader)
    expect(samOwn.status).toBe(200)
    expect(samOwn.body.weightKg).toBe(samReading.weightKg)
  })

  it('hides the other member’s readings on GraphQL list, filter, sort, count, by-id, update, and delete', async () => {
    const listRes = await graphqlCall(
      `query {
        WeightReadings(where: { weightKg: { less_than: 70 } }, sort: "weightKg") {
          docs { id weightKg recordedAt source }
          totalDocs
        }
        countWeightReadings(where: { weightKg: { less_than: 70 } }) {
          totalDocs
        }
      }`,
      adminCookieHeader,
    )
    expect(listRes.status).toBe(200)
    expect(listRes.body.data.WeightReadings.docs).toEqual([])
    expect(listRes.body.data.WeightReadings.totalDocs).toBe(0)
    expect(listRes.body.data.countWeightReadings.totalDocs).toBe(0)

    const byIdRes = await graphqlCall(
      `query { WeightReading(id: ${samReading.id}) { id weightKg } }`,
      adminCookieHeader,
    )
    expect(byIdRes.body.data?.WeightReading ?? null).toBeNull()
    expect(JSON.stringify(byIdRes.body)).not.toContain(String(samReading.weightKg))

    const updateRes = await graphqlCall(
      `mutation { updateWeightReading(id: ${samReading.id}, data: { weightKg: 50 }) { id } }`,
      adminCookieHeader,
    )
    expect(updateRes.body.errors?.length ?? 0).toBeGreaterThan(0)

    const deleteRes = await graphqlCall(
      `mutation { deleteWeightReading(id: ${samReading.id}) { id } }`,
      adminCookieHeader,
    )
    expect(deleteRes.body.errors?.length ?? 0).toBeGreaterThan(0)

    const stillSam = await payload.findByID({
      collection: 'weight-readings',
      id: samReading.id,
      depth: 0,
    })
    expect(stillSam.weightKg).toBe(samReading.weightKg)
  })

  it('hides the other member’s readings on the custom /api/weight/* endpoints', async () => {
    const summary = await restCall('GET', 'weight/summary', adminCookieHeader)
    expect(summary.status).toBe(200)
    expect(summary.body.readings.map((r: { id: number }) => r.id)).not.toContain(samReading.id)

    const patch = await restCall('PATCH', `weight/readings/${samReading.id}`, adminCookieHeader, {
      weightLbs: 120,
    })
    expect(patch.status).toBe(404)

    const del = await restCall('DELETE', `weight/readings/${samReading.id}`, adminCookieHeader)
    expect(del.status).toBe(404)

    const anon = await restCall('GET', 'weight/summary', null)
    expect(anon.status).toBe(401)
  })
})

describe('weight-readings compound uniqueness: (member, recordedAt, source)', () => {
  it('rejects a duplicate (member, recordedAt, source) while allowing same timestamp for different source or member', async () => {
    const ts = '2026-12-19T13:00:00.000Z'
    await payload.create({
      collection: 'weight-readings',
      data: { member: sam.id, recordedAt: ts, weightKg: 61.5, source: 'manual' },
      user: sam,
      overrideAccess: false,
    })

    // Duplicate (same member, timestamp, source) rejected with 400.
    await expect(
      payload.create({
        collection: 'weight-readings',
        data: { member: sam.id, recordedAt: ts, weightKg: 62.0, source: 'manual' },
        user: sam,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 400 })

    // Different source at the exact same timestamp is allowed (manual vs apple-health).
    const health = await payload.create({
      collection: 'weight-readings',
      data: { member: sam.id, recordedAt: ts, weightKg: 61.4, source: 'apple-health' },
      user: sam,
      overrideAccess: false,
    })
    expect(health.source).toBe('apple-health')

    // Different member at the exact same timestamp and source is allowed.
    const alexSameTs = await payload.create({
      collection: 'weight-readings',
      data: { member: adminAlex.id, recordedAt: ts, weightKg: 82.0, source: 'manual' },
      user: adminAlex,
      overrideAccess: false,
      depth: 0,
    })
    expect(alexSameTs.member).toBe(adminAlex.id)
  })

  it('rejects cross-member create with 403 on create access before the duplicate-check hook runs', async () => {
    const req: PayloadRequest = await createLocalReq({ user: adminAlex }, payload)
    await expect(
      payload.create({
        collection: 'weight-readings',
        data: {
          member: sam.id,
          recordedAt: samReading.recordedAt,
          weightKg: 60,
          source: 'manual',
        },
        req,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })
  })

  it('scopes the duplicate check on update so naming another member and their recordedAt matches a timestamp they lack', async () => {
    const ownReading = await payload.create({
      collection: 'weight-readings',
      data: {
        member: adminAlex.id,
        recordedAt: '2026-12-18T12:00:00.000Z',
        weightKg: 82.0,
        source: 'manual',
      },
      user: adminAlex,
      overrideAccess: false,
    })

    const attemptUpdate = async (recordedAt: string) => {
      try {
        const updated = await payload.update({
          collection: 'weight-readings',
          id: ownReading.id,
          data: { member: sam.id, recordedAt },
          user: adminAlex,
          overrideAccess: false,
          depth: 0,
        })
        return { ok: true as const, member: updated.member, recordedAt: updated.recordedAt }
      } catch (err) {
        return {
          ok: false as const,
          status: (err as { status?: number }).status ?? null,
          message: (err as Error).message,
        }
      }
    }

    try {
      const missingTimestamp = '2026-12-18T15:00:00.000Z'

      // beforeValidate runs before beforeChange pins member, so scoping the
      // duplicate query with overrideAccess: !req.user keeps Sam's row invisible.
      const atSamTimestamp = await attemptUpdate(samReading.recordedAt)
      const atMissingTimestamp = await attemptUpdate(missingTimestamp)

      expect(atSamTimestamp).toEqual({
        ok: true,
        member: adminAlex.id,
        recordedAt: samReading.recordedAt,
      })
      expect(atMissingTimestamp).toEqual({
        ok: true,
        member: adminAlex.id,
        recordedAt: missingTimestamp,
      })
      expect(atSamTimestamp.ok).toBe(atMissingTimestamp.ok)
    } finally {
      await payload.delete({ collection: 'weight-readings', id: ownReading.id })
    }
  })
})
