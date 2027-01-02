import { APIError, type CollectionConfig } from 'payload'

import { listUses } from '../lib/listUses'

// A day template is shared across week programs (the sheet's C/D weeks reuse
// A/B's templates verbatim); the set/rep scheme lives on the program, never
// here. Exercise order is the array order.
export const WorkoutDayTemplates: CollectionConfig = {
  slug: 'workout-day-templates',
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
        const [programs, logs] = await Promise.all([
          req.payload.find({
            collection: 'week-programs',
            where: { 'days.day': { equals: id } },
            depth: 0,
            req,
          }),
          req.payload.find({
            collection: 'session-logs',
            where: { programDay: { equals: id } },
            depth: 0,
            limit: 1,
            req,
          }),
        ])
        const parts: string[] = []
        if (programs.docs.length > 0) {
          parts.push(`week programs: ${listUses(programs.totalDocs, programs.docs.map((d) => d.name))}`)
        }
        if (logs.docs.length > 0) {
          parts.push('logged workout sessions')
        }
        if (parts.length > 0) {
          throw new APIError(
            `Cannot delete this day template: referenced by ${parts.join('; ')}.`,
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
      name: 'exercises',
      type: 'array',
      fields: [
        {
          name: 'exercise',
          type: 'relationship',
          relationTo: 'exercises',
          required: true,
        },
      ],
    },
  ],
}
