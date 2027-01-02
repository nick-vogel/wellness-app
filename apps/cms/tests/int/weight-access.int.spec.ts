import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { User, WeightReading } from '@/payload-types'
import { graphqlCall, restCall, signedInUser, type CallOptions } from './helpers/rest'

// wellness#53 privacy boundary (Option A, Alex 2026-12-24): weight readings are
// strictly owner-only across every surface, role === 'admin' included.
// Proves Local API (overrideAccess: false), REST list/by-id/count/filter/sort/
// write, and GraphQL queries/count/mutations.

let payload: Payload
let adminAlex: User
let sam: User
let samReading: WeightReading
let alexReading: WeightReading
let asAdmin: CallOptions
let asSam: CallOptions

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  const admin = await signedInUser(payload, {
    name: 'Weight Admin Alex',
    email: 'weight-admin-alex@example.com',
    role: 'admin',
  })
  adminAlex = admin.user
  asAdmin = { cookie: admin.cookie }
  const member = await signedInUser(payload, {
    name: 'Weight Member Sam',
    email: 'weight-member-sam@example.com',
    role: 'member',
  })
  sam = member.user
  asSam = { cookie: member.cookie }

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

describe('weight-readings privacy: REST and GraphQL', () => {
  it('hides the other member’s readings on REST list, by-id, count, filter, sort, update, delete, and create', async () => {
    const allForAdmin = await restCall('GET', 'weight-readings?sort=weightKg', asAdmin)
    expect(allForAdmin.status).toBe(200)
    expect(allForAdmin.body.docs.map((d: { id: number }) => d.id)).toEqual([alexReading.id])
    expect(allForAdmin.body.totalDocs).toBe(1)

    const list = await restCall('GET', 'weight-readings?sort=weightKg&where[weightKg][less_than]=70', asAdmin)
    expect(list.status).toBe(200)
    expect(list.body.docs).toEqual([])
    expect(list.body.totalDocs).toBe(0)

    const count = await restCall('GET', 'weight-readings/count?where[weightKg][less_than]=70', asAdmin)
    expect(count.status).toBe(200)
    expect(count.body.totalDocs).toBe(0)

    const byId = await restCall('GET', `weight-readings/${samReading.id}`, asAdmin)
    expect(byId.status).toBe(404)
    expect(JSON.stringify(byId.body)).not.toContain(String(samReading.weightKg))

    const patch = await restCall('PATCH', `weight-readings/${samReading.id}`, {
      ...asAdmin,
      body: { weightKg: 50 },
    })
    expect([403, 404]).toContain(patch.status)

    const del = await restCall('DELETE', `weight-readings/${samReading.id}`, asAdmin)
    expect([403, 404]).toContain(del.status)

    const createOther = await restCall('POST', 'weight-readings', {
      ...asAdmin,
      body: {
        member: sam.id,
        recordedAt: '2026-12-23T12:00:00.000Z',
        weightKg: 60,
        source: 'manual',
      },
    })
    expect(createOther.status).toBe(403)

    const anon = await restCall('GET', 'weight-readings')
    expect(anon.status).toBe(403)

    // Plain member cannot read, update, or delete admin's reading either.
    const samReadsAlex = await restCall('GET', `weight-readings/${alexReading.id}`, asSam)
    expect(samReadsAlex.status).toBe(404)
    const samList = await restCall('GET', 'weight-readings?sort=weightKg', asSam)
    expect(samList.body.docs.map((d: { id: number }) => d.id)).toEqual([samReading.id])

    // Confirm Sam still sees her own reading unchanged.
    const samOwn = await restCall('GET', `weight-readings/${samReading.id}`, asSam)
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
      asAdmin,
    )
    expect(listRes.status).toBe(200)
    expect(listRes.body.data.WeightReadings.docs).toEqual([])
    expect(listRes.body.data.WeightReadings.totalDocs).toBe(0)
    expect(listRes.body.data.countWeightReadings.totalDocs).toBe(0)

    const byIdRes = await graphqlCall(
      `query { WeightReading(id: ${samReading.id}) { id weightKg } }`,
      asAdmin,
    )
    expect(byIdRes.body.data?.WeightReading ?? null).toBeNull()
    expect(JSON.stringify(byIdRes.body)).not.toContain(String(samReading.weightKg))

    const updateRes = await graphqlCall(
      `mutation { updateWeightReading(id: ${samReading.id}, data: { weightKg: 50 }) { id } }`,
      asAdmin,
    )
    expect(updateRes.body.errors?.length ?? 0).toBeGreaterThan(0)

    const deleteRes = await graphqlCall(
      `mutation { deleteWeightReading(id: ${samReading.id}) { id } }`,
      asAdmin,
    )
    expect(deleteRes.body.errors?.length ?? 0).toBeGreaterThan(0)

    const stillSam = await payload.findByID({
      collection: 'weight-readings',
      id: samReading.id,
      depth: 0,
    })
    expect(stillSam.weightKg).toBe(samReading.weightKg)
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

  it('clearing the member while moving a reading onto a taken time still says the reading exists', async () => {
    const own = await payload.create({
      collection: 'weight-readings',
      data: {
        member: adminAlex.id,
        recordedAt: '2026-12-17T09:00:00.000Z',
        weightKg: 82,
        source: 'manual',
      },
    })
    try {
      await expect(
        payload.update({
          collection: 'weight-readings',
          id: own.id,
          data: { member: null as never, recordedAt: alexReading.recordedAt },
          user: adminAlex,
          overrideAccess: false,
        }),
      ).rejects.toThrow('You already have a weight at that date and time')
    } finally {
      await payload.delete({ collection: 'weight-readings', id: own.id })
    }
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
    } finally {
      await payload.delete({ collection: 'weight-readings', id: ownReading.id })
    }
  })
})
