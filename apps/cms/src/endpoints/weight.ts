import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import type { WeightReading } from '@/payload-types'
import { dateStringInTz, todayInHousehold } from '../lib/day'
import { loadOwnWeightReadings } from '../lib/ownWeightReadings'
import {
  READINGS_LIST_LIMIT,
  RECENT_AVERAGE_COUNT,
  WEIGHT_WINDOW_DAYS,
  kgToLbsDisplay,
  kgToLbsInput,
  lbsToKg,
  subtractDays,
  summarizeWeightReadings,
} from '../lib/weight'

const json = (data: unknown, status = 200) => Response.json(data, { status })

const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    return ((await req.json?.()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

const parseIdParam = (req: PayloadRequest): number | null => {
  const raw = req.routeParams?.id
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null
  const num = Number(raw)
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

const parseTimestamp = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

const householdTz = async (req: PayloadRequest): Promise<string> => {
  const settings = await req.payload.findGlobal({
    slug: 'household-settings',
    depth: 0,
    req,
    overrideAccess: false,
  })
  return settings.timezone || 'America/New_York'
}

const formatReading = (doc: WeightReading, timezone: string) => ({
  id: doc.id,
  recordedAt: doc.recordedAt,
  day: dateStringInTz(new Date(doc.recordedAt), timezone),
  weightLbs: kgToLbsDisplay(doc.weightKg),
  weightInputLbs: kgToLbsInput(doc.weightKg),
  source: doc.source,
})

const loadOwnReading = async (
  req: PayloadRequest,
  id: number,
): Promise<WeightReading | null> => {
  try {
    return (await req.payload.findByID({
      collection: 'weight-readings',
      id,
      depth: 0,
      req,
      overrideAccess: false,
    })) as WeightReading
  } catch {
    return null
  }
}

const apiErrorResponse = (err: unknown, fallbackMessage: string) => {
  if (err instanceof APIError) {
    return json({ error: err.message }, err.status || 400)
  }
  return json({ error: fallbackMessage }, 400)
}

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
        const parsed = parseTimestamp(body.recordedAt)
        if (!parsed) return json({ error: 'recordedAt must be a valid timestamp.' }, 400)
        recordedAt = parsed
      }

      try {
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
        const timezone = await householdTz(req)
        return json(formatReading(created, timezone), 201)
      } catch (err) {
        return apiErrorResponse(err, 'Could not save weight reading.')
      }
    },
  },
  {
    path: '/weight/readings/:id',
    method: 'patch',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const id = parseIdParam(req)
      if (id === null) return json({ error: 'Weight reading not found.' }, 404)

      const existing = await loadOwnReading(req, id)
      if (!existing) return json({ error: 'Weight reading not found.' }, 404)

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
        const parsed = parseTimestamp(body.recordedAt)
        if (!parsed) return json({ error: 'recordedAt must be a valid timestamp.' }, 400)
        data.recordedAt = parsed
      }

      if (data.weightKg === undefined && data.recordedAt === undefined) {
        return json({ error: 'Send weightLbs or recordedAt to update.' }, 400)
      }

      try {
        const updated = await req.payload.update({
          collection: 'weight-readings',
          id: existing.id,
          data,
          depth: 0,
          req,
          overrideAccess: false,
        })
        const timezone = await householdTz(req)
        return json(formatReading(updated, timezone))
      } catch (err) {
        return apiErrorResponse(err, 'Could not update weight reading.')
      }
    },
  },
  {
    path: '/weight/readings/:id',
    method: 'delete',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const id = parseIdParam(req)
      if (id === null) return json({ error: 'Weight reading not found.' }, 404)

      const existing = await loadOwnReading(req, id)
      if (!existing) return json({ error: 'Weight reading not found.' }, 404)

      if (existing.source !== 'manual') {
        return json({ error: 'Only manual readings can be deleted.' }, 400)
      }

      await req.payload.delete({
        collection: 'weight-readings',
        id: existing.id,
        req,
        overrideAccess: false,
      })
      return json({ deleted: true, id: existing.id })
    },
  },
]
