import { useCallback, useEffect, useMemo, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import type { Exercise, WeekProgram, WorkoutDayTemplate } from '@wellness/types'

import { TimeFields } from '@/components/TimeFields'
import { api } from '@/lib/api'
import { humanDate } from '@/lib/dates'
import {
  cardioSummary,
  emptyDuration,
  lastLine,
  lastSessionFor,
  nameOf,
  partsToSeconds,
  sessionTitle,
  type DurationParts,
  type LastSession,
  type LoggedSession,
} from '@/lib/workouts'

// Workout logging (spec Phase D): pick a program, pick its day, log actual
// sets/reps/weight per exercise (pounds), pre-sized from the program's
// scheme. Same client-side fetch pattern and accessibility bar as the daily
// view (labeled inputs, 44px targets). The session-log's `date` is
// server-computed; `program` AND `programDay` both ride on the log because
// the A/C and B/D programs share day templates.

// depth=2 populates days.day (template) and the template's exercise refs;
// these helpers narrow the generated union types to the populated shape.
const asTemplate = (value: number | WorkoutDayTemplate): WorkoutDayTemplate | null =>
  typeof value === 'object' ? value : null
const asExercise = (value: number | Exercise): Exercise | null =>
  typeof value === 'object' ? value : null

type SetInput = { reps: string; weight: string }

export const Route = createFileRoute('/workouts')({
  component: WorkoutsView,
})

function WorkoutsView() {
  const { me } = Route.useRouteContext()
  const [programs, setPrograms] = useState<WeekProgram[]>([])
  const [logged, setLogged] = useState<LoggedSession[]>([])
  // Quick cardio (2026-07-09): walk/run log distance + time, no program.
  const [cardioExercises, setCardioExercises] = useState<Exercise[]>([])
  const [cardioId, setCardioId] = useState<number | null>(null)
  const [cardioDistance, setCardioDistance] = useState('')
  const [cardioTime, setCardioTime] = useState<DurationParts>({ ...emptyDuration })
  const [cardioLast, setCardioLast] = useState<LastSession | null | 'error' | undefined>(
    undefined,
  )

  const refetchLogged = useCallback(async () => {
    const params = new URLSearchParams({ limit: '20', depth: '1', sort: '-date,-createdAt' })
    params.set('where[member][equals]', String(me!.id))
    const res = await api(`/session-logs?${params}`)
    if (!res.ok) return
    const data = (await res.json()) as { docs: LoggedSession[] }
    setLogged(data.docs)
  }, [me])

  useEffect(() => {
    void refetchLogged().catch(() => {})
  }, [refetchLogged])

  const [programId, setProgramId] = useState<number | null>(null)
  const [dayId, setDayId] = useState<number | null>(null)
  const [sets, setSets] = useState<Record<number, SetInput[]>>({})
  // undefined = loading, null = no history, 'error' = lookup failed (a
  // transient failure must not read as "No prior session" mid-workout).
  const [last, setLast] = useState<Record<number, LastSession | null | 'error'>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [savedDate, setSavedDate] = useState<string | null>(null)

  useEffect(() => {
    api('/week-programs?limit=100&depth=2&sort=name')
      .then(async (res) => {
        if (!res.ok) throw new Error('could not load the programs')
        const data = (await res.json()) as { docs: WeekProgram[] }
        setPrograms(data.docs)
      })
      .catch((e: Error) => setError(e.message))
    api('/exercises?where[kind][equals]=cardio&limit=20&depth=0&sort=name')
      .then(async (res) => {
        if (!res.ok) throw new Error('could not load cardio exercises')
        const data = (await res.json()) as { docs: Exercise[] }
        setCardioExercises(data.docs)
      })
      .catch(() => {})
  }, [])

  const pickCardio = (exercise: Exercise) => {
    setCardioId(exercise.id)
    setSavedDate(null)
    setCardioLast(undefined)
    void lastSessionFor(me!.id, exercise.id)
      .then(setCardioLast)
      .catch(() => setCardioLast('error'))
  }

  const saveCardio = async () => {
    if (cardioId === null) return
    const seconds = partsToSeconds(cardioTime)
    if (cardioDistance === '' && seconds === null) {
      setError('Enter a distance or a time first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api('/session-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member: me!.id,
          entries: [
            {
              exercise: cardioId,
              ...(cardioDistance !== '' ? { distance: Number(cardioDistance) } : {}),
              ...(seconds !== null ? { durationSeconds: seconds } : {}),
            },
          ],
        }),
      })
      if (!res.ok) throw new Error('could not save the session')
      const created = (await res.json()) as { doc: { date: string } }
      setSavedDate(created.doc.date)
      setCardioId(null)
      setCardioDistance('')
      setCardioTime({ ...emptyDuration })
      void refetchLogged().catch(() => {})
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const program = useMemo(
    () => programs.find((p) => p.id === programId) ?? null,
    [programs, programId],
  )
  const day = useMemo(() => {
    if (!program || dayId === null) return null
    return (
      (program.days ?? [])
        .map((row) => asTemplate(row.day))
        .find((template) => template?.id === dayId) ?? null
    )
  }, [program, dayId])

  const exercises = useMemo(() => {
    if (!day) return []
    return (day.exercises ?? [])
      .map((row) => asExercise(row.exercise))
      .filter((exercise): exercise is Exercise => exercise !== null)
  }, [day])

  const pickDay = (template: WorkoutDayTemplate) => {
    setDayId(template.id)
    setSavedDate(null)
    // Pre-size every exercise to the program's expected set count.
    const expected = program?.scheme?.sets ?? 3
    const preset: Record<number, SetInput[]> = {}
    const exerciseIds: number[] = []
    for (const row of template.exercises ?? []) {
      const exercise = asExercise(row.exercise)
      if (exercise) {
        preset[exercise.id] = Array.from({ length: expected }, () => ({ reps: '', weight: '' }))
        exerciseIds.push(exercise.id)
      }
    }
    setSets(preset)
    // Last-session lookups (AC 17), one per exercise, across all programs;
    // a failed lookup marks that exercise 'error' rather than stranding the
    // whole batch on the loading state.
    setLast({})
    void Promise.all(
      exerciseIds.map(async (id) => {
        try {
          return [id, await lastSessionFor(me!.id, id)] as const
        } catch {
          return [id, 'error'] as const
        }
      }),
    ).then((pairs) => setLast(Object.fromEntries(pairs)))
  }

  const setField = (exerciseId: number, index: number, field: keyof SetInput, value: string) => {
    setSets((prev) => ({
      ...prev,
      [exerciseId]: prev[exerciseId].map((set, i) =>
        i === index ? { ...set, [field]: value } : set,
      ),
    }))
  }

  const addSet = (exerciseId: number) => {
    setSets((prev) => ({
      ...prev,
      [exerciseId]: [...(prev[exerciseId] ?? []), { reps: '', weight: '' }],
    }))
  }

  const submit = async () => {
    if (!program || !day) return
    const entries = exercises.flatMap((exercise) => {
      const filled = (sets[exercise.id] ?? [])
        .filter((set) => set.reps !== '' && set.weight !== '')
        .map((set) => ({ reps: Number(set.reps), weight: Number(set.weight) }))
      return filled.length > 0 ? [{ exercise: exercise.id, sets: filled }] : []
    })
    if (entries.length === 0) {
      setError('Enter reps and weight for at least one set first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api('/session-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member: me!.id,
          program: program.id,
          programDay: day.id,
          entries,
        }),
      })
      if (!res.ok) throw new Error('could not save the session')
      const created = (await res.json()) as { doc: { date: string } }
      setSavedDate(created.doc.date)
      setDayId(null)
      setSets({})
      void refetchLogged().catch(() => {})
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col gap-6 p-4">
      {me?.weightTrackerEnabled ? (
        <header className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-bold text-indigo-900">Workouts</h1>
            {me?.name ? <span className="text-sm text-neutral-600">{me.name}</span> : null}
          </div>
          <nav className="flex items-center gap-2">
            <Link
              to="/"
              className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Today
            </Link>
            <Link
              to="/weight"
              className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Weight
            </Link>
            <Link
              to="/account"
              className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Account
            </Link>
          </nav>
        </header>
      ) : (
        <header className="flex items-center justify-between">
          <h1 className="text-xl font-bold text-indigo-900">Workouts</h1>
          <nav className="flex items-center gap-3">
            {me?.name ? <span className="text-sm text-neutral-600">{me.name}</span> : null}
            <Link to="/" className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800">
              Today
            </Link>
            <Link to="/account" className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800">
              Account
            </Link>
          </nav>
        </header>
      )}

      {error ? (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm">
          {error}
        </p>
      ) : null}

      {savedDate ? (
        <section
          role="status"
          className="rounded-lg border border-indigo-300 bg-indigo-100 p-4 text-sm"
        >
          <p className="font-medium">Session logged for {humanDate(savedDate)}.</p>
          <button
            type="button"
            className="mt-2 inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            onClick={() => setSavedDate(null)}
          >
            Log another
          </button>
        </section>
      ) : null}

      <section aria-labelledby="program-q">
        <h2 id="program-q" className="mb-3 text-lg font-semibold">
          Which program?
        </h2>
        <div className="flex flex-col gap-2">
          {programs.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                setProgramId(option.id)
                setDayId(null)
                setSavedDate(null)
              }}
              className={`min-h-[44px] rounded-lg border px-4 py-2 text-left text-base ${
                programId === option.id
                  ? 'border-indigo-600 bg-indigo-100 font-medium'
                  : 'border-indigo-200 bg-indigo-50'
              }`}
            >
              {option.name}
              {option.scheme &&
              !option.name.includes(`${option.scheme.sets}x${option.scheme.reps}`) ? (
                <span className="ml-2 text-sm text-neutral-500">
                  {option.scheme.sets}x{option.scheme.reps}
                </span>
              ) : null}
            </button>
          ))}
          {programs.length === 0 && !error ? (
            <p className="text-sm text-neutral-500">Loading programs…</p>
          ) : null}
        </div>
      </section>

      {program ? (
        <section aria-labelledby="day-q">
          <h2 id="day-q" className="mb-3 text-lg font-semibold">
            Which day?
          </h2>
          <div className="flex flex-col gap-2">
            {(program.days ?? []).map((row) => {
              const template = asTemplate(row.day)
              if (!template) return null
              return (
                <button
                  key={row.id ?? template.id}
                  type="button"
                  onClick={() => pickDay(template)}
                  className={`min-h-[44px] rounded-lg border px-4 py-2 text-left text-base ${
                    dayId === template.id
                      ? 'border-indigo-600 bg-indigo-100 font-medium'
                      : 'border-indigo-200 bg-indigo-50'
                  }`}
                >
                  {template.name}
                </button>
              )
            })}
          </div>
        </section>
      ) : null}

      {program && day ? (
        <section aria-labelledby="log-h">
          <h2 id="log-h" className="mb-1 text-lg font-semibold">
            {day.name} ({program.scheme?.sets}x{program.scheme?.reps})
          </h2>
          <p className="mb-3 text-sm text-neutral-500">Weights in pounds.</p>
          <div className="flex flex-col gap-4">
            {exercises.map((exercise) => (
              <fieldset key={exercise.id} className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                <legend className="rounded bg-indigo-50 px-2 text-base font-medium shadow-sm">{exercise.name}</legend>
                <p className="mb-2 text-sm text-neutral-500">{lastLine(last[exercise.id])}</p>
                <div className="flex flex-col gap-2">
                  {(sets[exercise.id] ?? []).map((set, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <span className="w-12 text-sm text-neutral-500">Set {index + 1}</span>
                      <label className="flex flex-1 items-center gap-1 text-sm">
                        <span className="sr-only">{`${exercise.name} set ${index + 1} `}</span>
                        reps
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          value={set.reps}
                          onChange={(e) => setField(exercise.id, index, 'reps', e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2"
                        />
                      </label>
                      <label className="flex flex-1 items-center gap-1 text-sm">
                        <span className="sr-only">{`${exercise.name} set ${index + 1} `}</span>
                        lbs
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          value={set.weight}
                          onChange={(e) => setField(exercise.id, index, 'weight', e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2"
                        />
                      </label>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => addSet(exercise.id)}
                    className="self-start inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
                  >
                    Add a set
                  </button>
                </div>
              </fieldset>
            ))}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="mt-4 min-h-[44px] w-full rounded-lg bg-indigo-600 px-4 py-2 text-base font-medium text-white disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save session'}
          </button>
        </section>
      ) : null}

      {cardioExercises.length > 0 ? (
        <section aria-labelledby="cardio-h">
          <h2 id="cardio-h" className="mb-3 text-lg font-semibold">
            Quick cardio
          </h2>
          <div className="flex gap-2">
            {cardioExercises.map((exercise) => (
              <button
                key={exercise.id}
                type="button"
                onClick={() => pickCardio(exercise)}
                className={`min-h-[44px] flex-1 rounded-lg border px-4 py-2 text-base ${
                  cardioId === exercise.id
                    ? 'border-indigo-600 bg-indigo-100 font-medium'
                    : 'border-indigo-200 bg-indigo-50'
                }`}
              >
                {exercise.name}
              </button>
            ))}
          </div>
          {cardioId !== null ? (
            <div className="mt-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3">
              <p className="mb-2 text-sm text-neutral-500">{lastLine(cardioLast)}</p>
              <div className="flex items-end gap-2">
                <label className="flex flex-1 flex-col gap-1 text-sm">
                  Distance (mi)
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="any"
                    value={cardioDistance}
                    onChange={(e) => setCardioDistance(e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2"
                  />
                </label>
                <TimeFields value={cardioTime} onChange={setCardioTime} />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveCardio()}
                  className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
                >
                  {busy ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {logged.length > 0 ? (
        <section aria-labelledby="logged-h">
          <h2 id="logged-h" className="mb-3 text-lg font-semibold">
            Logged sessions
          </h2>
          <ul className="flex flex-col gap-2">
            {logged.map((session) => (
              <li key={session.id}>
                <Link
                  to="/workouts/$sessionId"
                  params={{ sessionId: String(session.id) }}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-left text-base"
                >
                  <span>
                    <span className="capitalize">{humanDate(session.date)}</span>
                    {': '}
                    {sessionTitle(session)}
                    <span className="ml-2 text-sm text-neutral-500">
                      {nameOf(session.program, '') ||
                        (session.entries?.[0] ? (cardioSummary(session.entries[0]) ?? '') : '')}
                    </span>
                  </span>
                  <span className="text-sm font-medium text-indigo-800">View</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  )
}
