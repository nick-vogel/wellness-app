import { useEffect, useState } from 'react'
import {
  targetFromDeficit,
  type CalorieSuggestion as Suggestion,
} from '@wellness/calorie-suggestion'

import { ErrorLine } from '@/components/ErrorLine'
import type { Me } from '@/lib/auth'
import { api } from '@/lib/api'

const count = (value: number): string => value.toLocaleString('en-US')

const trend = (lbsPerWeek: number): string => {
  if (lbsPerWeek === 0) return 'holding steady'
  return `going ${lbsPerWeek < 0 ? 'down' : 'up'} about ${Math.abs(lbsPerWeek)} lb a week`
}

/**
 * A calorie target worked out from the member's own log and weigh-ins
 * (wellness#61). It never changes the target by itself: targets compare live, so
 * one that moved would recolor every past day. The member types the deficit, and
 * it is not stored.
 *
 * Nothing shows without enough data. A failed request shows nothing either: a
 * member with no suggestion would read an error about one they never had.
 */
export function CalorieSuggestion({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  const [deficit, setDeficit] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const load = async () => {
      const res = await api('/calorie-suggestion')
      const next = res.ok ? ((await res.json()) as { suggestion: Suggestion | null }) : null
      if (current) setSuggestion(next?.suggestion ?? null)
    }
    load().catch(() => {
      if (current) setSuggestion(null)
    })
    return () => {
      current = false
    }
  }, [me.id, me.weightTrackerEnabled])

  if (!suggestion) return null

  const target = targetFromDeficit(suggestion.burnCalories, deficit)

  const use = async () => {
    if (target === null) return
    setSaving(true)
    setError(null)
    try {
      // Payload merges a partial group, so the macro targets stay as they are.
      const res = await api(`/users/${me.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ macroTargets: { calories: target } }),
      })
      if (!res.ok) throw new Error('Could not save your target. Try again.')
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section
      aria-label="Suggested calorie target"
      className="flex flex-col gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3"
    >
      <h3 className="text-base font-medium">
        You burn about {count(suggestion.burnCalories)} calories a day
      </h3>
      <p className="text-sm text-gray-700">
        An estimate from the last {suggestion.windowDays} days: {suggestion.completeDays} finished
        days averaging {count(suggestion.averageEaten)} calories, and {suggestion.weighInDays} days
        with a weigh-in. Your weight is {trend(suggestion.weeklyChangeLbs)}.
      </p>
      <label className="flex flex-col gap-1">
        <span className="text-sm font-medium text-neutral-700">Calories to cut each day</span>
        <input
          type="text"
          inputMode="numeric"
          value={deficit}
          onChange={(e) => setDeficit(e.target.value)}
          className="min-h-[44px] rounded-lg border border-neutral-300 bg-white px-3 text-base"
        />
      </label>
      {error ? <ErrorLine message={error} /> : null}
      {target === null ? null : target === me.macroTargets.calories ? (
        <p role="status" className="text-sm text-gray-700">
          Your calorie target is {count(target)}.
        </p>
      ) : (
        <button
          type="button"
          onClick={() => void use()}
          disabled={saving}
          className="min-h-12 rounded-lg bg-indigo-600 px-6 py-3 text-base font-medium text-white disabled:opacity-50"
        >
          {saving ? 'Saving...' : `Use ${count(target)} as my target`}
        </button>
      )}
    </section>
  )
}
