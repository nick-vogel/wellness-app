// Shared workout-view helpers: the AC 17 last-session lookup and the
// depth-1 session-log shape, used by the day page, /workouts and
// /workouts/$sessionId.
import type { SessionLog } from '@wellness/types'

import { api } from '@/lib/api'
import { humanDate } from '@/lib/dates'

// A logged session as fetched at depth 1: the generated SessionLog with its
// relationship fields narrowed to the populated shape, so field renames stay
// compile-checked against payload-types.
export type LoggedSession = Omit<
  SessionLog,
  'member' | 'program' | 'programDay' | 'entries' | 'date'
> & {
  // The server-side create hook always sets date; the generated type keeps
  // it optional only because the field itself is.
  date: string
  member: number | { id: number }
  program?: number | { name?: string } | null
  programDay?: number | { name?: string } | null
  entries?: {
    exercise: number | { id: number; name?: string }
    sets?: { reps: number; weight: number }[]
    distance?: number | null
    durationSeconds?: number | null
  }[]
}

/** A logged session as the day page, the workouts list and the history lines get it. */
export type SessionSummary = Omit<LoggedSession, 'member'>

/**
 * A member's newest sessions, without the member: at depth 1 that is their whole
 * record, with its sign-in sessions and passkeys. The related records come with
 * their id and name, which is all that is read from them.
 */
export const newestSessionsPath = (
  memberId: number,
  limit: number,
  where: Record<string, string> = {},
): string =>
  `/session-logs?${new URLSearchParams({
    limit: String(limit),
    depth: '1',
    sort: '-date,-createdAt',
    // Keeps the limit, and leaves out the count of all sessions, which nothing reads.
    pagination: 'false',
    'select[member]': 'false',
    'populate[week-programs][name]': 'true',
    'populate[workout-day-templates][name]': 'true',
    'populate[exercises][name]': 'true',
    'where[member][equals]': String(memberId),
    ...where,
  })}`

// h/m/s form fields <-> canonical seconds (durationSeconds in the API).
export type DurationParts = { h: string; m: string; s: string }

export const emptyDuration: DurationParts = { h: '', m: '', s: '' }

export const partsToSeconds = (parts: DurationParts): number | null => {
  if (parts.h === '' && parts.m === '' && parts.s === '') return null
  return Number(parts.h || 0) * 3600 + Number(parts.m || 0) * 60 + Number(parts.s || 0)
}

export const secondsToParts = (total: number | null | undefined): DurationParts => {
  if (total == null) return { ...emptyDuration }
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = Math.round(total % 60)
  return { h: h > 0 ? String(h) : '', m: String(m), s: String(s) }
}

export const formatDuration = (total: number): string => {
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = Math.round(total % 60)
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

// Display title: a program session is its day template; an ad-hoc cardio
// session is its (first) exercise.
export const sessionTitle = (session: SessionSummary): string => {
  const dayName =
    session.programDay != null && typeof session.programDay === 'object'
      ? session.programDay.name
      : undefined
  if (dayName) return dayName
  const first = session.entries?.[0]?.exercise
  return (typeof first === 'object' && first?.name) || 'Workout'
}

export const cardioSummary = (entry: {
  distance?: number | null
  durationSeconds?: number | null
}): string | null => {
  if (entry.distance == null && entry.durationSeconds == null) return null
  const parts: string[] = []
  if (entry.distance != null) parts.push(`${entry.distance} mi`)
  if (entry.durationSeconds != null) parts.push(formatDuration(entry.durationSeconds))
  return parts.join(', ')
}

export const nameOf = (
  value: number | { name?: string } | null | undefined,
  fallback: string,
): string => (value != null && typeof value === 'object' && value.name) || fallback

/** The program, or for a session with none, its first exercise's distance and time. */
export const sessionDetail = (session: SessionSummary): string => {
  const first = session.entries?.[0]
  return nameOf(session.program, '') || (first ? (cardioSummary(first) ?? '') : '')
}

export const memberIdOf = (value: number | { id: number }): number =>
  typeof value === 'object' ? value.id : value

export type SetInput = { reps: string; weight: string }

/**
 * Why these sets can't be saved, or null. A half-filled set is a mistake, not an
 * intent, so it blocks the save instead of being dropped. A blank set is fine:
 * `filledSets` leaves it out.
 */
export const halfFilledSetError = (exerciseName: string, sets: SetInput[]): string | null => {
  const half = sets.findIndex((set) => (set.reps === '') !== (set.weight === ''))
  return half === -1
    ? null
    : `${exerciseName} set ${half + 1} needs both reps and weight (or clear both to drop it).`
}

export const filledSets = (sets: SetInput[]): { reps: number; weight: number }[] =>
  sets
    .filter((set) => set.reps !== '' && set.weight !== '')
    .map((set) => ({ reps: Number(set.reps), weight: Number(set.weight) }))

export type LastSession = {
  date: string
  programName: string | null
  sets: { reps: number; weight: number }[]
  distance?: number | null
  durationSeconds?: number | null
}

// AC 17: the member's most recent PRIOR session containing an exercise,
// across ALL programs (same date twice -> the later-created wins). The
// optional exclude keeps a session's own view from returning itself.
export async function lastSessionFor(
  memberId: number,
  exerciseId: number,
  excludeLogId?: number,
): Promise<LastSession | null> {
  const where: Record<string, string> = { 'where[entries.exercise][equals]': String(exerciseId) }
  if (excludeLogId !== undefined) where['where[id][not_equals]'] = String(excludeLogId)
  const res = await api(newestSessionsPath(memberId, 1, where))
  if (!res.ok) throw new Error('history request failed')
  const data = (await res.json()) as { docs: SessionSummary[] }
  const doc = data.docs[0]
  if (!doc) return null
  const entry = (doc.entries ?? []).find((e) => {
    const id = typeof e.exercise === 'object' ? e.exercise.id : e.exercise
    return id === exerciseId
  })
  return {
    date: doc.date,
    programName:
      doc.program != null && typeof doc.program === 'object' ? (doc.program.name ?? null) : null,
    sets: entry?.sets ?? [],
    distance: entry?.distance ?? null,
    durationSeconds: entry?.durationSeconds ?? null,
  }
}

/**
 * An exercise's last-session lookup: undefined while it loads, null for no
 * history, 'error' when it failed (which must not read as "No prior session").
 */
export type LastLookup = LastSession | null | 'error' | undefined

export const lastLine = (value: LastLookup, today: string | null): string => {
  if (value === undefined) return 'Last: …'
  if (value === null) return 'No prior session.'
  if (value === 'error') return "Couldn't load history."
  const program = value.programName ? ` (${value.programName})` : ''
  const cardio = cardioSummary(value)
  if (cardio) return `Last: ${humanDate(value.date, today)}${program} - ${cardio}`
  const sets = value.sets.map((set) => `${set.reps}x${set.weight}`).join(', ')
  return `Last: ${humanDate(value.date, today)}${program} - ${sets || 'no sets recorded'} lbs`
}
