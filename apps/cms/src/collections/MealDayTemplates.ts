import { APIError, type CollectionConfig } from 'payload'

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

export const MealDayTemplates: CollectionConfig = {
  slug: 'meal-day-templates',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'member', 'dinner', 'withGate'],
  },
  // The built-in Duplicate saves an EXACT copy, which the compound-uniqueness
  // hook below rejects every time - a button that can never succeed. The
  // DuplicateTemplate control (same rows, different keys) replaces it.
  disableDuplicate: true,
  access: {
    read: ({ req }) => Boolean(req.user),
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    delete: ({ req }) => Boolean(req.user),
  },
  hooks: {
    beforeValidate: [
      // Compound uniqueness on (member, dinner, withGate): Payload has no
      // multi-column unique, so query for a conflicting doc. Partial update
      // data may omit any key field - fall back to the stored doc.
      async ({ data, originalDoc, req }) => {
        if (!data) return data

        const member = idOf(data.member) ?? idOf(originalDoc?.member)
        const dinner = idOf(data.dinner) ?? idOf(originalDoc?.dinner)
        const withGate = data.withGate ?? originalDoc?.withGate ?? false
        if (member === undefined || dinner === undefined) return data

        const existing = await req.payload.find({
          collection: 'meal-day-templates',
          where: {
            and: [
              { member: { equals: member } },
              { dinner: { equals: dinner } },
              { withGate: { equals: withGate } },
              ...(originalDoc?.id ? [{ id: { not_equals: originalDoc.id } }] : []),
            ],
          },
          limit: 1,
          depth: 0,
          req,
        })
        if (existing.docs.length > 0) {
          throw new APIError(
            `A day template for this (member, dinner, gate state) already exists: "${existing.docs[0].title}".`,
            400,
          )
        }
        return data
      },
    ],
    beforeChange: [
      // Filled title so admin.useAsTitle reads like "Alex - Tacos - with
      // oatmeal". Recomputed on every save; a gating-food rename refreshes
      // titles lazily, which is fine for a list label.
      async ({ data, originalDoc, req }) => {
        const memberId = idOf(data.member) ?? idOf(originalDoc?.member)
        const dinnerId = idOf(data.dinner) ?? idOf(originalDoc?.dinner)
        const withGate = data.withGate ?? originalDoc?.withGate ?? false

        const [member, dinner, gating] = await Promise.all([
          memberId
            ? req.payload.findByID({ collection: 'users', id: memberId, depth: 0, req })
            : null,
          dinnerId
            ? req.payload.findByID({ collection: 'dinners', id: dinnerId, depth: 0, req })
            : null,
          req.payload.find({
            collection: 'foods',
            where: { isGatingFood: { equals: true } },
            limit: 1,
            depth: 0,
            req,
          }),
        ])

        const gateName = gating.docs[0]?.name
        const gateLabel = gateName
          ? `${withGate ? 'with' : 'without'} ${gateName}`
          : withGate
            ? 'with gate'
            : 'without gate'
        data.title = `${member?.name ?? 'Unknown'} - ${dinner?.name ?? 'Unknown'} - ${gateLabel}`
        return data
      },
    ],
  },
  fields: [
    {
      name: 'title',
      type: 'text',
      admin: {
        readOnly: true,
        description: 'Filled automatically from member, dinner, and gate state.',
      },
    },
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'dinner',
      type: 'relationship',
      relationTo: 'dinners',
      required: true,
      index: true,
    },
    {
      name: 'withGate',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: 'On = the day variant where the gating food was eaten.',
      },
    },
    {
      // Live totals + the delta against this template's member's targets (v2 AC
      // 10, 11). String-referenced, never imported: the repo's Payload
      // convention. Sits above `rows` so the numbers are on screen while the
      // rows underneath are being edited.
      name: 'dayTotals',
      type: 'ui',
      admin: {
        components: {
          Field: '/components/TemplateTotals#TemplateTotals',
        },
      },
    },
    {
      // "Duplicate to..." (same rows, different member/dinner/gate). Replaces
      // the disabled built-in Duplicate, which the uniqueness hook made
      // permanently unusable.
      name: 'duplicateTo',
      type: 'ui',
      admin: {
        components: {
          Field: '/components/DuplicateTemplate#DuplicateTemplate',
        },
      },
    },
    {
      name: 'rows',
      type: 'array',
      admin: {
        components: {
          // Collapsed rows label themselves with food + qty-applied macros
          // instead of a bare "Row 7". String-referenced, never imported.
          RowLabel: '/components/ArrayRowMacros#ArrayRowMacros',
        },
      },
      fields: [
        {
          name: 'mealSlot',
          type: 'select',
          required: true,
          options: [
            { label: 'Meal 1', value: '1' },
            { label: 'Meal 2', value: '2' },
            { label: 'Meal 3', value: '3' },
            { label: 'Meal 4', value: '4' },
            { label: 'Meal 5', value: '5' },
            { label: 'Meal 6', value: '6' },
          ],
        },
        {
          name: 'food',
          type: 'relationship',
          relationTo: 'foods',
          required: true,
        },
        {
          // v2 AC 13: entered in grams or ounces where the food has a serving
          // weight, servings otherwise. The STORED value stays a plain numeric
          // serving multiplier at this exact path - phase 3's TemplateTotals
          // reads `rows.<i>.qty` and expects a number, so the g/oz control is an
          // input convenience only, never a change of what lives here.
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
  ],
}
