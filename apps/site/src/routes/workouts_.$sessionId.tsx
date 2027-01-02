import { useCallback, useEffect, useRef, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'

import { api } from '@/lib/api'
import { humanDate } from '@/lib/dates'
import { fetchHouseholdToday } from '@/lib/household'
import { ErrorLine } from '@/components/ErrorLine'
import { NavButton } from '@/components/NavButton'
import { TimeFields } from '@/components/TimeFields'
import {
  filledSets,
  halfFilledSetError,
  lastLine,
  lastSessionFor,
  memberIdOf,
  nameOf,
  partsToSeconds,
  secondsToParts,
  sessionTitle,
  type DurationParts,
  type LastLookup,
  type LoggedSession,
  type SetInput,
} from '@/lib/workouts'

// One logged session: view AND edit the actual sets - own sessions only; the
// other member's are read-only (their write access would reject anyway). Each
// exercise shows the prior session with THIS session excluded (AC 17).

// A strength entry edits sets; a cardio entry (distance/duration present on
// the stored entry) edits distance + time instead.
type EntryEdit = {
  exerciseId: number
  name: string
  kind: 'strength' | 'cardio'
  sets: SetInput[]
  distance: string
  duration: DurationParts
}

export const Route = createFileRoute('/workouts_/$sessionId')({
  component: SessionView,
  // Typed values belong to one session: a history jump to another starts over.
  remountDeps: ({ params }) => params,
})

function SessionView() {
  const { me } = Route.useRouteContext()
  const { sessionId } = Route.useParams()
  const navigate = useNavigate()
  const [session, setSession] = useState<LoggedSession | null>(null)
  const [entries, setEntries] = useState<EntryEdit[]>([])
  const [last, setLast] = useState<Record<number, LastLookup>>({})
  // The household's date, which "today" and "yesterday" compare with.
  const [today, setToday] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [deleteArmed, setDeleteArmed] = useState(false)

  const edits = useRef(0)
  const editEntries = (change: (prev: EntryEdit[]) => EntryEdit[]) => {
    edits.current++
    setSaved(false)
    setEntries(change)
  }

  // An answer never replaces what was typed after `editsSeen`, which a slow
  // reload behind a save would otherwise undo without a word.
  const load = useCallback(async (editsSeen = edits.current) => {
    const [res, householdToday] = await Promise.all([
      api(`/session-logs/${sessionId}?depth=1`),
      fetchHouseholdToday().catch(() => null),
    ])
    if (res.status === 404) {
      setNotFound(true)
      return
    }
    if (!res.ok) throw new Error('could not load the session')
    if (householdToday) setToday(householdToday)
    const doc = (await res.json()) as LoggedSession
    setSession(doc)
    const stored: EntryEdit[] = (doc.entries ?? []).flatMap((entry) => {
      if (typeof entry.exercise !== 'object') return []
      const isCardio = entry.distance != null || entry.durationSeconds != null
      return [
        {
          exerciseId: entry.exercise.id,
          name: entry.exercise.name ?? 'Exercise',
          kind: isCardio ? ('cardio' as const) : ('strength' as const),
          sets: (entry.sets ?? []).map((set) => ({
            reps: String(set.reps),
            weight: String(set.weight),
          })),
          distance: entry.distance != null ? String(entry.distance) : '',
          duration: secondsToParts(entry.durationSeconds),
        },
      ]
    })
    if (edits.current === editsSeen) setEntries(stored)
    // Prior-session lines, excluding the session being viewed (AC 17).
    const memberId = memberIdOf(doc.member)
    void Promise.all(
      stored.map(async (entry) => {
        try {
          return [entry.exerciseId, await lastSessionFor(memberId, entry.exerciseId, doc.id)] as const
        } catch {
          return [entry.exerciseId, 'error'] as const
        }
      }),
    ).then((pairs) => setLast((prev) => ({ ...prev, ...Object.fromEntries(pairs) })))
  }, [sessionId])

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  const isMine = session !== null && me !== null && memberIdOf(session.member) === me.id

  const setField = (exerciseId: number, index: number, field: keyof SetInput, value: string) => {
    editEntries((prev) =>
      prev.map((entry) =>
        entry.exerciseId === exerciseId
          ? {
              ...entry,
              sets: entry.sets.map((set, i) => (i === index ? { ...set, [field]: value } : set)),
            }
          : entry,
      ),
    )
  }

  const addSet = (exerciseId: number) => {
    editEntries((prev) =>
      prev.map((entry) =>
        entry.exerciseId === exerciseId
          ? { ...entry, sets: [...entry.sets, { reps: '', weight: '' }] }
          : entry,
      ),
    )
  }

  const removeSet = (exerciseId: number, index: number) => {
    editEntries((prev) =>
      prev.map((entry) =>
        entry.exerciseId === exerciseId
          ? { ...entry, sets: entry.sets.filter((_, i) => i !== index) }
          : entry,
      ),
    )
  }

  const save = async () => {
    for (const entry of entries) {
      if (entry.kind === 'cardio') continue
      const halfFilled = halfFilledSetError(entry.name, entry.sets)
      if (halfFilled) {
        setError(halfFilled)
        return
      }
    }
    // Blanking ALL of an exercise's sets removes that exercise.
    const body = entries.flatMap((entry) => {
      if (entry.kind === 'cardio') {
        const seconds = partsToSeconds(entry.duration)
        if (entry.distance === '' && seconds === null) return []
        return [
          {
            exercise: entry.exerciseId,
            ...(entry.distance !== '' ? { distance: Number(entry.distance) } : {}),
            ...(seconds !== null ? { durationSeconds: seconds } : {}),
          },
        ]
      }
      const filled = filledSets(entry.sets)
      return filled.length > 0 ? [{ exercise: entry.exerciseId, sets: filled }] : []
    })
    if (body.length === 0) {
      setError('Keep at least one set, or delete the session instead.')
      return
    }
    setBusy(true)
    setError(null)
    setSaved(false)
    const editsSent = edits.current
    try {
      const res = await api(`/session-logs/${sessionId}?depth=0`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: body }),
      })
      if (!res.ok) throw new Error('could not save the session')
      if (edits.current === editsSent) setSaved(true)
      await load(editsSent)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const doDelete = async () => {
    if (!deleteArmed) {
      setDeleteArmed(true)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api(`/session-logs/${sessionId}?depth=0`, { method: 'DELETE' })
      if (!res.ok) throw new Error('could not delete the session')
      void navigate({ to: '/workouts' })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
      setDeleteArmed(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col gap-6 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-indigo-900">
          {session ? sessionTitle(session) : 'Session'}
        </h1>
        <nav className="flex items-center gap-3">
          <NavButton to="/">Today</NavButton>
          <NavButton to="/workouts">Workouts</NavButton>
        </nav>
      </header>

      {error && !(session && isMine) ? <ErrorLine message={error} /> : null}

      {notFound ? (
        <p className="text-sm text-neutral-500">This session does not exist (anymore).</p>
      ) : session === null ? (
        error ? null : (
          <p className="animate-pulse text-sm text-neutral-500" role="status">
            Loading the session...
          </p>
        )
      ) : (
        <>
          <p className="text-sm text-neutral-600">
            <span className="capitalize">{humanDate(session.date, today)}</span>
            {nameOf(session.program, '') ? ` · ${nameOf(session.program, '')}` : ''}
            {!isMine ? ' · logged by the other member (read-only)' : ''}
          </p>

          <div className="flex flex-col gap-4">
            {entries.map((entry) => (
              <fieldset key={entry.exerciseId} className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                <legend className="rounded bg-indigo-50 px-2 text-base font-medium shadow-sm">
                  {entry.name}
                </legend>
                <p className="mb-2 text-sm text-neutral-500">{lastLine(last[entry.exerciseId], today)}</p>
                {entry.kind === 'cardio' ? (
                  <div className="flex items-end gap-2">
                    <label className="flex flex-1 flex-col gap-1 text-sm">
                      Distance (mi)
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        value={entry.distance}
                        disabled={!isMine}
                        onChange={(e) => {
                          editEntries((prev) =>
                            prev.map((it) =>
                              it.exerciseId === entry.exerciseId
                                ? { ...it, distance: e.target.value }
                                : it,
                            ),
                          )
                        }}
                        className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2 disabled:bg-neutral-100"
                      />
                    </label>
                    <TimeFields
                      value={entry.duration}
                      disabled={!isMine}
                      onChange={(next) => {
                        editEntries((prev) =>
                          prev.map((it) =>
                            it.exerciseId === entry.exerciseId ? { ...it, duration: next } : it,
                          ),
                        )
                      }}
                    />
                  </div>
                ) : (
                <div className="flex flex-col gap-2">
                  {entry.sets.map((set, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <span className="w-12 text-sm text-neutral-500">Set {index + 1}</span>
                      <label className="flex flex-1 items-center gap-1 text-sm">
                        <span className="sr-only">{`${entry.name} set ${index + 1} `}</span>
                        reps
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          value={set.reps}
                          disabled={!isMine}
                          onChange={(e) => setField(entry.exerciseId, index, 'reps', e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2 disabled:bg-neutral-100"
                        />
                      </label>
                      <label className="flex flex-1 items-center gap-1 text-sm">
                        <span className="sr-only">{`${entry.name} set ${index + 1} `}</span>
                        lbs
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          value={set.weight}
                          disabled={!isMine}
                          onChange={(e) => setField(entry.exerciseId, index, 'weight', e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2 disabled:bg-neutral-100"
                        />
                      </label>
                      {isMine ? (
                        <button
                          type="button"
                          aria-label={`Remove ${entry.name} set ${index + 1}`}
                          onClick={() => removeSet(entry.exerciseId, index)}
                          className="inline-flex min-h-[44px] items-center rounded-lg bg-red-50 px-3 text-sm font-medium text-red-700"
                        >
                          Remove
                        </button>
                      ) : null}
                    </div>
                  ))}
                  {isMine ? (
                    <button
                      type="button"
                      onClick={() => addSet(entry.exerciseId)}
                      className="inline-flex min-h-[44px] items-center self-start rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
                    >
                      Add a set
                    </button>
                  ) : null}
                </div>
                )}
              </fieldset>
            ))}
          </div>

          {isMine ? (
            <div className="flex flex-col gap-2">
              {saved ? (
                <p role="status" className="rounded-lg border border-indigo-300 bg-indigo-100 p-3 text-sm">
                  Session updated.
                </p>
              ) : null}
              {error ? <ErrorLine message={error} /> : null}
              <button
                type="button"
                disabled={busy}
                onClick={() => void save()}
                className="min-h-[44px] w-full rounded-lg bg-indigo-600 px-4 py-2 text-base font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Saving…' : 'Save changes'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void doDelete()}
                className={`min-h-[44px] self-start rounded-lg border px-4 text-sm ${
                  deleteArmed
                    ? 'border-red-400 bg-red-50 font-medium text-red-700'
                    : 'border-red-200 bg-white text-red-700'
                }`}
              >
                {deleteArmed ? 'Tap again to delete this session' : 'Delete session'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </main>
  )
}
