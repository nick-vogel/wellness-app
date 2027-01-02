import { APIError, type CollectionConfig } from 'payload'

import { listUses } from '../lib/listUses'

export const Exercises: CollectionConfig = {
  slug: 'exercises',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'category'],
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
        const [templates, logs] = await Promise.all([
          req.payload.find({
            collection: 'workout-day-templates',
            where: { 'exercises.exercise': { equals: id } },
            depth: 0,
            req,
          }),
          req.payload.find({
            collection: 'session-logs',
            where: { 'entries.exercise': { equals: id } },
            depth: 0,
            limit: 1,
            req,
          }),
        ])
        const parts: string[] = []
        if (templates.docs.length > 0) {
          parts.push(`day templates: ${listUses(templates.totalDocs, templates.docs.map((d) => d.name))}`)
        }
        if (logs.docs.length > 0) {
          parts.push('logged workout sessions')
        }
        if (parts.length > 0) {
          throw new APIError(`Cannot delete this exercise: referenced by ${parts.join('; ')}.`, 400)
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
      name: 'category',
      type: 'relationship',
      relationTo: 'exercise-categories',
      required: true,
      index: true,
    },
    {
      // Cardio exercises (walk, run) log distance + time instead of sets
      // and are loggable ad hoc, outside any program (2026-07-09 request).
      name: 'kind',
      type: 'select',
      defaultValue: 'strength',
      options: [
        { label: 'Strength (sets of reps x weight)', value: 'strength' },
        { label: 'Cardio (distance + time)', value: 'cardio' },
      ],
    },
  ],
}
