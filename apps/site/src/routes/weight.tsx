import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import {
  formatReadingTimestamp,
  formatShortDay,
  householdDateTimeToIso,
  isoToHouseholdDateTime,
  parseWeightLbsInput,
  type WeightReadingItem,
  type WeightSummary,
} from '@wellness/weight'

import { ErrorLine } from '@/components/ErrorLine'
import { WeightChart } from '@/components/WeightChart'
import { api } from '@/lib/api'
import { onHealthSynced } from '@/lib/iosApp'

type WeightSummaryResponse = WeightSummary & {
  timezone: string
}

export const Route = createFileRoute('/weight')({
  component: WeightPage,
})

const formatSignedDelta = (deltaLbs: number): string => {
  if (deltaLbs > 0) return `+${deltaLbs.toFixed(1)}`
  if (deltaLbs < 0) return `-${Math.abs(deltaLbs).toFixed(1)}`
  return '0.0'
}

function WeightPage() {
  const { me } = Route.useRouteContext()
  const [summary, setSummary] = useState<WeightSummaryResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [weightInput, setWeightInput] = useState('')
  const [showDateTime, setShowDateTime] = useState(false)
  const [dateTimeInput, setDateTimeInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [entryError, setEntryError] = useState<string | null>(null)

  const [editingId, setEditingId] = useState<number | string | null>(null)
  const [editInitialWeight, setEditInitialWeight] = useState('')
  const [editWeight, setEditWeight] = useState('')
  const [editInitialDateTime, setEditInitialDateTime] = useState('')
  const [editDateTime, setEditDateTime] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  const [confirmDeleteId, setConfirmDeleteId] = useState<number | string | null>(null)
  const [deleteBusyId, setDeleteBusyId] = useState<number | string | null>(null)
  const [rowError, setRowError] = useState<{ id: number | string; message: string } | null>(null)

  const timezone = summary?.timezone ?? 'America/New_York'
  const maxDateTime = isoToHouseholdDateTime(new Date().toISOString(), timezone)

  const refetch = useCallback(async () => {
    const res = await api('/weight/summary')
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error ?? 'Could not load weight readings.')
    }
    const next = (await res.json()) as WeightSummaryResponse
    setSummary(next)
    setLoadError(null)
  }, [])

  useEffect(() => {
    if (!me?.weightTrackerEnabled) return
    void refetch().catch((err: Error) => setLoadError(err.message))
    // Nobody asked for this reload, so a failed one keeps the readings on
    // screen and says nothing.
    return onHealthSynced(() => void refetch().catch(() => {}))
  }, [me?.weightTrackerEnabled, refetch])

  const openDateTime = () => {
    if (!showDateTime) {
      setDateTimeInput(isoToHouseholdDateTime(new Date().toISOString(), timezone))
      setShowDateTime(true)
    } else {
      setShowDateTime(false)
      setDateTimeInput('')
    }
  }

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault()
    setEntryError(null)

    const weightLbs = parseWeightLbsInput(weightInput)
    if (weightLbs === null) {
      setEntryError('Enter a weight in pounds between 0 and 1500.')
      return
    }

    const body: { weightLbs: number; recordedAt?: string } = { weightLbs }
    if (showDateTime && dateTimeInput.trim() !== '') {
      const iso = householdDateTimeToIso(dateTimeInput, timezone)
      if (!iso) {
        setEntryError('Enter a valid date and time.')
        return
      }
      body.recordedAt = iso
    }

    setSubmitting(true)
    try {
      const res = await api('/weight/readings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'Could not save your weight.')
      }
      setWeightInput('')
      setShowDateTime(false)
      setDateTimeInput('')
      await refetch()
    } catch (err) {
      setEntryError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  const startEdit = (reading: WeightReadingItem) => {
    const localDt = isoToHouseholdDateTime(reading.recordedAt, timezone)
    setEditingId(reading.id)
    setEditInitialWeight(reading.weightInputLbs)
    setEditWeight(reading.weightInputLbs)
    setEditInitialDateTime(localDt)
    setEditDateTime(localDt)
    setEditError(null)
    setConfirmDeleteId(null)
    setRowError(null)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setEditError(null)
  }

  const saveEdit = async (reading: WeightReadingItem) => {
    setEditError(null)
    const weightChanged = editWeight.trim() !== editInitialWeight
    const timeChanged = editDateTime !== editInitialDateTime

    if (!weightChanged && !timeChanged) {
      setEditingId(null)
      return
    }

    const body: { weightLbs?: number; recordedAt?: string } = {}
    if (weightChanged) {
      const parsed = parseWeightLbsInput(editWeight)
      if (parsed === null) {
        setEditError('Enter a weight in pounds between 0 and 1500.')
        return
      }
      body.weightLbs = parsed
    }
    if (timeChanged) {
      const iso = householdDateTimeToIso(editDateTime, timezone)
      if (!iso) {
        setEditError('Enter a valid date and time.')
        return
      }
      body.recordedAt = iso
    }

    setEditBusy(true)
    try {
      const res = await api(`/weight/readings/${reading.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'Could not update the reading.')
      }
      setEditingId(null)
      await refetch()
    } catch (err) {
      setEditError((err as Error).message)
    } finally {
      setEditBusy(false)
    }
  }

  const removeReading = async (reading: WeightReadingItem) => {
    setDeleteBusyId(reading.id)
    setRowError(null)
    try {
      const res = await api(`/weight/readings/${reading.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'Could not delete the reading.')
      }
      setConfirmDeleteId(null)
      await refetch()
    } catch (err) {
      setRowError({ id: reading.id, message: (err as Error).message })
    } finally {
      setDeleteBusyId(null)
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-5 p-4 pb-10">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-indigo-900">Weight</h1>
        <nav className="flex items-center gap-2">
          <Link
            to="/"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
          >
            Today
          </Link>
          <Link
            to="/workouts"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
          >
            Workouts
          </Link>
          <Link
            to="/account"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
          >
            Account
          </Link>
        </nav>
      </header>

      {!me?.weightTrackerEnabled ? (
        <section
          className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4"
          data-testid="weight-disabled"
        >
          <p className="text-sm text-neutral-700">
            Weight tracking is turned off for your account.
          </p>
          <Link
            to="/account"
            className="inline-flex min-h-[44px] items-center justify-center self-start rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white"
          >
            Turn it on in Account
          </Link>
        </section>
      ) : (
        <>
          {loadError ? <ErrorLine message={loadError} /> : null}

          <section className="rounded-xl border border-neutral-200 bg-white p-3.5">
            <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-2">
              <label htmlFor="weight-input" className="text-sm font-medium text-neutral-700">
                Weight (lb)
              </label>
              <div className="flex gap-2">
                <input
                  id="weight-input"
                  type="text"
                  inputMode="decimal"
                  value={weightInput}
                  onChange={(e) => {
                    setWeightInput(e.target.value)
                    if (entryError) setEntryError(null)
                  }}
                  placeholder="0.0"
                  disabled={submitting}
                  className="min-h-[48px] min-w-0 flex-1 rounded-lg border border-neutral-300 px-3 text-lg"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[48px] min-w-[44px] shrink-0 rounded-lg bg-indigo-600 px-5 text-base font-medium text-white disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Log weight'}
                </button>
              </div>
              <button
                type="button"
                onClick={openDateTime}
                className="inline-flex min-h-[44px] min-w-[44px] items-center self-start text-sm font-medium text-indigo-700 underline underline-offset-2"
              >
                {showDateTime ? 'Use current time' : 'Change date and time'}
              </button>
              {showDateTime ? (
                <label className="flex flex-col gap-1 text-sm text-neutral-700">
                  <span>Date and time</span>
                  <input
                    type="datetime-local"
                    value={dateTimeInput}
                    max={maxDateTime}
                    onChange={(e) => setDateTimeInput(e.target.value)}
                    disabled={submitting}
                    className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
                  />
                </label>
              ) : null}
              {entryError ? <ErrorLine message={entryError} /> : null}
            </form>
          </section>

          {!summary ? (
            <p className="animate-pulse text-sm text-neutral-500" role="status">
              Loading your readings...
            </p>
          ) : (
            <>
              <section className="grid grid-cols-2 gap-3">
                <div
                  className="rounded-xl border border-neutral-200 bg-white p-3.5"
                  data-testid="weight-average-card"
                >
                  <div className="text-xs font-medium text-neutral-600">Average</div>
                  {summary.recentAverage.averageLbs !== null ? (
                    <>
                      <div className="mt-1 text-2xl font-semibold leading-tight text-neutral-900">
                        {summary.recentAverage.averageLbs.toFixed(1)}{' '}
                        <span className="text-sm font-medium text-neutral-600">lb</span>
                      </div>
                      <div className="mt-1 text-xs text-neutral-600">
                        {summary.recentAverage.label}
                      </div>
                    </>
                  ) : (
                    <div className="mt-2 text-sm text-neutral-600">No weigh-ins yet</div>
                  )}
                </div>

                <div
                  className="rounded-xl border border-neutral-200 bg-white p-3.5"
                  data-testid="weight-change-card"
                >
                  <div className="text-xs font-medium text-neutral-600">90-day change</div>
                  {summary.change90d.deltaLbs !== null &&
                  summary.change90d.fromDay &&
                  summary.change90d.toDay ? (
                    <>
                      <div className="mt-1 text-2xl font-semibold leading-tight text-neutral-900">
                        {formatSignedDelta(summary.change90d.deltaLbs)}{' '}
                        <span className="text-sm font-medium text-neutral-600">lb</span>
                      </div>
                      <div className="mt-1 text-xs text-neutral-600">
                        {formatShortDay(summary.change90d.fromDay)} to{' '}
                        {formatShortDay(summary.change90d.toDay)}
                      </div>
                    </>
                  ) : summary.change90d.countInWindow === 1 ? (
                    <div className="mt-2 text-xs text-neutral-600">
                      Need at least 2 weigh-ins to show a change
                    </div>
                  ) : (
                    <div className="mt-2 text-sm text-neutral-600">No weigh-ins yet</div>
                  )}
                </div>
              </section>

              <section className="flex flex-col gap-2">
                <h2 className="text-lg font-medium text-neutral-900">Last 90 days</h2>
                <WeightChart chart={summary.chart} />
              </section>

              <section className="flex flex-col gap-2">
                <h2 className="text-lg font-medium text-neutral-900">Readings</h2>
                {summary.readings.length === 0 ? (
                  <p className="rounded-xl border border-neutral-200 bg-white p-4 text-sm text-neutral-600">
                    No readings recorded yet.
                  </p>
                ) : (
                  <ul
                    className="divide-y divide-neutral-200 rounded-xl border border-neutral-200 bg-white"
                    data-testid="weight-readings-list"
                  >
                    {summary.readings.map((reading) => {
                      const isEditing = editingId === reading.id
                      const isConfirmingDelete = confirmDeleteId === reading.id
                      const isDeleting = deleteBusyId === reading.id
                      const thisRowError =
                        rowError && rowError.id === reading.id ? rowError.message : null

                      if (isEditing) {
                        return (
                          <li
                            key={reading.id}
                            className="flex flex-col gap-3 p-3.5"
                            data-testid={`weight-reading-${reading.id}`}
                          >
                            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
                              <span>Weight (lb)</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={editWeight}
                                onChange={(e) => setEditWeight(e.target.value)}
                                disabled={editBusy}
                                className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
                              />
                            </label>
                            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
                              <span>Date and time</span>
                              <input
                                type="datetime-local"
                                value={editDateTime}
                                max={maxDateTime}
                                onChange={(e) => setEditDateTime(e.target.value)}
                                disabled={editBusy}
                                className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
                              />
                            </label>
                            {editError ? <ErrorLine message={editError} /> : null}
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={() => void saveEdit(reading)}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white disabled:opacity-50"
                              >
                                {editBusy ? 'Saving...' : 'Save'}
                              </button>
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={cancelEdit}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-neutral-300 px-4 text-sm font-medium text-neutral-700"
                              >
                                Cancel
                              </button>
                            </div>
                          </li>
                        )
                      }

                      return (
                        <li
                          key={reading.id}
                          className="flex flex-col gap-2 px-3.5 py-2.5"
                          data-testid={`weight-reading-${reading.id}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-base font-semibold text-neutral-900">
                                  {reading.weightLbs.toFixed(1)} lb
                                </span>
                                {reading.source === 'apple-health' ? (
                                  <span className="rounded-full border border-neutral-200 bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-600">
                                    Apple Health
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-xs text-neutral-600">
                                {formatReadingTimestamp(reading.recordedAt, summary.timezone)}
                              </div>
                              {!reading.isDaysFirst ? (
                                <div className="text-xs text-neutral-600">
                                  Later the same day, not counted
                                </div>
                              ) : null}
                            </div>

                            {reading.source === 'manual' ? (
                              <div className="flex shrink-0 items-center gap-1">
                                {isConfirmingDelete ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isDeleting}
                                      onClick={() => void removeReading(reading)}
                                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-red-600 px-3 text-sm font-medium text-white disabled:opacity-50"
                                    >
                                      {isDeleting ? 'Deleting...' : 'Confirm delete'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isDeleting}
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-neutral-300 px-3 text-sm font-medium text-neutral-700"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => startEdit(reading)}
                                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-2 text-sm font-medium text-indigo-700"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDeleteId(reading.id)
                                        setRowError(null)
                                      }}
                                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-2 text-sm font-medium text-red-700"
                                    >
                                      Delete
                                    </button>
                                  </>
                                )}
                              </div>
                            ) : null}
                          </div>
                          {thisRowError ? <ErrorLine message={thisRowError} /> : null}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            </>
          )}
        </>
      )}
    </main>
  )
}
