import { APIError, type CollectionConfig } from 'payload'

import { isDateString } from '../lib/day'
import { QUICK_NAME_MAX, validateQuickCalories } from '../lib/quickEntry'

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

export const MEAL_SLOT_OPTIONS = [
  { label: 'Meal 1', value: '1' },
  { label: 'Meal 2', value: '2' },
  { label: 'Meal 3', value: '3' },
  { label: 'Meal 4', value: '4' },
  { label: 'Meal 5', value: '5' },
  { label: 'Meal 6', value: '6' },
]

// One day item per row (Decision 4). A food row snapshots (mealSlot, food,
// qty) only, with mealSlot null on a row logged in calories mode
// (wellness#50); its macros always resolve live from the food database. A
// quick entry (wellness#52) has no food: it carries its own calorie number and
// an optional name, and its macros are unknown. Rows are never deleted by
// rollover - history retention is free.
export const CheckOffs: CollectionConfig = {
  slug: 'check-offs',
  admin: {
    defaultColumns: ['member', 'date', 'mealSlot', 'food', 'quickName', 'quickCalories', 'checked'],
  },
  // DB-level correctness backstop for item identity (member, date, mealSlot,
  // food): an app-level find cannot see a concurrent transaction's
  // uncommitted rows under READ COMMITTED, so a true race fails loudly here
  // at commit instead of double-counting in totals. A row logged in calories
  // mode has a null mealSlot and no identity: Postgres treats NULLs as
  // distinct here, so the same food logged twice is two rows (wellness#50).
  // A quick entry's food is NULL for the same reason, so two identical quick
  // entries in one meal are two rows (wellness#52).
  indexes: [
    {
      fields: ['member', 'date', 'mealSlot', 'food'],
      unique: true,
    },
  ],
  access: {
    // Reads are household-shared: either member can view the other's day.
    read: ({ req }) => Boolean(req.user),
    // Query-shaped access is only ENFORCED on update/delete (combineQueries);
    // on create a returned Where object is merely truthy and never filters
    // data - so create is an explicit boolean check. String-normalized: REST
    // and admin creates can carry the relationship id as a string while the
    // Local API passes numbers. Reject, not rewrite, per the plan.
    create: ({ req, data }) => Boolean(req.user) && String(idOf(data?.member)) === String(req.user!.id),
    update: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
    delete: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
  },
  hooks: {
    // Pin `member` on every authenticated write (v2 AC 24).
    //
    // Without this, a member can hand their own row to the other member:
    // update access here is query-shaped (`{ member: { equals: req.user.id } }`),
    // which restricts WHICH DOCUMENTS match, not WHICH FIELDS may be written,
    // and the site PATCHes /check-offs/:id directly for the check toggle.
    //
    // Pin to the ROW'S OWNER, not to the actor. MemberDays pins to the actor
    // (`data.member = req.user.id`) and copying that here would CORRUPT DATA:
    // Foods' afterChange clears comboOverride on every row referencing a food
    // demoted from combo to plain, matched with NO member filter and written
    // as the food's editor. It is the one legitimate authenticated write that
    // touches the other member's row, so an actor-based pin silently reassigns
    // that row to whoever edited the food. There is a regression test for
    // exactly this (check-offs-member-pin.int.spec.ts); it fails against the
    // actor-based pin while every other suite stays green.
    //
    // originalDoc is built from an afterRead BEFORE beforeChange runs, so on an
    // update it carries the row's real owner even when the actor is the other
    // member. On a create it is `{}`, so the `??` falls through to the caller.
    beforeChange: [
      async ({ data, originalDoc, req }) => {
        if (!data) return data
        if (req.user) data.member = originalDoc?.member ?? req.user.id
        return data
      },
    ],
    beforeValidate: [
      // A row is a food row or a quick entry, never both and never neither,
      // on every write path (the endpoints, REST PATCH, the admin). The
      // discriminator is quickCalories, not a missing food: food_id is ON
      // DELETE SET NULL, and a food row that lost its food must not pass as a
      // quick entry. A quick entry is always eaten, because regeneration
      // deletes unchecked rows and calories mode shows checked rows only:
      // unchecked, its typed number would be swept or hidden.
      async ({ data, originalDoc }) => {
        if (!data) return data

        const food = data.food === undefined ? originalDoc?.food : data.food
        const quickCalories =
          data.quickCalories === undefined ? originalDoc?.quickCalories : data.quickCalories
        const hasFood = idOf(food) != null
        const isQuick = quickCalories != null
        if (hasFood && isQuick) {
          throw new APIError('A day row has a food or a quick-entry calorie number, not both.', 400)
        }
        if (!hasFood && !isQuick) {
          throw new APIError('A day row needs a food or a quick-entry calorie number.', 400)
        }
        if (!isQuick) return data

        const checked = data.checked === undefined ? originalDoc?.checked : data.checked
        if (checked !== true) {
          throw new APIError('A quick entry is always eaten, so it cannot be unchecked.', 400)
        }
        const override = data.comboOverride === undefined ? originalDoc?.comboOverride : data.comboOverride
        if (Array.isArray(override) && override.length > 0) {
          throw new APIError('A quick entry has no food, so it cannot carry a component override.', 400)
        }
        return data
      },
      // Friendly single-request duplicate error on the identity the unique
      // index enforces (same pattern as MealDayTemplates). Partial update
      // data may omit key fields - fall back to the stored doc. A null
      // mealSlot (a calories-mode row) has no identity, so it skips the check,
      // including a write that sets the slot to null on a plan row.
      async ({ data, originalDoc, req }) => {
        if (!data) return data

        const member = idOf(data.member) ?? idOf(originalDoc?.member)
        const date = data.date ?? originalDoc?.date
        const mealSlot = data.mealSlot === undefined ? originalDoc?.mealSlot : data.mealSlot
        const food = idOf(data.food) ?? idOf(originalDoc?.food)
        if (member === undefined || !date || !mealSlot || food == null) return data

        const existing = await req.payload.find({
          collection: 'check-offs',
          where: {
            and: [
              { member: { equals: member } },
              { date: { equals: date } },
              { mealSlot: { equals: mealSlot } },
              { food: { equals: food } },
              ...(originalDoc?.id ? [{ id: { not_equals: originalDoc.id } }] : []),
            ],
          },
          limit: 1,
          depth: 0,
          req,
        })
        if (existing.docs.length > 0) {
          throw new APIError(
            'A check-off row for this (member, date, meal slot, food) already exists.',
            400,
          )
        }
        return data
      },
      // comboOverride guards: only combo rows may carry one, and its
      // components must be plain foods (same one-level rule as combo
      // definitions).
      async ({ data, originalDoc, req }) => {
        if (!data || !Array.isArray(data.comboOverride) || data.comboOverride.length === 0) {
          return data
        }
        const foodId = idOf(data.food) ?? idOf(originalDoc?.food)
        if (foodId == null) return data
        const rowFood = await req.payload.findByID({
          collection: 'foods',
          id: foodId,
          depth: 0,
          req,
        })
        if (!rowFood.isCombo) {
          throw new APIError('Only a combo row can carry a component override.', 400)
        }
        const overrideIds = (data.comboOverride as { food?: unknown }[])
          .map((row) => idOf(row.food))
          .filter((id): id is string | number => id != null)
        if (overrideIds.length > 0) {
          const combos = await req.payload.find({
            collection: 'foods',
            where: { and: [{ id: { in: overrideIds } }, { isCombo: { equals: true } }] },
            depth: 0,
            req,
          })
          if (combos.docs.length > 0) {
            const names = combos.docs.map((d) => `"${d.name}"`).join(', ')
            throw new APIError(
              `An override can only contain plain foods; ${names} ${combos.docs.length === 1 ? 'is' : 'are'} a combo.`,
              400,
            )
          }
        }
        return data
      },
    ],
  },
  fields: [
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      // YYYY-MM-DD string in the HOUSEHOLD timezone, not a timestamp, so the
      // midnight rollover is unambiguous (Decision 4). Always produced by
      // lib/day.ts, never device clocks.
      name: 'date',
      type: 'text',
      required: true,
      index: true,
      validate: (value: unknown) => isDateString(value) || 'Must be a YYYY-MM-DD date string.',
    },
    {
      // Null on a row logged in calories mode, which has no meal slots
      // (wellness#50). Every plan row and every macros-mode add carries one.
      name: 'mealSlot',
      type: 'select',
      options: MEAL_SLOT_OPTIONS,
    },
    {
      // Empty on a quick entry (wellness#52); the invariant hook above
      // requires exactly one of food and quickCalories.
      name: 'food',
      type: 'relationship',
      relationTo: 'foods',
    },
    {
      name: 'quickCalories',
      type: 'number',
      label: 'Quick entry calories',
      min: 1,
      max: 10000,
      validate: (value: unknown) => validateQuickCalories(value),
      admin: {
        description:
          'Set only on a quick entry: a calorie number logged without a food. Leave empty on a food row.',
      },
    },
    {
      name: 'quickName',
      type: 'text',
      label: 'Quick entry name',
      maxLength: QUICK_NAME_MAX,
      hooks: {
        beforeValidate: [
          ({ value }) =>
            typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value,
        ],
      },
      admin: {
        description: 'Optional name for a quick entry. Empty on a food row.',
      },
    },
    {
      name: 'qty',
      type: 'number',
      required: true,
      min: 0,
    },
    {
      name: 'checked',
      type: 'checkbox',
      defaultValue: false,
    },
    {
      // EPHEMERAL per-person combo override (testing feedback 2026-07-09):
      // when non-empty and the row's food is a combo, this row's macros
      // compute from THESE components instead of the combo's definition.
      // Lives and dies with the row: per-member, per-date, cleared by a swap,
      // replaced with the row under AC 11 regeneration. The shared food doc
      // is never touched.
      name: 'comboOverride',
      type: 'array',
      admin: {
        description:
          "Today-only component override for this member's combo row; the shared combo definition is unchanged.",
      },
      fields: [
        {
          name: 'food',
          type: 'relationship',
          relationTo: 'foods',
          required: true,
        },
        {
          name: 'qty',
          type: 'number',
          required: true,
          min: 0,
        },
      ],
    },
  ],
}
