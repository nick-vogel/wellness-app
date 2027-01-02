import { dateStringInTz, todayInHousehold } from './day'

// Exact international avoirdupois pound in kilograms (matches Apple HealthKit).
export const KG_PER_POUND = 0.45359237
export const MAX_WEIGHT_LBS = 1500
// The weight-readings collection's field min. The ingest checks it per sample,
// so a value under it is rejected alone instead of failing the whole batch.
export const MIN_WEIGHT_KG = 0.1
export const WEIGHT_WINDOW_DAYS = 90
export const RECENT_AVERAGE_COUNT = 7
export const READINGS_LIST_LIMIT = 30
// Allow 5 minutes of clock skew for a phone clock running slightly fast.
export const FUTURE_RECORDED_AT_ALLOWANCE_MS = 5 * 60 * 1000
export const BAD_TIME_REFUSAL = 'Check the date and time. The year must be 1900 or later.'
export const SAME_TIME_REFUSAL =
  'You already have a weight at that date and time, so nothing was changed.'

export type WeightSource = 'manual' | 'apple-health'

export type RawWeightReading = {
  id: number
  recordedAt: string
  weightKg: number
  source: WeightSource
}

export type WeightReadingItem = {
  id: number
  recordedAt: string
  day: string
  weightLbs: number
  weightInputLbs: string
  source: WeightSource
  isDaysFirst: boolean
}

export type RecentAverageSummary = {
  averageLbs: number | null
  count: number
  spanDays: number | null
  label: string | null
}

export type Change90dSummary = {
  deltaLbs: number | null
  fromDay: string | null
  toDay: string | null
  fromLbs: number | null
  toLbs: number | null
  countInWindow: number
}

export type WeightChartPoint = {
  day: string
  weightLbs: number
}

export type WeightChartData = {
  windowStartDay: string
  windowEndDay: string
  points: WeightChartPoint[]
}

export type WeightSummary = {
  recentAverage: RecentAverageSummary
  change90d: Change90dSummary
  chart: WeightChartData
  readings: WeightReadingItem[]
}

export type ChartTick = {
  value: number
  y: number
  label: string
}

export type ChartXTick = {
  day: string
  x: number
  label: string
}

export type ChartPointLayout = {
  day: string
  weightLbs: number
  x: number
  y: number
  label: string
}

export type ChartLayout = {
  width: number
  height: number
  plotLeft: number
  plotRight: number
  plotTop: number
  plotBottom: number
  yTicks: ChartTick[]
  xTicks: ChartXTick[]
  points: ChartPointLayout[]
  latestPoint: ChartPointLayout | null
}

const MS_PER_DAY = 86_400_000

const parseDayUtcMs = (day: string): number => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) throw new Error(`Invalid calendar day: ${day}`)
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

// 6 decimal places gives 0.001 g resolution, so every 1-dp and 2-dp pound input
// round-trips through kgToLbsInput with zero drift.
export const lbsToKg = (lbs: number): number => {
  if (!Number.isFinite(lbs) || lbs <= 0 || lbs > MAX_WEIGHT_LBS) {
    throw new Error(`Weight must be greater than 0 and at most ${MAX_WEIGHT_LBS} lb.`)
  }
  return Math.round(lbs * KG_PER_POUND * 1e6) / 1e6
}

export const kgToLbsDisplay = (kg: number): number => Math.round((kg / KG_PER_POUND) * 10) / 10

export const kgToLbsInput = (kg: number): string => {
  const rounded = Math.round((kg / KG_PER_POUND) * 100) / 100
  return rounded.toFixed(2).replace(/\.?0+$/, '')
}

export const parseWeightLbsInput = (text: string): number | null => {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0 || value > MAX_WEIGHT_LBS) return null
  return value
}

export const daysBetween = (startDay: string, endDay: string): number =>
  Math.round((parseDayUtcMs(endDay) - parseDayUtcMs(startDay)) / MS_PER_DAY)

export const subtractDays = (day: string, days: number): string => {
  const d = new Date(parseDayUtcMs(day) - days * MS_PER_DAY)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dom = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${dom}`
}

const shortDayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

export const formatShortDay = (day: string): string =>
  shortDayFormatter.format(new Date(parseDayUtcMs(day)))

export const formatReadingTimestamp = (recordedAt: string, tz: string): string => {
  const formatted = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz,
  }).format(new Date(recordedAt))
  // Normalize narrow/non-breaking spaces ICU inserts before AM/PM.
  return formatted.replace(/[\u00a0\u202f]/g, ' ')
}

/** Null for an invalid time, or one before 1900: a mistyped year, which the day math cannot read. */
export const parseTimestampIso = (value: unknown): string | null => {
  const isText = typeof value === 'string' && value.trim() !== ''
  if (!isText && !(value instanceof Date)) return null
  const parsed = new Date(value)
  return parsed.getUTCFullYear() >= 1900 ? parsed.toISOString() : null
}

const wallClockParts = (instant: Date, tz: string) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  }
}

export const isoToHouseholdDateTime = (iso: string, tz: string): string => {
  const p = wallClockParts(new Date(iso), tz)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

export const householdDateTimeToIso = (localValue: string, tz: string): string | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localValue.trim())
  if (!match) return null
  const [, y, m, d, hh, mm] = match
  // `Date.UTC` reads the years 0 to 99 as 1900 to 1999, so a year typed as 26 would pass.
  if (Number(y) < 1900) return null
  const targetUtc = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm))

  const offsetAt = (ms: number): number => {
    const p = wallClockParts(new Date(ms), tz)
    const wallMs = Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute),
    )
    return wallMs - ms
  }

  // Two passes resolve wall times near a DST transition where the initial UTC
  // guess falls on the other side of the offset change.
  const firstGuess = targetUtc - offsetAt(targetUtc)
  const resolved = targetUtc - offsetAt(firstGuess)
  return new Date(resolved).toISOString()
}

const compareAsc = (
  a: { timeMs: number; id: number },
  b: { timeMs: number; id: number },
): number => a.timeMs - b.timeMs || a.id - b.id

/** The first reading of each day, oldest day first. */
export const firstWeightPerDay = (
  docs: readonly RawWeightReading[],
  timezone: string,
): { day: string; id: number; weightKg: number }[] => {
  const byDay = new Map<string, { timeMs: number; id: number; weightKg: number }>()
  for (const { id, recordedAt, weightKg } of docs) {
    const instant = new Date(recordedAt)
    const day = dateStringInTz(instant, timezone)
    const reading = { timeMs: instant.getTime(), id, weightKg }
    const first = byDay.get(day)
    if (!first || compareAsc(reading, first) < 0) byDay.set(day, reading)
  }
  return [...byDay.keys()].sort().map((day) => {
    const { id, weightKg } = byDay.get(day)!
    return { day, id, weightKg }
  })
}

export const summarizeWeightReadings = (
  docs: readonly RawWeightReading[],
  timezone: string,
  now: Date = new Date(),
): WeightSummary => {
  const today = todayInHousehold(timezone, now)
  const windowStartDay = subtractDays(today, WEIGHT_WINDOW_DAYS)

  const dailyWeights = firstWeightPerDay(docs, timezone)
  const daysFirstIds = new Set(dailyWeights.map(({ id }) => id))

  const dailyWeightsUpToToday = dailyWeights.filter((d) => d.day <= today)

  let recentAverage: RecentAverageSummary
  if (dailyWeightsUpToToday.length === 0) {
    recentAverage = { averageLbs: null, count: 0, spanDays: null, label: null }
  } else {
    const slice = dailyWeightsUpToToday.slice(-RECENT_AVERAGE_COUNT)
    const meanKg = slice.reduce((sum, item) => sum + item.weightKg, 0) / slice.length
    const averageLbs = kgToLbsDisplay(meanKg)
    const count = slice.length
    const spanDays = daysBetween(slice[0]!.day, slice[slice.length - 1]!.day) + 1
    const label =
      count === 1 ? '1 weigh-in' : `last ${count} weigh-ins, over ${spanDays} days`
    recentAverage = { averageLbs, count, spanDays, label }
  }

  const inWindow = dailyWeightsUpToToday.filter((d) => d.day >= windowStartDay)
  let change90d: Change90dSummary
  if (inWindow.length === 0) {
    change90d = {
      deltaLbs: null,
      fromDay: null,
      toDay: null,
      fromLbs: null,
      toLbs: null,
      countInWindow: 0,
    }
  } else if (inWindow.length === 1) {
    const only = inWindow[0]!
    const lbs = kgToLbsDisplay(only.weightKg)
    change90d = {
      deltaLbs: null,
      fromDay: only.day,
      toDay: only.day,
      fromLbs: lbs,
      toLbs: lbs,
      countInWindow: 1,
    }
  } else {
    const earliest = inWindow[0]!
    const latest = inWindow[inWindow.length - 1]!
    const rawDelta = Math.round(((latest.weightKg - earliest.weightKg) / KG_PER_POUND) * 10) / 10
    const deltaLbs = Object.is(rawDelta, -0) ? 0 : rawDelta
    change90d = {
      deltaLbs,
      fromDay: earliest.day,
      toDay: latest.day,
      fromLbs: kgToLbsDisplay(earliest.weightKg),
      toLbs: kgToLbsDisplay(latest.weightKg),
      countInWindow: inWindow.length,
    }
  }

  const chart: WeightChartData = {
    windowStartDay,
    windowEndDay: today,
    points: inWindow.map((d) => ({
      day: d.day,
      weightLbs: kgToLbsDisplay(d.weightKg),
    })),
  }

  const readings: WeightReadingItem[] = docs
    .map((doc) => ({ ...doc, timeMs: new Date(doc.recordedAt).getTime() }))
    .sort((a, b) => compareAsc(b, a))
    .slice(0, READINGS_LIST_LIMIT)
    .map((item) => ({
      id: item.id,
      recordedAt: item.recordedAt,
      day: dateStringInTz(new Date(item.recordedAt), timezone),
      weightLbs: kgToLbsDisplay(item.weightKg),
      weightInputLbs: kgToLbsInput(item.weightKg),
      source: item.source,
      isDaysFirst: daysFirstIds.has(item.id),
    }))

  return { recentAverage, change90d, chart, readings }
}

const niceStep = (rawStep: number): number => {
  if (rawStep <= 0.5) return 0.5
  if (rawStep <= 1) return 1
  if (rawStep <= 2) return 2
  if (rawStep <= 5) return 5
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const normalized = rawStep / magnitude
  if (normalized <= 1) return magnitude
  if (normalized <= 2) return 2 * magnitude
  if (normalized <= 5) return 5 * magnitude
  return 10 * magnitude
}

export const buildChartLayout = (
  chart: WeightChartData,
  width = 340,
  height = 190,
): ChartLayout => {
  const plotLeft = 36
  const plotRight = width - 44
  const plotTop = 14
  const plotBottom = height - 30
  const plotWidth = plotRight - plotLeft
  const plotHeight = plotBottom - plotTop

  const totalSpanDays = Math.max(1, daysBetween(chart.windowStartDay, chart.windowEndDay))
  const xForDay = (day: string): number => {
    const offset = daysBetween(chart.windowStartDay, day)
    const clamped = Math.max(0, Math.min(totalSpanDays, offset))
    return plotLeft + (clamped / totalSpanDays) * plotWidth
  }

  const xTickOffsets = [90, 60, 30, 0]
  const xTicks: ChartXTick[] = xTickOffsets.map((daysAgo) => {
    const day = subtractDays(chart.windowEndDay, daysAgo)
    return { day, x: xForDay(day), label: formatShortDay(day) }
  })

  if (chart.points.length === 0) {
    return {
      width,
      height,
      plotLeft,
      plotRight,
      plotTop,
      plotBottom,
      yTicks: [],
      xTicks,
      points: [],
      latestPoint: null,
    }
  }

  const values = chart.points.map((p) => p.weightLbs)
  const rawMin = Math.min(...values)
  const rawMax = Math.max(...values)

  // Guarantee at least a 2 lb Y span so a single reading or flat line never
  // collapses the scale or divides by zero.
  const paddedMin = rawMax - rawMin < 2 ? Math.floor((rawMin + rawMax) / 2 - 1) : Math.floor(rawMin - 0.5)
  const paddedMax = rawMax - rawMin < 2 ? Math.ceil((rawMin + rawMax) / 2 + 1) : Math.ceil(rawMax + 0.5)

  const step = niceStep((paddedMax - paddedMin) / 4)
  const yMin = Math.floor(paddedMin / step) * step
  const yMax = Math.max(yMin + 2, Math.ceil(paddedMax / step) * step)

  const yForValue = (v: number): number =>
    plotBottom - ((v - yMin) / (yMax - yMin)) * plotHeight

  const yTicks: ChartTick[] = []
  for (let v = yMin; v <= yMax + step * 1e-6; v += step) {
    const rounded = Math.round(v * 10) / 10
    yTicks.push({
      value: rounded,
      y: yForValue(rounded),
      label: Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1),
    })
  }

  const points: ChartPointLayout[] = chart.points.map((p) => ({
    day: p.day,
    weightLbs: p.weightLbs,
    x: xForDay(p.day),
    y: yForValue(p.weightLbs),
    label: formatShortDay(p.day),
  }))

  return {
    width,
    height,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    yTicks,
    xTicks,
    points,
    latestPoint: points[points.length - 1],
  }
}
