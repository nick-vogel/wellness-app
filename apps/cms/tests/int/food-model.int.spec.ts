import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

let payload: Payload
let member: User
let otherMember: User

const plainFood = (name: string, macros?: Partial<Food['macros']>) => ({
  name,
  macros: { calories: 100, protein: 10, carbs: 10, fat: 2, fiber: 1, ...macros },
})

describe('food model validations', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
    member = await payload.create({
      collection: 'users',
      data: { name: 'Step1 Member', email: 'step1-member@test.local' },
    })
    otherMember = await payload.create({
      collection: 'users',
      data: { name: 'Step1 Other', email: 'step1-other@test.local' },
    })
  })

  it('rejects a second gating food', async () => {
    await payload.create({
      collection: 'foods',
      data: { ...plainFood('Gate Oats'), isGatingFood: true },
    })
    await expect(
      payload.create({
        collection: 'foods',
        data: { ...plainFood('Second Gate'), isGatingFood: true },
      }),
    ).rejects.toThrow(/Only one food can be the gating food/)
  })

  it('allows a combo with empty macros but rejects a plain food with empty macros', async () => {
    const oats = await payload.create({
      collection: 'foods',
      data: plainFood('Combo Oat Base'),
    })
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Oat Bowl Combo',
        isCombo: true,
        components: [{ food: oats.id, qty: 1 }],
      },
    })
    expect(combo.isCombo).toBe(true)

    await expect(
      payload.create({
        collection: 'foods',
        data: { name: 'Plain No Macros' },
      }),
      // Payload aggregates field-validate messages into its ValidationError.
    ).rejects.toThrow(/following fields are invalid.*Calories/i)
  })

  it('still enforces min 0 through the chained default validator', async () => {
    await expect(
      payload.create({
        collection: 'foods',
        data: plainFood('Negative Cals', { calories: -5 }),
      }),
    ).rejects.toThrow()
  })

  it('rejects a combo that includes another combo', async () => {
    const base = await payload.create({
      collection: 'foods',
      data: plainFood('Nest Base'),
    })
    const innerCombo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Inner Combo',
        isCombo: true,
        components: [{ food: base.id, qty: 1 }],
      },
    })
    await expect(
      payload.create({
        collection: 'foods',
        data: {
          name: 'Outer Combo',
          isCombo: true,
          components: [{ food: innerCombo.id, qty: 1 }],
        },
      }),
    ).rejects.toThrow(/one level of nesting/)
  })

  it('rejects a combo that contains itself (2026-07-09 testing bug)', async () => {
    // Flipping an existing plain food to a combo and picking ITSELF as a
    // component slipped past the combo-of-combo check; the self row is
    // excluded from macro computation, so the combo silently counted only
    // its other components.
    const oats = await payload.create({
      collection: 'foods',
      data: plainFood('Self Ref Oats'),
    })
    const craisins = await payload.create({
      collection: 'foods',
      data: plainFood('Self Ref Craisins'),
    })
    await expect(
      payload.update({
        collection: 'foods',
        id: oats.id,
        data: {
          isCombo: true,
          components: [
            { food: oats.id, qty: 1 },
            { food: craisins.id, qty: 0.5 },
          ],
        },
      }),
    ).rejects.toThrow(/cannot contain itself/)
  })

  it('rejects flipping a combo-referenced plain food into a combo', async () => {
    const referenced = await payload.create({
      collection: 'foods',
      data: plainFood('Referenced Base'),
    })
    await payload.create({
      collection: 'foods',
      data: {
        name: 'Referencing Combo',
        isCombo: true,
        components: [{ food: referenced.id, qty: 2 }],
      },
    })
    await expect(
      payload.update({
        collection: 'foods',
        id: referenced.id,
        data: { isCombo: true },
      }),
    ).rejects.toThrow(/combos cannot nest/)
  })

  it('rejects deleting a food referenced by a combo, naming the referencer', async () => {
    const component = await payload.create({
      collection: 'foods',
      data: plainFood('Delete Guard Base'),
    })
    await payload.create({
      collection: 'foods',
      data: {
        name: 'Delete Guard Combo',
        isCombo: true,
        components: [{ food: component.id, qty: 1 }],
      },
    })
    await expect(
      payload.delete({ collection: 'foods', id: component.id }),
    ).rejects.toThrow(/referenced by combos: "Delete Guard Combo"/)
  })

  it('a combo made plain lets go of its components, and a renamed one keeps them', async () => {
    const component = await payload.create({
      collection: 'foods',
      data: plainFood('Let Go Base'),
    })
    const combo = await payload.create({
      collection: 'foods',
      data: { name: 'Let Go Combo', isCombo: true, components: [{ food: component.id, qty: 2 }] },
    })
    const components = async () =>
      (await payload.findByID({ collection: 'foods', id: combo.id, depth: 0 })).components?.map(
        ({ food, qty }) => [food, qty],
      )

    await payload.update({ collection: 'foods', id: combo.id, data: { name: 'Let Go Bowl' } })
    expect(await components()).toEqual([[component.id, 2]])

    await payload.update({
      collection: 'foods',
      id: combo.id,
      data: { isCombo: false, macros: plainFood('').macros },
    })
    expect(await components()).toEqual([])
    const deleted = await payload.delete({ collection: 'foods', id: component.id })
    expect(deleted.id).toBe(component.id)
  })

  it('any save of a plain food clears the ingredients left on it and on the day rows that serve it', async () => {
    const component = await payload.create({
      collection: 'foods',
      data: plainFood('Leftover Base'),
    })
    const food = await payload.create({
      collection: 'foods',
      data: { name: 'Leftover Combo', isCombo: true, components: [{ food: component.id, qty: 2 }] },
    })
    const row = await payload.create({
      collection: 'check-offs',
      data: {
        member: member.id,
        date: '2026-01-25',
        food: food.id,
        qty: 1,
        comboOverride: [{ food: component.id, qty: 3 }],
      },
    })
    // The adapter call skips the hooks, which leaves both lists behind.
    await payload.db.updateOne({
      collection: 'foods',
      id: food.id,
      data: { isCombo: false, macros: plainFood('').macros },
    })
    await expect(payload.delete({ collection: 'foods', id: component.id })).rejects.toThrow(
      /combos: "Leftover Combo"; a combo changed on a member's day/,
    )

    await payload.update({ collection: 'foods', id: food.id, data: { name: 'Leftover Plain' } })

    const stored = await payload.findByID({ collection: 'check-offs', id: row.id, depth: 0 })
    expect(stored).toMatchObject({ food: food.id, qty: 1, comboOverride: [] })
    const deleted = await payload.delete({ collection: 'foods', id: component.id })
    expect(deleted.id).toBe(component.id)
  })

  it('rejects deleting a food referenced by a day-template row, naming the template', async () => {
    const food = await payload.create({
      collection: 'foods',
      data: plainFood('Template Row Food'),
    })
    const dinner = await payload.create({
      collection: 'dinners',
      data: { name: 'Guard Dinner' },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: member.id,
        dinner: dinner.id,
        withGate: false,
        rows: [{ mealSlot: '1', food: food.id, qty: 1 }],
      },
    })
    await expect(payload.delete({ collection: 'foods', id: food.id })).rejects.toThrow(
      /referenced by day templates/,
    )
  })

  it('allows deleting an unreferenced flagged gating food (gate simply disappears)', async () => {
    // The gating food from the first test is unreferenced by any combo or
    // template row - deleting it must succeed and remove the gate.
    const flagged = await payload.find({
      collection: 'foods',
      where: { isGatingFood: { equals: true } },
    })
    expect(flagged.docs).toHaveLength(1)
    await payload.delete({ collection: 'foods', id: flagged.docs[0].id })
    const after = await payload.find({
      collection: 'foods',
      where: { isGatingFood: { equals: true } },
    })
    expect(after.docs).toHaveLength(0)
  })

  it('enforces barcode uniqueness while letting barcode-less foods coexist', async () => {
    // The duplicate machine the scan flow closes: two foods may never share a
    // barcode, however differently they are named.
    await payload.create({
      collection: 'foods',
      data: { ...plainFood('Barcode Bar A'), barcode: '4000417099990' },
    })
    await expect(
      payload.create({
        collection: 'foods',
        data: { ...plainFood('Barcode Bar B'), barcode: '4000417099990' },
      }),
    ).rejects.toThrow(/unique|barcode/i)

    // ...while foods WITHOUT a barcode (most of them) must coexist freely: the
    // unique index admits any number of nulls. A required-or-unique-on-null
    // implementation fails exactly here.
    const noCode1 = await payload.create({
      collection: 'foods',
      data: plainFood('No Barcode 1'),
    })
    const noCode2 = await payload.create({
      collection: 'foods',
      data: plainFood('No Barcode 2'),
    })
    expect(noCode1.id).not.toBe(noCode2.id)

    // An admin form submits '' for an untouched text box; two of those must not
    // collide either, so blanks normalize to null before they reach the index.
    const blank1 = await payload.create({
      collection: 'foods',
      data: { ...plainFood('Blank Barcode 1'), barcode: '' },
    })
    const blank2 = await payload.create({
      collection: 'foods',
      data: { ...plainFood('Blank Barcode 2'), barcode: '   ' },
    })
    expect(blank1.barcode ?? null).toBeNull()
    expect(blank2.barcode ?? null).toBeNull()

    // A pasted trailing space must not dodge the index and the scan lookup:
    // '4000417099991 ' stored verbatim would neither collide with nor be found
    // by the exact-match re-scan, quietly recreating the duplicate machine.
    const padded = await payload.create({
      collection: 'foods',
      data: { ...plainFood('Padded Barcode'), barcode: ' 4000417099991 ' },
    })
    expect(padded.barcode).toBe('4000417099991')
    await expect(
      payload.create({
        collection: 'foods',
        data: { ...plainFood('Padded Barcode Twin'), barcode: '4000417099991' },
      }),
    ).rejects.toThrow(/unique|barcode/i)
  })

  it('rejects a duplicate (member, dinner, withGate) template and fills the title', async () => {
    const food = await payload.create({
      collection: 'foods',
      data: plainFood('Dup Row Food'),
    })
    const dinner = (await payload.create({
      collection: 'dinners',
      data: { name: 'Dup Dinner' },
    })) as Dinner
    const first = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: member.id,
        dinner: dinner.id,
        withGate: true,
        rows: [{ mealSlot: '2', food: food.id, qty: 1 }],
      },
    })
    expect(first.title).toBe('Step1 Member - Dup Dinner - with gate')

    await expect(
      payload.create({
        collection: 'meal-day-templates',
        data: {
          member: member.id,
          dinner: dinner.id,
          withGate: true,
          rows: [{ mealSlot: '3', food: food.id, qty: 2 }],
        },
      }),
    ).rejects.toThrow(/already exists/)

    // The other gate state is a different key and must be allowed.
    const other = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: member.id,
        dinner: dinner.id,
        withGate: false,
        rows: [{ mealSlot: '1', food: food.id, qty: 1 }],
      },
    })
    expect(other.title).toBe('Step1 Member - Dup Dinner - without gate')

    // So is the other member, and a signed-in member may save it for them.
    const forOther = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: otherMember.id,
        dinner: dinner.id,
        withGate: true,
        rows: [{ mealSlot: '2', food: food.id, qty: 1 }],
      },
      user: member,
      overrideAccess: false,
    })
    expect(forOther.title).toBe('Step1 Other - Dup Dinner - with gate')
  })

  it('blocks deleting a dinner referenced by a template', async () => {
    const dinners = await payload.find({
      collection: 'dinners',
      where: { name: { equals: 'Dup Dinner' } },
    })
    await expect(
      payload.delete({ collection: 'dinners', id: dinners.docs[0].id }),
    ).rejects.toThrow(/referenced by day templates/)
  })

  it('computes virtual netCarbs with the zero floor on plain foods and from components on combos', async () => {
    const fiberHeavy = await payload.create({
      collection: 'foods',
      data: plainFood('Fiber Heavy', { carbs: 4, fiber: 9 }),
    })
    expect(fiberHeavy.netCarbs).toBe(0)

    const carby = await payload.create({
      collection: 'foods',
      data: plainFood('Carby Base', { carbs: 20, fiber: 3 }),
    })
    expect(carby.netCarbs).toBe(17)

    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Net Carb Combo',
        isCombo: true,
        components: [
          { food: carby.id, qty: 2 },
          { food: fiberHeavy.id, qty: 1 },
        ],
      },
    })
    // Combo per-unit: carbs 20*2 + 4 = 44, fiber 3*2 + 9 = 15 -> net 29.
    const reread = await payload.findByID({ collection: 'foods', id: combo.id })
    expect(reread.netCarbs).toBe(29)
  })

  it('keeps computing netCarbs for foods read AFTER a combo in the same request', async () => {
    // Regression: the virtual netCarbs hook once passed a recursion-guard
    // context to its nested find; createLocalReq assigns merged context
    // back onto the passed req, so the flag stuck and every food after the
    // first combo in one read returned netCarbs null.
    await payload.create({
      collection: 'foods',
      data: plainFood('Zctx Plain After', { carbs: 20, fiber: 3 }),
    })
    const base = await payload.create({
      collection: 'foods',
      data: plainFood('Zctx Base', { carbs: 10, fiber: 2 }),
    })
    await payload.create({
      collection: 'foods',
      data: {
        name: 'Zctx A Combo First',
        isCombo: true,
        components: [{ food: base.id, qty: 1 }],
      },
    })
    // One find, combo ordered first: every doc after it must still compute.
    const all = await payload.find({
      collection: 'foods',
      where: { name: { like: 'Zctx' } },
      sort: 'name',
      limit: 10,
    })
    expect(all.docs.map((d) => `${d.name}=${d.netCarbs}`)).toEqual([
      'Zctx A Combo First=8',
      'Zctx Base=8',
      'Zctx Plain After=17',
    ])
  })

  it('rejects anonymous reads and writes on foods, dinners and day templates', async () => {
    const refused = { status: 403 }
    const food = await payload.create({ collection: 'foods', data: plainFood('Anon Target Food') })
    const dinner = await payload.create({
      collection: 'dinners',
      data: { name: 'Anon Target Dinner' },
    })
    const template = await payload.create({
      collection: 'meal-day-templates',
      data: { member: member.id, dinner: dinner.id, withGate: false },
    })

    await expect(
      payload.update({
        collection: 'foods',
        id: food.id,
        data: { name: 'Anon Rename' },
        overrideAccess: false,
      }),
      'update foods',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.update({
        collection: 'dinners',
        id: dinner.id,
        data: { name: 'Anon Rename' },
        overrideAccess: false,
      }),
      'update dinners',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.update({
        collection: 'meal-day-templates',
        id: template.id,
        data: { withGate: true },
        overrideAccess: false,
      }),
      'update meal-day-templates',
    ).rejects.toMatchObject(refused)

    for (const [collection, id] of [
      ['foods', food.id],
      ['dinners', dinner.id],
      ['meal-day-templates', template.id],
    ] as const) {
      await expect(
        payload.find({ collection, overrideAccess: false }),
        `read ${collection}`,
      ).rejects.toMatchObject(refused)
      await expect(
        payload.delete({ collection, id, overrideAccess: false }),
        `delete ${collection}`,
      ).rejects.toMatchObject(refused)
    }

    // Valid data, so only the access rule can refuse it.
    await expect(
      payload.create({
        collection: 'foods',
        data: plainFood('Anon Food'),
        overrideAccess: false,
      }),
      'create foods',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.create({
        collection: 'dinners',
        data: { name: 'Anon Dinner' },
        overrideAccess: false,
      }),
      'create dinners',
    ).rejects.toMatchObject(refused)
    await expect(
      payload.create({
        collection: 'meal-day-templates',
        data: { member: member.id, dinner: dinner.id, withGate: true },
        overrideAccess: false,
      }),
      'create meal-day-templates',
    ).rejects.toMatchObject(refused)
  })
})
