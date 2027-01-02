import { useCallback, useEffect, useRef, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import type { Exercise, WeekProgram, WorkoutDayTemplate } from '@wellness/types'

import { ErrorLine } from '@/components/ErrorLine'
import { NavButton } from '@/components/NavButton'
import { TimeFields } from '@/components/TimeFields'
import { api } from '@/lib/api'
import { humanDate } from '@/lib/dates'
import { fetchHouseholdToday } from '@/lib/household'
import {
  emptyDuration,
  filledSets,
  halfFilledSetError,
  lastLine,
  lastSessionFor,
  newestSessionsPath,
  partsToSeconds,
  sessionDetail,
  sessionTitle,
  type DurationParts,
  type LastLookup,
  type SessionSummary,
  type SetInput,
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

export const Route = createFileRoute('/workouts')({
  component: WorkoutsView,
})

function WorkoutsView() {
  const { me } = Route.useRouteContext()
  const [programs, setPrograms] = useState<WeekProgram[]>([])
  const [logged, setLogged] = useState<SessionSummary[]>([])
  const [loggedLoaded, setLoggedLoaded] = useState(false)
  // Quick cardio (2026-07-09): walk/run log distance + time, no program.
  const [cardioExercises, setCardioExercises] = useState<Exercise[]>([])
  const [cardioId, setCardioId] = useState<number | null>(null)
  const [cardioDistance, setCardioDistance] = useState('')
  const [cardioTime, setCardioTime] = useState<DurationParts>({ ...emptyDuration })
  // The household's date, which "today" and "yesterday" compare with.
  const [today, setToday] = useState<string | null>(null)

  // An older answer never replaces a newer one that is already on screen.
  const loggedSeq = useRef({ sent: 0, shown: 0 })
  const refetchLogged = useCallback(async () => {
    const seq = ++loggedSeq.current.sent
    const [res, householdToday] = await Promise.all([
      api(newestSessionsPath(me!.id, 20)),
      fetchHouseholdToday().catch(() => null),
    ])
    if (householdToday) setToday(householdToday)
    if (!res.ok) throw new Error('could not load your logged sessions')
    const data = (await res.json()) as { docs: SessionSummary[] }
    if (seq < loggedSeq.current.shown) return
    loggedSeq.current.shown = seq
    setLogged(data.docs)
    setLoggedLoaded(true)
  }, [me])

  useEffect(() => {
    refetchLogged().catch((e: Error) => setLoadError(e.message))
  }, [refetchLogged])

  const [programId, setProgramId] = useState<number | null>(null)
  const [dayId, setDayId] = useState<number | null>(null)
  const [sets, setSets] = useState<Record<number, SetInput[]>>({})
  const [last, setLast] = useState<Record<number, LastLookup>>({})
  const lastSeq = useRef(new Map<number, number>())
  // A load error shows at the top, a form's own error beside its Save button.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<{ message: string; form: 'day' | 'cardio' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [savedDate, setSavedDate] = useState<string | null>(null)

  useEffect(() => {
    api('/week-programs?limit=100&depth=2&sort=name')
      .then(async (res) => {
        if (!res.ok) throw new Error('could not load the programs')
        const data = (await res.json()) as { docs: WeekProgram[] }
        setPrograms(data.docs)
      })
      .catch((e: Error) => setLoadError(e.message))
    api('/exercises?where[kind][equals]=cardio&limit=20&depth=0&sort=name')
      .then(async (res) => {
        if (!res.ok) throw new Error('could not load cardio exercises')
        const data = (await res.json()) as { docs: Exercise[] }
        setCardioExercises(data.docs)
      })
      .catch((e: Error) => setLoadError(e.message))
  }, [])

  // Last-session lookups (AC 17), across all programs. Each answer lands under
  // its own exercise, so a late one never shows for a day or an exercise picked
  // since, and a failed one leaves the others alone.
  const loadLast = (exerciseIds: number[]) => {
    setLast((prev) => ({ ...prev, ...Object.fromEntries(exerciseIds.map((id) => [id, undefined])) }))
    for (const id of exerciseIds) {
      const seq = (lastSeq.current.get(id) ?? 0) + 1
      lastSeq.current.set(id, seq)
      void lastSessionFor(me!.id, id)
        .catch(() => 'error' as const)
        .then((found) => {
          if (lastSeq.current.get(id) === seq) setLast((prev) => ({ ...prev, [id]: found }))
        })
    }
    void fetchHouseholdToday()
      .then((householdToday) => householdToday && setToday(householdToday))
      .catch(() => {})
  }

  const postSession = async (body: Record<string, unknown>) => {
    const noAnswer = async (): Promise<never> => {
      // The cms may still be storing it, and the list would load without it.
      await new Promise((resolve) => setTimeout(resolve, 2000))
      const reloaded = await refetchLogged().then(
        () => true,
        () => false,
      )
      throw new Error(
        reloaded
          ? 'No answer came back, so this may be saved. Check Logged sessions before you save again.'
          : 'No answer came back, so this may be saved. Reload the page to check before you save again.',
      )
    }
    const res = await api('/session-logs?depth=0', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(noAnswer)
    // Not the cms's own answer: a proxy in front of it, which cannot know what was stored.
    if (res.status >= 502) return noAnswer()
    if (!res.ok) throw new Error('could not save the session')
    return (await res.json().catch(noAnswer)) as { doc: { date: string } }
  }

  const clearFormError = (form: 'day' | 'cardio') =>
    setError((prev) => (prev?.form === form ? null : prev))

  const pickCardio = (exercise: Exercise) => {
    clearFormError('cardio')
    setCardioId(exercise.id)
    setSavedDate(null)
    loadLast([exercise.id])
  }

  const saveCardio = async () => {
    if (cardioId === null) return
    const seconds = partsToSeconds(cardioTime)
    if (cardioDistance === '' && seconds === null) {
      setError({ message: 'Enter a distance or a time first.', form: 'cardio' })
      return
    }
    setBusy(true)
    setLoadError(null)
    setError(null)
    try {
      const created = await postSession({
        member: me!.id,
        entries: [
          {
            exercise: cardioId,
            ...(cardioDistance !== '' ? { distance: Number(cardioDistance) } : {}),
            ...(seconds !== null ? { durationSeconds: seconds } : {}),
          },
        ],
      })
      setSavedDate(created.doc.date)
      // A new session is always dated the household's today.
      setToday(created.doc.date)
      setCardioId(null)
      setCardioDistance('')
      setCardioTime({ ...emptyDuration })
      void refetchLogged().catch(() => {})
    } catch (e) {
      setError({ message: (e as Error).message, form: 'cardio' })
    } finally {
      setBusy(false)
    }
  }

  const program = programs.find((p) => p.id === programId) ?? null
  const day =
    (program?.days ?? []).map((row) => asTemplate(row.day)).find((d) => d?.id === dayId) ?? null
  const exercises = (day?.exercises ?? [])
    .map((row) => asExercise(row.exercise))
    .filter((exercise): exercise is Exercise => exercise !== null)

  const pickDay = (template: WorkoutDayTemplate) => {
    clearFormError('day')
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
    loadLast(exerciseIds)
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
    for (const exercise of exercises) {
      const halfFilled = halfFilledSetError(exercise.name, sets[exercise.id] ?? [])
      if (halfFilled) {
        setError({ message: halfFilled, form: 'day' })
        return
      }
    }
    const entries = exercises.flatMap((exercise) => {
      const filled = filledSets(sets[exercise.id] ?? [])
      return filled.length > 0 ? [{ exercise: exercise.id, sets: filled }] : []
    })
    if (entries.length === 0) {
      setError({ message: 'Enter reps and weight for at least one set first.', form: 'day' })
      return
    }
    setBusy(true)
    setLoadError(null)
    setError(null)
    try {
      const created = await postSession({
        member: me!.id,
        program: program.id,
        programDay: day.id,
        entries,
      })
      setSavedDate(created.doc.date)
      // A new session is always dated the household's today.
      setToday(created.doc.date)
      setDayId(null)
      setSets({})
      void refetchLogged().catch(() => {})
    } catch (e) {
      setError({ message: (e as Error).message, form: 'day' })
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
            <NavButton to="/" className="flex-1 px-3">Today</NavButton>
            <NavButton to="/weight" className="flex-1 px-3">Weight</NavButton>
            <NavButton to="/account" className="flex-1 px-3">Account</NavButton>
          </nav>
        </header>
      ) : (
        <header className="flex items-center justify-between">
          <h1 className="text-xl font-bold text-indigo-900">Workouts</h1>
          <nav className="flex items-center gap-3">
            {me?.name ? <span className="text-sm text-neutral-600">{me.name}</span> : null}
            <NavButton to="/">Today</NavButton>
            <NavButton to="/account">Account</NavButton>
          </nav>
        </header>
      )}

      {loadError ? <ErrorLine message={loadError} /> : null}

      {savedDate ? (
        <section
          role="status"
          className="rounded-lg border border-indigo-300 bg-indigo-100 p-4 text-sm"
        >
          <p className="font-medium">Session logged for {humanDate(savedDate, today)}.</p>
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
              disabled={busy}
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
          {programs.length === 0 && !loadError ? (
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
                  disabled={busy}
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
                <p className="mb-2 text-sm text-neutral-500">{lastLine(last[exercise.id], today)}</p>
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
                          disabled={busy}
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
                          disabled={busy}
                          onChange={(e) => setField(exercise.id, index, 'weight', e.target.value)}
                          className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2"
                        />
                      </label>
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => addSet(exercise.id)}
                    className="self-start inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
                  >
                    Add a set
                  </button>
                </div>
              </fieldset>
            ))}
          </div>
          {error?.form === 'day' ? (
            <div className="mt-4">
              <ErrorLine message={error.message} />
            </div>
          ) : null}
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
                disabled={busy}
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
              <p className="mb-2 text-sm text-neutral-500">{lastLine(last[cardioId], today)}</p>
              <div className="flex items-end gap-2">
                <label className="flex flex-1 flex-col gap-1 text-sm">
                  Distance (mi)
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="any"
                    value={cardioDistance}
                    disabled={busy}
                    onChange={(e) => setCardioDistance(e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2"
                  />
                </label>
                <TimeFields value={cardioTime} disabled={busy} onChange={setCardioTime} />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveCardio()}
                  className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
                >
                  {busy ? 'Saving…' : 'Save'}
                </button>
              </div>
              {error?.form === 'cardio' ? (
                <div className="mt-2">
                  <ErrorLine message={error.message} />
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {loggedLoaded ? (
        <section aria-labelledby="logged-h">
          <h2 id="logged-h" className="mb-3 text-lg font-semibold">
            Logged sessions
          </h2>
          {logged.length === 0 ? (
            <p className="text-sm text-neutral-500">No sessions logged yet.</p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {logged.map((session) => (
              <li key={session.id}>
                <Link
                  to="/workouts/$sessionId"
                  params={{ sessionId: String(session.id) }}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-left text-base"
                >
                  <span>
                    <span className="capitalize">{humanDate(session.date, today)}</span>
                    {': '}
                    {sessionTitle(session)}
                    <span className="ml-2 text-sm text-neutral-500">{sessionDetail(session)}</span>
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
