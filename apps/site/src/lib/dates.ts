// Human display for the API's YYYY-MM-DD date strings. Day boundaries are the
// household's (the server's), so "today" is passed in and never read from the
// device's clock: a phone in another time zone can be on a different day. Without
// it the date shows plain, which is true anywhere.
export const humanDate = (dateString: string, today: string | null): string => {
  const [year, month, day] = dateString.split('-').map(Number)
  if (!year || !month || !day) return dateString
  if (today) {
    const daysAgo = (Date.parse(today) - Date.parse(dateString)) / 86_400_000
    if (daysAgo === 0) return 'today'
    if (daysAgo === 1) return 'yesterday'
  }
  return new Date(year, month - 1, day).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

const deviceDay = (at: Date): string =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`

// Display for a full ISO timestamp, which is what `createdAt` is. Separate from
// humanDate because that one takes a YYYY-MM-DD string and would read the "T" as
// part of the day number. The clock time is the device's, so its day is too.
export const humanTimestamp = (iso: string): string => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${humanDate(deviceDay(at), deviceDay(new Date()))} at ${time}`
}
