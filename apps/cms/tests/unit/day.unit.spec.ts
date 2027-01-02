import { describe, it, expect } from 'vitest'

import { dateStringInTz, todayInHousehold, isDateString } from '@/lib/day'

describe('day-boundary helper', () => {
  it('resolves instants straddling midnight in America/New_York', () => {
    // 2026-07-08 23:59 EDT = 2026-07-09 03:59 UTC (UTC date already differs)
    const before = new Date('2026-07-09T03:59:00Z')
    // 2026-07-09 00:01 EDT = 2026-07-09 04:01 UTC
    const after = new Date('2026-07-09T04:01:00Z')
    expect(dateStringInTz(before, 'America/New_York')).toBe('2026-07-08')
    expect(dateStringInTz(after, 'America/New_York')).toBe('2026-07-09')
  })

  it('changes the boundary when the timezone value changes', () => {
    // 02:00 UTC: still "yesterday" in New York, already "today" in UTC and Tokyo.
    const instant = new Date('2026-07-09T02:00:00Z')
    expect(dateStringInTz(instant, 'America/New_York')).toBe('2026-07-08')
    expect(dateStringInTz(instant, 'UTC')).toBe('2026-07-09')
    expect(dateStringInTz(instant, 'Asia/Tokyo')).toBe('2026-07-09')
  })

  it('resolves DST transition days correctly (spring forward)', () => {
    // US DST 2026 starts 2026-03-08 02:00 local. 06:59 UTC = 01:59 EST (still
    // 03-08); 07:01 UTC = 03:01 EDT (03-08, hour skipped, date intact).
    expect(dateStringInTz(new Date('2026-03-08T06:59:00Z'), 'America/New_York')).toBe('2026-03-08')
    expect(dateStringInTz(new Date('2026-03-08T07:01:00Z'), 'America/New_York')).toBe('2026-03-08')
    // The evening before the offset change still lands on 03-07.
    expect(dateStringInTz(new Date('2026-03-08T04:59:00Z'), 'America/New_York')).toBe('2026-03-07')
    // From 03-09 the new offset holds: 04:01 UTC = 00:01 EDT, still 23:01 on 03-08 in EST.
    expect(dateStringInTz(new Date('2026-03-09T04:01:00Z'), 'America/New_York')).toBe('2026-03-09')
  })

  it('resolves DST transition days correctly (fall back)', () => {
    // US DST 2026 ends 2026-11-01 02:00 local; the 1am hour repeats.
    // 05:30 UTC = 01:30 EDT (first pass); 06:30 UTC = 01:30 EST (second pass).
    expect(dateStringInTz(new Date('2026-11-01T05:30:00Z'), 'America/New_York')).toBe('2026-11-01')
    expect(dateStringInTz(new Date('2026-11-01T06:30:00Z'), 'America/New_York')).toBe('2026-11-01')
    // Late evening on 11-01 local does not spill into 11-02.
    expect(dateStringInTz(new Date('2026-11-02T04:59:00Z'), 'America/New_York')).toBe('2026-11-01')
  })

  it('todayInHousehold delegates to the same math', () => {
    const now = new Date('2026-07-09T03:59:00Z')
    expect(todayInHousehold('America/New_York', now)).toBe('2026-07-08')
    expect(todayInHousehold('UTC', now)).toBe('2026-07-09')
  })

  it('throws on an invalid IANA name (corrupt data fails loud)', () => {
    expect(() => dateStringInTz(new Date(), 'Not/AZone')).toThrow()
  })

  it('isDateString takes only a YYYY-MM-DD string', () => {
    expect(isDateString('2026-07-08')).toBe(true)
    expect(isDateString('2026-7-8')).toBe(false)
    expect(isDateString('tomorrow')).toBe(false)
    expect(isDateString(undefined)).toBe(false)
  })
})
