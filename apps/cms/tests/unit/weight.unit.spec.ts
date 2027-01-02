import { describe, expect, it } from 'vitest'

import {
  KG_PER_POUND,
  buildChartLayout,
  daysBetween,
  formatReadingTimestamp,
  formatShortDay,
  householdDateTimeToIso,
  isoToHouseholdDateTime,
  kgToLbsDisplay,
  kgToLbsInput,
  lbsToKg,
  parseWeightLbsInput,
  subtractDays,
  summarizeWeightReadings,
  type RawWeightReading,
} from '@/lib/weight'

// Pure weight math and summary rules (wellness#53). Every expected number is
// worked out from the fixtures directly, never recomputed through the helpers
// under test.
//
// Not covered here: the unit vitest config runs `environment: 'node'`, so the
// rendered SVG, header layout and /weight page interactions are proven only by
// tests/e2e/weight.e2e.spec.ts under `pnpm test:e2e` in apps/cms (a local gate
// CI does not run).

const TZ = 'America/New_York'

const reading = (
  id: number,
  recordedAt: string,
  lbs: number,
  source: 'manual' | 'apple-health' = 'manual',
): RawWeightReading => ({
  id,
  recordedAt,
  weightKg: Math.round(lbs * 0.45359237 * 1e6) / 1e6,
  source,
})

describe('unit conversion (lbs <-> kg)', () => {
  it('converts pounds to kilograms using the exact avoirdupois factor at 6 decimal places', () => {
    expect(KG_PER_POUND).toBe(0.45359237)
    expect(lbsToKg(100)).toBe(45.359237)
    expect(lbsToKg(175.4)).toBe(79.560102)
  })

  it('rejects non-finite, zero, negative, and absurdly large pound inputs', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1500.01]) {
      expect(() => lbsToKg(bad)).toThrow()
    }
    expect(lbsToKg(1500)).toBe(680.388555)
  })

  it('displays kilograms in pounds rounded to one decimal place', () => {
    expect(kgToLbsDisplay(45.359237)).toBe(100)
    expect(kgToLbsDisplay(79.560102)).toBe(175.4)
    expect(kgToLbsDisplay(80)).toBe(176.4)
  })

  it('prefills edit inputs to at most two decimal places with trailing zeros stripped', () => {
    expect(kgToLbsInput(lbsToKg(175))).toBe('175')
    expect(kgToLbsInput(lbsToKg(175.4))).toBe('175.4')
    expect(kgToLbsInput(lbsToKg(175.45))).toBe('175.45')
  })

  it('round-trips every 1-dp and 2-dp pound value with zero drift', () => {
    const samples = [50, 100.1, 123.45, 162.8, 175.05, 199.99, 250.5, 312.34, 999.95, 1500]
    for (const lbs of samples) {
      const kg = lbsToKg(lbs)
      const editText = kgToLbsInput(kg)
      expect(Number(editText)).toBe(lbs)
      expect(lbsToKg(Number(editText))).toBe(kg)
    }
  })

  it('parses valid numeric strings and rejects empty or out-of-range input text', () => {
    expect(parseWeightLbsInput('165.4')).toBe(165.4)
    expect(parseWeightLbsInput('  165  ')).toBe(165)
    expect(parseWeightLbsInput('')).toBeNull()
    expect(parseWeightLbsInput('   ')).toBeNull()
    expect(parseWeightLbsInput('0')).toBeNull()
    expect(parseWeightLbsInput('-10')).toBeNull()
    expect(parseWeightLbsInput('1501')).toBeNull()
    expect(parseWeightLbsInput('abc')).toBeNull()
  })
})

describe('calendar-day and household-timezone helpers', () => {
  it('computes calendar day differences across DST transitions without off-by-one errors', () => {
    // 2026-03-08 is US spring-forward; 2026-11-01 is US fall-back.
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2)
    expect(daysBetween('2026-10-31', '2026-11-02')).toBe(2)
    expect(subtractDays('2026-03-09', 2)).toBe('2026-03-07')
    expect(subtractDays('2026-11-02', 2)).toBe('2026-10-31')
    expect(subtractDays('2026-12-24', 90)).toBe('2026-09-25')
  })

  it('formats short calendar dates and reading timestamps in the household timezone', () => {
    expect(formatShortDay('2026-09-25')).toBe('Sep 25')
    expect(formatShortDay('2026-12-24')).toBe('Dec 24')
    // 2026-12-24T12:15:00Z is 7:15 AM EST in America/New_York.
    expect(formatReadingTimestamp('2026-12-24T12:15:00.000Z', TZ)).toBe('Dec 24, 7:15 AM')
  })

  it('round-trips datetime-local strings in the household timezone across standard and daylight time', () => {
    const winterIso = '2026-12-24T12:15:00.000Z'
    const winterLocal = isoToHouseholdDateTime(winterIso, TZ)
    expect(winterLocal).toBe('2026-12-24T07:15')
    expect(householdDateTimeToIso(winterLocal, TZ)).toBe(winterIso)

    const summerIso = '2026-07-15T11:30:00.000Z'
    const summerLocal = isoToHouseholdDateTime(summerIso, TZ)
    expect(summerLocal).toBe('2026-07-15T07:30')
    expect(householdDateTimeToIso(summerLocal, TZ)).toBe(summerIso)

    expect(householdDateTimeToIso('not-a-date', TZ)).toBeNull()
    // What a date field holds when the year is typed as 26. `Date.UTC` reads it as 1926.
    expect(householdDateTimeToIso('0026-12-20T08:00', TZ)).toBeNull()
  })
})

describe('summarizeWeightReadings: daily grouping and canonical first reading', () => {
  it('groups by household timezone day rather than UTC day', () => {
    // 2026-12-24T02:00:00Z is Dec 23 9:00 PM EST (Dec 23 in household TZ).
    // 2026-12-24T12:00:00Z is Dec 24 7:00 AM EST (Dec 24 in household TZ).
    const summary = summarizeWeightReadings(
      [
        reading(1, '2026-12-24T02:00:00.000Z', 162),
        reading(2, '2026-12-24T12:00:00.000Z', 160),
      ],
      TZ,
      new Date('2026-12-24T15:00:00.000Z'),
    )
    expect(summary.recentAverage.count).toBe(2)
    expect(summary.recentAverage.averageLbs).toBe(161)
    expect(summary.recentAverage.spanDays).toBe(2)
    expect(summary.chart.points.map((p) => p.day)).toEqual(['2026-12-23', '2026-12-24'])
  })

  it('uses only the earliest reading on a household day for average, change, and chart while listing all readings', () => {
    const summary = summarizeWeightReadings(
      [
        reading(1, '2026-12-20T12:00:00.000Z', 160),
        reading(2, '2026-12-24T12:00:00.000Z', 158, 'apple-health'),
        reading(3, '2026-12-24T23:00:00.000Z', 164, 'manual'),
      ],
      TZ,
      new Date('2026-12-24T23:30:00.000Z'),
    )
    // Average of 160 and 158 is 159 (not skewed by the evening 164 reading).
    expect(summary.recentAverage.averageLbs).toBe(159)
    expect(summary.recentAverage.count).toBe(2)
    expect(summary.change90d.deltaLbs).toBe(-2)
    expect(summary.chart.points).toEqual([
      { day: '2026-12-20', weightLbs: 160 },
      { day: '2026-12-24', weightLbs: 158 },
    ])
    // Readings list is newest first and flags the evening reading as not the day's first.
    expect(summary.readings.map((r) => ({ id: r.id, isDaysFirst: r.isDaysFirst }))).toEqual([
      { id: 3, isDaysFirst: false },
      { id: 2, isDaysFirst: true },
      { id: 1, isDaysFirst: true },
    ])
  })

  it('breaks identical-timestamp ties on the same day by lowest id ascending', () => {
    const summary = summarizeWeightReadings(
      [
        reading(9, '2026-12-24T12:00:00.000Z', 170, 'manual'),
        reading(4, '2026-12-24T12:00:00.000Z', 166, 'apple-health'),
      ],
      TZ,
      new Date('2026-12-24T15:00:00.000Z'),
    )
    expect(summary.recentAverage.averageLbs).toBe(166)
    expect(summary.readings.map((r) => ({ id: r.id, isDaysFirst: r.isDaysFirst }))).toEqual([
      { id: 9, isDaysFirst: false },
      { id: 4, isDaysFirst: true },
    ])
  })
})

describe('summarizeWeightReadings: recentAverage and change90d across 0, 1, <7, 7+, and sparse history', () => {
  const now = new Date('2026-12-24T15:00:00.000Z')

  it('returns empty states when there are no readings', () => {
    const summary = summarizeWeightReadings([], TZ, now)
    expect(summary.recentAverage).toEqual({
      averageLbs: null,
      count: 0,
      spanDays: null,
      label: null,
    })
    expect(summary.change90d).toEqual({
      deltaLbs: null,
      fromDay: null,
      toDay: null,
      fromLbs: null,
      toLbs: null,
      countInWindow: 0,
    })
    expect(summary.chart.points).toEqual([])
    expect(summary.readings).toEqual([])
  })

  it('handles a single weigh-in without inventing a 0.0 lb 90-day change', () => {
    const summary = summarizeWeightReadings(
      [reading(1, '2026-12-24T12:00:00.000Z', 165.4)],
      TZ,
      now,
    )
    expect(summary.recentAverage).toEqual({
      averageLbs: 165.4,
      count: 1,
      spanDays: 1,
      label: '1 weigh-in',
    })
    expect(summary.change90d).toEqual({
      deltaLbs: null,
      fromDay: '2026-12-24',
      toDay: '2026-12-24',
      fromLbs: 165.4,
      toLbs: 165.4,
      countInWindow: 1,
    })
  })

  it('averages fewer than 7 weigh-ins and labels the actual count and inclusive day span', () => {
    const summary = summarizeWeightReadings(
      [
        reading(1, '2026-12-10T12:00:00.000Z', 162),
        reading(2, '2026-12-14T12:00:00.000Z', 160),
        reading(3, '2026-12-18T12:00:00.000Z', 158),
      ],
      TZ,
      now,
    )
    // Dec 10 to Dec 18 inclusive is 9 days.
    expect(summary.recentAverage).toEqual({
      averageLbs: 160,
      count: 3,
      spanDays: 9,
      label: 'last 3 weigh-ins, over 9 days',
    })
    expect(summary.change90d).toEqual({
      deltaLbs: -4,
      fromDay: '2026-12-10',
      toDay: '2026-12-18',
      fromLbs: 162,
      toLbs: 158,
      countInWindow: 3,
    })
  })

  it('takes the last 7 weigh-ins even when they span more than 90 days, while change90d stays inside the 90-day window', () => {
    // 8 daily weigh-ins: oldest 2 are before the 90-day cutoff (2026-09-25).
    const docs = [
      reading(1, '2026-07-01T12:00:00.000Z', 180), // excluded from last 7 and 90d
      reading(2, '2026-08-20T12:00:00.000Z', 174), // in last 7, outside 90d
      reading(3, '2026-09-25T12:00:00.000Z', 172), // exact 90d boundary (inclusive)
      reading(4, '2026-10-10T12:00:00.000Z', 170),
      reading(5, '2026-10-25T12:00:00.000Z', 168),
      reading(6, '2026-11-10T12:00:00.000Z', 166),
      reading(7, '2026-12-01T12:00:00.000Z', 164),
      reading(8, '2026-12-24T12:00:00.000Z', 162),
    ]
    const summary = summarizeWeightReadings(docs, TZ, now)
    // Last 7: 174, 172, 170, 168, 166, 164, 162 -> average 168.0
    // Span: 2026-08-20 to 2026-12-24 inclusive -> 126 + 1 = 127 days.
    expect(summary.recentAverage).toEqual({
      averageLbs: 168,
      count: 7,
      spanDays: 127,
      label: 'last 7 weigh-ins, over 127 days',
    })
    // 90-day window is [2026-09-25, 2026-12-24]: 6 weigh-ins from 172 to 162 = -10.0 lb.
    expect(summary.change90d).toEqual({
      deltaLbs: -10,
      fromDay: '2026-09-25',
      toDay: '2026-12-24',
      fromLbs: 172,
      toLbs: 162,
      countInWindow: 6,
    })
    expect(summary.chart.points.map((p) => p.day)).toEqual([
      '2026-09-25',
      '2026-10-10',
      '2026-10-25',
      '2026-11-10',
      '2026-12-01',
      '2026-12-24',
    ])
  })

  it('caps the readings list at the 30 most recent individual readings', () => {
    const docs: RawWeightReading[] = []
    for (let i = 1; i <= 35; i++) {
      const day = String(i <= 31 ? i : i - 31).padStart(2, '0')
      const month = i <= 31 ? '10' : '11'
      docs.push(reading(i, `2026-${month}-${day}T12:00:00.000Z`, 160 + i * 0.1))
    }
    const summary = summarizeWeightReadings(docs, TZ, now)
    expect(summary.readings).toHaveLength(30)
    expect(summary.readings[0]!.id).toBe(35)
    expect(summary.readings[29]!.id).toBe(6)
  })

  it('ignores readings after today in the household timezone for recentAverage', () => {
    const daily180: RawWeightReading[] = [
      reading(1, '2026-12-18T12:00:00.000Z', 180),
      reading(2, '2026-12-19T12:00:00.000Z', 180),
      reading(3, '2026-12-20T12:00:00.000Z', 180),
      reading(4, '2026-12-21T12:00:00.000Z', 180),
      reading(5, '2026-12-22T12:00:00.000Z', 180),
      reading(6, '2026-12-23T12:00:00.000Z', 180),
      reading(7, '2026-12-24T12:00:00.000Z', 180),
    ]

    // Tomorrow's 195 lb reading must not pull the 7 weigh-in average to 182.1.
    const withTomorrow = summarizeWeightReadings(
      [...daily180, reading(8, '2026-12-25T12:00:00.000Z', 195)],
      TZ,
      now,
    )
    expect(withTomorrow.recentAverage).toEqual({
      averageLbs: 180,
      count: 7,
      spanDays: 7,
      label: 'last 7 weigh-ins, over 7 days',
    })

    // A reading a year ahead must not pull the average or stretch the span.
    const withNextYear = summarizeWeightReadings(
      [...daily180, reading(9, '2027-12-24T12:00:00.000Z', 280)],
      TZ,
      now,
    )
    expect(withNextYear.recentAverage).toEqual({
      averageLbs: 180,
      count: 7,
      spanDays: 7,
      label: 'last 7 weigh-ins, over 7 days',
    })

    // Only future readings leaves the average empty.
    const futureOnly = summarizeWeightReadings(
      [reading(10, '2026-12-25T12:00:00.000Z', 195)],
      TZ,
      now,
    )
    expect(futureOnly.recentAverage).toEqual({
      averageLbs: null,
      count: 0,
      spanDays: null,
      label: null,
    })
  })
})

describe('buildChartLayout', () => {
  it('places points linearly by calendar day across 90 days and avoids zero Y span for a single or flat point', () => {
    const single = buildChartLayout(
      {
        windowStartDay: '2026-09-25',
        windowEndDay: '2026-12-24',
        points: [{ day: '2026-11-09', weightLbs: 165 }],
      },
      340,
      190,
    )
    expect(single.points).toHaveLength(1)
    expect(single.latestPoint).toEqual(single.points[0])
    expect(Number.isFinite(single.points[0]!.y)).toBe(true)
    // Nov 9 is 45 days after Sep 25, halfway across the 90-day plot width.
    const midX = (single.plotLeft + single.plotRight) / 2
    expect(single.points[0]!.x).toBeCloseTo(midX, 4)
    expect(single.yTicks.length).toBeGreaterThanOrEqual(3)
    expect(single.yTicks[single.yTicks.length - 1]!.value - single.yTicks[0]!.value).toBeGreaterThanOrEqual(
      2,
    )
  })

  it('returns four calendar-spaced x ticks and positions higher weights higher on screen (smaller y)', () => {
    const layout = buildChartLayout(
      {
        windowStartDay: '2026-09-25',
        windowEndDay: '2026-12-24',
        points: [
          { day: '2026-09-25', weightLbs: 170 },
          { day: '2026-12-24', weightLbs: 162 },
        ],
      },
      340,
      190,
    )
    expect(layout.xTicks).toHaveLength(4)
    expect(layout.xTicks[0]!.label).toBe('Sep 25')
    expect(layout.xTicks[3]!.label).toBe('Dec 24')
    expect(layout.points[0]!.x).toBeCloseTo(layout.plotLeft, 4)
    expect(layout.points[1]!.x).toBeCloseTo(layout.plotRight, 4)
    expect(layout.points[0]!.y).toBeLessThan(layout.points[1]!.y)
  })

  it('returns an empty layout cleanly when there are no points', () => {
    const empty = buildChartLayout(
      {
        windowStartDay: '2026-09-25',
        windowEndDay: '2026-12-24',
        points: [],
      },
      340,
      190,
    )
    expect(empty.points).toEqual([])
    expect(empty.latestPoint).toBeNull()
  })
})
