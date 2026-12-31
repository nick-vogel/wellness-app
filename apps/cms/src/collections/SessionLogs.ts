import { APIError, type CollectionConfig } from 'payload'

import { isDateString, todayInHousehold } from '../lib/day'

// A relationship value in hook data can be a plain id or a populated doc.
const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

// One logged workout session. `program` is required alongside `programDay`
// because the A/C and B/D week programs share day templates verbatim, so the
// day template alone cannot identify the program a session ran under.
export const SessionLogs: CollectionConfig = {
  slug: 'session-logs',
  admin: {
    defaultColumns: ['member', 'date', 'program', 'programDay'],
  },
  access: {
    // Reads are household-shared (AC 9/16): either member sees both
    // members' workout history.
    read: ({ req }) => Boolean(req.user),
    // Query-shaped access is only ENFORCED on update/delete (combineQueries);
    // on create a returned Where object is merely truthy and never filters
    // data - so create is an explicit boolean check. String-normalized: REST
    // creates can carry the relationship id as a string while the Local API
    // passes numbers. Side effect (as on check-offs): the admin computes
    // create access without data, so it never shows Create New here - logs
    // are created from /workouts, which is intended.
    create: ({ req, data }) =>
      Boolean(req.user) && String(idOf(data?.member)) === String(req.user!.id),
    update: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
    delete: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
  },
  hooks: {
    beforeValidate: [
      // The date is server-computed in the household timezone on CREATE only
      // (never a device clock); it overrides any client-supplied value.
      // Create-only, so an own-only update can correct a mislogged date.
      async ({ data, operation, req }) => {
        if (operation === 'create' && data) {
          const settings = await req.payload.findGlobal({
            slug: 'household-settings',
            depth: 0,
            req,
          })
          data.date = todayInHousehold(settings.timezone ?? 'America/New_York')
        }
        return data
      },
      // A log's member is fixed at create: the create rule checks
      // attribution, and allowing an own-update to reassign `member` would
      // sidestep it (A hands their session to B and loses write access).
      async ({ data, operation, originalDoc }) => {
        if (
          operation === 'update' &&
          data?.member !== undefined &&
          String(idOf(data.member)) !== String(idOf(originalDoc?.member))
        ) {
          throw new APIError('A session log cannot be reassigned to another member.', 400)
        }
        return data
      },
      // program and programDay travel together: a program session has both,
      // an ad-hoc cardio session has neither. One without the other is a
      // client bug (and would break the program-context guarantees).
      async ({ data, originalDoc }) => {
        if (!data) return data
        const program = 'program' in data ? idOf(data.program) : idOf(originalDoc?.program)
        const programDay =
          'programDay' in data ? idOf(data.programDay) : idOf(originalDoc?.programDay)
        if ((program == null) !== (programDay == null)) {
          throw new APIError(
            'program and programDay must be set together (or both omitted for an ad-hoc cardio session).',
            400,
          )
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
      name: 'date',
      type: 'text',
      index: true,
      validate: (value: unknown) => isDateString(value) || 'Must be a YYYY-MM-DD date string.',
      admin: {
        description: 'Set automatically to the household-timezone day when the session is logged.',
      },
    },
    {
      // Optional TOGETHER with programDay (both-or-neither, enforced in
      // beforeValidate): a program session carries both; an ad-hoc cardio
      // session (walk/run, 2026-07-09) carries neither.
      name: 'program',
      type: 'relationship',
      relationTo: 'week-programs',
      index: true,
    },
    {
      name: 'programDay',
      type: 'relationship',
      relationTo: 'workout-day-templates',
      index: true,
    },
    {
      name: 'entries',
      type: 'array',
      fields: [
        {
          name: 'exercise',
          type: 'relationship',
          relationTo: 'exercises',
          required: true,
        },
        {
          // Actual performed sets; weights in pounds (spec derived model).
          // Strength entries use this; cardio entries use distance/duration.
          name: 'sets',
          type: 'array',
          fields: [
            {
              name: 'reps',
              type: 'number',
              required: true,
              min: 0,
            },
            {
              name: 'weight',
              type: 'number',
              required: true,
              min: 0,
            },
          ],
        },
        {
          // Cardio: miles.
          name: 'distance',
          type: 'number',
          min: 0,
          admin: { description: 'Miles (cardio entries).' },
        },
        {
          // Cardio: canonical seconds; the UI edits h/m/s fields.
          name: 'durationSeconds',
          type: 'number',
          min: 0,
          admin: { description: 'Duration in seconds (cardio entries).' },
        },
      ],
    },
  ],
}
