import {
  commitTransaction,
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  Payload,
  type PayloadRequest,
  type Where,
} from 'payload'
import { sql } from '@payloadcms/db-postgres'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { CheckOff, Dinner, Food, User } from '@/payload-types'
import { transactionDb } from '@/lib/lockRow'

import { setChecked, today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'
import { doneOrQueued } from './helpers/overlap'

// Ephemeral per-person combo override (testing feedback 2026-07-09): a
// comboOverride array on the member's own check-off row recomputes THAT
// row's macros; the shared combo definition is never touched, a swap clears
// the override, and regeneration treats an overridden row like any other.

let payload: Payload
let alex: User
let sam: User
let dinner: Dinner
let dinner2: Dinner
let oats: Food
let craisins: Food
let raisins: Food
let bowl: Food

type StateRow = {
  id: number
  food: { id: number; isCombo: boolean }
  checked: boolean
  hasComboOverride: boolean
  macros: { calories: number }
}

const bowlRow = async (user: User): Promise<StateRow> => {
  const state = await callEndpoint('/daily/state', 'get', user)
  const row = (state.body.rows as StateRow[]).find((r) => r.food.id === bowl.id)
  if (!row) throw new Error('bowl row missing from state')
  return row
}

describe('ephemeral combo override', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-override@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-override@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Override Dinner' } })
    dinner2 = await payload.create({ collection: 'dinners', data: { name: 'Override Dinner Two' } })
    oats = await payload.create({
      collection: 'foods',
      data: { name: 'Override Oats', macros: { calories: 190, protein: 10, carbs: 32, fat: 4, fiber: 6 } },
    })
    craisins = await payload.create({
      collection: 'foods',
      data: { name: 'Override Craisins', macros: { calories: 50, protein: 0, carbs: 33, fat: 0, fiber: 10 } },
    })
    raisins = await payload.create({
      collection: 'foods',
      data: { name: 'Override Raisins', macros: { calories: 60, protein: 0, carbs: 15, fat: 0, fiber: 1 } },
    })
    // Bowl = oats x1 + craisins x0.5 -> 215 cal per unit.
    bowl = await payload.create({
      collection: 'foods',
      data: {
        name: 'Override Bowl',
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: craisins.id, qty: 0.5 },
        ],
      },
    })
    for (const member of [alex, sam]) {
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: member.id,
          dinner: dinner.id,
          withGate: false,
          rows: [{ mealSlot: '1', food: bowl.id, qty: 1 }],
        },
      })
    }
    // A second dinner whose template shares the SAME (slot, food) item, so
    // an answer change forces a real regeneration while the checked row's
    // identity still matches (AC 11 survival path).
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: alex.id,
        dinner: dinner2.id,
        withGate: false,
        rows: [{ mealSlot: '1', food: bowl.id, qty: 1 }],
      },
    })
    await callEndpoint('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
    await callEndpoint('/daily/answers', 'post', sam, { dinner: dinner.id, gateAnswer: 'no' })
  })

  it('override recomputes MY row only; the combo definition is untouched', async () => {
    const mine = await bowlRow(alex)
    expect(mine.macros.calories).toBe(215)
    expect(mine.hasComboOverride).toBe(false)

    // Swap the craisins half-serving for raisins x1: 190 + 60 = 250.
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: {
        comboOverride: [
          { food: oats.id, qty: 1 },
          { food: raisins.id, qty: 1 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    const overridden = await bowlRow(alex)
    expect(overridden.macros.calories).toBe(250)
    expect(overridden.hasComboOverride).toBe(true)

    // Sam's row still computes from the definition.
    const hers = await bowlRow(sam)
    expect(hers.macros.calories).toBe(215)
    expect(hers.hasComboOverride).toBe(false)

    // The shared food doc is unchanged.
    const definition = await payload.findByID({ collection: 'foods', id: bowl.id, depth: 0 })
    expect(definition.components?.map((c) => [c.food, c.qty])).toEqual([
      [oats.id, 1],
      [craisins.id, 0.5],
    ])
  })

  it('a swap clears the override with the food it belonged to', async () => {
    const mine = await bowlRow(alex)
    expect(mine.hasComboOverride).toBe(true)
    const swap = await callEndpoint('/daily/swap', 'post', alex, { rowId: mine.id, foodId: oats.id })
    expect(swap.status).toBe(200)
    const stored = await payload.findByID({
      collection: 'check-offs',
      id: mine.id,
      depth: 0,
    })
    expect(stored.comboOverride ?? []).toHaveLength(0)
    // Swap back for the remaining tests.
    await callEndpoint('/daily/swap', 'post', alex, { rowId: mine.id, foodId: bowl.id })
  })

  it('rejects an override on a non-combo row and a combo inside an override', async () => {
    const rows = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 10,
    })
    const row = rows.docs[0] as CheckOff
    // Point the row at a plain food first: override must be rejected.
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { food: oats.id, comboOverride: [] },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.update({
        collection: 'check-offs',
        id: row.id,
        data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/Only a combo row/)
    // Back to the combo; an override containing a combo is rejected.
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { food: bowl.id },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.update({
        collection: 'check-offs',
        id: row.id,
        data: { comboOverride: [{ food: bowl.id, qty: 1 }] },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/plain foods/)
  })

  it('rejects deleting a food referenced only by a day-of override (review blocker)', async () => {
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
      user: alex,
      overrideAccess: false,
    })
    // Raisins is referenced by no combo and no template - only the override.
    await expect(
      payload.delete({
        collection: 'foods',
        id: raisins.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(
      `Cannot delete this food: referenced by a combo changed on a member's day. Days are kept as history, so this food cannot be deleted while one uses it.`,
    )
    // Clearing the override releases the food.
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [] },
      user: alex,
      overrideAccess: false,
    })
  })

  it('renaming a combo with a select that leaves out isCombo keeps the overrides', async () => {
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
      user: alex,
      overrideAccess: false,
    })
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: { name: 'Override Bowl Renamed' },
      select: { name: true },
      user: alex,
      overrideAccess: false,
    })
    const stored = await payload.findByID({ collection: 'check-offs', id: mine.id, depth: 0 })
    expect(stored.comboOverride).toMatchObject([{ food: raisins.id, qty: 1 }])
  })

  it('flipping a combo to plain clears the overrides when the select leaves out isCombo', async () => {
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
      user: alex,
      overrideAccess: false,
    })
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: { isCombo: false, macros: { calories: 215, protein: 10, carbs: 48, fat: 4, fiber: 11 } },
      select: { name: true },
      user: alex,
      overrideAccess: false,
    })
    const stored = await payload.findByID({ collection: 'check-offs', id: mine.id, depth: 0 })
    expect(stored.comboOverride ?? []).toHaveLength(0)
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: {
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: craisins.id, qty: 0.5 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })
  })

  it('flipping a combo to plain clears the override on every row, however many there are', async () => {
    const DATE = '2026-01-15'
    const onDate: Where = { and: [{ date: { equals: DATE } }, { food: { equals: bowl.id } }] }
    // Rows with no meal slot have no unique identity, so one day can hold them all.
    // Straight to the database: the collection's hooks took 4 s for these rows.
    for (let i = 0; i < 101; i++) {
      await payload.db.create({
        collection: 'check-offs',
        data: {
          member: sam.id,
          date: DATE,
          food: bowl.id,
          qty: 1,
          checked: true,
          comboOverride: [{ id: `many-${i}`, food: raisins.id, qty: 1 }],
        },
      })
    }
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: { isCombo: false, macros: { calories: 215, protein: 10, carbs: 48, fat: 4, fiber: 11 } },
      user: alex,
      overrideAccess: false,
    })
    const rows = await payload.find({
      collection: 'check-offs',
      where: onDate,
      depth: 0,
      pagination: false,
    })
    expect(rows.docs).toHaveLength(101)
    expect(rows.docs.filter((row) => (row.comboOverride ?? []).length > 0)).toHaveLength(0)

    await payload.delete({ collection: 'check-offs', where: onDate })
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: {
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: craisins.id, qty: 0.5 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })
  })

  describe('while its combo is being made plain (wellness#132)', () => {
    const PLAIN = {
      isCombo: false,
      macros: { calories: 190, protein: 10, carbs: 32, fat: 4, fiber: 6 },
    }

    const comboRow = async (name: string, comboOverride: { food: number; qty: number }[]) => {
      const combo = await payload.create({
        collection: 'foods',
        data: { name, isCombo: true, components: [{ food: oats.id, qty: 1 }] },
      })
      const row = await payload.create({
        collection: 'check-offs',
        data: { member: sam.id, date: '2026-01-20', food: combo.id, qty: 1, comboOverride },
      })
      return { combo, row }
    }

    const samWrites = (id: number, data: Partial<CheckOff>, req?: PayloadRequest) =>
      payload.update({
        collection: 'check-offs',
        id,
        data,
        depth: 0,
        ...(req ? { req } : { user: sam }),
        overrideAccess: false,
      })

    const storedOverride = async (id: number) =>
      (await payload.findByID({ collection: 'check-offs', id, depth: 0 })).comboOverride ?? []

    it('a new override waits for the change, then is refused', async () => {
      const { combo, row } = await comboRow('Race Plain First', [])
      const plainReq = await createLocalReq({ user: alex }, payload)
      await initTransaction(plainReq)
      try {
        await payload.update({ collection: 'foods', id: combo.id, data: PLAIN, req: plainReq })
        const write = samWrites(row.id, { comboOverride: [{ food: raisins.id, qty: 1 }] }).then(
          () => 'saved',
          (error: { status?: number }) => error.status,
        )
        expect(await doneOrQueued(payload, write)).toBe(false)
        await commitTransaction(plainReq)
        expect(await write).toBe(400)
      } finally {
        await killTransaction(plainReq)
      }
      expect(await storedOverride(row.id)).toHaveLength(0)
    })

    it('the change waits for a new override being saved, then clears it', async () => {
      const { combo, row } = await comboRow('Race Override First', [])
      const writeReq = await createLocalReq({ user: sam }, payload)
      await initTransaction(writeReq)
      try {
        await samWrites(row.id, { comboOverride: [{ food: raisins.id, qty: 1 }] }, writeReq)
        const change = payload.update({
          collection: 'foods',
          id: combo.id,
          data: PLAIN,
          user: alex,
          overrideAccess: false,
        })
        expect(await doneOrQueued(payload, change)).toBe(false)
        await commitTransaction(writeReq)
        expect((await change).isCombo).toBe(false)
      } finally {
        await killTransaction(writeReq)
      }
      expect(await storedOverride(row.id)).toHaveLength(0)
    })

    it.each<[string, () => Partial<CheckOff>]>([
      ['a tick', () => ({ checked: true })],
      ['an amount change', () => ({ qty: 2 })],
      ['the same override sent again', () => ({ comboOverride: [{ qty: 1, food: raisins.id }] })],
    ])('%s on a row with an override saves without waiting', async (name, change) => {
      const data = change()
      const { combo, row } = await comboRow(`Race ${name}`, [{ food: raisins.id, qty: 1 }])
      const plainReq = await createLocalReq({ user: alex }, payload)
      await initTransaction(plainReq)
      try {
        // The adapter call skips the hook that clears rows, which leaves the
        // change where it holds the combo and has not reached this row yet.
        await payload.db.updateOne({
          collection: 'foods',
          id: combo.id,
          data: { isCombo: false },
          req: plainReq,
        })
        const write = samWrites(row.id, data)
        expect(await doneOrQueued(payload, write)).toBe(true)
        expect(await write).toMatchObject(data)
      } finally {
        await killTransaction(plainReq)
      }
    })

    describe.each([
      ['made plain', false],
      ['already plain, with an override left behind,', true],
    ])('a food %s and saved while Sam changes its row', (state, leftover) => {
      /** Sam's write is saved but not committed when the food save starts. */
      const saveFoodDuring = async (
        name: string,
        write: (id: number, req: PayloadRequest) => Promise<unknown>,
      ) => {
        const { combo, row } = await comboRow(`${name} ${state}`, [{ food: raisins.id, qty: 1 }])
        if (leftover) {
          await payload.db.updateOne({ collection: 'foods', id: combo.id, data: PLAIN })
        }
        const samReq = await createLocalReq({ user: sam }, payload)
        await initTransaction(samReq)
        let save: Promise<unknown>
        try {
          await write(row.id, samReq)
          save = payload.update({
            collection: 'foods',
            id: combo.id,
            data: leftover ? { unitNote: '1 bowl' } : PLAIN,
            user: alex,
            overrideAccess: false,
          })
          expect(await doneOrQueued(payload, save)).toBe(false)
          await commitTransaction(samReq)
        } finally {
          await killTransaction(samReq)
        }
        await save
        const { docs } = await payload.find({
          collection: 'check-offs',
          where: { id: { equals: row.id } },
          depth: 0,
        })
        return docs
      }

      it('keeps her tick and her amount, and clears the override', async () => {
        const rows = await saveFoodDuring('Race Tick', (id, req) =>
          samWrites(id, { checked: true, qty: 4 }, req),
        )
        expect(rows).toMatchObject([{ checked: true, qty: 4, comboOverride: [] }])
      })

      it('leaves a row she removed removed', async () => {
        const rows = await saveFoodDuring('Race Remove', (id, req) =>
          payload.delete({ collection: 'check-offs', id, req, overrideAccess: false }),
        )
        expect(rows).toEqual([])
      })

      it('leaves a row she moved to another combo alone', async () => {
        const rows = await saveFoodDuring('Race Move', (id, req) =>
          samWrites(id, { food: bowl.id, comboOverride: [{ food: oats.id, qty: 3 }] }, req),
        )
        expect(rows).toMatchObject([{ food: bowl.id, comboOverride: [{ food: oats.id, qty: 3 }] }])
      })
    })

    it('someone taking over the row in the admin and the change both finish', async () => {
      const { combo, row } = await comboRow('Race Take Over', [{ food: raisins.id, qty: 1 }])
      const open = await payload.create({
        collection: 'payload-locked-documents',
        data: {
          document: { relationTo: 'check-offs', value: row.id },
          user: { relationTo: 'users', value: sam.id },
        },
      })
      const takeOver = await createLocalReq({ user: alex }, payload)
      await initTransaction(takeOver)
      let change: Promise<unknown>
      try {
        const db = await transactionDb(takeOver, 'test')
        await db.execute(
          sql`update payload_locked_documents set updated_at = now() where id = ${open.id}`,
        )
        change = payload.update({
          collection: 'foods',
          id: combo.id,
          data: PLAIN,
          user: alex,
          overrideAccess: false,
        })
        expect(await doneOrQueued(payload, change)).toBe(false)
        await db.execute(
          sql`insert into payload_locked_documents_rels (parent_id, path, check_offs_id) values (${open.id}, 'document', ${row.id})`,
        )
        await commitTransaction(takeOver)
      } finally {
        await killTransaction(takeOver)
      }
      await change
      expect(await storedOverride(row.id)).toHaveLength(0)
    })

    it('a row left with an override after the change can still be ticked', async () => {
      const { combo, row } = await comboRow('Race Leftover', [{ food: raisins.id, qty: 1 }])
      await payload.db.updateOne({
        collection: 'foods',
        id: combo.id,
        data: { isCombo: false },
      })
      expect((await samWrites(row.id, { checked: true })).checked).toBe(true)
    })
  })

  it('regeneration replaces an unchecked overridden row; a checked one survives with its override', async () => {
    // Arrange: overridden + checked row for alex.
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: {
        checked: true,
        comboOverride: [
          { food: oats.id, qty: 1 },
          { food: raisins.id, qty: 1 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    // Dinner change -> real regeneration. The checked overridden row's
    // identity (slot + bowl) matches the incoming dinner2 item, so it
    // survives with its override intact.
    await callEndpoint('/daily/answers', 'post', alex, { dinner: dinner2.id })
    const afterChecked = await bowlRow(alex)
    expect(afterChecked.id).toBe(mine.id)
    expect(afterChecked.checked).toBe(true)
    expect(afterChecked.hasComboOverride).toBe(true)
    expect(afterChecked.macros.calories).toBe(250)

    // Uncheck it; the next regeneration (dinner back) replaces the row and
    // the override dies with it (ephemeral by construction).
    await setChecked(alex, mine.id, false)
    await callEndpoint('/daily/answers', 'post', alex, { dinner: dinner.id })
    const regenerated = await bowlRow(alex)
    expect(regenerated.id).not.toBe(mine.id)
    expect(regenerated.hasComboOverride).toBe(false)
    expect(regenerated.macros.calories).toBe(215)
  })
})
