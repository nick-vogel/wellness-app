import { APIError, type CollectionConfig } from 'payload'

export const WeekPrograms: CollectionConfig = {
  slug: 'week-programs',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name'],
  },
  access: {
    read: ({ req }) => Boolean(req.user),
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    // Allowed for members; the beforeDelete hook blocks while referenced.
    delete: ({ req }) => Boolean(req.user),
  },
  hooks: {
    beforeDelete: [
      // A session log's required `program` field would be nulled by this
      // delete on Postgres, silently destroying which program a historical
      // session ran under - the exact context the field exists to preserve.
      async ({ id, req }) => {
        const logs = await req.payload.find({
          collection: 'session-logs',
          where: { program: { equals: id } },
          depth: 0,
          limit: 1,
          req,
        })
        if (logs.docs.length > 0) {
          throw new APIError(
            'Cannot delete this week program: referenced by logged workout sessions.',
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
      name: 'days',
      type: 'array',
      fields: [
        {
          name: 'day',
          type: 'relationship',
          relationTo: 'workout-day-templates',
          required: true,
        },
      ],
    },
    {
      // Structured (Decision 3) so the logging UI can pre-fill expected sets.
      name: 'scheme',
      type: 'group',
      fields: [
        {
          name: 'sets',
          type: 'number',
          required: true,
          min: 1,
        },
        {
          name: 'reps',
          type: 'text',
          required: true,
          admin: {
            description: 'Rep target or range, e.g. "5" or "8-12".',
          },
        },
      ],
    },
  ],
}
