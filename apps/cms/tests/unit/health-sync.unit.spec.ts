import { describe, expect, it } from 'vitest'

import {
  generateSyncToken,
  hashSyncToken,
  isCalendarDateString,
  parseBearerSyncToken,
  parseDailyTotalSample,
  parseTimeZone,
  parseWeightSample,
} from '@/lib/healthSync'

// Pure sync-token, weight-sample, time-zone, and daily-total rules
// (wellness#56, wellness#57). The request-level behaviour (who the token
// authenticates, what is stored) is proven by the health-sync-*.int.spec.ts
// files against the real REST router.

const NOW = new Date('2026-12-24T15:00:00.000Z')
const A_TOKEN = `wsync_${'A'.repeat(43)}`

describe('sync token shape and hash', () => {
  it('generates a wsync_ token of 43 base64url characters, a different one each time', () => {
    const first = generateSyncToken()
    const second = generateSyncToken()
    expect(first.token).toMatch(/^wsync_[A-Za-z0-9_-]{43}$/)
    expect(second.token).toMatch(/^wsync_[A-Za-z0-9_-]{43}$/)
    expect(first.token).not.toBe(second.token)
  })

  it('pairs each generated token with the SHA-256 hex of the whole token, never the token itself', () => {
    const { token, tokenHash } = generateSyncToken()
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(tokenHash).not.toContain(token.slice('wsync_'.length))
    expect(tokenHash).toBe(hashSyncToken(token))
  })

  it('hashes a token to the lowercase hex SHA-256 of the full string, prefix included', () => {
    // shasum -a 256 of the literal string, computed outside this code.
    expect(hashSyncToken(A_TOKEN)).toBe(
      '2e10ab0b15c006291982523abcf9acb202ba495f119b3d887926b9f78a9d3965',
    )
  })
})

describe('parseBearerSyncToken', () => {
  it('returns the token from an exact "Bearer wsync_..." header', () => {
    expect(parseBearerSyncToken(`Bearer ${A_TOKEN}`)).toBe(A_TOKEN)
  })

  it.each([
    ['no header', null],
    ['an empty header', ''],
    ['the JWT scheme', `JWT ${A_TOKEN}`],
    ['a lowercase scheme', `bearer ${A_TOKEN}`],
    ['two spaces after the scheme', `Bearer  ${A_TOKEN}`],
    ['a trailing space', `Bearer ${A_TOKEN} `],
    ['a token without the prefix', `Bearer ${'A'.repeat(43)}`],
    ['a token one character short', `Bearer wsync_${'A'.repeat(42)}`],
    ['a token one character long', `Bearer wsync_${'A'.repeat(44)}`],
    ['a character outside base64url', `Bearer wsync_${'A'.repeat(42)}+`],
    ['a session JWT', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.c2ln'],
  ])('returns null for %s', (_label, header) => {
    expect(parseBearerSyncToken(header)).toBeNull()
  })
})

describe('parseWeightSample', () => {
  it('normalizes a zoned timestamp to UTC with milliseconds and keeps the weight', () => {
    expect(
      parseWeightSample({ recordedAt: '2026-12-24T02:02:11-05:00', weightKg: 81.2 }, NOW),
    ).toEqual({ ok: true, recordedAt: '2026-12-24T07:02:11.000Z', weightKg: 81.2 })
  })

  it('rounds the weight to 6 decimal places, as lbsToKg does', () => {
    expect(
      parseWeightSample({ recordedAt: '2026-12-24T07:02:11.123Z', weightKg: 81.23456789 }, NOW),
    ).toEqual({ ok: true, recordedAt: '2026-12-24T07:02:11.123Z', weightKg: 81.234568 })
  })

  it('accepts the 1500 lb ceiling and a reading inside the 5-minute clock allowance', () => {
    expect(
      parseWeightSample({ recordedAt: '2026-12-24T15:04:59.000Z', weightKg: 680.388555 }, NOW),
    ).toEqual({ ok: true, recordedAt: '2026-12-24T15:04:59.000Z', weightKg: 680.388555 })
  })

  it.each([
    ['a string', 'not an object'],
    ['null', null],
    ['an array', [1, 2]],
  ])('rejects %s as a sample', (_label, raw) => {
    expect(parseWeightSample(raw, NOW)).toEqual({
      ok: false,
      error: 'Each weight sample must be an object.',
    })
  })

  it.each([
    ['a zoneless timestamp', '2026-12-24T07:02:11'],
    ['a date with no time', '2026-12-24'],
    ['a garbage string', 'yesterday'],
    ['a number', 1_766_559_731_000],
    ['a missing value', undefined],
    ['an impossible time', '2026-12-24T25:00:00Z'],
  ])('rejects %s with no recordedAt in the result', (_label, recordedAt) => {
    expect(parseWeightSample({ recordedAt, weightKg: 80 }, NOW)).toEqual({
      ok: false,
      error: 'recordedAt must be an ISO 8601 timestamp with a time zone.',
    })
  })

  it('accepts the 0.1 kg floor the weight-readings collection enforces', () => {
    expect(parseWeightSample({ recordedAt: '2026-12-24T07:02:11Z', weightKg: 0.1 }, NOW)).toEqual(
      { ok: true, recordedAt: '2026-12-24T07:02:11.000Z', weightKg: 0.1 },
    )
  })

  it.each([
    ['zero', 0],
    ['a negative number', -1],
    ['0.1 lb from Health, under the 0.1 kg floor', 0.045359],
    ['just under the 0.1 kg floor', 0.0999999],
    ['a weight that rounds to 0 at 6 decimal places', 1e-7],
    ['more than 1500 lb', 680.388556],
    ['a numeric string', '80'],
    ['infinity', Number.POSITIVE_INFINITY],
    ['NaN', Number.NaN],
    ['a missing value', undefined],
  ])('rejects %s as a weight and keeps the normalized recordedAt', (_label, weightKg) => {
    expect(
      parseWeightSample({ recordedAt: '2026-12-24T07:02:11Z', weightKg }, NOW),
    ).toEqual({
      ok: false,
      recordedAt: '2026-12-24T07:02:11.000Z',
      error: 'weightKg must be at least 0.1 and at most 680.388555.',
    })
  })

  it('rejects a reading more than 5 minutes in the future', () => {
    expect(
      parseWeightSample({ recordedAt: '2026-12-24T15:05:00.001Z', weightKg: 80 }, NOW),
    ).toEqual({
      ok: false,
      recordedAt: '2026-12-24T15:05:00.001Z',
      error: "recordedAt can't be more than 5 minutes in the future.",
    })
  })

  it.each([
    ['year 0000', '0000-01-01T00:00:00Z'],
    ['an offset that rolls UTC back into year 0000', '0001-01-01T00:00:00+05:00'],
    ['Feb 30', '2026-02-30T07:00:00Z'],
    ['hour 24', '2026-12-24T24:00:00Z'],
  ])('rejects %s as recordedAt', (_label, recordedAt) => {
    expect(parseWeightSample({ recordedAt, weightKg: 80 }, NOW)).toEqual({
      ok: false,
      error: 'recordedAt must be an ISO 8601 timestamp with a time zone.',
    })
  })

  it('accepts Feb 29 in a leap year and rejects it in a non-leap year', () => {
    expect(parseWeightSample({ recordedAt: '2024-02-29T07:00:00Z', weightKg: 80 }, NOW)).toEqual({
      ok: true,
      recordedAt: '2024-02-29T07:00:00.000Z',
      weightKg: 80,
    })
    expect(parseWeightSample({ recordedAt: '2026-02-29T07:00:00Z', weightKg: 80 }, NOW)).toEqual({
      ok: false,
      error: 'recordedAt must be an ISO 8601 timestamp with a time zone.',
    })
  })
})

describe('isCalendarDateString', () => {
  it('accepts real YYYY-MM-DD calendar dates including leap days', () => {
    expect(isCalendarDateString('2026-12-24')).toBe(true)
    expect(isCalendarDateString('2024-02-29')).toBe(true)
  })

  it.each([
    ['Feb 30', '2026-02-30'],
    ['Feb 29 in a non-leap year', '2026-02-29'],
    ['year 0000', '0000-01-01'],
    ['month 13', '2026-13-01'],
    ['a timestamp', '2026-12-24T00:00:00Z'],
    ['a non-string', 20261224],
  ])('rejects %s', (_label, value) => {
    expect(isCalendarDateString(value)).toBe(false)
  })
})

describe('parseTimeZone', () => {
  it.each([
    'America/New_York',
    'America/Los_Angeles',
    'Asia/Tokyo',
    'Asia/Kolkata',
    'Europe/Kyiv',
    'America/Indiana/Indianapolis',
    'UTC',
    'GMT',
    'Etc/UTC',
  ])('accepts valid IANA time zone %s and preserves the caller name', (tz) => {
    const parsed = parseTimeZone(tz)
    expect(parsed).not.toBeNull()
    expect(parsed!.timeZone).toBe(tz)
    expect(parsed!.canonicalTimeZone.length).toBeGreaterThan(0)
  })

  it.each([
    ['a raw positive offset', '+05:00'],
    ['a raw negative offset', '-05:00'],
    ['a legacy non-DST abbreviation', 'EST'],
    ['an unknown IANA zone', 'Invalid/Zone'],
    ['an empty string', ''],
    ['a whitespace string', '   '],
    ['a padded valid zone', ' America/New_York '],
    ['null', null],
    ['a number', 5],
  ])('rejects %s', (_label, value) => {
    expect(parseTimeZone(value)).toBeNull()
  })
})

describe('parseDailyTotalSample', () => {
  it('cuts dayStart in the given east-of-UTC, west-of-UTC, and UTC zones', () => {
    const tokyo = parseTimeZone('Asia/Tokyo')!.canonicalTimeZone
    const newYork = parseTimeZone('America/New_York')!.canonicalTimeZone
    const utc = parseTimeZone('UTC')!.canonicalTimeZone

    // 2026-12-23T15:00:00Z is midnight Dec 24 in Tokyo, Dec 23 in UTC.
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-23T15:00:00.000Z', activeEnergyKcal: 420.5, steps: 8412 },
        tokyo,
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-12-24', activeEnergyKcal: 420.5, steps: 8412 })

    // 2026-12-25T03:30:00Z is 10:30 PM Dec 24 in New York, Dec 25 in UTC.
    const nyNow = new Date('2026-12-25T04:00:00.000Z')
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-25T03:30:00.000Z', activeEnergyKcal: 310, steps: 5000 },
        newYork,
        nyNow,
      ),
    ).toEqual({ ok: true, date: '2026-12-24', activeEnergyKcal: 310, steps: 5000 })

    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-25T03:30:00.000Z', activeEnergyKcal: 310, steps: 5000 },
        utc,
        nyNow,
      ),
    ).toEqual({ ok: true, date: '2026-12-25', activeEnergyKcal: 310, steps: 5000 })
  })

  it('files an offset-bearing dayStart under its own local date regardless of the server tzdata', () => {
    const havana = parseTimeZone('America/Havana')!.canonicalTimeZone
    const newYork = parseTimeZone('America/New_York')!.canonicalTimeZone
    const afterHavanaShift = new Date('2026-12-26T12:00:00.000Z')

    expect(
      parseDailyTotalSample(
        { dayStart: '2026-11-02T00:00:00.000-04:00', steps: 1 },
        havana,
        afterHavanaShift,
      ),
    ).toEqual({ ok: true, date: '2026-11-02', steps: 1 })

    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-25T00:00:00.000-05:00', steps: 1 },
        newYork,
        NOW,
      ),
    ).toEqual({ ok: false, date: '2026-12-25', error: "dayStart can't be in the future." })
  })

  it('cuts days cleanly across spring-forward (23h) and fall-back (25h) DST transitions', () => {
    const newYork = parseTimeZone('America/New_York')!.canonicalTimeZone
    // 2026-03-08 is US spring-forward (EST -05 -> EDT -04).
    // 05:00Z is midnight start of Mar 8; 04:00Z on Mar 9 is midnight start of Mar 9.
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-03-08T05:00:00.000Z', steps: 1000 },
        newYork,
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-03-08', steps: 1000 })
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-03-09T04:00:00.000Z', steps: 2000 },
        newYork,
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-03-09', steps: 2000 })

    // 2026-11-01 is US fall-back (EDT -04 -> EST -05).
    // 04:00Z is midnight start of Nov 1; 04:30Z on Nov 2 is still 11:30 PM Nov 1 EST.
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-11-01T04:00:00.000Z', steps: 3000 },
        newYork,
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-11-01', steps: 3000 })
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-11-02T04:30:00.000Z', steps: 3500 },
        newYork,
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-11-01', steps: 3500 })
  })

  it('enforces the future-day cutoff in the batch time zone with a 5-minute clock allowance', () => {
    const tokyo = parseTimeZone('Asia/Tokyo')!.canonicalTimeZone
    // At 2026-12-24T14:56:00Z, Tokyo is 23:56 Dec 24; +5 min is 00:01 Dec 25 JST.
    const fourMinBeforeTokyoMidnight = new Date('2026-12-24T14:56:00.000Z')
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-24T15:00:00.000Z', steps: 10 },
        tokyo,
        fourMinBeforeTokyoMidnight,
      ),
    ).toEqual({ ok: true, date: '2026-12-25', steps: 10 })

    // At 2026-12-24T14:54:00Z, Tokyo +5 min is 23:59 Dec 24 JST, so Dec 25 JST is rejected.
    const sixMinBeforeTokyoMidnight = new Date('2026-12-24T14:54:00.000Z')
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-24T15:00:00.000Z', steps: 10 },
        tokyo,
        sixMinBeforeTokyoMidnight,
      ),
    ).toEqual({ ok: false, date: '2026-12-25', error: "dayStart can't be in the future." })

    // At 2026-12-24T15:00:00Z, Tokyo is already Dec 25, while UTC is still Dec 24.
    expect(
      parseDailyTotalSample({ dayStart: '2026-12-24T15:00:00.000Z', steps: 10 }, tokyo, NOW),
    ).toEqual({ ok: true, date: '2026-12-25', steps: 10 })
    expect(
      parseDailyTotalSample({ dayStart: '2026-12-25T00:00:00.000Z', steps: 10 }, 'UTC', NOW),
    ).toEqual({ ok: false, date: '2026-12-25', error: "dayStart can't be in the future." })
  })

  it('rounds activeEnergyKcal to 2 decimal places, normalizes -0, and accepts zero and single-metric items', () => {
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-24T05:00:00.000Z', activeEnergyKcal: 420.556, steps: 0 },
        'UTC',
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-12-24', activeEnergyKcal: 420.56, steps: 0 })

    const zeroEnergy = parseDailyTotalSample(
      { dayStart: '2026-12-24T05:00:00.000Z', activeEnergyKcal: -0 },
      'UTC',
      NOW,
    )
    expect(zeroEnergy).toEqual({ ok: true, date: '2026-12-24', activeEnergyKcal: 0 })
    if (zeroEnergy.ok) expect(Object.is(zeroEnergy.activeEnergyKcal, -0)).toBe(false)

    expect(
      parseDailyTotalSample({ dayStart: '2026-12-24T05:00:00.000Z', steps: 500_000 }, 'UTC', NOW),
    ).toEqual({ ok: true, date: '2026-12-24', steps: 500_000 })

    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-24T05:00:00.000Z', activeEnergyKcal: 50_000 },
        'UTC',
        NOW,
      ),
    ).toEqual({ ok: true, date: '2026-12-24', activeEnergyKcal: 50_000 })
  })

  it.each([
    ['a string', 'bad'],
    ['null', null],
    ['an array', []],
  ])('rejects %s as an item', (_label, raw) => {
    expect(parseDailyTotalSample(raw, 'UTC', NOW)).toEqual({
      ok: false,
      error: 'Each daily total must be an object.',
    })
  })

  it.each([
    ['a zoneless timestamp', '2026-12-24T05:00:00'],
    ['a date with no time', '2026-12-24'],
    ['Feb 30', '2026-02-30T05:00:00Z'],
    ['year 0000', '0000-01-01T00:00:00Z'],
    ['missing dayStart', undefined],
  ])('rejects %s with no date in the result', (_label, dayStart) => {
    expect(parseDailyTotalSample({ dayStart, steps: 100 }, 'UTC', NOW)).toEqual({
      ok: false,
      error: 'dayStart must be an ISO 8601 timestamp with a time zone.',
    })
  })

  it('rejects an item with neither activeEnergyKcal nor steps', () => {
    expect(parseDailyTotalSample({ dayStart: '2026-12-24T05:00:00.000Z' }, 'UTC', NOW)).toEqual({
      ok: false,
      date: '2026-12-24',
      error: 'Provide at least one of activeEnergyKcal or steps.',
    })
  })

  it.each([
    ['negative', -0.01],
    ['above 50000', 50_000.01],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['null', null],
    ['a string', '420'],
  ])('rejects %s as activeEnergyKcal', (_label, activeEnergyKcal) => {
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-24T05:00:00.000Z', activeEnergyKcal, steps: 100 },
        'UTC',
        NOW,
      ),
    ).toEqual({
      ok: false,
      date: '2026-12-24',
      error: 'activeEnergyKcal must be a number between 0 and 50000.',
    })
  })

  it.each([
    ['negative', -1],
    ['fractional', 12.5],
    ['above 500000', 500_001],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['null', null],
    ['a string', '1000'],
  ])('rejects %s as steps', (_label, steps) => {
    expect(
      parseDailyTotalSample(
        { dayStart: '2026-12-24T05:00:00.000Z', activeEnergyKcal: 200, steps },
        'UTC',
        NOW,
      ),
    ).toEqual({
      ok: false,
      date: '2026-12-24',
      error: 'steps must be an integer between 0 and 500000.',
    })
  })
})
