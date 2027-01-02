import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { DailyHealthTotal, User } from '@/payload-types'
import { graphqlCall, restCall, signedInUser } from './helpers/rest'

// wellness#57 privacy and immutability boundary: daily health totals are
// strictly owner-only everywhere (role === 'admin' and /admin included),
// create and update are server-only via POST /api/health-sync/ingest, and
// delete is owner-only. /admin decides form editability from
// POST /api/daily-health-totals/access and /access/:id, so those endpoints
// stand in for the admin screen here.

let payload: Payload
let adminAlex: User
let sam: User
let alexCookie: string
let samCookie: string
let samRow: DailyHealthTotal
let alexRow: DailyHealthTotal

const seedDailyTotal = (
  member: User,
  date: string,
  activeEnergyKcal: number,
  steps: number,
) =>
  payload.create({
    collection: 'daily-health-totals',
    data: { member: member.id, date, activeEnergyKcal, steps, timeZone: 'America/New_York' },
    user: member,
    overrideAccess: false,
    context: { dailyTotalsIngest: true },
    depth: 0,
  })

const stored = (id: number) =>
  payload.findByID({ collection: 'daily-health-totals', id, depth: 0 })

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  ;({ user: adminAlex, cookie: alexCookie } = await signedInUser(payload, {
    name: 'Totals Admin Alex',
    email: 'totals-admin-alex@example.com',
    role: 'admin',
  }))
  ;({ user: sam, cookie: samCookie } = await signedInUser(payload, {
    name: 'Totals Member Sam',
    email: 'totals-member-sam@example.com',
    role: 'member',
  }))

  samRow = await seedDailyTotal(sam, '2026-12-20', 412.5, 9123)
  alexRow = await seedDailyTotal(adminAlex, '2026-12-20', 615.25, 11200)
})

describe('daily-health-totals read privacy (owner only, admin role included)', () => {
  it('hides the other member’s rows from an admin on Local API find, filter, sort, count, and findByID', async () => {
    const list = await payload.find({
      collection: 'daily-health-totals',
      user: adminAlex,
      overrideAccess: false,
      depth: 0,
    })
    expect(list.docs.map((d) => d.id)).toEqual([alexRow.id])

    const filtered = await payload.find({
      collection: 'daily-health-totals',
      where: {
        and: [{ steps: { equals: samRow.steps } }, { member: { equals: sam.id } }],
      },
      sort: 'steps',
      user: adminAlex,
      overrideAccess: false,
      depth: 0,
    })
    expect(filtered.docs).toEqual([])
    expect(filtered.totalDocs).toBe(0)

    const counted = await payload.count({
      collection: 'daily-health-totals',
      where: { steps: { less_than: 10000 } },
      user: adminAlex,
      overrideAccess: false,
    })
    expect(counted.totalDocs).toBe(0)

    await expect(
      payload.findByID({
        collection: 'daily-health-totals',
        id: samRow.id,
        user: adminAlex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('hides the other member’s rows on REST list, filter, sort, count, and by-id, and refuses anonymous', async () => {
    const adminList = await restCall('GET', 'daily-health-totals?sort=steps', {
      cookie: alexCookie,
    })
    expect(adminList.status).toBe(200)
    expect(adminList.body.docs.map((d: { id: number }) => d.id)).toEqual([alexRow.id])
    expect(adminList.body.totalDocs).toBe(1)

    const adminFilter = await restCall(
      'GET',
      'daily-health-totals?sort=steps&where[steps][less_than]=10000',
      { cookie: alexCookie },
    )
    expect(adminFilter.status).toBe(200)
    expect(adminFilter.body.docs).toEqual([])

    const adminCount = await restCall(
      'GET',
      'daily-health-totals/count?where[steps][less_than]=10000',
      { cookie: alexCookie },
    )
    expect(adminCount.status).toBe(200)
    expect(adminCount.body.totalDocs).toBe(0)

    const adminById = await restCall('GET', `daily-health-totals/${samRow.id}`, {
      cookie: alexCookie,
    })
    expect(adminById.status).toBe(404)
    expect(JSON.stringify(adminById.body)).not.toContain(String(samRow.steps))

    const samList = await restCall('GET', 'daily-health-totals', { cookie: samCookie })
    expect(samList.status).toBe(200)
    expect(samList.body.docs.map((d: { id: number }) => d.id)).toEqual([samRow.id])

    const samReadsAlex = await restCall('GET', `daily-health-totals/${alexRow.id}`, {
      cookie: samCookie,
    })
    expect(samReadsAlex.status).toBe(404)

    const anon = await restCall('GET', 'daily-health-totals')
    expect(anon.status).toBe(403)
  })

  it('hides the other member’s rows on GraphQL list, filter, sort, count, and by-id', async () => {
    const listRes = await graphqlCall(
      `query {
        DailyHealthTotals(where: { steps: { less_than: 10000 } }, sort: "steps") {
          docs { id date activeEnergyKcal steps timeZone }
          totalDocs
        }
        countDailyHealthTotals(where: { steps: { less_than: 10000 } }) {
          totalDocs
        }
      }`,
      { cookie: alexCookie },
    )
    expect(listRes.status).toBe(200)
    expect(listRes.body.data.DailyHealthTotals.docs).toEqual([])
    expect(listRes.body.data.DailyHealthTotals.totalDocs).toBe(0)
    expect(listRes.body.data.countDailyHealthTotals.totalDocs).toBe(0)

    const byIdRes = await graphqlCall(
      `query { DailyHealthTotal(id: ${samRow.id}) { id steps } }`,
      { cookie: alexCookie },
    )
    expect(byIdRes.body.data?.DailyHealthTotal ?? null).toBeNull()
    expect(JSON.stringify(byIdRes.body)).not.toContain(String(samRow.steps))

    const anonRes = await graphqlCall(
      `query { DailyHealthTotals { docs { id steps } } }`,
      {},
    )
    expect(anonRes.body.data?.DailyHealthTotals ?? null).toBeNull()
  })
})

describe('daily-health-totals create and update are server-only', () => {
  it.each([
    ['a member', () => sam, () => samCookie],
    ['the admin role', () => adminAlex, () => alexCookie],
  ])('refuses REST POST create for %s even with a forged context field', async (_label, user, cookie) => {
    const res = await restCall('POST', 'daily-health-totals', {
      cookie: cookie(),
      body: {
        member: user().id,
        date: '2026-12-21',
        activeEnergyKcal: 300,
        steps: 5000,
        timeZone: 'America/New_York',
        context: { dailyTotalsIngest: true },
      },
    })
    expect(res.status).toBe(403)
  })

  it.each([
    ['a member', () => samRow, () => samCookie],
    ['the admin role', () => alexRow, () => alexCookie],
  ])('refuses REST single and bulk PATCH for %s on their own row', async (_label, row, cookie) => {
    const single = await restCall('PATCH', `daily-health-totals/${row().id}`, {
      cookie: cookie(),
      body: { steps: 99999, context: { dailyTotalsIngest: true } },
    })
    expect(single.status).toBe(403)

    const bulk = await restCall(
      'PATCH',
      `daily-health-totals?where[id][equals]=${row().id}`,
      {
        cookie: cookie(),
        body: { steps: 99999, context: { dailyTotalsIngest: true } },
      },
    )
    expect(bulk.status).toBe(403)
    expect((await stored(row().id)).steps).toBe(row().steps)
  })

  it('refuses GraphQL createDailyHealthTotal and updateDailyHealthTotal for both member and admin', async () => {
    const createRes = await graphqlCall(
      `mutation {
        createDailyHealthTotal(data: {
          member: ${adminAlex.id},
          date: "2026-12-22",
          activeEnergyKcal: 300,
          steps: 5000,
          timeZone: "America/New_York"
        }) { id }
      }`,
      { cookie: alexCookie },
    )
    expect(createRes.body.errors?.[0]?.message).toMatch(/not allowed/i)

    const updateOwnAdmin = await graphqlCall(
      `mutation { updateDailyHealthTotal(id: ${alexRow.id}, data: { steps: 99999 }) { id } }`,
      { cookie: alexCookie },
    )
    expect(updateOwnAdmin.body.errors?.[0]?.message).toMatch(/not allowed/i)

    const updateOwnMember = await graphqlCall(
      `mutation { updateDailyHealthTotal(id: ${samRow.id}, data: { steps: 99999 }) { id } }`,
      { cookie: samCookie },
    )
    expect(updateOwnMember.body.errors?.[0]?.message).toMatch(/not allowed/i)
    expect((await stored(alexRow.id)).steps).toBe(alexRow.steps)
    expect((await stored(samRow.id)).steps).toBe(samRow.steps)
  })

  it('reports create and update false and delete true on /admin access endpoints for both roles', async () => {
    for (const [cookie, row] of [
      [alexCookie, alexRow],
      [samCookie, samRow],
    ] as const) {
      const colAccess = await restCall('POST', 'daily-health-totals/access', { cookie })
      expect(colAccess.status).toBe(200)
      expect(colAccess.body).not.toHaveProperty('create')
      expect(colAccess.body).not.toHaveProperty('update')
      expect(colAccess.body.read?.permission).toBe(true)
      expect(colAccess.body.delete?.permission).toBe(true)

      const docAccess = await restCall('POST', `daily-health-totals/access/${row.id}`, { cookie })
      expect(docAccess.status).toBe(200)
      expect(docAccess.body).not.toHaveProperty('create')
      expect(docAccess.body).not.toHaveProperty('update')
      expect(docAccess.body.read?.permission).toBe(true)
      expect(docAccess.body.delete?.permission).toBe(true)
    }
  })

  it('pins member to the original owner even on a server-context update', async () => {
    const updated = await payload.update({
      collection: 'daily-health-totals',
      id: alexRow.id,
      data: { member: sam.id, steps: alexRow.steps },
      user: adminAlex,
      overrideAccess: false,
      context: { dailyTotalsIngest: true },
      depth: 0,
    })
    expect(updated.member).toBe(adminAlex.id)
  })
})

describe('daily-health-totals figures', () => {
  it.each([
    ['a fraction of a step', 'steps', 5000.5, 'Must be a whole number.'],
    ['steps below zero', 'steps', -1, expect.stringMatching(/less than/)],
    ['steps above the daily maximum', 'steps', 500_001, expect.stringMatching(/greater than/)],
    ['energy below zero', 'activeEnergyKcal', -1, expect.stringMatching(/less than/)],
    ['energy above the daily maximum', 'activeEnergyKcal', 50_001, expect.stringMatching(/greater than/)],
    ['energy that is not a number', 'activeEnergyKcal', NaN, 'Must be a number.'],
    ['energy sent as true', 'activeEnergyKcal', true, 'Must be a number.'],
  ])('refuses %s', async (_label, field, value, message) => {
    const figures = { activeEnergyKcal: 300, steps: 5000, [field]: value as number }
    await expect(
      seedDailyTotal(sam, '2026-12-19', figures.activeEnergyKcal, figures.steps),
    ).rejects.toMatchObject({ status: 400, data: { errors: [{ path: field, message }] } })
  })
})

describe('daily-health-totals delete is owner-only', () => {
  it('refuses admin deleting the other member’s row over REST, GraphQL, and Local API', async () => {
    const restDel = await restCall('DELETE', `daily-health-totals/${samRow.id}`, {
      cookie: alexCookie,
    })
    expect([403, 404]).toContain(restDel.status)

    const gqlDel = await graphqlCall(
      `mutation { deleteDailyHealthTotal(id: ${samRow.id}) { id } }`,
      { cookie: alexCookie },
    )
    expect(gqlDel.body.errors?.length ?? 0).toBeGreaterThan(0)

    await expect(
      payload.delete({
        collection: 'daily-health-totals',
        id: samRow.id,
        user: adminAlex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })

    expect((await stored(samRow.id)).steps).toBe(samRow.steps)
  })

  it('allows both a member and an admin to delete their own rows over REST', async () => {
    const ownSam = await seedDailyTotal(sam, '2026-12-19', 200, 4000)
    const ownAlex = await seedDailyTotal(adminAlex, '2026-12-19', 300, 6000)

    const delSam = await restCall('DELETE', `daily-health-totals/${ownSam.id}`, {
      cookie: samCookie,
    })
    const delAlex = await restCall('DELETE', `daily-health-totals/${ownAlex.id}`, {
      cookie: alexCookie,
    })

    expect(delSam.status).toBe(200)
    expect(delAlex.status).toBe(200)
    await expect(stored(ownSam.id)).rejects.toMatchObject({ status: 404 })
    await expect(stored(ownAlex.id)).rejects.toMatchObject({ status: 404 })
  })
})
