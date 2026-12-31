import type { DurationParts } from '@/lib/workouts'

// hh:mm:ss entry as three small fields (2026-07-09 request); the API stores
// canonical seconds (durationSeconds) via partsToSeconds.
export function TimeFields({
  value,
  onChange,
  disabled,
}: {
  value: DurationParts
  onChange: (next: DurationParts) => void
  disabled?: boolean
}) {
  const field = (key: keyof DurationParts, label: string, max?: number) => (
    <label className="flex w-16 flex-col gap-1 text-sm">
      {label}
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        value={value[key]}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2 disabled:bg-neutral-100"
      />
    </label>
  )
  return (
    <fieldset className="flex items-end gap-1">
      <legend className="sr-only">Time (hours, minutes, seconds)</legend>
      {field('h', 'hh')}
      {field('m', 'mm', 59)}
      {field('s', 'ss', 59)}
    </fieldset>
  )
}
