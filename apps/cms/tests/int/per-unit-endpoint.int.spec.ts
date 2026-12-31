import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'

// v2 AC 10: GET /daily/per-unit?ids=1,2,3. Batch per-unit macros so the admin's
// day-template totals panel can resolve a row's food WITHOUT re-implementing
// perUnitByFoodId's combo resolution in the browser.
//
// The response is a bare MacroSet per food, with NO netCarbs key. That is
// deliberate: net carbs floor PER ROW at the point of summation (sumDay), so a
// per-unit netCarbs figure would invite the caller to sum already-floored
// values - the exact bug class combos.int.spec.ts exists to guard.

let payload: Payload
let alex: User
let oats: Food
let milk: Food
let bowl: Food

const endpoint = () => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/per-unit' && e.method === 'get')
  if (!found) throw new Error('no GET /daily/per-unit endpoint')
  return found
}

const getPerUnit = async (user: User | null, ids?: string) => {
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  // Payload's qs parse has no `comma: true`, so a real request delivers `ids`
  // as ONE string. Reproduce that here, or the test would not exercise the
  // split the handler has to do.
  ;(req as { query?: unknown }).query = ids === undefined ? {} : { ids }
  const res = await endpoint().handler(req as PayloadRequest)
  return { status: res.status, body: (await res.json()) as Record<string, Record<string, number>> }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-perunit@example.com' },
  })

  oats = await payload.create({
    collection: 'foods',
    data: {
      name: 'PerUnit Oats',
      macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
    },
  })
  milk = await payload.create({
    collection: 'foods',
    data: {
      name: 'PerUnit Milk',
      macros: { calories: 110, protein: 13, carbs: 6, fat: 4.5, fiber: 0 },
    },
  })
  bowl = await payload.create({
    collection: 'foods',
    data: {
      name: 'PerUnit Bowl',
      isCombo: true,
      components: [
        { food: oats.id, qty: 1 },
        { food: milk.id, qty: 0.5 },
      ],
    },
  })
})

describe('GET /daily/per-unit (v2 AC 10)', () => {
  it('resolves a MIXED batch: a plain food and a combo, in one call', async () => {
    const { status, body } = await getPerUnit(alex, `${oats.id},${bowl.id}`)
    expect(status).toBe(200)

    // The plain food: its own macros, straight through - plus the name, which
    // label consumers (admin row labels, the add picker) read off this same
    // response instead of fetching the food again.
    expect(body[String(oats.id)]).toMatchObject({
      calories: 180,
      protein: 6,
      carbs: 32,
      fat: 3,
      fiber: 5,
      name: 'PerUnit Oats',
    })

    // The combo: resolved THROUGH its components (oats x1 + milk x0.5). This is
    // the case a browser-side resolver could not do without a second fetch
    // level, and the reason this endpoint exists.
    expect(body[String(bowl.id)]).toMatchObject({
      calories: 180 + 55,
      protein: 6 + 6.5,
      carbs: 32 + 3,
      fat: 3 + 2.25,
      fiber: 5,
    })
  })

  it('carries no netCarbs key: flooring is the caller\'s job, per row', async () => {
    const { body } = await getPerUnit(alex, String(bowl.id))
    expect(body[String(bowl.id)]!.netCarbs).toBeUndefined()
  })

  it('omits an unknown id rather than throwing, and still answers for the known ones', async () => {
    const { status, body } = await getPerUnit(alex, `${oats.id},999999`)
    expect(status).toBe(200)
    expect(body['999999']).toBeUndefined()
    expect(body[String(oats.id)]!.calories).toBe(180)
  })

  it('returns {} for a missing or empty ids param', async () => {
    expect((await getPerUnit(alex, undefined)).body).toEqual({})
    expect((await getPerUnit(alex, '')).body).toEqual({})
  })

  it('401s when signed out', async () => {
    const { status } = await getPerUnit(null, String(oats.id))
    expect(status).toBe(401)
  })

  it('DROPS a non-numeric id rather than handing it to Postgres', async () => {
    // Food ids are an integer PK. Forwarding "abc" into `where id in [...]`
    // reaches the adapter as a bad integer literal and surfaces as a 500, not an
    // empty result. Garbage in the list must not take the real ids down with it.
    const mixed = await getPerUnit(alex, `${oats.id},abc`)
    expect(mixed.status).toBe(200)
    expect(mixed.body[String(oats.id)]!.calories).toBe(180)
    expect(mixed.body.abc).toBeUndefined()

    const allGarbage = await getPerUnit(alex, 'abc,../../etc/passwd')
    expect(allGarbage.status).toBe(200)
    expect(allGarbage.body).toEqual({})
  })

  it('splits the ids string: an unsplit "1,2" would match zero foods', async () => {
    // The regression this guards: `where: { id: { in: ["1,2"] } }` matches
    // nothing and returns {} with a 200 - a silent wrong answer, not a crash.
    const { body } = await getPerUnit(alex, `${oats.id},${milk.id}`)
    expect(Object.keys(body)).toHaveLength(2)
  })
})
