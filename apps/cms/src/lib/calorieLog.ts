import type { CheckOff, User } from '@/payload-types'

// Anything but an explicit 'calories' is macros: a null or missing mode (a row
// written before wellness#50, or a partial user object) keeps today's day.
export const isCaloriesOnly = (user: Pick<User, 'trackingMode'>): boolean =>
  user.trackingMode === 'calories'

/**
 * The rows a calories-only day shows (wellness#50): checked rows only, in the
 * order they were added. Unchecked plan rows stay in the database, hidden, so a
 * switch back to macros finds the plan as it was.
 *
 * Ordered by id, a serial: it is creation order and never moves when a row is
 * edited, unlike `updatedAt` or Postgres's physical order (an UPDATE moves the
 * tuple).
 */
export const calorieLogRows = <Row extends Pick<CheckOff, 'id' | 'checked'>>(rows: Row[]): Row[] =>
  rows.filter((row) => row.checked).sort((a, b) => Number(a.id) - Number(b.id))
