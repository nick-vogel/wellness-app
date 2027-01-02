import { APIError, type CollectionConfig } from 'payload'

import { listUses } from '../lib/listUses'
import { lockForDelete } from '../lib/lockRow'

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
        // Both dinner columns on member_days are ON DELETE SET NULL, so without
        // this check the delete would erase the dinner from every past day
        // (wellness#132). The lock makes a day being saved right now visible to
        // it. The message does not say whose day it is.
        await lockForDelete(req, 'dinners', id, 'dinner')
        const templates = await req.payload.find({
          collection: 'meal-day-templates',
          where: { dinner: { equals: id } },
          depth: 0,
          req,
        })
        const days = await req.payload.find({
          collection: 'member-days',
          where: {
            or: [{ dinner: { equals: id } }, { 'generatedFor.dinner': { equals: id } }],
          },
          depth: 0,
          limit: 1,
          req,
        })
        const parts: string[] = []
        if (templates.docs.length > 0) {
          parts.push(`day templates: ${listUses(templates.totalDocs, templates.docs.map((d) => d.title))}`)
        }
        if (days.docs.length > 0) {
          parts.push("a member's day")
        }
        if (parts.length > 0) {
          const kept =
            days.docs.length > 0
              ? ' Days are kept as history, so this dinner cannot be deleted while one uses it.'
              : ''
          throw new APIError(
            `Cannot delete this dinner: referenced by ${parts.join('; ')}.${kept}`,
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
