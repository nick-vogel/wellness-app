import type { CollectionConfig } from 'payload'

// Categories are a collection, not an enum (spec: an editable list). Seeded
// with the spreadsheet's four; members can add more in the admin.
export const ExerciseCategories: CollectionConfig = {
  slug: 'exercise-categories',
  admin: {
    useAsTitle: 'name',
  },
  access: {
    read: ({ req }) => Boolean(req.user),
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    delete: ({ req }) => Boolean(req.user),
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
