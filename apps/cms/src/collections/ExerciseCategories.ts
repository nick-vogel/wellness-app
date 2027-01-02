import { APIError, type CollectionConfig } from 'payload'

import { listUses } from '../lib/listUses'
import { lockForDelete } from '../lib/lockRow'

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
    // Allowed for members; the beforeDelete hook blocks while referenced.
    delete: ({ req }) => Boolean(req.user),
  },
  hooks: {
    beforeDelete: [
      // exercises.category_id is NOT NULL with ON DELETE SET NULL, so without
      // this check Postgres refuses the delete with a raw error (wellness#132).
      async ({ id, req }) => {
        await lockForDelete(req, 'exercise_categories', id, 'exercise category')
        const exercises = await req.payload.find({
          collection: 'exercises',
          where: { category: { equals: id } },
          depth: 0,
          req,
        })
        if (exercises.docs.length > 0) {
          const names = listUses(exercises.totalDocs, exercises.docs.map((d) => d.name))
          throw new APIError(
            `Cannot delete this exercise category: referenced by exercises: ${names}.`,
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
