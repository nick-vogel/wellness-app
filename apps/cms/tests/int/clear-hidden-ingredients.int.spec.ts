import {
  commitTransaction,
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  Payload,
  type PayloadRequest,
} from 'payload'
import { sql } from '@payloadcms/db-postgres'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, afterEach, expect, vi } from 'vitest'
import type { CheckOff, Food, User } from '@/payload-types'
import { lockRow, transactionDb } from '@/lib/lockRow'
import { up } from '@/migrations/20270101_215814_clear_hidden_ingredients'

import { callEndpoint } from './helpers/endpoint'
import { doneOrQueued } from './helpers/overlap'

// wellness#201: the migration deletes the components of plain foods and the
// combo overrides on day rows whose food is plain, and nothing else. This runs
// its real up on the schema that push builds. CI's "Migration chain" step runs
// it on the schema the migrations build, where the tables are empty.

const TODAY = '2026-02-10'
const PAST = '2026-02-03'
// The day view fails on a day whose row lost its food, so that row has its own day.
const LOST_FOOD = '2026-02-04'

let payload: Payload
let member: User
let oats: Food
let round = 0

const inTransaction = async <T>(work: (req: PayloadRequest) => Promise<T>) => {
  const req = await createLocalReq({}, payload)
  await initTransaction(req)
  try {
    const result = await work(req)
    await commitTransaction(req)
    return result
  } finally {
    await killTransaction(req)
  }
}

/** One transaction, as `payload migrate` runs it. */
const migrate = () =>
  inTransaction(async (req) => up({ db: (await transactionDb(req, 'test')) as never, payload, req }))

const stored = (table: 'foods' | 'foods_components' | 'check_offs' | 'check_offs_combo_override') =>
  inTransaction(async (req) => {
    const db = await transactionDb(req, 'test')
    const { rows } = await db.execute(sql`select * from ${sql.identifier(table)} order by id`)
    return rows as { id: number | string; _parent_id?: number }[]
  })

const food = (name: string, calories: number) =>
  payload.create({
    collection: 'foods',
    data: { name, macros: { calories, protein: 0, carbs: 0, fat: 0, fiber: 0 } },
  })

const combo = (name: string) =>
  payload.create({
    collection: 'foods',
    data: { name, isCombo: true, components: [{ food: oats.id, qty: 2 }] },
  })

/** The adapter call skips the hooks, so the food keeps what it held, as the old saves left it. */
const madePlain = async (name: string, calories: number, isCombo: false | null = false) => {
  const { id } = await combo(name)
  const macros = { calories, protein: 0, carbs: 0, fat: 0, fiber: 0 }
  const makePlain = () =>
    payload.db.updateOne({ collection: 'foods', id, data: { isCombo, macros } })
  return { id, makePlain }
}

const dayRow = (date: string, foodId: number, qty: number, override: boolean) =>
  payload.create({
    collection: 'check-offs',
    data: {
      member: member.id,
      date,
      food: foodId,
      qty,
      checked: true,
      comboOverride: override ? [{ food: oats.id, qty: 5 }] : [],
    },
  })

const caloriesOn = async (date: string) => {
  vi.setSystemTime(new Date(`${date}T17:00:00Z`))
  const { body } = await callEndpoint<{
    date: string
    totals: Record<'consumed' | 'planned', { calories: number }>
  }>('/daily/state', 'get', member)
  return [body.date, body.totals.consumed.calories, body.totals.planned.calories]
}

describe('the migration that clears hidden ingredients (wellness#201)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
  })

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T17:00:00Z`) })
    round += 1
    member = await payload.create({
      collection: 'users',
      data: { name: 'Hidden Tester', email: `hidden-${round}@test.local` },
    })
    oats = await food(`Hidden Oats ${round}`, 10)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('deletes the two leftovers and no other row, and no day total moves', async () => {
    const plain = await food('Hidden Plain', 7)
    const kept = await combo('Hidden Kept Combo')
    const flipped = await madePlain('Hidden Flipped', 100)
    const unset = await madePlain('Hidden Unset', 200, null)
    const gone = await combo('Hidden Gone')

    const leftovers: CheckOff[] = []
    for (const date of [PAST, TODAY]) {
      leftovers.push(await dayRow(date, flipped.id, 1, true), await dayRow(date, unset.id, 2, true))
      await dayRow(date, flipped.id, 1, false)
      await dayRow(date, kept.id, 1, true)
      await dayRow(date, kept.id, 1, false)
      await dayRow(date, plain.id, 1, false)
      await payload.create({
        collection: 'check-offs',
        data: { member: member.id, date, quickCalories: 30, qty: 1, checked: true },
      })
    }
    // A day row that lost its food still holds an override.
    const noFood = await dayRow(LOST_FOOD, gone.id, 1, true)
    await payload.db.updateOne({ collection: 'check-offs', id: noFood.id, data: { food: null } })
    await flipped.makePlain()
    await unset.makePlain()

    // Flipped 100 twice, unset 200 x 2, kept with its override 5 x 10, kept
    // by its definition 2 x 10, plain 7, quick entry 30.
    const totals = [
      [PAST, 707, 707],
      [TODAY, 707, 707],
    ]
    expect([await caloriesOn(PAST), await caloriesOn(TODAY)]).toEqual(totals)

    const foods = await stored('foods')
    const rows = await stored('check_offs')
    const components = await stored('foods_components')
    const overrides = await stored('check_offs_combo_override')
    // Other specs share this database, and may have left leftovers of their own.
    const plainFoods = foods.filter((f) => !(f as { is_combo?: boolean }).is_combo).map((f) => f.id)
    const plainRows = rows
      .filter((r) => plainFoods.includes((r as { food_id?: number }).food_id as number))
      .map((r) => r.id)
    expect(plainFoods).toEqual(expect.arrayContaining([flipped.id, unset.id]))
    expect(plainRows).toEqual(expect.arrayContaining(leftovers.map((row) => row.id)))
    expect(overrides.map((o) => o._parent_id)).toContain(noFood.id)

    await migrate()

    expect(await stored('foods_components')).toEqual(
      components.filter((c) => !plainFoods.includes(c._parent_id as number)),
    )
    expect(await stored('check_offs_combo_override')).toEqual(
      overrides.filter((o) => !plainRows.includes(o._parent_id as number)),
    )
    expect(await stored('foods')).toEqual(foods)
    expect(await stored('check_offs')).toEqual(rows)
    expect([await caloriesOn(PAST), await caloriesOn(TODAY)]).toEqual(totals)
  })

  it('a food that only hidden ingredients named can be deleted afterwards', async () => {
    const flipped = await madePlain('Hidden Only Use', 100)
    await dayRow(PAST, flipped.id, 1, true)
    await flipped.makePlain()
    const remove = () => payload.delete({ collection: 'foods', id: oats.id })
    await expect(remove()).rejects.toThrow(
      /combos: "Hidden Only Use"; a combo changed on a member's day/,
    )

    await migrate()

    expect((await remove()).id).toBe(oats.id)
  })

  /** Runs the migration while `save` is in flight, and lists the foods that still have components. */
  const migrateDuring = async (
    save: (req: PayloadRequest, queued: () => Promise<unknown>) => Promise<unknown>,
  ) => {
    let migration: Promise<void> | undefined
    await inTransaction((req) =>
      save(req, () => {
        migration = migrate()
        return doneOrQueued(payload, migration)
      }),
    )
    await migration
    return (await stored('foods_components')).map((c) => c._parent_id)
  }

  it('waits for a combo being made plain, and clears what that save leaves', async () => {
    const { id } = await combo('Hidden Becomes Plain')
    const left = await migrateDuring(async (req, queued) => {
      await payload.db.updateOne({ collection: 'foods', id, data: { isCombo: false }, req })
      await queued()
    })
    expect(left).not.toContain(id)
  })

  it('lets a plain food being made a combo finish, and keeps its components', async () => {
    const { id, makePlain } = await madePlain('Hidden Becomes Combo', 100)
    await makePlain()
    const left = await migrateDuring(async (req, queued) => {
      await payload.db.updateOne({ collection: 'foods', id, data: { isCombo: true }, req })
      await queued()
      // The food row comes first in a save and its components after. They need
      // the foreign key lock on oats, so the migration must not hold that yet.
      const components = [{ id: 'hidden-in-flight', food: oats.id, qty: 3 }]
      await payload.db.updateOne({ collection: 'foods', id, data: { components }, req })
    })
    expect(left).toContain(id)
  })

  // While it waits, every new food save waits behind it, so a stuck one must not
  // hold it for good. Postgres ends the wait, and nothing is deleted.
  it('gives up after a minute when a food save never ends', async () => {
    const limit = await inTransaction(async (req) => {
      const db = await transactionDb(req, 'test')
      await up({ db: db as never, payload, req })
      const { rows } = await db.execute(sql`show lock_timeout`)
      return rows
    })
    expect(limit).toEqual([{ lock_timeout: '1min' }])
  })

  it('finishes beside a bulk edit of foods, and so does the edit', async () => {
    const ids: number[] = []
    for (const name of ['Hidden Low', 'Hidden Middle', 'Hidden High']) {
      ids.push((await food(name, 7)).id)
    }
    // The edit takes the high food and stops at the middle one, which is held. A
    // migration that locks row by row has the low one by then.
    let edit: Promise<{ docs: unknown[]; errors: unknown[] }> | undefined
    let migration: Promise<string> | undefined
    await inTransaction(async (req) => {
      await lockRow(req, 'foods', ids[1]!)
      edit = payload.update({
        collection: 'foods',
        where: { id: { in: ids } },
        sort: '-id',
        data: { unitNote: 'bulk edited' },
      })
      expect(await doneOrQueued(payload, edit)).toBe(false)
      migration = migrate().then(
        () => 'done',
        (error: Error & { cause?: Error }) => error.cause?.message ?? error.message,
      )
      const waiting = async () => {
        const { rows } = await (await transactionDb(req, 'test')).execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        )
        return rows.length
      }
      await vi.waitUntil(async () => (await waiting()) === 2)
    })
    const { docs, errors } = await edit!
    expect([await migration, docs.length, errors]).toEqual(['done', 3, []])
  })

  it.each(['waits for a save', 'holds its lock'])(
    'lets members read, tick, add and change a combo while it %s',
    async (moment) => {
      const kept = await combo(`Hidden Busy Combo ${round}`)
      const row = await dayRow(TODAY, kept.id, 1, true)

      /** Every one of these finishes while the migration is still in flight. */
      const membersCarryOn = async () => {
        expect(await caloriesOn(TODAY)).toEqual([TODAY, 50, 50])
        const change = (data: Partial<CheckOff>) =>
          payload.update({
            collection: 'check-offs',
            id: row.id,
            data,
            user: member,
            overrideAccess: false,
          })
        expect(await change({ checked: false, qty: 2 })).toMatchObject({ checked: false, qty: 2 })
        await change({ comboOverride: [{ food: oats.id, qty: 6 }] })
        const added = await callEndpoint('/daily/add', 'post', member, {
          foodId: oats.id,
          mealSlot: '1',
        })
        expect(added).toMatchObject({ status: 200 })
        expect(await caloriesOn(TODAY)).toEqual([TODAY, 0, 130])
      }
      const inTime = (work: Promise<void>) =>
        Promise.race([
          work.then(() => 'carried on'),
          new Promise((resolve) => setTimeout(resolve, 5000, 'blocked')),
        ])

      if (moment === 'holds its lock') {
        await inTransaction(async (req) => {
          await up({ db: (await transactionDb(req, 'test')) as never, payload, req })
          expect(await inTime(membersCarryOn())).toBe('carried on')
        })
        return
      }
      const other = await food(`Hidden Busy Other ${round}`, 7)
      let migration: Promise<void> | undefined
      await inTransaction(async (req) => {
        await payload.update({ collection: 'foods', id: other.id, data: { unitNote: 'x' }, req })
        migration = migrate()
        expect(await doneOrQueued(payload, migration)).toBe(false)
        expect(await inTime(membersCarryOn())).toBe('carried on')
      })
      await migration
    },
  )
})
