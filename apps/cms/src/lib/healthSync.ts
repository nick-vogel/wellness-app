import crypto from 'crypto'
import type { Payload } from 'payload'

import type { User } from '@/payload-types'
import { dateStringInTz } from './day'
import {
  BAD_TIME_REFUSAL,
  FUTURE_RECORDED_AT_ALLOWANCE_MS,
  KG_PER_POUND,
  MAX_WEIGHT_LBS,
  MIN_WEIGHT_KG,
  parseTimestampIso,
} from './weight'

// Apple Health sync token (wellness#56, ADR 0002): 256-bit random, base64url,
// SHA-256 hash at rest like the enrollment token. A fast hash is enough
// because the secret carries 256 bits of entropy. It is NOT an AuthStrategy:
// only the ingest endpoint reads it, so it signs in nowhere else.
const TOKEN_PREFIX = 'wsync_'
const BEARER_TOKEN = /^Bearer (wsync_[A-Za-z0-9_-]{43})$/

export const MAX_INGEST_SAMPLES = 500
export const MAX_INGEST_DAILY_TOTALS = 500
export const MAX_WEIGHT_KG = Math.round(MAX_WEIGHT_LBS * KG_PER_POUND * 1e6) / 1e6
export const MAX_ACTIVE_ENERGY_KCAL = 50_000
export const MAX_DAILY_STEPS = 500_000

export function generateSyncToken(): { token: string; tokenHash: string } {
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`
  return { token, tokenHash: hashSyncToken(token) }
}

export function hashSyncToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function parseBearerSyncToken(header: string | null | undefined): string | null {
  if (!header) return null
  return BEARER_TOKEN.exec(header)?.[1] ?? null
}

// System-level lookup on purpose, like findUserByEnrollmentToken: before the
// token is checked no user exists, and possession of the token is the
// authorization. tokenHash is unreadable to every user (field read false).
export async function findUserBySyncToken(
  payload: Payload,
  header: string | null | undefined,
): Promise<User | null> {
  const token = parseBearerSyncToken(header)
  if (!token) return null
  const result = await payload.find({
    collection: 'users',
    where: { 'syncToken.tokenHash': { equals: hashSyncToken(token) } },
    limit: 1,
    pagination: false,
    depth: 0,
  })
  return (result.docs[0] as User | undefined) ?? null
}

export type ParsedWeightSample =
  | { ok: true; recordedAt: string; weightKg: number }
  | { ok: false; recordedAt?: string; error: string }

export type ParsedTimeZone = {
  timeZone: string
  canonicalTimeZone: string
}

export type ParsedDailyTotalSample =
  | { ok: true; date: string; activeEnergyKcal?: number; steps?: number }
  | { ok: false; date?: string; error: string }

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

// setUTCFullYear avoids JS Date.UTC adding 1900 to years 0..99, and rejects
// dates V8 would otherwise roll over (such as Feb 30 -> Mar 2) or year 0000
// (which Postgres rejects).
const isRealCalendarDate = (year: number, month: number, day: number): boolean => {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function isCalendarDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = CALENDAR_DATE.exec(value)
  if (!match) return false
  return isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))
}

// A zoneless time would be read in the server's zone and shift the upsert key.
const ZONED_ISO_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|([+-])(\d{2}):(\d{2}))$/

const parseZonedTimestamp = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const match = ZONED_ISO_TIMESTAMP.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  if (
    !isRealCalendarDate(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null
  }
  if (match[8] !== 'Z') {
    const offHour = Number(match[10])
    const offMinute = Number(match[11])
    if (offHour > 23 || offMinute > 59) return null
  }
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime()) || parsed.getUTCFullYear() < 1) return null
  return parsed.toISOString()
}

const offsetLocalDate = (value: string): string | null => {
  const match = ZONED_ISO_TIMESTAMP.exec(value)
  return match && match[8] !== 'Z' ? `${match[1]}-${match[2]}-${match[3]}` : null
}

// Shape guard paired with Intl.DateTimeFormat (wellness#57): Intl accepts
// modern IANA aliases (Asia/Kolkata, Europe/Kyiv) that supportedValuesOf omits,
// but also accepts raw offsets (+05:00) and legacy non-DST abbreviations (EST),
// which this shape rejects.
const IANA_TIME_ZONE_SHAPE = /^(UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2})$/

export function parseTimeZone(raw: unknown): ParsedTimeZone | null {
  if (typeof raw !== 'string' || !IANA_TIME_ZONE_SHAPE.test(raw)) return null
  try {
    const canonicalTimeZone = new Intl.DateTimeFormat('en-CA', {
      timeZone: raw,
    }).resolvedOptions().timeZone
    return canonicalTimeZone ? { timeZone: raw, canonicalTimeZone } : null
  } catch {
    return null
  }
}

export function parseWeightSample(raw: unknown, now: Date): ParsedWeightSample {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Each weight sample must be an object.' }
  }
  const { recordedAt: rawRecordedAt, weightKg: rawWeightKg } = raw as Record<string, unknown>

  const recordedAt = parseZonedTimestamp(rawRecordedAt)
  if (!recordedAt) {
    return { ok: false, error: 'recordedAt must be an ISO 8601 timestamp with a time zone.' }
  }
  if (!parseTimestampIso(recordedAt)) {
    return { ok: false, recordedAt, error: BAD_TIME_REFUSAL }
  }

  if (
    typeof rawWeightKg !== 'number' ||
    !Number.isFinite(rawWeightKg) ||
    rawWeightKg < MIN_WEIGHT_KG ||
    rawWeightKg > MAX_WEIGHT_KG
  ) {
    return {
      ok: false,
      recordedAt,
      error: `weightKg must be at least ${MIN_WEIGHT_KG} and at most ${MAX_WEIGHT_KG}.`,
    }
  }

  if (new Date(recordedAt).getTime() > now.getTime() + FUTURE_RECORDED_AT_ALLOWANCE_MS) {
    return {
      ok: false,
      recordedAt,
      error: "recordedAt can't be more than 5 minutes in the future.",
    }
  }

  return { ok: true, recordedAt, weightKg: Math.round(rawWeightKg * 1e6) / 1e6 }
}

const roundKcal = (value: number): number => {
  const rounded = Math.round(value * 100) / 100
  return Object.is(rounded, -0) ? 0 : rounded
}

export function parseDailyTotalSample(
  raw: unknown,
  canonicalTimeZone: string,
  now: Date,
): ParsedDailyTotalSample {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Each daily total must be an object.' }
  }
  const {
    dayStart: rawDayStart,
    activeEnergyKcal: rawActiveEnergyKcal,
    steps: rawSteps,
  } = raw as Record<string, unknown>

  const dayStartIso = parseZonedTimestamp(rawDayStart)
  if (!dayStartIso) {
    return { ok: false, error: 'dayStart must be an ISO 8601 timestamp with a time zone.' }
  }

  const date =
    offsetLocalDate(rawDayStart as string) ?? dateStringInTz(new Date(dayStartIso), canonicalTimeZone)
  const latestAllowedDate = dateStringInTz(
    new Date(now.getTime() + FUTURE_RECORDED_AT_ALLOWANCE_MS),
    canonicalTimeZone,
  )
  if (date > latestAllowedDate) {
    return { ok: false, date, error: "dayStart can't be in the future." }
  }

  if (rawActiveEnergyKcal === undefined && rawSteps === undefined) {
    return { ok: false, date, error: 'Provide at least one of activeEnergyKcal or steps.' }
  }

  let activeEnergyKcal: number | undefined
  if (rawActiveEnergyKcal !== undefined) {
    if (
      typeof rawActiveEnergyKcal !== 'number' ||
      !Number.isFinite(rawActiveEnergyKcal) ||
      rawActiveEnergyKcal < 0 ||
      rawActiveEnergyKcal > MAX_ACTIVE_ENERGY_KCAL
    ) {
      return {
        ok: false,
        date,
        error: `activeEnergyKcal must be a number between 0 and ${MAX_ACTIVE_ENERGY_KCAL}.`,
      }
    }
    activeEnergyKcal = roundKcal(rawActiveEnergyKcal)
  }

  let steps: number | undefined
  if (rawSteps !== undefined) {
    if (
      typeof rawSteps !== 'number' ||
      !Number.isFinite(rawSteps) ||
      !Number.isInteger(rawSteps) ||
      rawSteps < 0 ||
      rawSteps > MAX_DAILY_STEPS
    ) {
      return {
        ok: false,
        date,
        error: `steps must be an integer between 0 and ${MAX_DAILY_STEPS}.`,
      }
    }
    steps = Object.is(rawSteps, -0) ? 0 : rawSteps
  }

  return {
    ok: true,
    date,
    ...(activeEnergyKcal !== undefined ? { activeEnergyKcal } : {}),
    ...(steps !== undefined ? { steps } : {}),
  }
}
