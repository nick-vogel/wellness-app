import { useEffect, useRef, useState } from 'react'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'

import { AppleHealthSection } from '@/components/AppleHealthSection'
import { fetchMe, passkeyAdd, signOut, type Me } from '@/lib/auth'
import { PUBLIC_API_BASE } from '@/lib/api'

export const Route = createFileRoute('/account')({
  loader: () => fetchMe(),
  component: Account,
})

function Account() {
  const me = Route.useLoaderData()
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!me) return null

  const addPasskey = async () => {
    setBusy(true)
    setError(null)
    try {
      await passkeyAdd()
      await router.invalidate()
    } catch {
      setError('Adding a passkey did not complete. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const logout = async () => {
    await signOut()
    window.location.href = '/login'
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 p-6">
      {me.weightTrackerEnabled ? (
        <header className="flex flex-col gap-3">
          <h1 className="text-2xl font-bold text-indigo-900">Account</h1>
          <nav className="flex items-center gap-2">
            <Link
              to="/"
              className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Today
            </Link>
            <Link
              to="/workouts"
              className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Workouts
            </Link>
            <Link
              to="/weight"
              className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Weight
            </Link>
          </nav>
        </header>
      ) : (
        <header className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-indigo-900">Account</h1>
          <nav className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Today
            </Link>
            <Link
              to="/workouts"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              Workouts
            </Link>
          </nav>
        </header>
      )}
      <p className="text-sm text-gray-600">
        {me.name} ({me.email})
      </p>

      <TrackingSection me={me} onSaved={() => void router.invalidate()} />

      <WeightTrackerSection me={me} onSaved={() => void router.invalidate()} />

      <AppleHealthSection syncToken={me.syncToken} onChanged={() => void router.invalidate()} />

      <TargetsSection me={me} onSaved={() => void router.invalidate()} />

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">Passkeys</h2>
        <ul className="flex flex-col gap-2" aria-label="Registered passkeys">
          {(me.passkeys ?? []).map((p) => (
            <li key={p.credentialId} className="rounded-md border border-gray-200 p-3 text-sm">
              <span className="font-medium">{p.deviceName || 'Passkey'}</span>
              <span className="block text-xs text-gray-500">
                added {p.createdAt ? new Date(p.createdAt).toLocaleDateString() : 'earlier'}
              </span>
            </li>
          ))}
          {(me.passkeys ?? []).length === 0 ? (
            <li className="text-sm text-gray-500">No passkeys yet.</li>
          ) : null}
        </ul>
        {error ? (
          <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          onClick={addPasskey}
          disabled={busy}
          className="min-h-12 rounded-lg bg-indigo-600 px-6 py-3 text-base font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Waiting for your passkey...' : 'Add a passkey'}
        </button>
      </section>

      <button
        type="button"
        onClick={logout}
        className="min-h-12 rounded-lg border border-gray-300 px-6 py-3 text-base font-medium"
      >
        Sign out
      </button>
    </main>
  )
}

const TRACKING_MODES = [
  {
    value: 'macros',
    label: 'Calories plus macros',
    hint: 'Your meal plan, with protein, carbs and fat.',
  },
  {
    value: 'calories',
    label: 'Calories only',
    hint: 'A blank log each day. Everything you add counts as eaten.',
  },
] as const

/**
 * Pick what your day tracks (wellness#50). Saved on tap, own row only; the
 * other member's mode is changed by an admin in the Payload admin, as with
 * targets. Switching hides nothing for good: the plan comes back on a switch
 * back to macros.
 */
function TrackingSection({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [mode, setMode] = useState<Me['trackingMode']>(me.trackingMode)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setMode(me.trackingMode)
  }, [me.trackingMode])

  const choose = async (next: Me['trackingMode']) => {
    if (next === mode) return
    const previous = mode
    setMode(next)
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`${PUBLIC_API_BASE}/users/${me.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingMode: next }),
      })
      if (!res.ok) throw new Error('could not save what to track')
      onSaved()
    } catch (e) {
      setMode(previous)
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2" disabled={saving}>
        <legend className="mb-1 text-lg font-medium">What to track</legend>
        {TRACKING_MODES.map((option) => (
          <label
            key={option.value}
            className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border p-3 ${
              mode === option.value ? 'border-indigo-500 bg-indigo-50' : 'border-neutral-300'
            }`}
          >
            <input
              type="radio"
              name="tracking-mode"
              value={option.value}
              checked={mode === option.value}
              onChange={() => void choose(option.value)}
              className="mt-1 h-5 w-5"
            />
            <span className="flex flex-col">
              <span className="text-base font-medium">{option.label}</span>
              <span className="text-sm text-gray-600">{option.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {error ? (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </section>
  )
}

function WeightTrackerSection({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(me.weightTrackerEnabled)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setEnabled(me.weightTrackerEnabled)
  }, [me.weightTrackerEnabled])

  const toggle = async (next: boolean) => {
    const previous = enabled
    setEnabled(next)
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`${PUBLIC_API_BASE}/users/${me.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weightTrackerEnabled: next }),
      })
      if (!res.ok) throw new Error('could not save weight tracker setting')
      onSaved()
    } catch (e) {
      setEnabled(previous)
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-medium">Weight tracker</h2>
      <label
        className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border p-3 ${
          enabled ? 'border-indigo-500 bg-indigo-50' : 'border-neutral-300'
        }`}
      >
        <input
          type="checkbox"
          checked={enabled}
          disabled={saving}
          onChange={(e) => void toggle(e.target.checked)}
          data-testid="weight-tracker-toggle"
          className="mt-1 h-5 w-5"
        />
        <span className="flex flex-col">
          <span className="text-base font-medium">Track my weight</span>
          <span className="text-sm text-gray-600">
            Adds a Weight page. Only you can see your readings.
          </span>
        </span>
      </label>
      {error ? (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </section>
  )
}

const TARGETS = [
  { key: 'calories', label: 'Calories' },
  { key: 'protein', label: 'Protein (g)' },
  // The carb target is NET carbs (2026-07-16): the daily view's figure and
  // every comparison read net, so the box the number is typed into says net.
  { key: 'carbs', label: 'Net carbs (g)' },
  { key: 'fat', label: 'Fat (g)' },
] as const

type TargetKey = (typeof TARGETS)[number]['key']

/**
 * Edit your own daily macro targets. The totals bar's deltas and "left today"
 * figures compare against these; an EMPTY box means "no target for this one"
 * and the bar simply shows no comparison for it - an honest null, never a
 * guessed number.
 *
 * The PATCH sends every box shown, with explicit nulls: Payload merges a
 * partial group on update, so omitting a cleared key would silently keep its
 * old value. In calories-only mode (wellness#50) only the calories box is
 * shown and sent, and that same merge keeps the macro targets as they were
 * for a switch back.
 */
function TargetsSection({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const shown =
    me.trackingMode === 'calories' ? TARGETS.filter(({ key }) => key === 'calories') : TARGETS
  const [values, setValues] = useState<Record<TargetKey, string>>(() => ({
    calories: me.macroTargets.calories?.toString() ?? '',
    protein: me.macroTargets.protein?.toString() ?? '',
    carbs: me.macroTargets.carbs?.toString() ?? '',
    fat: me.macroTargets.fat?.toString() ?? '',
  }))
  const prevTargets = useRef(me.macroTargets)
  useEffect(() => {
    const prev = prevTargets.current
    prevTargets.current = me.macroTargets
    setValues((current) => {
      const next = { ...current }
      let changed = false
      for (const { key } of TARGETS) {
        if (me.macroTargets[key] !== prev[key]) {
          next[key] = me.macroTargets[key]?.toString() ?? ''
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [
    me.macroTargets.calories,
    me.macroTargets.protein,
    me.macroTargets.carbs,
    me.macroTargets.fat,
  ])
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Negative targets are meaningless; empty is a valid "no target".
  const bad = shown.filter(
    ({ key }) => values[key].trim() !== '' && !(Number(values[key]) >= 0),
  )

  const save = async () => {
    setSaving(true)
    setSaved(false)
    setError(null)
    try {
      const res = await fetch(`${PUBLIC_API_BASE}/users/${me.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          macroTargets: Object.fromEntries(
            shown.map(({ key }) => [
              key,
              values[key].trim() === '' ? null : Number(values[key]),
            ]),
          ),
        }),
      })
      if (!res.ok) throw new Error('could not save your targets')
      setSaved(true)
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-medium">Daily targets</h2>
      <p className="text-sm text-gray-600">
        What the totals bar compares your day against. Leave a box empty to skip that target.
      </p>
      <div className="grid grid-cols-2 gap-2">
        {shown.map(({ key, label }) => (
          <label key={key} className="flex flex-col gap-1">
            <span className="text-sm font-medium text-neutral-700">{label}</span>
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              value={values[key]}
              onChange={(e) => {
                setSaved(false)
                setValues((prev) => ({ ...prev, [key]: e.target.value }))
              }}
              data-testid={`target-${key}`}
              className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
            />
          </label>
        ))}
      </div>
      {bad.length > 0 ? (
        <p className="text-sm text-red-700" data-testid="targets-bad">
          A target cannot be negative: {bad.map((b) => b.label).join(', ')}.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => void save()}
        disabled={saving || bad.length > 0}
        data-testid="targets-save"
        className="min-h-12 rounded-lg bg-indigo-600 px-6 py-3 text-base font-medium text-white disabled:opacity-50"
      >
        {saving ? 'Saving...' : saved ? 'Saved' : 'Save targets'}
      </button>
    </section>
  )
}
