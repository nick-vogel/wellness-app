// Human display for the API's YYYY-MM-DD date strings. Display-only: day
// boundaries stay household-timezone business (the server's); this just
// renders a stored date string in friendly form on the device.
export const humanDate = (dateString: string): string => {
  const [year, month, day] = dateString.split('-').map(Number)
  if (!year || !month || !day) return dateString
  const date = new Date(year, month - 1, day)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diffDays = Math.round((today.getTime() - date.getTime()) / 86_400_000)
  if (diffDays === 0) return 'today'
  if (diffDays === 1) return 'yesterday'
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

// Display for a full ISO timestamp, which is what `createdAt` is. Separate from
// humanDate because that one takes a YYYY-MM-DD string and would read the "T" as
// part of the day number.
export const humanTimestamp = (iso: string): string => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const day = humanDate(
    `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`,
  )
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${day} at ${time}`
}
