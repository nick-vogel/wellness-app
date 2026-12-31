// Single source of day-boundary math (Decision 2 / plan risk table): every
// YYYY-MM-DD date string in the daily pipeline comes from here, computed in
// the HOUSEHOLD timezone. No other code derives dates, so DST and rollover
// behavior is testable in one place. Device clocks are never consulted.

const formatterCache = new Map<string, Intl.DateTimeFormat>()

const formatterFor = (tz: string): Intl.DateTimeFormat => {
  let formatter = formatterCache.get(tz)
  if (!formatter) {
    // en-CA formats as YYYY-MM-DD directly; Intl throws on an invalid IANA
    // name, which is the validation we want (the global's select only offers
    // valid values, so a throw here means corrupt data, not user error).
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    formatterCache.set(tz, formatter)
  }
  return formatter
}

/** The YYYY-MM-DD date string a given instant falls on in the given zone. */
export const dateStringInTz = (instant: Date, tz: string): string =>
  formatterFor(tz).format(instant)

/** Today's YYYY-MM-DD in the household timezone. */
export const todayInHousehold = (tz: string, now: Date = new Date()): string =>
  dateStringInTz(now, tz)

/** Guard for date strings arriving via query params. */
export const isDateString = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
