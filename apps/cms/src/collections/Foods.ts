import {
  APIError,
  type CollectionConfig,
  type NumberFieldSingleValidation,
  type PayloadRequest,
} from 'payload'
import { number } from 'payload/shared'

import type { Food } from '@/payload-types'
import { idOf } from '../lib/idOf'
import { listUses } from '../lib/listUses'
import { lockForDelete, lockRow } from '../lib/lockRow'
import { comboPerUnit, MACRO_KEYS, netCarbs, type MacroSet } from '../lib/macros'
import { worstAllergenStatus } from '../lib/openFoodFacts'
import { STATUS_OPTIONS } from './Scans'

// Macros are stored only on plain foods; a combo's macros compute from its
// components (Decision 1), so the fields are optional there. A custom
// validate replaces Payload's default validation entirely, which would
// silently drop `min: 0` - chain the default number validator so it
// survives. `isCombo` lives outside the `macros` group, so it is only
// reachable through the full-doc `data` arg, never `siblingData`.
const macroValidate: NumberFieldSingleValidation = (value, options) => {
  const doc = options.data as { isCombo?: boolean | null } | undefined
  if (doc?.isCombo) return true
  if (typeof value !== 'number') return 'Required on plain (non-combo) foods.'
  return number(value, options)
}

const macroField = (name: string) => ({
  name,
  type: 'number' as const,
  min: 0,
  validate: macroValidate,
})

// gramsPerServing is OPTIONAL, and its absence is meaningful: a food without it
// is servings-only forever (v2 AC 14), and nothing may invent a weight for it.
// So the only invalid states are zero and negative - `min: 0` would ALLOW zero,
// which would divide by zero at conversion, hence a strict custom validate.
// Chains the default number validator, which a custom validate otherwise
// replaces outright (the same trap macroValidate above documents).
const gramsPerServingValidate: NumberFieldSingleValidation = (value, options) => {
  if (value === null || value === undefined) return true
  if (typeof value !== 'number' || value <= 0) {
    return 'Leave empty for a food with no sensible weight; otherwise it must be greater than zero.'
  }
  return number(value, options)
}

/**
 * A combo's component rows, each with its plain food, or none when it does not
 * resolve: the food is missing, or is itself a combo.
 *
 * No context flag on this nested find: createLocalReq assigns the merged context
 * BACK onto the passed req, so a flag here would stick to the caller's request
 * and blank netCarbs for every food read after the first combo. Recursion is
 * instead impossible by construction: the find returns only plain foods, and
 * plain foods never query.
 */
const resolveComponents = async (
  rows: Food['components'],
  req: PayloadRequest,
): Promise<{ food: Food | undefined; qty: number }[]> => {
  const components = (rows ?? []).map((row) => ({ id: idOf(row.food), qty: row.qty ?? 0 }))
  const ids = components.flatMap(({ id }) => (id === undefined ? [] : [id]))
  if (ids.length === 0) return []
  const found = await req.payload.find({
    collection: 'foods',
    where: { and: [{ id: { in: ids } }, { isCombo: { not_equals: true } }] },
    depth: 0,
    pagination: false,
    req,
  })
  const byId = new Map(found.docs.map((doc) => [String(doc.id), doc]))
  return components.map(({ id, qty }) => ({ food: byId.get(String(id)), qty }))
}

const lookups = new WeakMap<object, ReturnType<typeof resolveComponents>>()

/**
 * One lookup for the gluten, dairy, netCarbs and perUnit hooks of one combo read.
 *
 * Payload starts a document's field hooks together and hands each the same
 * `doc`, so the first starts the lookup and the others join it. It is dropped
 * once it settles, because a `doc` can be read again after a write (findByID
 * takes one as `data`). Never keep it on req.context, which outlives the read.
 */
const componentsOf = (doc: Partial<Food>, req: PayloadRequest) => {
  const running = lookups.get(doc)
  if (running) return running
  const lookup = resolveComponents(doc.components, req).finally(() => lookups.delete(doc))
  lookups.set(doc, lookup)
  return lookup
}

/**
 * One unit's macros. A combo's come from its components only: a food that was
 * plain before keeps its old macros in the database, and they are not its own.
 */
const perUnitOf = async (doc: Partial<Food>, req: PayloadRequest): Promise<MacroSet> => {
  const components = doc.isCombo ? await componentsOf(doc, req) : []
  return comboPerUnit(
    doc,
    components.flatMap(({ food, qty }) => (food ? [{ food, qty }] : [])),
  )
}

/** A `select` can leave out what the figures need. Such a field is undefined, an empty one null. */
const readForFigures = ({ isCombo, components, macros }: Partial<Food>): boolean =>
  isCombo
    ? Boolean(components?.every(({ food, qty }) => food !== undefined && qty !== undefined))
    : isCombo !== undefined && MACRO_KEYS.every((key) => macros?.[key] !== undefined)

export const Foods: CollectionConfig = {
  slug: 'foods',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'unitNote', 'netCarbs', 'isCombo', 'isGatingFood'],
  },
  access: {
    read: ({ req }) => Boolean(req.user),
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    // Deletes are allowed for members but blocked by the beforeDelete
    // reference check below.
    delete: ({ req }) => Boolean(req.user),
  },
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc, req }) => {
        if (!data) return data

        const currentId = originalDoc?.id

        // (a) At most one gating food in the household (spec AC 7).
        if (data.isGatingFood) {
          const existing = await req.payload.find({
            collection: 'foods',
            where: {
              and: [
                { isGatingFood: { equals: true } },
                ...(currentId ? [{ id: { not_equals: currentId } }] : []),
              ],
            },
            limit: 1,
            depth: 0,
            req,
          })
          if (existing.docs.length > 0) {
            throw new APIError(
              `Only one food can be the gating food; "${existing.docs[0].name}" already carries the flag.`,
              400,
            )
          }
        }

        // (b) One level of nesting: a combo may only contain plain foods.
        if (data.isCombo) {
          const componentIds = (data.components ?? [])
            .map((row: { food?: unknown }) => idOf(row.food))
            .filter((id: unknown): id is string | number => id !== undefined)

          // A combo may not contain ITSELF: it would silently count only its
          // other components. A plain food being made a combo is still plain
          // in the database here, so the nesting check below lets it through.
          if (
            currentId &&
            componentIds.some((id: string | number) => String(id) === String(currentId))
          ) {
            throw new APIError('A combo cannot contain itself as a component.', 400)
          }
          if (componentIds.length > 0) {
            const combos = await req.payload.find({
              collection: 'foods',
              where: {
                and: [{ id: { in: componentIds } }, { isCombo: { equals: true } }],
              },
              depth: 0,
              req,
            })
            if (combos.docs.length > 0) {
              const names = combos.docs.map((d) => `"${d.name}"`).join(', ')
              throw new APIError(
                `A combo can only contain plain foods (one level of nesting); ${names} ${combos.docs.length === 1 ? 'is' : 'are'} already a combo.`,
                400,
              )
            }
          }

          // Flipping an existing plain food to a combo would nest it inside
          // any combo that already references it - protect existing data.
          if (currentId && !originalDoc?.isCombo) {
            const referencers = await req.payload.find({
              collection: 'foods',
              where: { 'components.food': { equals: currentId } },
              depth: 0,
              req,
            })
            if (referencers.docs.length > 0) {
              const names = referencers.docs.map((d) => `"${d.name}"`).join(', ')
              throw new APIError(
                `Cannot make this food a combo: it is a component of ${names}, and combos cannot nest.`,
                400,
              )
            }
          }
        }

        return data
      },
    ],
    beforeChange: [
      // The admin hides a plain food's components, so any left behind would
      // refuse the delete of a food nobody can see is used.
      ({ data }) => (data.isCombo ? data : { ...data, components: [] }),
    ],
    afterChange: [
      // The same for the day-of overrides on rows serving a plain food, which
      // would also come back to life if it is made a combo again. Every save of
      // a plain food looks, not only the one that made it plain: a tick in
      // flight then can write its row's old override back.
      async ({ data, doc, operation, previousDoc, req }) => {
        // `doc` holds only the fields the caller's `select` asked for.
        const isCombo = [doc, data, previousDoc].find((d) => d && 'isCombo' in d)?.isCombo
        if (operation === 'create' || isCombo) return doc
        const overridden = () =>
          req.payload.find({
            collection: 'check-offs',
            where: { and: [{ food: { equals: doc.id } }, { 'comboOverride.id': { exists: true } }] },
            depth: 0,
            // Every row: one past a page limit would keep its override and
            // reactivate it on a flip back (wellness#132).
            pagination: false,
            req,
          })
        // Payload's update writes the whole row back, so it must read what a
        // member's write in flight leaves: a tick, no row at all, or another food.
        for (const row of (await overridden()).docs) {
          await lockRow(req, 'check_offs', row.id, 'no key update')
        }
        for (const row of (await overridden()).docs) {
          await req.payload.update({
            collection: 'check-offs',
            id: row.id,
            data: { comboOverride: [] },
            depth: 0,
            req,
          })
        }
        return doc
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        // Block deleting a food referenced by a combo, a day-template row,
        // a day row, or a day-of combo override, naming the referencers (spec
        // AC 6). A day row's food_id and an override's FK are both ON DELETE
        // SET NULL, so without this the delete would silently strip the food
        // and the row would count 0 calories (2026-07-09 review finding for
        // overrides; wellness#52 made a day row's food optional). Deleting an
        // unreferenced gating food is allowed and simply removes the gate
        // (intended).
        await lockForDelete(req, 'foods', id, 'food')
        const [combos, templates, dayRows, overrides] = await Promise.all([
          req.payload.find({
            collection: 'foods',
            where: { 'components.food': { equals: id } },
            depth: 0,
            req,
          }),
          req.payload.find({
            collection: 'meal-day-templates',
            where: { 'rows.food': { equals: id } },
            depth: 0,
            req,
          }),
          req.payload.find({
            collection: 'check-offs',
            where: { food: { equals: id } },
            depth: 0,
            limit: 1,
            req,
          }),
          req.payload.find({
            collection: 'check-offs',
            where: { 'comboOverride.food': { equals: id } },
            depth: 0,
            limit: 1,
            req,
          }),
        ])
        if (
          combos.docs.length > 0 ||
          templates.docs.length > 0 ||
          dayRows.docs.length > 0 ||
          overrides.docs.length > 0
        ) {
          const parts: string[] = []
          if (combos.docs.length > 0) {
            parts.push(`combos: ${listUses(combos.totalDocs, combos.docs.map((d) => d.name))}`)
          }
          if (templates.docs.length > 0) {
            parts.push(`day templates: ${listUses(templates.totalDocs, templates.docs.map((d) => d.title))}`)
          }
          if (dayRows.docs.length > 0) {
            parts.push("a member's day")
          }
          if (overrides.docs.length > 0) {
            parts.push("a combo changed on a member's day")
          }
          const kept =
            dayRows.docs.length > 0 || overrides.docs.length > 0
              ? ' Days are kept as history, so this food cannot be deleted while one uses it.'
              : ''
          throw new APIError(
            `Cannot delete this food: referenced by ${parts.join('; ')}.${kept}`,
            400,
          )
        }
      },
    ],
  },
  fields: [
    {
      name: 'name',
      type: 'text',
      required: true,
      unique: true,
      index: true,
    },
    {
      // The product barcode (GTIN) from the scan flow, also enterable here.
      // Unique so a re-scan finds this food instead of creating a duplicate;
      // nullable because most foods have no packet. Values are TRIMMED and
      // blanks normalize to null: a pasted trailing space would otherwise
      // dodge both the unique index and the scan's equals-lookup, quietly
      // recreating the duplicate machine this field exists to close.
      name: 'barcode',
      type: 'text',
      unique: true,
      index: true,
      hooks: {
        beforeValidate: [
          ({ value }) =>
            typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value,
        ],
      },
      admin: {
        description:
          'The barcode on the packet. Scanning this barcode again reuses this food instead of creating a duplicate. Leave empty for foods without one.',
      },
    },
    {
      name: 'unitNote',
      type: 'text',
      admin: {
        description: 'What one unit means, e.g. "per 100g" or "1 scoop".',
      },
    },
    {
      // v2 AC 12. The weight of ONE serving. Present = quantities can be entered
      // in grams or ounces and converted to the serving multiplier. Absent =
      // servings only, which is the correct answer for a scoop or an egg.
      //
      // Never fill this in with a guess. A wrong serving weight is worse than no
      // serving weight: it silently skews every amount ever entered against the
      // food, and nothing on screen would look wrong.
      name: 'gramsPerServing',
      type: 'number',
      validate: gramsPerServingValidate,
      admin: {
        description:
          'Weight of one serving, in grams. Leave empty for foods with no sensible weight (a scoop, an egg): those stay servings-only. A wrong value here quietly skews every amount entered in grams, so leave it empty rather than guess.',
      },
    },
    {
      name: 'isCombo',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description:
          'A combo is made of other foods; its macros compute from its components and are never stored.',
      },
    },
    {
      name: 'macros',
      type: 'group',
      admin: {
        condition: (data) => !data?.isCombo,
      },
      fields: [
        macroField('calories'),
        macroField('protein'),
        macroField('carbs'),
        macroField('fat'),
        macroField('fiber'),
      ],
    },
    {
      name: 'components',
      type: 'array',
      admin: {
        condition: (data) => Boolean(data?.isCombo),
        components: {
          // Collapsed component rows show food + qty-applied macros.
          RowLabel: '/components/ArrayRowMacros#ArrayRowMacros',
        },
      },
      fields: [
        {
          name: 'food',
          type: 'relationship',
          relationTo: 'foods',
          required: true,
        },
        {
          // v2 AC 13: a combo's own definition takes its component amounts in
          // grams or ounces too, where the component food has a serving weight.
          // The stored value stays the serving multiplier that comboPerUnit
          // multiplies by, so no macro maths changes meaning.
          name: 'qty',
          type: 'number',
          required: true,
          min: 0,
          admin: {
            components: {
              Field: '/components/QtyWithUnits#QtyWithUnits',
            },
          },
        },
      ],
    },
    {
      // What Open Food Facts said about gluten and dairy when this food was
      // SCANNED. Populated by the scan and nowhere else (Alex, 2026-08-03), so a
      // food typed by hand or seeded from the spreadsheet stays `unknown` and
      // the picker shows nothing for it. That is the honest state: nothing has
      // ever looked at those foods.
      //
      // READ-ONLY IN THE ADMIN ON PURPOSE. These record what a source said, not
      // what anyone believes, and a hand-edited value would be indistinguishable
      // from a sourced one while carrying none of its provenance. If manual
      // tagging is ever wanted it needs its own field, with its own "who says so".
      name: 'allergens',
      type: 'group',
      admin: {
        description:
          'Recorded from Open Food Facts at scan time. Never a safe/unsafe verdict: "not listed" is evidence, not proof.',
      },
      fields: (['gluten', 'dairy'] as const).map((allergen) => ({
        name: allergen,
        type: 'select' as const,
        defaultValue: 'unknown',
        admin: { readOnly: true },
        options: STATUS_OPTIONS,
        hooks: {
          // A COMBO'S VALUE IS DERIVED, not stored. The stored column is never
          // written for a combo (the scan only ever creates plain foods), so
          // overriding on read gives ONE field path that is correct for both
          // kinds, which is what the picker wants.
          afterRead: [
            async ({ data, value, req }) => {
              if (!data?.isCombo) return value ?? 'unknown'

              // An unresolvable component counts as `unknown` rather than being
              // skipped. Dropping it would let a combo with a missing component
              // report `absent` off whichever foods happened to resolve. Two
              // guards make it unreachable today, a combo may not nest and a
              // referenced food may not be deleted, and food-model.int.spec.ts
              // pins both.
              const statuses = (await componentsOf(data, req)).map(
                ({ food }) => food?.allergens?.[allergen] ?? 'unknown',
              )
              return worstAllergenStatus(statuses)
            },
          ],
        },
      })),
    },
    {
      name: 'isGatingFood',
      type: 'checkbox',
      defaultValue: false,
      label: 'Other meals are conditional on this food',
    },
    {
      // Computed, never stored (Decision 1). Per-unit net carbs so the list
      // view and API consumers get the AC 5 floor without denormalization.
      name: 'netCarbs',
      type: 'number',
      virtual: true,
      admin: {
        readOnly: true,
        description: 'Carbs minus fiber, floored at zero. Computed per unit.',
      },
      hooks: {
        afterRead: [
          async ({ data, req }) => (data ? netCarbs(await perUnitOf(data, req)) : null),
        ],
      },
    },
    {
      // For the site's "Add an item" list, which sums nothing itself. Computed,
      // never stored (Decision 1). The admin has macroSummary for this, so the
      // field is left out of its forms, columns and filters. Null, never zeros,
      // when the read left out a field it needs.
      name: 'perUnit',
      type: 'json',
      virtual: true,
      admin: { disabled: true },
      hooks: {
        afterRead: [
          async ({ data, req }) => (data && readForFigures(data) ? perUnitOf(data, req) : null),
        ],
      },
    },
    {
      name: 'macroSummary',
      type: 'ui',
      admin: {
        components: {
          Field: '/components/FoodMacroSummary#FoodMacroSummary',
        },
      },
    },
    {
      name: 'gatingQuestionPreview',
      type: 'ui',
      admin: {
        condition: (data) => Boolean(data?.isGatingFood),
        components: {
          Field: '/components/GatingQuestionPreview#GatingQuestionPreview',
        },
      },
    },
  ],
}
