import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import { createSessionCookie } from '@/lib/auth/sessions'
import type { Food, User } from '@/payload-types'

import { callEndpoint } from './helpers/endpoint'
import { cookiePair, restCall } from './helpers/rest'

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

// Payload's qs parse has no `comma: true`, so a real request delivers `ids`
// as ONE string. Reproduce that here, or the test would not exercise the
// split the handler has to do.
const getPerUnit = (user: User | null, ids?: string) =>
  callEndpoint<Record<string, Record<string, number>>>('/daily/per-unit', 'get', user, undefined, {
    query: ids === undefined ? {} : { ids },
  })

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
    // the admin's row labels read off this same response instead of fetching
    // the food again.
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
})

// wellness#262: the site's "Add an item" list takes each food's figures from
// the list itself, so they must be the ones this endpoint gives.
describe("perUnit on the site's food list", () => {
  const MACROS = { calories: 100, protein: 10, carbs: 20, fat: 5, fiber: 4 }
  const plain = (name: string, macros = MACROS) =>
    payload.create({ collection: 'foods', data: { name, macros } })

  const listed = async ({ id }: Food, select = '') => {
    const cookie = cookiePair(await createSessionCookie(payload, alex))
    const list = await restCall('GET', `foods?depth=0&where[id][equals]=${id}${select}`, { cookie })
    return list.body.docs[0].perUnit
  }
  const figuresOf = async (food: Food) => {
    const id = food.id
    const { body } = await getPerUnit(alex, String(id))
    const { name: _name, isCombo: _isCombo, ...endpoint } = body[String(id)]!
    return { list: await listed(food), endpoint }
  }

  it('a plain food made a combo has the figures of its components, not its old ones', async () => {
    const part = await plain('List Part')
    const flipped = await plain('List Flipped', { ...MACROS, calories: 777 })
    await payload.update({
      collection: 'foods',
      id: flipped.id,
      data: { isCombo: true, components: [{ food: part.id, qty: 1.5 }] },
    })

    const figures = { calories: 150, protein: 15, carbs: 30, fat: 7.5, fiber: 6 }
    expect(await figuresOf(flipped)).toEqual({ list: figures, endpoint: figures })
  })

  it('a read that leaves out a field the figures need gives none, not zeros', async () => {
    const part = await plain('List Select Part')
    const combo = await payload.create({
      collection: 'foods',
      data: { name: 'List Select Combo', isCombo: true, components: [{ food: part.id, qty: 2 }] },
    })

    for (const [food, select] of [
      [part, '&select[name]=true&select[perUnit]=true'],
      [part, '&select[macros]=false'],
      [part, '&select[macros][fiber]=false'],
      [combo, '&select[isCombo]=false'],
      [combo, '&select[components]=false'],
      [combo, '&select[components][qty]=false'],
    ] as const) {
      expect.soft(await listed(food, select), `${food.name} ${select}`).toBeNull()
    }

    const needed = '&select[isCombo]=true&select[macros]=true&select[components]=true&select[perUnit]=true'
    expect(await listed(part, needed)).toEqual(MACROS)
  })

  it('an edited food has its new figures, and so does the combo made of it', async () => {
    const part = await plain('List Edited')
    const combo = await payload.create({
      collection: 'foods',
      data: { name: 'List Combo', isCombo: true, components: [{ food: part.id, qty: 2 }] },
    })
    await payload.update({
      collection: 'foods',
      id: part.id,
      data: { macros: { ...MACROS, calories: 300 } },
    })

    const edited = { ...MACROS, calories: 300 }
    const doubled = { calories: 600, protein: 20, carbs: 40, fat: 10, fiber: 8 }
    expect(await figuresOf(part)).toEqual({ list: edited, endpoint: edited })
    expect(await figuresOf(combo)).toEqual({ list: doubled, endpoint: doubled })
  })
})
