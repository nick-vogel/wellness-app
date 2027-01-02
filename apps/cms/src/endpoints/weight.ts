import { APIError, ValidationError, type Endpoint, type PayloadRequest } from 'payload'

import type { WeightReading } from '@/payload-types'
import { dateStringInTz, todayInHousehold } from '../lib/day'
import { householdTz } from '../lib/householdTz'
import { loadOwnWeightReadings } from '../lib/ownWeightReadings'
import {
  BAD_TIME_REFUSAL,
  READINGS_LIST_LIMIT,
  RECENT_AVERAGE_COUNT,
  SAME_TIME_REFUSAL,
  WEIGHT_WINDOW_DAYS,
  kgToLbsDisplay,
  kgToLbsInput,
  lbsToKg,
  parseTimestampIso,
  subtractDays,
  summarizeWeightReadings,
} from '../lib/weight'
import { json, orNull, readBody, writeError } from './shared'

const parseIdParam = (req: PayloadRequest): number | null => {
  const raw = req.routeParams?.id
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null
  const num = Number(raw)
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

const formatReading = (doc: WeightReading, timezone: string) => ({
  id: doc.id,
  recordedAt: doc.recordedAt,
  day: dateStringInTz(new Date(doc.recordedAt), timezone),
  weightLbs: kgToLbsDisplay(doc.weightKg),
  weightInputLbs: kgToLbsInput(doc.weightKg),
  source: doc.source,
})

const NO_SUCH_READING = 'Weight reading not found.'

/** The unique index refuses the second of two saves at once, and its own error names columns. */
const plainDuplicate = (err: unknown) =>
  err instanceof ValidationError && err.data.errors.some(({ path }) => path.includes('recorded_at'))
    ? new APIError(SAME_TIME_REFUSAL, 400)
    : err

const loadOwnReading = (req: PayloadRequest, id: number): Promise<WeightReading | null> =>
  orNull(
    req.payload.findByID({
      collection: 'weight-readings',
      id,
      depth: 0,
      req,
      overrideAccess: false,
    }),
  )

export const weightEndpoints: Endpoint[] = [
  {
    path: '/weight/summary',
    method: 'get',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const timezone = await householdTz(req)
      const now = new Date()
      const windowStartDay = subtractDays(todayInHousehold(timezone, now), WEIGHT_WINDOW_DAYS)

      // Stop early only once all three windows are complete: 30 individual
      // readings, every reading on the 7th distinct day (> 7 days seen so a
      // page boundary cannot split that day), and past the 90-day cutoff.
      const collected = await loadOwnWeightReadings(
        req,
        timezone,
        now,
        ({ count, distinctDays, oldestDay }) =>
          count >= READINGS_LIST_LIMIT &&
          distinctDays > RECENT_AVERAGE_COUNT &&
          oldestDay < windowStartDay,
      )

      const summary = summarizeWeightReadings(collected, timezone, now)
      return json({ timezone, ...summary })
    },
  },
  {
    path: '/weight/readings',
    method: 'post',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const body = await readBody(req)
      if (typeof body.weightLbs !== 'number') {
        return json({ error: 'weightLbs must be a positive number.' }, 400)
      }

      let weightKg: number
      try {
        weightKg = lbsToKg(body.weightLbs)
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }

      let recordedAt: string
      if (body.recordedAt === undefined || body.recordedAt === null) {
        recordedAt = new Date().toISOString()
      } else {
        const parsed = parseTimestampIso(body.recordedAt)
        if (!parsed) return json({ error: BAD_TIME_REFUSAL }, 400)
        recordedAt = parsed
      }

      try {
        // Read before the write, so a failure here leaves nothing saved.
        const timezone = await householdTz(req)
        const created = await req.payload.create({
          collection: 'weight-readings',
          data: {
            member: req.user.id,
            recordedAt,
            weightKg,
            source: 'manual',
          },
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json(formatReading(created, timezone), 201)
      } catch (err) {
        return writeError(req, plainDuplicate(err), { failed: 'Could not save your weight. Try again.' })
      }
    },
  },
  {
    path: '/weight/readings/:id',
    method: 'patch',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const id = parseIdParam(req)
      if (id === null) return json({ error: NO_SUCH_READING }, 404)

      const existing = await loadOwnReading(req, id)
      if (!existing) return json({ error: NO_SUCH_READING }, 404)

      if (existing.source !== 'manual') {
        return json({ error: 'Only manual readings can be edited.' }, 400)
      }

      const body = await readBody(req)
      const data: Partial<Pick<WeightReading, 'weightKg' | 'recordedAt'>> = {}

      if (body.weightLbs !== undefined) {
        if (typeof body.weightLbs !== 'number') {
          return json({ error: 'weightLbs must be a positive number.' }, 400)
        }
        try {
          data.weightKg = lbsToKg(body.weightLbs)
        } catch (err) {
          return json({ error: (err as Error).message }, 400)
        }
      }

      if (body.recordedAt !== undefined) {
        const parsed = parseTimestampIso(body.recordedAt)
        if (!parsed) return json({ error: BAD_TIME_REFUSAL }, 400)
        data.recordedAt = parsed
      }

      if (data.weightKg === undefined && data.recordedAt === undefined) {
        return json({ error: 'Send weightLbs or recordedAt to update.' }, 400)
      }

      try {
        const timezone = await householdTz(req)
        const updated = await req.payload.update({
          collection: 'weight-readings',
          id: existing.id,
          data,
          depth: 0,
          req,
          overrideAccess: false,
        })
        return json(formatReading(updated, timezone))
      } catch (err) {
        return writeError(req, plainDuplicate(err), {
          failed: 'Could not update the reading. Try again.',
          gone: NO_SUCH_READING,
        })
      }
    },
  },
  {
    path: '/weight/readings/:id',
    method: 'delete',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const id = parseIdParam(req)
      if (id === null) return json({ error: NO_SUCH_READING }, 404)

      const existing = await loadOwnReading(req, id)
      if (!existing) return json({ error: NO_SUCH_READING }, 404)

      if (existing.source !== 'manual') {
        return json({ error: 'Only manual readings can be deleted.' }, 400)
      }

      try {
        await req.payload.delete({
          collection: 'weight-readings',
          id: existing.id,
          req,
          overrideAccess: false,
        })
        return json({ deleted: true, id: existing.id })
      } catch (err) {
        return writeError(req, err, {
          failed: 'Could not delete the reading. Try again.',
          gone: NO_SUCH_READING,
        })
      }
    },
  },
]
