// Seeded readings must land on the household's calendar days, the zone the
// server buckets them in, not on UTC days: from 19:00 to 24:00 in New York
// the UTC date is already tomorrow. Self-contained Intl math, so the seed does
// not depend on the date code it is testing.

type WallClock = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const wallClockIn = (instant: Date, timeZone: string): WallClock => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value)
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  }
}

// How far the zone's wall clock is ahead of UTC at this instant.
const offsetMs = (instant: Date, timeZone: string): number => {
  const w = wallClockIn(instant, timeZone)
  const wallAsUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second)
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000
}

/**
 * The ISO instant of `localHour`:00 on the household day `daysAgo` days before
 * today, both read in `timeZone`. The second offset read settles a daylight
 * saving change between today and that day.
 */
export const householdDaysAgoIso = (
  timeZone: string,
  daysAgo: number,
  localHour: number,
  now: Date = new Date(),
): string => {
  const today = wallClockIn(now, timeZone)
  const wall = Date.UTC(today.year, today.month - 1, today.day - daysAgo, localHour)
  const firstGuess = wall - offsetMs(new Date(wall), timeZone)
  return new Date(wall - offsetMs(new Date(firstGuess), timeZone)).toISOString()
}
