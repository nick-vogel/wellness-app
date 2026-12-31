import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'

// Phase 2 int gates: the SERVER contract the inline combo dialog POSTs against.
// The dialog itself (prefill, edit, exclude, replace) is e2e; these pin the
// contract those flows rely on:
//   - a combo created with given component qtys STORES them (AC 13, the reworded
//     int-observable gate);
//   - the Foods hooks reject the combos AC 14 forbids (combo-of-combo, duplicate
//     name), surfacing a message the dialog can show;
//   - the new combo resolves through /daily/per-unit as the SUM of its components
//     (AC 15), the one macro path the builder trusts.
// The server side is unchanged from v2; this locks the contract so a future
// change to Foods.ts or the per-unit endpoint that broke the dialog would fail
// here, not silently in the browser.

let payload: Payload
let user: User
let bread: Food
let rice: Food

const perUnitEndpoint = () => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/per-unit' && e.method === 'get')
  if (!found) throw new Error('no GET /daily/per-unit endpoint')
  return found
}

type PerUnitEntry = {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
  name: string
}

const perUnit = async (ids: string): Promise<Record<string, PerUnitEntry>> => {
  const req = await createLocalReq({ user }, payload)
  ;(req as { query?: unknown }).query = { ids }
  const res = await perUnitEndpoint().handler(req as PayloadRequest)
  return (await res.json()) as Record<string, PerUnitEntry>
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  user = await payload.create({
    collection: 'users',
    data: { name: 'ComboBuild User', email: 'combo-build@test.local' },
  })
  bread = await payload.create({
    collection: 'foods',
    data: { name: 'CB Bread', macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 } },
  })
  rice = await payload.create({
    collection: 'foods',
    data: { name: 'CB Rice', macros: { calories: 120, protein: 3, carbs: 26, fat: 0, fiber: 1 } },
  })
})

describe('inline combo build - server contract (phase 2)', () => {
  it('stores the component qtys the dialog POSTs (AC 13)', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'CB Combo Qtys',
        isCombo: true,
        components: [
          { food: bread.id, qty: 1.5 },
          { food: rice.id, qty: 2 },
        ],
      },
    })
    // What the dialog showed (a serving multiplier) is exactly what is stored.
    expect((combo.components ?? []).map((c) => c.qty)).toEqual([1.5, 2])
  })

  it('rejects a combo whose component is itself a combo (AC 14, one level of nesting)', async () => {
    const base = await payload.create({
      collection: 'foods',
      data: { name: 'CB Base Combo', isCombo: true, components: [{ food: bread.id, qty: 1 }] },
    })
    await expect(
      payload.create({
        collection: 'foods',
        data: { name: 'CB Nested', isCombo: true, components: [{ food: base.id, qty: 1 }] },
      }),
    ).rejects.toThrow(/one level of nesting/)
  })

  it('rejects a duplicate combo name (AC 14, unique name)', async () => {
    await payload.create({
      collection: 'foods',
      data: { name: 'CB Dupe', isCombo: true, components: [{ food: bread.id, qty: 1 }] },
    })
    await expect(
      payload.create({
        collection: 'foods',
        data: { name: 'CB Dupe', isCombo: true, components: [{ food: rice.id, qty: 1 }] },
      }),
    ).rejects.toThrow()
  })

  it('resolves the new combo via /daily/per-unit as the component sum (AC 15)', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'CB Sum Combo',
        isCombo: true,
        components: [
          { food: bread.id, qty: 2 },
          { food: rice.id, qty: 1 },
        ],
      },
    })
    // 2 x bread (100,4,10,1,0) + 1 x rice (120,3,26,0,1) = 320,11,46,2,1.
    const entry = (await perUnit(String(combo.id)))[String(combo.id)]
    expect(entry.calories).toBe(320)
    expect(entry.protein).toBe(11)
    expect(entry.carbs).toBe(46)
    expect(entry.fat).toBe(2)
    expect(entry.fiber).toBe(1)
  })
})
