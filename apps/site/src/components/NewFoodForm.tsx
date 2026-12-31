import { useRef, useState } from 'react'

import { allergensForFood } from '@wellness/scan-record'

import { AllergenNote } from '@/components/allergens'

import type { ScanOutcome } from '@/components/ScanSheet'
import { SCAN_REASON_FACT } from '@/lib/scan'
import { PUBLIC_API_BASE } from '@/lib/api'

// The confirm-and-correct step (v2 AC 17, 21).
//
// NOTHING is written until the member saves. A scan is a PREFILL, never a write:
// Open Food Facts is open data and is sometimes wrong, so the member is the
// authority and every field is correctable.
//
// SAVE IS DISABLED WHILE ANY MACRO IS EMPTY. `Foods.macroValidate` rejects a
// non-number on a plain food, so a food cannot be saved with a hole in it.
//
// A macro Open Food Facts does not have is PREFILLED WITH 0 (Alex, 2026-08-03).
// This reverses the earlier rule, which left it blank and made the member type
// the 0 themselves. The reason is practical: in real use the number gets typed
// off the packet when it is on the packet, and when it is missing 0 is what gets
// entered anyway, every time. Automating the step the member always performs is
// not a guess about the food.
//
// What the old rule was protecting is still real, so it is kept as VISIBILITY
// rather than friction: an auto-filled 0 is not silent. `autoZeroed` remembers
// which macros were filled in for the member, the form names them on screen, and
// touching one drops it from the set. A wrong 0 is now findable instead of
// indistinguishable from a measured one, which is what the blank box was really
// buying.

const MACROS = [
  { key: 'calories', label: 'Calories' },
  { key: 'protein', label: 'Protein' },
  { key: 'carbs', label: 'Carbs' },
  { key: 'fat', label: 'Fat' },
  { key: 'fiber', label: 'Fiber' },
] as const

type MacroKey = (typeof MACROS)[number]['key']

const str = (value: number | null | undefined): string =>
  value === null || value === undefined ? '' : String(value)

/**
 * A scanned macro's starting value.
 *
 * `null` here means Open Food Facts had no figure, and it becomes "0" so the
 * member is not made to type the 0 they would always type. It only applies to a
 * HIT: with no prefill at all there is nothing to be missing from, and zeroing a
 * blank form would enable Save on a food nobody has entered.
 */
const scanned = (value: number | null | undefined): string =>
  value === null || value === undefined ? '0' : String(value)

export function NewFoodForm({
  outcome,
  onSaved,
  onClose,
}: {
  outcome: ScanOutcome
  onSaved: (foodId: number) => void
  onClose: () => void
}) {
  const [name, setName] = useState(outcome.prefill?.name ?? '')
  const [grams, setGrams] = useState(str(outcome.prefill?.gramsPerServing))
  const fill = outcome.prefill ? scanned : str
  const [macros, setMacros] = useState<Record<MacroKey, string>>(() => ({
    calories: fill(outcome.prefill?.macros.calories),
    protein: fill(outcome.prefill?.macros.protein),
    carbs: fill(outcome.prefill?.macros.carbs),
    fat: fill(outcome.prefill?.macros.fat),
    fiber: fill(outcome.prefill?.macros.fiber),
  }))

  // The macros the scan filled in with 0 because Open Food Facts had no figure.
  // State, not a ref: the form names these on screen, so a change has to render.
  const [autoZeroed, setAutoZeroed] = useState<Set<MacroKey>>(
    () =>
      new Set(
        outcome.prefill
          ? MACROS.map(({ key }) => key).filter((key) => outcome.prefill!.macros[key] === null)
          : [],
      ),
  )

  // The scan's numbers on a PER-100g basis, kept so that changing the serving
  // weight can rescale them.
  //
  // Without this, `grams` and `macros` drift apart the moment the member touches
  // the serving box - and the 100 g note below actively invites them to. Scan a
  // Coke (42 cal per 100 g, no serving weight on the label), follow the note and
  // type the real 330 g serving, and you would save "1 serving = 330 g, 42 cal":
  // every gram entry after that is wrong by 7.9x, and "300 g = 0.9 servings"
  // reads perfectly plausibly. Macros must describe exactly `gramsPerServing`
  // grams, always.
  const per100gRef = useRef<Record<MacroKey, number | null> | null>(
    outcome.prefill
      ? (Object.fromEntries(
          MACROS.map(({ key }) => {
            const value = outcome.prefill!.macros[key]
            const basis = outcome.prefill!.gramsPerServing
            return [key, value === null ? null : (value / basis) * 100]
          }),
        ) as Record<MacroKey, number | null>)
      : null,
  )

  // A macro the member typed while NO serving weight was on screen. There is no
  // basis to record it against, so it can only be frozen.
  const noBasisRef = useRef<Set<MacroKey>>(new Set())

  /**
   * The member's number is theirs - but it still describes the serving that was on
   * screen when they typed it, and that is the part that must not be lost.
   *
   * So RE-BASE rather than freeze. Freezing looks respectful and quietly corrupts
   * the food: type 140 cal against a 330 g serving, then fix a typo in the serving
   * box, and the untouched macros rescale while the typed one does not. The food
   * saves with calories on a 330 g basis and carbs on a 200 g basis - one number
   * overstated by 1.65x, Save enabled, nothing on screen wrong. That is the same
   * incoherent-pair failure this whole mechanism exists to prevent, just narrowed
   * to whichever field the member corrected.
   *
   * Recording their number back onto the per-100g basis means a later change to the
   * serving weight CARRIES IT ALONG instead of stranding it.
   */
  const setMacro = (key: MacroKey, value: string) => {
    const weight = Number(grams)
    const typed = Number(value)

    if (per100gRef.current && value.trim() !== '' && Number.isFinite(typed) && weight > 0) {
      per100gRef.current[key] = (typed / weight) * 100
      noBasisRef.current.delete(key)
    } else {
      // No usable serving weight, so nothing to re-base against. Freeze it, or a
      // later grams entry would rescale it from Open Food Facts' basis and clobber
      // what the member actually typed.
      noBasisRef.current.add(key)
    }

    // The member has taken ownership of this number, so it is no longer one we
    // filled in for them and must stop being flagged as such.
    setAutoZeroed((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })

    setMacros((prev) => ({ ...prev, [key]: value }))
  }

  const changeGrams = (next: string) => {
    setGrams(next)

    const per100g = per100gRef.current
    const weight = Number(next)
    if (!per100g || !Number.isFinite(weight) || weight <= 0) return

    setMacros((prev) =>
      Object.fromEntries(
        MACROS.map(({ key }) => {
          // Typed with no serving weight on screen: there is no basis for it, so
          // it cannot be rescaled without inventing one.
          if (noBasisRef.current.has(key)) return [key, prev[key]]
          const base = per100g[key]
          // Open Food Facts did not know this one and the member has not filled it
          // in yet. It stays blank, and Save stays disabled until they do.
          if (base === null) return [key, prev[key]]
          return [key, String(Math.round(base * (weight / 100) * 100) / 100)]
        }),
      ) as Record<MacroKey, string>,
    )
  }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const missing = MACROS.filter(({ key }) => macros[key].trim() === '').map((m) => m.label)

  // An EMPTY serving weight is fine: the food is simply servings-only. A negative
  // or zero one is not - and silently dropping it (which is what happens when the
  // POST omits the key) would leave the member wondering why their food never
  // offers grams.
  const badGrams = grams.trim() !== '' && !(Number(grams) > 0)

  const canSave = name.trim() !== '' && missing.length === 0 && !badGrams && !saving

  const save = async () => {
    const allergens = allergensForFood(outcome.prefill)
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`${PUBLIC_API_BASE}/foods`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          macros: Object.fromEntries(MACROS.map(({ key }) => [key, Number(macros[key])])),
          // A serving weight only when we actually have one. Never a guess.
          ...(Number(grams) > 0 ? { gramsPerServing: Number(grams) } : {}),
          // Persist the scanned barcode so the next scan of this packet finds
          // this food instead of creating a duplicate.
          ...(outcome.barcode ? { barcode: outcome.barcode } : {}),
          // Persist what Open Food Facts said about gluten and dairy, so the
          // food carries it into the picker instead of the reading existing
          // only on this screen.
          //
          // WHAT MAY BE CLAIMED is decided in one place, `allergensForFood`,
          // because this form is now reached from two directions: a live scan,
          // and a `/scan` history entry replayed through `recordedScan` (#32).
          // Two copies of the rule would be two answers to "what does a food
          // inherit from a reading", and the weaker one would be the one a
          // member acts on.
          ...(allergens ? { allergens } : {}),
        }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { errors?: { message?: string }[] }
        throw new Error(data.errors?.[0]?.message ?? 'could not save the food')
      }
      const { doc } = (await res.json()) as { doc: { id: number } }
      onSaved(doc.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="New food"
      className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center"
      data-testid="new-food-form"
    >
      <div className="max-h-full w-full overflow-y-auto rounded-t-2xl bg-white p-4 sm:max-w-md sm:rounded-2xl">
        <h2 className="text-lg font-semibold">New food</h2>

        {/* Say what happened, plainly. A miss is not an error, and pretending the
            form arrived by magic would just be confusing. The FACT comes from the
            shared map, so this form and the `/scan` screen cannot end up
            describing the same outcome differently; only the next step below is
            this form's own. */}
        {outcome.reason ? (
          <p
            className="mt-1 text-sm text-neutral-600"
            data-testid="scan-reason-note"
            data-reason={outcome.reason}
          >
            {SCAN_REASON_FACT[outcome.reason](outcome.barcode)} Type the numbers off the packet.
          </p>
        ) : null}
        {outcome.prefill && !outcome.prefill.servingFromLabel ? (
          <p className="mt-1 text-sm text-neutral-600" data-testid="scan-100g-note">
            The packet did not give a serving weight, so these are the numbers per 100 g. Change the
            serving weight to the real one and the numbers follow it.
          </p>
        ) : null}

        {/* An auto-filled 0 is a stand-in, not a reading. Name the ones we filled
            so a wrong one can be found and corrected instead of blending in. */}
        {autoZeroed.size > 0 ? (
          <p className="mt-1 text-sm text-neutral-600" data-testid="scan-zeroed-note">
            The food database had no {MACROS.filter(({ key }) => autoZeroed.has(key))
              .map((m) => m.label.toLowerCase())
              .join(', ')}
            , so we set {autoZeroed.size === 1 ? 'it' : 'those'} to 0. Correct{' '}
            {autoZeroed.size === 1 ? 'it' : 'them'} if the packet says otherwise.
          </p>
        ) : null}

        {outcome.prefill ? <AllergenNote readings={outcome.prefill.allergens} /> : null}

        <label className="mt-3 flex flex-col gap-1">
          <span className="text-sm font-medium text-neutral-700">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="food-name"
            className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
          />
        </label>

        <div className="mt-3 grid grid-cols-2 gap-2">
          {MACROS.map(({ key, label }) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="text-sm font-medium text-neutral-700">{label}</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                value={macros[key]}
                onChange={(e) => setMacro(key, e.target.value)}
                data-testid={`food-${key}`}
                className={`min-h-[44px] rounded-lg border px-3 text-base ${
                  autoZeroed.has(key) ? 'border-amber-400 bg-amber-50' : 'border-neutral-300'
                }`}
              />
              {autoZeroed.has(key) ? (
                <span className="text-xs text-amber-700" data-testid={`food-${key}-zeroed`}>
                  Not in the database, set to 0
                </span>
              ) : null}
            </label>
          ))}
        </div>

        <label className="mt-3 flex flex-col gap-1">
          <span className="text-sm font-medium text-neutral-700">
            Serving weight (grams), optional
          </span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            value={grams}
            onChange={(e) => changeGrams(e.target.value)}
            data-testid="food-grams"
            className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
          />
          <span className="text-xs text-neutral-500">
            Leave it empty for a food with no sensible weight (a scoop, an egg). Those stay in
            servings.
          </span>
        </label>

        {/* Say WHICH numbers are missing, rather than just greying out Save and
            leaving the member to hunt for the empty box. */}
        {missing.length > 0 ? (
          <p className="mt-3 text-sm text-neutral-600" data-testid="food-missing">
            Still needed: {missing.join(', ')}.
          </p>
        ) : null}

        {badGrams ? (
          <p className="mt-2 text-sm text-red-700" data-testid="food-bad-grams">
            A serving weight has to be greater than zero. Leave it empty for a food with no sensible
            weight.
          </p>
        ) : null}

        {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={!canSave}
            onClick={() => void save()}
            data-testid="food-save"
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save food'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-neutral-300 px-4 text-base"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
