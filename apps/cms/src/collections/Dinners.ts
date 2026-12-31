import { APIError, type CollectionConfig } from 'payload'

export const Dinners: CollectionConfig = {
  slug: 'dinners',
  admin: {
    useAsTitle: 'name',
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
      async ({ id, req }) => {
        const templates = await req.payload.find({
          collection: 'meal-day-templates',
          where: { dinner: { equals: id } },
          depth: 0,
          req,
        })
        if (templates.docs.length > 0) {
          const names = templates.docs.map((d) => `"${d.title}"`).join(', ')
          throw new APIError(
            `Cannot delete this dinner: referenced by day templates: ${names}.`,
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
  ],
}
