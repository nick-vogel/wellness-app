import { APIError, type CollectionConfig, type Where } from 'payload'

import {
  MAX_ACTIVE_ENERGY_KCAL,
  MAX_DAILY_STEPS,
  isCalendarDateString,
  parseTimeZone,
} from '../lib/healthSync'

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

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
      async ({ data, originalDoc, req }) => {
        if (!data) return data

        const date = data.date === undefined ? originalDoc?.date : data.date
        if (date !== undefined && !isCalendarDateString(date)) {
          throw new APIError('date must be a real YYYY-MM-DD calendar date.', 400)
        }

        const timeZone = data.timeZone === undefined ? originalDoc?.timeZone : data.timeZone
        if (timeZone !== undefined && !parseTimeZone(timeZone)) {
          throw new APIError('timeZone must be a valid IANA time zone name.', 400)
        }

        const activeEnergyKcal =
          data.activeEnergyKcal === undefined
            ? originalDoc?.activeEnergyKcal
            : data.activeEnergyKcal
        if (
          activeEnergyKcal !== undefined &&
          activeEnergyKcal !== null &&
          (typeof activeEnergyKcal !== 'number' ||
            !Number.isFinite(activeEnergyKcal) ||
            activeEnergyKcal < 0 ||
            activeEnergyKcal > MAX_ACTIVE_ENERGY_KCAL)
        ) {
          throw new APIError(
            `activeEnergyKcal must be a number between 0 and ${MAX_ACTIVE_ENERGY_KCAL}.`,
            400,
          )
        }

        const steps = data.steps === undefined ? originalDoc?.steps : data.steps
        if (
          steps !== undefined &&
          steps !== null &&
          (typeof steps !== 'number' ||
            !Number.isFinite(steps) ||
            !Number.isInteger(steps) ||
            steps < 0 ||
            steps > MAX_DAILY_STEPS)
        ) {
          throw new APIError(`steps must be an integer between 0 and ${MAX_DAILY_STEPS}.`, 400)
        }

        if (
          (activeEnergyKcal === undefined || activeEnergyKcal === null) &&
          (steps === undefined || steps === null)
        ) {
          throw new APIError('Provide at least one of activeEnergyKcal or steps.', 400)
        }

        const member = idOf(data.member) ?? idOf(originalDoc?.member)
        if (member === undefined || typeof date !== 'string') return data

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
      label: 'Active Energy (kcal)',
    },
    {
      name: 'steps',
      type: 'number',
      min: 0,
      max: MAX_DAILY_STEPS,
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
