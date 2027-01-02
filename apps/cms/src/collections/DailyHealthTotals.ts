import {
  APIError,
  type CollectionConfig,
  type NumberFieldSingleValidation,
  type Where,
} from 'payload'
import { number } from 'payload/shared'

import {
  MAX_ACTIVE_ENERGY_KCAL,
  MAX_DAILY_STEPS,
  isCalendarDateString,
  parseTimeZone,
} from '../lib/healthSync'
import { idOf } from '../lib/idOf'

// Payload 3.97.0's number() lets NaN and `true` past min and max. A custom
// validate replaces it, so this calls it for those two limits.
const numberThat =
  (isValid: (value: unknown) => boolean, message: string): NumberFieldSingleValidation =>
  (value, options) =>
    value == null || isValid(value) ? number(value, options) : message

const ownRows = ({ req }: { req: { user?: { id: string | number } | null } }): Where | false =>
  req.user ? { member: { equals: req.user.id } } : false

// Per-member daily Apple Health totals (wellness#57). Strictly owner-only
// everywhere, admin role and /admin included. Create and update are gated on a
// server-only req.context flag because Payload starts every REST and GraphQL
// request with an empty context.
export const DailyHealthTotals: CollectionConfig = {
  slug: 'daily-health-totals',
  admin: {
    useAsTitle: 'date',
    defaultColumns: ['member', 'date', 'activeEnergyKcal', 'steps', 'timeZone'],
  },
  indexes: [
    {
      fields: ['member', 'date'],
      unique: true,
    },
  ],
  access: {
    read: ownRows,
    create: ({ req, data }) =>
      req.context?.dailyTotalsIngest === true &&
      Boolean(req.user) &&
      String(idOf(data?.member)) === String(req.user!.id),
    update: ({ req }): Where | false =>
      req.user && req.context?.dailyTotalsIngest === true
        ? { member: { equals: req.user.id } }
        : false,
    delete: ownRows,
  },
  hooks: {
    beforeChange: [
      async ({ data, originalDoc, req }) => {
        if (!data) return data
        // Prevent a write from reassigning a row to another member.
        if (req.user) data.member = originalDoc?.member ?? req.user.id
        return data
      },
    ],
    beforeValidate: [
      async ({ data, operation, originalDoc, req }) => {
        if (!data) return data

        const { date, timeZone, activeEnergyKcal, steps } = data
        if (date !== undefined && !isCalendarDateString(date)) {
          throw new APIError('date must be a real YYYY-MM-DD calendar date.', 400)
        }

        if (timeZone !== undefined && !parseTimeZone(timeZone)) {
          throw new APIError('timeZone must be a valid IANA time zone name.', 400)
        }

        if (activeEnergyKcal == null && steps == null) {
          throw new APIError('Provide at least one of activeEnergyKcal or steps.', 400)
        }

        const member = idOf(data.member) ?? idOf(originalDoc?.member)
        if (member == null || typeof date !== 'string') return data
        // A row that keeps its identity is already the only one with it. Payload
        // duplicates a row as a create with originalDoc set, so that still looks.
        if (
          operation === 'update' &&
          String(member) === String(idOf(originalDoc?.member)) &&
          date === originalDoc?.date
        ) {
          return data
        }

        const existing = await req.payload.find({
          collection: 'daily-health-totals',
          where: {
            and: [
              { member: { equals: member } },
              { date: { equals: date } },
              ...(originalDoc?.id ? [{ id: { not_equals: originalDoc.id } }] : []),
            ],
          },
          limit: 1,
          pagination: false,
          depth: 0,
          req,
          overrideAccess: !req.user,
        })
        if (existing.docs.length > 0) {
          throw new APIError('A daily health total for this (member, date) already exists.', 400)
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
      required: true,
      index: true,
      admin: {
        description: 'Calendar day in the batch local time zone (YYYY-MM-DD).',
      },
    },
    {
      name: 'activeEnergyKcal',
      type: 'number',
      min: 0,
      max: MAX_ACTIVE_ENERGY_KCAL,
      validate: numberThat(Number.isFinite, 'Must be a number.'),
      label: 'Active Energy (kcal)',
    },
    {
      name: 'steps',
      type: 'number',
      min: 0,
      max: MAX_DAILY_STEPS,
      validate: numberThat(Number.isInteger, 'Must be a whole number.'),
      label: 'Steps',
    },
    {
      name: 'timeZone',
      type: 'text',
      required: true,
      label: 'Time Zone',
      admin: {
        description: 'IANA time zone name used to cut the calendar day.',
      },
    },
  ],
}
