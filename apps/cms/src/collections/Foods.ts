import { APIError, type CollectionConfig, type NumberFieldSingleValidation } from 'payload'
import { number } from 'payload/shared'

import { comboPerUnit, netCarbs, type FoodLike } from '../lib/macros'
import { worstAllergenStatus, type AllergenStatus } from '../lib/openFoodFacts'

// A relationship value in hook data can be a plain id or a populated doc.
const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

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

          // A combo may not contain ITSELF (found in testing 2026-07-09:
          // flipping a seeded food to a combo and picking it as its own
          // component passes the combo-of-combo check because the self row
          // is excluded from macro computation - the combo then silently
          // counts only its other components).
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
    afterChange: [
      // Flipping a combo to a plain food orphans any day-of overrides that
      // ride on rows serving it - they would lie dormant and silently
      // reactivate on a flip back (review advisory). Clear them.
      async ({ doc, previousDoc, req }) => {
        if (previousDoc?.isCombo && !doc.isCombo) {
          // Filter for a non-empty override in code: `exists` cannot target
          // an array field on db-postgres.
          const rows = await req.payload.find({
            collection: 'check-offs',
            where: { food: { equals: doc.id } },
            depth: 0,
            limit: 100,
            req,
          })
          for (const row of rows.docs) {
            if ((row.comboOverride ?? []).length === 0) continue
            await req.payload.update({
              collection: 'check-offs',
              id: row.id,
              data: { comboOverride: [] },
              depth: 0,
              req,
            })
          }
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
            parts.push(`combos: ${combos.docs.map((d) => `"${d.name}"`).join(', ')}`)
          }
          if (templates.docs.length > 0) {
            parts.push(`day templates: ${templates.docs.map((d) => `"${d.title}"`).join(', ')}`)
          }
          if (dayRows.docs.length > 0) {
            parts.push("a member's day (remove it from their day first)")
          }
          if (overrides.docs.length > 0) {
            parts.push("a member's day-of combo override (retry after their day rolls over)")
          }
          throw new APIError(`Cannot delete this food: referenced by ${parts.join('; ')}.`, 400)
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
        options: [
          { label: 'Listed as an ingredient', value: 'contains' },
          { label: 'May be present in traces', value: 'traces' },
          { label: 'Not listed in Open Food Facts', value: 'absent' },
          { label: 'No data', value: 'unknown' },
        ],
        hooks: {
          // A COMBO'S VALUE IS DERIVED, not stored. The stored column is never
          // written for a combo (the scan only ever creates plain foods), so
          // overriding on read gives ONE field path that is correct for both
          // kinds, which is what the picker wants. Same shape as netCarbs below,
          // and the same recursion argument: the nested find returns only plain
          // foods, and plain foods never query.
          afterRead: [
            async ({ data, value, req, context }) => {
              if (!data?.isCombo || context?.skipVirtualMacros) return value ?? 'unknown'

              const componentIds = (data.components ?? [])
                .map((row: { food?: unknown }) => idOf(row.food))
                .filter((id: unknown): id is string | number => id !== undefined)
              // Nothing was checked, so nothing can be said about the dish.
              if (componentIds.length === 0) return 'unknown'

              const found = await req.payload.find({
                collection: 'foods',
                where: {
                  and: [{ id: { in: componentIds } }, { isCombo: { not_equals: true } }],
                },
                depth: 0,
                limit: componentIds.length,
                req,
              })
              const byId = new Map(found.docs.map((doc) => [String(doc.id), doc]))

              // An unresolvable component counts as `unknown` rather than being
              // skipped. Dropping it would let a combo with a missing component
              // report `absent` off whichever foods happened to resolve.
              //
              // This is DEFENSIVE, and known to be: two guards already make it
              // unreachable, since a combo may not nest (beforeValidate) and a
              // referenced food may not be deleted (beforeDelete), so a
              // component id always comes back. Mutation testing flagged the
              // branch as untested and the chase found the guards rather than a
              // gap. It stays because it costs nothing and fails safe, and
              // food-allergens.int.spec.ts pins both guards so this comment
              // cannot quietly stop being true.
              const statuses = (data.components ?? []).map((row: { food?: unknown }) => {
                const doc = byId.get(String(idOf(row.food))) as
                  | { allergens?: Record<string, AllergenStatus | null> }
                  | undefined
                return doc?.allergens?.[allergen] ?? 'unknown'
              })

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
          async ({ data, req, context }) => {
            if (!data || context?.skipVirtualMacros) return null
            if (!data.isCombo) {
              return netCarbs({
                carbs: data.macros?.carbs ?? 0,
                fiber: data.macros?.fiber ?? 0,
              })
            }
            const componentIds = (data.components ?? [])
              .map((row: { food?: unknown }) => idOf(row.food))
              .filter((id: unknown): id is string | number => id !== undefined)
            if (componentIds.length === 0) return 0
            // No context flag on this nested find: createLocalReq assigns
            // the merged context BACK onto the passed req, so a flag here
            // would stick to the caller's request and blank netCarbs for
            // every food read after the first combo. Recursion is instead
            // impossible by construction: the find returns only plain
            // foods (matching comboPerUnit's semantics, which ignores
            // combo components), and plain foods never query.
            const found = await req.payload.find({
              collection: 'foods',
              where: {
                and: [{ id: { in: componentIds } }, { isCombo: { not_equals: true } }],
              },
              depth: 0,
              limit: componentIds.length,
              req,
            })
            const byId = new Map(found.docs.map((doc) => [String(doc.id), doc as FoodLike]))
            const resolved = (data.components ?? []).flatMap(
              (row: { food?: unknown; qty?: number | null }) => {
                const food = byId.get(String(idOf(row.food)))
                return food && !food.isCombo ? [{ food, qty: row.qty ?? 0 }] : []
              },
            )
            return netCarbs(comboPerUnit({ isCombo: true }, resolved))
          },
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
