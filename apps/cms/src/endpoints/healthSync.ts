import { sql } from '@payloadcms/db-postgres'
import type { Endpoint, PayloadRequest } from 'payload'

import type { DailyHealthTotal, WeightReading } from '@/payload-types'
import {
  MAX_INGEST_DAILY_TOTALS,
  MAX_INGEST_SAMPLES,
  findUserBySyncToken,
  generateSyncToken,
  hashSyncToken,
  parseBearerSyncToken,
  parseDailyTotalSample,
  parseTimeZone,
  parseWeightSample,
  type ParsedTimeZone,
} from '../lib/healthSync'

const json = (data: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(data, { status, headers })

const SIGN_IN_FIRST = { error: 'Sign in first.' }

const postgresDrizzle = (req: PayloadRequest) =>
  (
    req.payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<unknown> }
    }
  ).drizzle

// req.user here can only come from the passkey cookie strategy: a request
// carrying only a sync token is signed out on every route but the ingest
// (lib/healthSync.ts), so a sync token cannot mint, rotate or revoke one.
const writeOwnSyncToken = async (
  req: PayloadRequest,
  syncToken: { tokenHash: string | null; createdAt: string | null },
) => {
  await postgresDrizzle(req).execute(sql`
    update users
    set
      sync_token_token_hash = ${syncToken.tokenHash},
      sync_token_created_at = ${syncToken.createdAt},
      updated_at = now()
    where id = ${req.user!.id}
  `)
}

// A member with no token disconnected while this ran. The phone keeps the time
// of every 200, and a row without it reads there as a lost database, so the
// phone would start over (wellness#202). Another token is another connection.
const recordLastSyncedAt = async (
  req: PayloadRequest,
  memberId: number | string,
  tokenHash: string,
  syncedAt: string,
) => {
  await postgresDrizzle(req).execute(sql`
    update users
    set sync_token_last_synced_at = ${syncedAt}, updated_at = now()
    where id = ${memberId}
      and (sync_token_token_hash = ${tokenHash} or sync_token_token_hash is null)
  `)
}

// One body for missing, malformed, wrong, rotated and revoked, so a refusal
// does not say which one it was.
const refused = () =>
  json({ error: 'Sync token missing, wrong or revoked.' }, 401, { 'WWW-Authenticate': 'Bearer' })

type SampleStatus = 'created' | 'updated' | 'unchanged' | 'deleted' | 'rejected'
type SampleResult = { index: number; recordedAt?: string; status: SampleStatus; error?: string }

type DailyTotalStatus = 'created' | 'updated' | 'unchanged' | 'rejected'
type DailyTotalResult = { index: number; date?: string; status: DailyTotalStatus; error?: string }

const toIso = (value: string) => new Date(value).toISOString()

const findOwnHealthReading = async (req: PayloadRequest, recordedAt: string) =>
  (
    await req.payload.find({
      collection: 'weight-readings',
      where: {
        and: [
          { member: { equals: req.user!.id } },
          { source: { equals: 'apple-health' } },
          { recordedAt: { equals: recordedAt } },
        ],
      },
      limit: 1,
      depth: 0,
      req,
      overrideAccess: false,
    })
  ).docs[0] as WeightReading | undefined

const findOwnDailyHealthTotal = async (req: PayloadRequest, date: string) =>
  (
    await req.payload.find({
      collection: 'daily-health-totals',
      where: {
        and: [{ member: { equals: req.user!.id } }, { date: { equals: date } }],
      },
      limit: 1,
      depth: 0,
      req,
      overrideAccess: false,
    })
  ).docs[0] as DailyHealthTotal | undefined

const ingestWeights = async (req: PayloadRequest, samples: unknown[], now: Date) => {
  const parsed = samples.map((raw) => parseWeightSample(raw, now))
  const keys = [...new Set(parsed.flatMap((p) => (p.ok ? [p.recordedAt] : [])))]

  const deleted = new Set<string>()
  const existing = new Map<string, WeightReading>()
  if (keys.length > 0) {
    const deletions = await req.payload.find({
      collection: 'weight-reading-deletions',
      where: {
        and: [{ member: { equals: req.user!.id } }, { recordedAt: { in: keys } }],
      },
      pagination: false,
      depth: 0,
      req,
      overrideAccess: false,
    })
    const readings = await req.payload.find({
      collection: 'weight-readings',
      where: {
        and: [
          { member: { equals: req.user!.id } },
          { source: { equals: 'apple-health' } },
          { recordedAt: { in: keys } },
        ],
      },
      pagination: false,
      depth: 0,
      req,
      overrideAccess: false,
    })
    for (const doc of deletions.docs) deleted.add(toIso(doc.recordedAt))
    for (const doc of readings.docs) existing.set(toIso(doc.recordedAt), doc)
  }

  const upsert = async (recordedAt: string, weightKg: number): Promise<SampleStatus> => {
    let current = existing.get(recordedAt)
    if (!current) {
      try {
        current = await req.payload.create({
          collection: 'weight-readings',
          data: { member: req.user!.id, recordedAt, weightKg, source: 'apple-health' },
          depth: 0,
          req,
          overrideAccess: false,
        })
        existing.set(recordedAt, current)
        return 'created'
      } catch (err) {
        // A concurrent sync of the same sample won the insert: compare with it.
        // A failed re-read is logged and the insert's error is thrown, so the
        // cause of the 500 is the insert, not the lookup.
        const winner = await findOwnHealthReading(req, recordedAt).catch((rereadErr: unknown) => {
          req.payload.logger.error({ err: rereadErr, msg: 'health-sync ingest re-read failed' })
          return undefined
        })
        if (!winner) throw err
        current = winner
        existing.set(recordedAt, current)
      }
    }
    if (current.weightKg === weightKg) return 'unchanged'
    const updated = await req.payload.update({
      collection: 'weight-readings',
      id: current.id,
      data: { weightKg },
      depth: 0,
      req,
      overrideAccess: false,
      context: { weightIngest: true },
    })
    existing.set(recordedAt, updated)
    return 'updated'
  }

  const results: SampleResult[] = []
  try {
    for (const [index, sample] of parsed.entries()) {
      if (!sample.ok) {
        results.push({
          index,
          ...(sample.recordedAt ? { recordedAt: sample.recordedAt } : {}),
          status: 'rejected',
          error: sample.error,
        })
      } else if (deleted.has(sample.recordedAt)) {
        results.push({ index, recordedAt: sample.recordedAt, status: 'deleted' })
      } else {
        const status = await upsert(sample.recordedAt, sample.weightKg)
        results.push({ index, recordedAt: sample.recordedAt, status })
      }
    }
  } finally {
    // createLocalReq merges context back onto req.context; clear the flag so
    // it cannot leak into later writes on the same request.
    if (req.context) delete req.context.weightIngest
  }

  const count = (status: SampleStatus) => results.filter((r) => r.status === status).length
  return {
    received: samples.length,
    created: count('created'),
    updated: count('updated'),
    unchanged: count('unchanged'),
    deleted: count('deleted'),
    rejected: count('rejected'),
    results,
  }
}

const ingestDailyTotals = async (
  req: PayloadRequest,
  items: unknown[],
  parsedTimeZone: ParsedTimeZone | null,
  now: Date,
) => {
  if (items.length === 0 || !parsedTimeZone) {
    return {
      received: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
      rejected: 0,
      results: [] as DailyTotalResult[],
    }
  }

  const parsed = items.map((raw) =>
    parseDailyTotalSample(raw, parsedTimeZone.canonicalTimeZone, now),
  )
  const dates = [...new Set(parsed.flatMap((p) => (p.ok ? [p.date] : [])))]

  const existing = new Map<string, DailyHealthTotal>()
  if (dates.length > 0) {
    const rows = await req.payload.find({
      collection: 'daily-health-totals',
      where: {
        and: [{ member: { equals: req.user!.id } }, { date: { in: dates } }],
      },
      pagination: false,
      depth: 0,
      req,
      overrideAccess: false,
    })
    for (const doc of rows.docs) existing.set(doc.date, doc)
  }

  const upsert = async (
    date: string,
    activeEnergyKcal: number | undefined,
    steps: number | undefined,
  ): Promise<DailyTotalStatus> => {
    let current = existing.get(date)
    if (!current) {
      try {
        current = await req.payload.create({
          collection: 'daily-health-totals',
          data: {
            member: req.user!.id,
            date,
            timeZone: parsedTimeZone.timeZone,
            ...(activeEnergyKcal !== undefined ? { activeEnergyKcal } : {}),
            ...(steps !== undefined ? { steps } : {}),
          },
          depth: 0,
          req,
          overrideAccess: false,
          context: { dailyTotalsIngest: true },
        })
        existing.set(date, current)
        return 'created'
      } catch (err) {
        const winner = await findOwnDailyHealthTotal(req, date).catch((rereadErr: unknown) => {
          req.payload.logger.error({
            err: rereadErr,
            msg: 'health-sync dailyTotals re-read failed',
          })
          return undefined
        })
        if (!winner) throw err
        current = winner
        existing.set(date, current)
      }
    }

    const currentEnergy = current.activeEnergyKcal ?? null
    const currentSteps = current.steps ?? null
    const nextEnergy = activeEnergyKcal !== undefined ? activeEnergyKcal : currentEnergy
    const nextSteps = steps !== undefined ? steps : currentSteps

    if (
      nextEnergy === currentEnergy &&
      nextSteps === currentSteps &&
      parsedTimeZone.timeZone === current.timeZone
    ) {
      return 'unchanged'
    }

    const updated = await req.payload.update({
      collection: 'daily-health-totals',
      id: current.id,
      data: {
        ...(activeEnergyKcal !== undefined ? { activeEnergyKcal } : {}),
        ...(steps !== undefined ? { steps } : {}),
        timeZone: parsedTimeZone.timeZone,
      },
      depth: 0,
      req,
      overrideAccess: false,
      context: { dailyTotalsIngest: true },
    })
    existing.set(date, updated)
    return 'updated'
  }

  const results: DailyTotalResult[] = []
  try {
    for (const [index, item] of parsed.entries()) {
      if (!item.ok) {
        results.push({
          index,
          ...(item.date ? { date: item.date } : {}),
          status: 'rejected',
          error: item.error,
        })
      } else {
        const status = await upsert(item.date, item.activeEnergyKcal, item.steps)
        results.push({ index, date: item.date, status })
      }
    }
  } finally {
    if (req.context) delete req.context.dailyTotalsIngest
  }

  const count = (status: DailyTotalStatus) => results.filter((r) => r.status === status).length
  return {
    received: items.length,
    created: count('created'),
    updated: count('updated'),
    unchanged: count('unchanged'),
    rejected: count('rejected'),
    results,
  }
}

const readJsonObject = async (req: PayloadRequest): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await req.json?.()
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export const healthSyncEndpoints: Endpoint[] = [
  {
    path: '/health-sync/token',
    method: 'post',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json(SIGN_IN_FIRST, 401)

      const { token, tokenHash } = generateSyncToken()
      const createdAt = new Date().toISOString()
      await writeOwnSyncToken(req, { tokenHash, createdAt })
      // The phone keeps its place in Apple Health per member, so it has to know
      // whose token this is (wellness#202).
      const member = { id: req.user.id, name: req.user.name }
      return json({ token, createdAt, member }, 201, { 'Cache-Control': 'no-store' })
    },
  },
  {
    path: '/health-sync/token',
    method: 'delete',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json(SIGN_IN_FIRST, 401)

      await writeOwnSyncToken(req, { tokenHash: null, createdAt: null })
      return json({ revoked: true })
    },
  },
  {
    path: '/health-sync/ingest',
    method: 'post',
    handler: async (req: PayloadRequest) => {
      // The sync token is the only credential here: drop any cookie session
      // the strategies resolved before looking the token up.
      req.user = null
      const authorization = req.headers.get('authorization')
      const rawToken = parseBearerSyncToken(authorization)
      const member = rawToken ? await findUserBySyncToken(req.payload, authorization) : null
      if (!rawToken || !member) return refused()
      const tokenHash = hashSyncToken(rawToken)

      const body = await readJsonObject(req)
      if (!body) return json({ error: 'Send a JSON object.' }, 400)

      const samples = body.weights === undefined ? [] : body.weights
      if (!Array.isArray(samples)) return json({ error: 'weights must be an array.' }, 400)
      if (samples.length > MAX_INGEST_SAMPLES) {
        return json(
          { error: `Send at most ${MAX_INGEST_SAMPLES} weight samples per request.` },
          400,
        )
      }

      const rawDailyTotals = body.dailyTotals === undefined ? [] : body.dailyTotals
      if (!Array.isArray(rawDailyTotals)) {
        return json({ error: 'dailyTotals must be an array.' }, 400)
      }
      if (rawDailyTotals.length > MAX_INGEST_DAILY_TOTALS) {
        return json(
          { error: `Send at most ${MAX_INGEST_DAILY_TOTALS} daily totals per request.` },
          400,
        )
      }

      let parsedTimeZone: ParsedTimeZone | null = null
      if (body.timeZone !== undefined) {
        parsedTimeZone = parseTimeZone(body.timeZone)
        if (!parsedTimeZone) {
          return json({ error: 'timeZone must be a valid IANA time zone name.' }, 400)
        }
      } else if (rawDailyTotals.length > 0) {
        return json({ error: 'timeZone is required when dailyTotals is non-empty.' }, 400)
      }

      // Lives on this request only, and every collection write below passes req with
      // overrideAccess: false, so access resolves against the token's member.
      req.user = { ...member, collection: 'users' }
      try {
        const now = new Date()
        const weights = await ingestWeights(req, samples, now)
        const dailyTotals = await ingestDailyTotals(req, rawDailyTotals, parsedTimeZone, now)
        const syncedAt = new Date().toISOString()
        await recordLastSyncedAt(req, member.id, tokenHash, syncedAt)
        return json({ syncedAt, weights, dailyTotals })
      } catch (err) {
        req.payload.logger.error({ err, msg: 'health-sync ingest failed' })
        return json({ error: 'Sync failed. Try again.' }, 500)
      }
    },
  },
]
