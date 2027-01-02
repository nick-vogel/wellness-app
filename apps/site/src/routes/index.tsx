import { useCallback, useEffect, useRef, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'

import { AmountField } from '@/components/AmountField'
import { evaluateCalorieTarget } from '@wellness/calorie-band'
import { describeAmount, supportsRealUnits, toQty, type Unit } from '@wellness/units'
import { formatPerServing } from '@wellness/row-label'
import {
  macroExclusionLine,
  macroFigure,
  quickEntryLabel,
  type QuickEntryPair,
} from '@wellness/quick-entry'
import { AllergenChips, type FoodAllergens } from '@/components/allergens'
import { CalorieLog, DoneForToday } from '@/components/CalorieLog'
import { ErrorLine } from '@/components/ErrorLine'
import { NavButton } from '@/components/NavButton'
import { NewComboForm } from '@/components/NewComboForm'
import { NewFoodForm } from '@/components/NewFoodForm'
import { QuickEntryDialog, QuickEntryForm, QuickRecents } from '@/components/QuickEntry'
import { ScanSheet, type ScanOutcome } from '@/components/ScanSheet'
import {
  FIGURES,
  TotalsBar,
  type MacroCoverage,
  type MacroFigures,
  type TotalsMode,
} from '@/components/TotalsBar'
import { amountFromQty, convertUnit, type AmountValue } from '@/lib/amount'
import { api, expectOk, expectPayloadOk } from '@/lib/api'
import { askEarly, DAY_PATH, dayWorkoutsPath, takeEarly } from '@/lib/earlyDay'
import { formatQty } from '@/lib/format'
import { onHealthSynced } from '@/lib/iosApp'
import { lookUpBarcode, type FoodOption, type ScanLookup } from '@/lib/scan'
import { sessionDetail, sessionTitle, type SessionSummary } from '@/lib/workouts'

// The daily view: sequential flow (dinner -> gate question -> the member's
// day), all answers PER MEMBER (per-member-days spec) - the other member's
// dinner shows as a named suggestion, never an answer; the gate question is
// always the member's own. Per-person check-offs, live totals with deltas.
// Client-side fetching per plan Decision 9: initial data and every mutation
// go through `api()`, behind a loading skeleton, except the first load of the
// day and its workouts, which the head script asks for (lib/earlyDay.ts);
// the state refetch after an answer change is what regenerates this
// member's day (pull-based). A member in calories-only mode (wellness#50)
// skips the questions and gets a flat log instead; the mode is read from
// `state.mode`, so a switch on /account applies on the next refetch.

type FoodStateRow = {
  kind: 'food'
  id: number
  /** Null on a row logged in calories mode. */
  mealSlot: string | null
  food: {
    id: number
    name: string
    isCombo: boolean
    gramsPerServing: number | null
    /** For an overridden combo row this describes the OVERRIDE, not the combo. */
    allergens?: FoodAllergens
  }
  qty: number
  checked: boolean
  hasComboOverride: boolean
  macros: MacroFigures
}

// A quick entry (wellness#52): a calorie number and an optional name, no food.
// Its macros are unknown, so they are null and a reader must narrow on `kind`
// before it can round one.
type QuickStateRow = {
  kind: 'quick'
  id: number
  mealSlot: string | null
  name: string | null
  checked: true
  macros: { [K in keyof MacroFigures]: K extends 'calories' ? number : null }
}

type StateRow = FoodStateRow | QuickStateRow

type DailyState = {
  date: string
  mode: 'macros' | 'calories'
  myDay: {
    id: number
    date: string
    dinner: { id: number; name: string } | null
    gateAnswer: 'yes' | 'no' | null
    loggedComplete: boolean
  } | null
  gatingFood: { id: number; name: string } | null
  suggestion: { memberName: string; dinner: { id: number; name: string } } | null
  noTemplate: { dinner: string; gateAnswer: 'yes' | 'no' | null } | null
  rows: StateRow[]
  totals: { consumed: MacroFigures; planned: MacroFigures }
  // How many food rows and quick entries each basis covers: protein, net carbs
  // and fat leave the quick entries out.
  macroCoverage: MacroCoverage
  targets: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat', number>>
  // deltas = planned - target: positive means over target (macros render red;
  // calories use the three-band rule in @wellness/calorie-band).
  deltas: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat', number>>
  // remaining = target - consumed: positive means still to eat (macros render
  // red only when negative; calories use the three-band rule). This is the
  // inverse of deltas, so the two must never share a color branch.
  remaining: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat', number>>
  // About how much protein to eat today, from recent weigh-ins (wellness#119).
  // Null when the server has no figure, or a protein target is already shown.
  // Absent while a deploy has this page live before the cms that sends it.
  proteinGuideGrams?: number | null
  // Synced step count for `date` from daily-health-totals (wellness#123).
  // Absent while a deploy has this page live before the cms that sends it.
  steps?: number | null
}

const TOTALS_MODE_KEY = 'wellness.totalsMode'

type DinnerOption = { id: number; name: string }

// A /daily/per-unit entry: one unit's macros plus the food's name. Cached at
// module scope for the page's lifetime - macro edits are rare, and a stale
// per-serving line in the picker is tolerable where a missing one just renders
// nothing (never zeros).
type PerUnitEntry = {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
  name: string
}
const perUnitCache = new Map<string, PerUnitEntry>()

// Mirrors MEAL_SLOT_OPTIONS on the cms side (the check-offs enum).
const MEAL_SLOTS = ['1', '2', '3', '4', '5', '6']

/** Covers the gap in a double tap. A chosen value, not a measured one. */
const DOUBLE_TAP_MS = 400

const postAnswers = (body: Record<string, unknown>) =>
  api('/daily/answers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const getJson = async <T,>(path: string, failed: string, asked = api(path)): Promise<T> => {
  const data = await asked
    .then((res) => (res.ok ? (res.json() as Promise<T>) : null))
    .catch(() => null)
  if (!data) throw new Error(failed)
  return data
}

const fetchDay = () => getJson<DailyState>(DAY_PATH, 'could not load your day', takeEarly('day'))

const fetchDinners = async () => {
  const path = '/dinners?limit=100&depth=0&sort=name'
  return (await getJson<{ docs: DinnerOption[] }>(path, 'could not load dinners')).docs
}

const fetchFoods = async () => {
  const path = '/foods?limit=300&depth=0&sort=name'
  return (await getJson<{ docs: FoodOption[] }>(path, 'could not load foods')).docs
}

/**
 * One thing the page loads, with the error to show for it. Loads overlap and can
 * answer out of order, so only the latest one asked for decides the data and the
 * error: an older day would un-check a row the server has checked, and an older
 * food list would drop a food that was just created. Until something has loaded,
 * any answer is shown, since it has nothing newer to replace.
 *
 * `load` is for an answer the member waits on. `refresh` fails quietly, unless
 * nothing has loaded yet or it overtook a `load`: then no other request is left to
 * report the failure. Both give the data, or null when their own request failed.
 */
function useLoad<T>(fetchData: () => Promise<T>, show: (data: T) => void) {
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(0)
  const waiting = useRef(true)
  const loaded = useRef(false)
  const refresh = useCallback(async (): Promise<T | null> => {
    const seq = ++asked.current
    try {
      const data = await fetchData()
      const latest = seq === asked.current
      if (latest || !loaded.current) {
        loaded.current = true
        show(data)
      }
      if (latest) {
        waiting.current = false
        setError(null)
      }
      return data
    } catch (e) {
      if (seq === asked.current && waiting.current) setError((e as Error).message)
      return null
    }
  }, [fetchData, show])
  const load = useCallback(() => {
    waiting.current = true
    return refresh()
  }, [refresh])
  return { error, load, refresh }
}

export const Route = createFileRoute('/')({
  head: ({ match }) => {
    const { me } = match.context
    return me ? { scripts: [{ children: askEarly(me.id) }] } : {}
  },
  component: DailyView,
})

function DailyView() {
  const { me } = Route.useRouteContext()
  const [state, setState] = useState<DailyState | null>(null)
  const [dinners, setDinners] = useState<DinnerOption[]>([])
  const [error, setError] = useState<string | null>(null)
  // Check-offs still being saved, by row. A reload may have read the day before
  // the save landed, so these rows keep what the member tapped.
  const savingChecks = useRef(new Map<number, { checked: boolean }>())
  const showDay = useCallback((next: DailyState) => {
    setState({
      ...next,
      rows: next.rows.map((row) =>
        row.kind === 'food' ? { ...row, ...savingChecks.current.get(row.id) } : row,
      ),
    })
  }, [])
  const { error: dayError, load: loadDay, refresh: refreshDay } = useLoad(fetchDay, showDay)
  const {
    error: dinnersError,
    load: loadDinners,
    refresh: refreshDinners,
  } = useLoad(fetchDinners, setDinners)
  const [foods, setFoods] = useState<FoodOption[] | null>(null)
  const { error: foodsError, load: loadFoods, refresh: refreshFoods } = useLoad(fetchFoods, setFoods)
  const [busy, setBusy] = useState(false)
  const [changingDinner, setChangingDinner] = useState(false)
  const [changingGate, setChangingGate] = useState(false)

  // Totals-bar mode. A per-device display preference, so it lives in
  // localStorage, not on the user. Read in an effect, never at render: this
  // route renders under Nitro SSR, where localStorage does not exist.
  const [totalsMode, setTotalsMode] = useState<TotalsMode>('eaten')
  useEffect(() => {
    const saved = window.localStorage.getItem(TOTALS_MODE_KEY)
    if (saved === 'eaten' || saved === 'planned') setTotalsMode(saved)
  }, [])
  const toggleTotalsMode = useCallback(() => {
    setTotalsMode((prev) => {
      const next = prev === 'eaten' ? 'planned' : 'eaten'
      window.localStorage.setItem(TOTALS_MODE_KEY, next)
      return next
    })
  }, [])

  // THIS member's newest workouts, asked for beside the day so that its box comes
  // with the checklist, not after it. A failure shows no box, and never holds up
  // the day.
  const [workouts, setWorkouts] = useState<SessionSummary[]>([])
  const memberId = me?.id
  const fetchWorkouts = useCallback(async () => {
    const path = dayWorkoutsPath(memberId!)
    const failed = 'could not load your workouts'
    return (await getJson<{ docs: SessionSummary[] }>(path, failed, takeEarly('workouts'))).docs
  }, [memberId])
  const { load: loadWorkouts } = useLoad(fetchWorkouts, setWorkouts)
  const askedBesideDay = useRef(false)

  useEffect(() => {
    askedBesideDay.current = true
    void loadWorkouts()
    void loadDay()
    void loadDinners()
  }, [loadDay, loadDinners, loadWorkouts])

  const date = state?.date
  useEffect(() => {
    // A page left open over midnight asks again when the day turns.
    if (!date) return
    if (askedBesideDay.current) askedBesideDay.current = false
    else void loadWorkouts()
  }, [date, loadWorkouts])

  const askAgainForDay = useCallback(() => {
    // The first day may have failed or still be out, maybe for hours. The one that
    // comes now needs workouts as new as it is.
    askedBesideDay.current = false
    void refreshDay()
  }, [refreshDay])

  useEffect(() => {
    // A phone that slept on this page overnight refetches when it wakes, so
    // the view rolls to the new day (and picks up the other member's
    // answers) without a manual reload. Dinners that failed to load are asked
    // for again, or the dinner question would have nothing to pick.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      askAgainForDay()
      if (dinnersError) void refreshDinners()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [askAgainForDay, refreshDinners, dinnersError])

  useEffect(() => onHealthSynced(askAgainForDay), [askAgainForDay])

  const openDinnerPicker = () => {
    setChangingDinner(true)
    // A dinner added in the admin since page load should be pickable.
    void refreshDinners()
  }

  const submitAnswers = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    try {
      const res = await postAnswers(body)
      if (!res.ok) throw new Error('could not save the answer')
      await loadDay()
      setChangingDinner(false)
      setChangingGate(false)
    } catch (e) {
      setError((e as Error).message)
      await refreshDay()
    } finally {
      setBusy(false)
    }
  }

  // Reset my day: two-tap confirm, then the endpoint deletes this member's
  // rows + stamp and the refetch regenerates a fresh unchecked day.
  const [resetArmed, setResetArmed] = useState(false)
  const doReset = async () => {
    if (!resetArmed) {
      setResetArmed(true)
      return
    }
    setResetArmed(false)
    setBusy(true)
    setError(null)
    try {
      const res = await api('/daily/reset', { method: 'POST' })
      if (!res.ok) throw new Error('could not reset your day')
      await loadDay()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const [swapRow, setSwapRow] = useState<FoodStateRow | null>(null)
  const [amountRow, setAmountRow] = useState<FoodStateRow | null>(null)
  const [quickRow, setQuickRow] = useState<QuickStateRow | null>(null)
  // The scan flow (v2 phase 5): scanning -> the confirm form -> a new food.
  const [scanning, setScanning] = useState(false)
  const [scanOutcome, setScanOutcome] = useState<ScanOutcome | null>(null)
  const [creatingCombo, setCreatingCombo] = useState(false)
  const [adding, setAdding] = useState(false)
  const [addSlot, setAddSlot] = useState('1')
  // A food the add picker should open directly on (the amount step): the food a
  // scan just created, or the existing food a barcode matched. Cleared when the
  // picker closes so a later manual "Add an item" starts at the list.
  const [addFocus, setAddFocus] = useState<FoodOption | null>(null)
  // A failed write from the Add, Swap or quick entry dialog is shown inside that
  // dialog, which stays open with what was typed: the page's own error line
  // sits behind the dialog, out of sight (wellness#52). A retry or a close
  // clears it.
  const [dialogError, setDialogError] = useState<string | null>(null)
  // A failed load is kept apart from a failed action: a load that works later
  // clears its own error, and must not hide why a save was refused. An open
  // picker shows the food list's error itself, in sight.
  const pageError =
    error ?? dayError ?? dinnersError ?? (adding || swapRow ? null : foodsError)
  // Counts the dialogs left, so a write still going when its dialog closed fails
  // on the page, and not in a later dialog or nowhere, and closes no later one.
  const dialogsLeft = useRef(0)
  const leaveDialog = () => {
    dialogsLeft.current++
    setDialogError(null)
  }
  const closeAdd = () => {
    setAdding(false)
    setAddFocus(null)
    leaveDialog()
  }
  const closeQuick = () => {
    setQuickRow(null)
    leaveDialog()
  }
  const closeSwap = () => {
    setSwapRow(null)
    leaveDialog()
  }
  // A picker opens on the list it has and asks for a fresh one: the other member
  // may have added a food since.
  const openSwap = (row: FoodStateRow) => {
    leaveDialog()
    setSwapRow(row)
    void refreshFoods()
  }

  // A packet we already have must not wait for Open Food Facts, or fail with it, so
  // the food list is asked for beside the scan and a match opens at once. The scan
  // runs on behind it and still writes the history row.
  //
  // Matched strictly by barcode, never by name, and only in a list asked for after
  // the scan: on the list already on screen the barcode may since have moved, and a
  // wrong food is this app's forbidden failure mode. With no food found, the unique
  // barcode index backstops the save.
  const lookUpForDay = async (barcode: string): Promise<ScanLookup> => {
    const asked = lookUpBarcode(barcode)
    // Not through `refreshFoods`: a scan can be cancelled, and a new packet needs no
    // list, so this request must not decide the page's list or its error.
    const listed = fetchFoods()
      .then((docs) => docs.find((food) => food.barcode === barcode))
      .catch(() => undefined)
    // Only a new packet can be settled without the list.
    const food = await Promise.race([
      listed,
      asked.then((answer) => (answer.ok && answer.existingFoodId === null ? undefined : listed)),
    ])
    if (!food) return asked
    const found = { existingFoodId: food.id, existingFood: food }
    return { ok: true, prefill: null, reason: null, previous: null, ...found }
  }

  const handleScanDone = async (outcome: ScanOutcome) => {
    setScanning(false)
    if (outcome.existingFoodId !== null) {
      setError(null)
      // So the picker's Back view is current too.
      if (outcome.existingFood) void refreshFoods()
      // The cms can know a food the scan's list did not have: that list failed, or
      // the other member saved the food in between. Asked for here and not in
      // `lookUpForDay`, which runs on after a Cancel.
      const known =
        outcome.existingFood ??
        (await loadFoods())?.find((food) => food.id === outcome.existingFoodId)
      if (known) {
        setAddFocus(known)
        setAdding(true)
        return
      }
    }
    setScanOutcome(outcome)
  }

  // Inline combo editing, EPHEMERAL and per-person (testing feedback
  // 2026-07-09, revised same day): the editor writes a comboOverride onto
  // this member's own check-off row - today only, this member only. The
  // shared combo definition (admin-editable) is never touched.
  const [comboEditRow, setComboEditRow] = useState<FoodStateRow | null>(null)
  const openComboEdit = (row: FoodStateRow) => {
    setComboEditRow(row)
    void refreshFoods()
  }

  // A refusal or a network failure keeps the dialog open and says why inside
  // it. Once the write lands the dialog closes, so a failed reload after that
  // goes to the page.
  const writeFromDialog = async (
    write: () => Promise<Response>,
    refused: string,
    close: () => void,
  ) => {
    const left = dialogsLeft.current
    setBusy(true)
    setError(null)
    setDialogError(null)
    try {
      try {
        await expectOk(await write(), refused)
      } catch (e) {
        const showError = left === dialogsLeft.current ? setDialogError : setError
        showError((e as Error).message)
        return
      }
      if (left === dialogsLeft.current) close()
      await loadDay()
    } finally {
      setBusy(false)
    }
  }

  // A quick entry goes to the meal chosen in the Add dialog; in calories mode
  // the server ignores the slot. A recent's one tap comes through here too.
  const doQuickAdd = (entry: QuickEntryPair) =>
    writeFromDialog(
      () =>
        api('/daily/quick', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            calories: entry.calories,
            name: entry.name,
            ...(state?.mode === 'calories' ? {} : { mealSlot: addSlot }),
          }),
        }),
      'could not add the quick entry',
      closeAdd,
    )

  const doQuickEdit = (row: QuickStateRow, entry: QuickEntryPair) =>
    writeFromDialog(
      () =>
        api('/daily/quick-edit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rowId: row.id, calories: entry.calories, name: entry.name }),
        }),
      'could not change the quick entry',
      closeQuick,
    )

  const doQuickRemove = (row: QuickStateRow) =>
    writeFromDialog(
      () => api(`/check-offs/${row.id}?depth=0`, { method: 'DELETE' }),
      'could not remove the quick entry',
      closeQuick,
    )

  // The x on a calorie-log row (wellness#142). There is no dialog, so a failure
  // goes to the page. The rows hold still, their buttons off, for as long as a
  // double tap lasts: a fast reply would slide the next row's x under the second tap.
  const doLogRemove = async (row: StateRow) => {
    setBusy(true)
    setError(null)
    try {
      const [res] = await Promise.all([
        api(`/check-offs/${row.id}?depth=0`, { method: 'DELETE' }),
        new Promise((done) => setTimeout(done, DOUBLE_TAP_MS)),
      ])
      if (!res.ok) throw new Error('could not remove the item')
      // Gone on the server, so gone here even if the reload fails.
      setState((prev) =>
        prev ? { ...prev, rows: prev.rows.filter((r) => r.id !== row.id) } : prev,
      )
      await loadDay()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // Add an item that is not in today's plan. Adding a food already in that meal
  // sums into its row, server-side, so there is nothing to reconcile here. In
  // calories mode there is no meal: the server logs a new row, checked.
  //
  // The amount goes over as { amount, unit }: the SERVER converts it to the
  // stored serving multiplier, so the browser never does the arithmetic and
  // there is no second conversion to keep in step.
  const doAdd = (foodId: number, amount: AmountValue) =>
    writeFromDialog(
      () =>
        api('/daily/add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(state?.mode === 'calories' ? {} : { mealSlot: addSlot }),
            foodId,
            amount: Number(amount.amount),
            unit: amount.unit,
          }),
        }),
      'could not add the item',
      closeAdd,
    )

  // v2 AC 22: change how much of a row you actually had. For today only, like a
  // swap: the template is never written back to.
  const doAmount = async (row: FoodStateRow, amount: AmountValue) => {
    setBusy(true)
    setError(null)
    try {
      const res = await api('/daily/amount', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rowId: row.id,
          amount: Number(amount.amount),
          unit: amount.unit,
        }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'could not change the amount')
      }
      setAmountRow(null)
      await loadDay()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const doSwap = (row: FoodStateRow, foodId: number) =>
    writeFromDialog(
      () =>
        api('/daily/swap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rowId: row.id, foodId }),
        }),
      'could not swap the item',
      closeSwap,
    )

  const doRemove = (row: FoodStateRow) =>
    writeFromDialog(
      () => api(`/check-offs/${row.id}?depth=0`, { method: 'DELETE' }),
      'could not remove the item',
      closeSwap,
    )

  const toggleRow = async (row: FoodStateRow) => {
    if (!state) return
    // Optimistic flip; any write error falls back to a full state refetch
    // (the pull-based model makes that cheap and always-correct). Functional
    // updater: two rapid toggles in one render window must not clobber each
    // other through a stale captured state.
    const next = !row.checked
    setState((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.id === row.id && r.kind === 'food' ? { ...r, checked: next } : r,
            ),
          }
        : prev,
    )
    const saving = { checked: next }
    savingChecks.current.set(row.id, saving)
    setError(null)
    const saved = await api(`/check-offs/${row.id}?depth=0`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ checked: next }),
    }).then(
      (res) => res.ok,
      () => false,
    )
    // A second tap on this row has its own save, which still holds it.
    if (savingChecks.current.get(row.id) === saving) savingChecks.current.delete(row.id)
    // Reload on SUCCESS too, not only on failure: the totals bar shows what has
    // been eaten, and that number lives on the server (the site renders macros,
    // it never sums them). Without this the checkbox would move and the totals
    // would not.
    if (saved) await loadDay()
    else if (!(await loadDay())) setError('could not sync your check-off')
  }

  if (!state) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col gap-4 p-4">
        <Header name={me?.name} weightTrackerEnabled={Boolean(me?.weightTrackerEnabled)} />
        <p className="animate-pulse text-sm text-neutral-500" role="status">
          Loading your day...
        </p>
        {pageError ? <ErrorLine message={pageError} /> : null}
      </main>
    )
  }

  const day = state.myDay
  const caloriesOnly = state.mode === 'calories'
  const needsDinner = !caloriesOnly && (!day?.dinner || changingDinner)
  const needsGate =
    !caloriesOnly && Boolean(state.gatingFood) && (!day?.gateAnswer || changingGate)

  return (
    <main
      className="mx-auto flex min-h-screen max-w-md flex-col gap-4 p-4"
      // The totals bar is FIXED, so the page reserves its height, which on an iPhone
      // includes the home-indicator inset. Without it "Reset my day" sits under the
      // bar, and no test can catch that: the e2e viewport has no inset.
      style={{ paddingBottom: 'calc(9.5rem + env(safe-area-inset-bottom, 0px))' }}
    >
      <Header name={me?.name} weightTrackerEnabled={Boolean(me?.weightTrackerEnabled)} />
      {pageError ? <ErrorLine message={pageError} /> : null}

      {state.proteinGuideGrams ||
      (typeof state.steps === 'number' && Number.isFinite(state.steps)) ? (
        <div className="flex flex-col gap-1">
          {state.proteinGuideGrams ? (
            <p className="text-sm text-neutral-600" data-testid="protein-guide">
              Protein: aim for about {state.proteinGuideGrams} g today
            </p>
          ) : null}
          {typeof state.steps === 'number' && Number.isFinite(state.steps) ? (
            <p className="text-sm text-neutral-600" data-testid="daily-steps">
              Steps: {state.steps.toLocaleString('en-US')} today
            </p>
          ) : null}
        </div>
      ) : null}

      {needsDinner ? (
        <section aria-labelledby="dinner-q">
          <h2 id="dinner-q" className="mb-3 text-lg font-semibold">
            What's for dinner tonight?
          </h2>
          {state.suggestion ? (
            <p className="mb-2 text-sm text-neutral-600" data-testid="dinner-suggestion">
              {state.suggestion.memberName} picked{' '}
              <strong>{state.suggestion.dinner.name}</strong>. Tap it to have the same, or pick
              your own.
            </p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {dinners.map((dinner) => {
              // "My saved answer" (solid) and "suggested to me" (dashed +
              // chip) must never look the same: the suggestion is the other
              // member's pick, not an answer, until this member taps it.
              const isMine = day?.dinner?.id === dinner.id
              const isSuggested = !day?.dinner && state.suggestion?.dinner.id === dinner.id
              return (
                <li key={dinner.id}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={isMine}
                    onClick={() => void submitAnswers({ dinner: dinner.id })}
                    className={`flex min-h-[44px] w-full items-center justify-between rounded-lg border px-4 py-2 text-left text-base ${
                      isMine
                        ? 'border-indigo-600 bg-indigo-100 font-medium'
                        : isSuggested
                          ? 'border-2 border-dashed border-indigo-500 bg-indigo-50'
                          : 'border-indigo-200 bg-indigo-50'
                    }`}
                  >
                    <span>{dinner.name}</span>
                    {isSuggested ? (
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-indigo-700">
                        {state.suggestion!.memberName}'s pick
                      </span>
                    ) : null}
                  </button>
                </li>
              )
            })}
          </ul>
          {changingDinner ? (
            <button
              type="button"
              className="mt-2 inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
              onClick={() => setChangingDinner(false)}
            >
              Keep {day?.dinner?.name}
            </button>
          ) : null}
        </section>
      ) : needsGate ? (
        <section aria-labelledby="gate-q">
          {day ? (
            <AnswerSummary
              day={day}
              gatingFood={state.gatingFood}
              onChangeDinner={openDinnerPicker}
              onChangeGate={() => setChangingGate(true)}
              hideGate
            />
          ) : null}
          <h2 id="gate-q" className="mb-3 mt-4 text-lg font-semibold">
            Did you have {state.gatingFood!.name} today?
          </h2>
          <div className="flex gap-2">
            {(['yes', 'no'] as const).map((answer) => (
              <button
                key={answer}
                type="button"
                disabled={busy}
                aria-pressed={day?.gateAnswer === answer}
                onClick={() => void submitAnswers({ gateAnswer: answer })}
                className={`min-h-[44px] flex-1 rounded-lg border px-4 py-2 text-base capitalize ${
                  day?.gateAnswer === answer
                    ? 'border-indigo-600 bg-indigo-100 font-medium'
                    : 'border-indigo-200 bg-indigo-50'
                }`}
              >
                {answer}
              </button>
            ))}
          </div>
        </section>
      ) : (
        <>
          {day && !caloriesOnly ? (
            <AnswerSummary
              day={day}
              gatingFood={state.gatingFood}
              onChangeDinner={openDinnerPicker}
              onChangeGate={() => setChangingGate(true)}
            />
          ) : null}

          <TodaysWorkouts logs={workouts.filter((log) => log.date === state.date).reverse()} />

          {state.noTemplate ? (
            <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
              <p>
                No meal plan exists for you for <strong>{state.noTemplate.dinner}</strong>
                {state.gatingFood
                  ? ` with "${state.gatingFood.name} today" answered ${
                      state.noTemplate.gateAnswer ?? 'unanswered'
                    }`
                  : ''}
                . Add a day template in the admin, or change the answers above.
              </p>
            </section>
          ) : null}

          {caloriesOnly ? (
            <CalorieLog<FoodStateRow, QuickStateRow>
              rows={state.rows}
              busy={busy}
              onOpen={openSwap}
              onEditAmount={setAmountRow}
              onOpenQuick={setQuickRow}
              onRemove={(row) => void doLogRemove(row)}
            />
          ) : state.rows.length > 0 ? (
            <CheckOffList
              rows={state.rows}
              onToggle={toggleRow}
              onSwap={openSwap}
              onEditAmount={setAmountRow}
              onEditCombo={openComboEdit}
              onOpenQuick={setQuickRow}
            />
          ) : !state.noTemplate ? (
            <p className="text-sm text-neutral-500">Nothing on the plan yet.</p>
          ) : null}

          {/* One Add control, below the meals. The meal is chosen in the dialog,
              so an EMPTY slot is reachable (a per-slot button would not be:
              slot groups only render for slots that already have rows). A
              calories-only day needs no answered day to add to. */}
          {caloriesOnly || state.myDay ? (
            <button
              type="button"
              onClick={() => {
                // Default to the FIRST meal, not the last. Rows come back sorted
                // by slot, so `.at(-1)` is dinner: a member adding a shake at
                // 10am and tapping straight through the picker would land it in
                // Meal 6. Meal 1 is the honest default; the select is right
                // there.
                setAddSlot('1')
                setAddFocus(null)
                setAdding(true)
                // The food list is lazy-loaded on first picker open (openSwap
                // does the same); without this the Add dialog opens empty.
                void refreshFoods()
              }}
              data-testid="add-item"
              className="min-h-[44px] w-full rounded-lg border border-indigo-200 bg-indigo-50 px-4 text-sm font-medium text-indigo-800"
            >
              Add an item
            </button>
          ) : null}

          {caloriesOnly ? (
            <DoneForToday
              loggedComplete={day?.loggedComplete ?? false}
              busy={busy}
              onToggle={() => void submitAnswers({ loggedComplete: !day?.loggedComplete })}
            />
          ) : null}

          {adding ? (
            <AddPicker
              key={addFocus?.id ?? 'list'}
              foods={foods}
              foodsError={foodsError}
              initialFood={addFocus}
              remaining={state.remaining}
              calorieTarget={state.targets.calories}
              consumedCalories={state.totals.consumed.calories}
              consumedCoverage={state.macroCoverage.consumed}
              busy={busy}
              error={dialogError}
              onClearError={() => setDialogError(null)}
              onPick={doAdd}
              onQuickAdd={(entry) => void doQuickAdd(entry)}
              onClose={closeAdd}
              onScan={() => {
                closeAdd()
                setScanning(true)
              }}
              onNewCombo={() => {
                closeAdd()
                setCreatingCombo(true)
              }}
              caloriesOnly={caloriesOnly}
              mealSlot={addSlot}
              onMealSlotChange={setAddSlot}
            />
          ) : null}

          {creatingCombo ? (
            <NewComboForm
              foods={foods ?? []}
              onSaved={(foodId) => {
                setError(null)
                setCreatingCombo(false)
                // Same landing as a scan: the combo was created to be eaten, so
                // the add flow opens straight on its amount step.
                void loadFoods().then((docs) => {
                  setAddFocus(docs?.find((f) => f.id === foodId) ?? null)
                  setAdding(true)
                })
              }}
              onClose={() => setCreatingCombo(false)}
            />
          ) : null}

          {scanning ? (
            <ScanSheet
              ask={lookUpForDay}
              onDone={(outcome) => void handleScanDone(outcome)}
              onClose={() => setScanning(false)}
            />
          ) : null}

          {scanOutcome ? (
            <NewFoodForm
              outcome={scanOutcome}
              onSaved={(foodId) => {
                setError(null)
                setScanOutcome(null)
                // AC 21: the new food must be pickable straight away.
                // Then open the add flow directly on the new food's amount step:
                // the member scanned it because they are eating it, so "find it
                // in the list again" was a step with no information in it.
                void loadFoods().then((docs) => {
                  setAddFocus(docs?.find((f) => f.id === foodId) ?? null)
                  setAdding(true)
                })
              }}
              onClose={() => setScanOutcome(null)}
            />
          ) : null}

          {amountRow ? (
            <AmountDialog
              row={amountRow}
              busy={busy}
              onSave={(amount) => void doAmount(amountRow, amount)}
              onClose={() => setAmountRow(null)}
            />
          ) : null}

          {quickRow ? (
            <QuickEntryDialog
              row={{ id: quickRow.id, name: quickRow.name, calories: quickRow.macros.calories }}
              busy={busy}
              error={dialogError}
              onSave={(entry) => void doQuickEdit(quickRow, entry)}
              onRemove={() => void doQuickRemove(quickRow)}
              onClose={closeQuick}
            />
          ) : null}

          {swapRow ? (
            <SwapPicker
              row={swapRow}
              caloriesOnly={caloriesOnly}
              foods={foods}
              foodsError={foodsError}
              busy={busy}
              error={dialogError}
              onPick={(foodId) => void doSwap(swapRow, foodId)}
              onRemove={() => void doRemove(swapRow)}
              onClose={closeSwap}
            />
          ) : null}

          {comboEditRow ? (
            <ComboEditor
              row={comboEditRow}
              foods={foods ?? []}
              onSaved={async () => {
                setError(null)
                setComboEditRow(null)
                await loadDay()
              }}
              onClose={() => setComboEditRow(null)}
            />
          ) : null}

          {/* Shown once the day has rows or an answer. With no rows on screen,
              reset is the way back: it clears the generation stamp.
              Hidden in calories mode: reset deletes every row for today,
              including the hidden plan rows a switch back must restore. */}
          {!caloriesOnly &&
          (state.rows.length > 0 ||
            state.myDay?.dinner != null ||
            state.myDay?.gateAnswer != null) ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void doReset()}
              className={`min-h-[44px] self-start rounded-lg border px-4 text-sm ${
                resetArmed
                  ? 'border-red-400 bg-red-50 font-medium text-red-700'
                  : 'border-red-200 bg-white text-red-700'
              }`}
            >
              {resetArmed
                ? 'Tap again to reset (removes checks, swaps and quick entries)'
                : 'Reset my day'}
            </button>
          ) : null}

          <TotalsBar
            totals={state.totals}
            targets={state.targets}
            deltas={state.deltas}
            remaining={state.remaining}
            macroCoverage={state.macroCoverage}
            mode={totalsMode}
            onToggleMode={toggleTotalsMode}
            caloriesOnly={caloriesOnly}
          />
        </>
      )}
    </main>
  )
}

function Header({
  name,
  weightTrackerEnabled,
}: {
  name?: string
  weightTrackerEnabled: boolean
}) {
  if (weightTrackerEnabled) {
    return (
      <header className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-bold text-indigo-900">Wellness</h1>
          {name ? <span className="text-sm text-neutral-600">{name}</span> : null}
        </div>
        <nav className="flex items-center gap-2">
          <NavButton to="/scan" className="flex-auto px-2.5">Scan</NavButton>
          <NavButton to="/workouts" className="flex-auto px-2.5">Workouts</NavButton>
          <NavButton to="/weight" className="flex-auto px-2.5">Weight</NavButton>
          <NavButton to="/account" className="flex-auto px-2.5">Account</NavButton>
        </nav>
      </header>
    )
  }

  return (
    <header className="flex items-center justify-between">
      <h1 className="text-xl font-bold text-indigo-900">Wellness</h1>
      <nav className="flex items-center gap-3">
        {name ? <span className="text-sm text-neutral-600">{name}</span> : null}
        <NavButton to="/scan">Scan</NavButton>
        <NavButton to="/workouts">Workouts</NavButton>
        <NavButton to="/account">Account</NavButton>
      </nav>
    </header>
  )
}

/**
 * The combo badge. It links only when given a `linkTo` (the day row): in the
 * picker a tap means "choose this food", and in the editor you are already
 * looking at the components.
 */
function ComboBadge({
  edited,
  linkTo,
}: {
  edited?: boolean
  // The combo and the row it was opened from. Typed params and search, never a
  // hand-built "/food/1?rowId=2" string: if the router encoded that, the rowId
  // would be lost and a member who edited the combo for today would see the SHARED one.
  linkTo?: { comboId: number; rowId: number }
}) {
  const className =
    'ml-1.5 rounded bg-indigo-100 px-1.5 py-0.5 align-middle text-[10px] font-medium uppercase tracking-wide text-indigo-700'
  const label = edited ? 'combo · edited' : 'combo'
  if (!linkTo) return <span className={className}>{label}</span>
  return (
    <Link
      to="/food/$comboId"
      params={{ comboId: String(linkTo.comboId) }}
      search={{ rowId: linkTo.rowId }}
      onClick={(e) => e.stopPropagation()}
      aria-label={edited ? 'View this combo (edited for today)' : 'View this combo'}
      className={`${className} underline underline-offset-2`}
    >
      {label}
    </Link>
  )
}

function TodaysWorkouts({ logs }: { logs: SessionSummary[] }) {
  if (logs.length === 0) return null
  return (
    <section
      aria-label="Today's workout"
      className="flex flex-col gap-1 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm"
    >
      {logs.map((log) => {
        const detail = sessionDetail(log)
        const exercises = log.entries?.length ?? 0
        return (
          <div key={log.id} className="flex min-h-[44px] items-center justify-between gap-2">
            <span>
              Workout: <strong>{sessionTitle(log)}</strong>
              {detail ? ` (${detail})` : ''},{' '}
              {exercises === 1 ? '1 exercise' : `${exercises} exercises`} logged
            </span>
            <Link
              to="/workouts/$sessionId"
              params={{ sessionId: String(log.id) }}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800"
            >
              View
            </Link>
          </div>
        )
      })}
    </section>
  )
}

function AnswerSummary(props: {
  day: NonNullable<DailyState['myDay']>
  gatingFood: DailyState['gatingFood']
  onChangeDinner: () => void
  onChangeGate: () => void
  hideGate?: boolean
}) {
  const { day, gatingFood, onChangeDinner, onChangeGate, hideGate } = props
  return (
    <section className="flex flex-col gap-1 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm">
      <div className="flex min-h-[44px] items-center justify-between gap-2">
        <span>
          Dinner: <strong>{day.dinner?.name}</strong>
        </span>
        <button type="button" onClick={onChangeDinner} className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800">
          Change
        </button>
      </div>
      {gatingFood && !hideGate ? (
        <div className="flex min-h-[44px] items-center justify-between gap-2">
          <span>
            {gatingFood.name} today: <strong className="capitalize">{day.gateAnswer}</strong>
          </span>
          <button type="button" onClick={onChangeGate} className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-100 px-3 text-sm font-medium text-indigo-800">
            Change
          </button>
        </div>
      ) : null}
    </section>
  )
}

// A row logged in calories mode has no slot. After a switch back to macros it
// still counts, so it gets its own group, after Meal 6 (never "Meal null").
const LOGGED_GROUP = 'logged'

const groupOf = (row: StateRow): string => row.mealSlot ?? LOGGED_GROUP

function CheckOffList({
  rows,
  onToggle,
  onSwap,
  onEditAmount,
  onEditCombo,
  onOpenQuick,
}: {
  rows: StateRow[]
  onToggle: (row: FoodStateRow) => void
  onSwap: (row: FoodStateRow) => void
  onEditAmount: (row: FoodStateRow) => void
  onEditCombo: (row: FoodStateRow) => void
  onOpenQuick: (row: QuickStateRow) => void
}) {
  // Digits sort before letters, so the logged group lands after Meal 6.
  const slots = [...new Set(rows.map(groupOf))].sort()
  return (
    <section aria-label="Today's food" className="flex flex-col gap-4">
      {slots.map((slot) => (
        // Same floating-chip treatment as the workout exercise cards: the
        // group label sits on the card border in a shadowed chip.
        <fieldset key={slot} className="rounded-lg border border-indigo-200 bg-indigo-50">
          <legend className="ml-3 rounded bg-indigo-50 px-2 text-sm font-semibold uppercase tracking-wide text-neutral-600 shadow-sm">
            {slot === LOGGED_GROUP ? 'Logged' : `Meal ${slot}`}
          </legend>
          <ul className="flex flex-col divide-y divide-indigo-100">
            {rows
              .filter((r) => groupOf(r) === slot)
              .map((row) =>
                row.kind === 'quick' ? (
                  <li key={row.id} data-testid={`quick-row-${row.id}`} className="relative">
                    {/* No checkbox: a quick entry is always eaten. No Amount or
                        Swap: it has no food. One tap anywhere on the row,
                        figures included, opens its calories and name: the
                        button's ::after covers the row, so it stays one
                        control with the figures outside it. */}
                    <button
                      type="button"
                      onClick={() => onOpenQuick(row)}
                      aria-label={`Change or remove ${quickEntryLabel(row.name)}`}
                      className="flex min-h-[44px] w-full items-center gap-3 px-3 py-2 text-left text-base after:absolute after:inset-0"
                    >
                      <span className="w-6 shrink-0" aria-hidden="true" />
                      <span className="min-w-[9rem] flex-1">{quickEntryLabel(row.name)}</span>
                    </button>
                    <RowMacros row={row} />
                  </li>
                ) : (
                  <li key={row.id}>
                    {/* Real labeled checkbox; the label is the tap target and
                        is at least 44px tall at full width (AC 12). */}
                    {/* flex-wrap: a combo row has three buttons (Edit, Amount, Swap),
                        which do not fit beside the name on a 390px phone, so they
                        drop to their own line. */}
                    <label className="flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={row.checked}
                        onChange={() => onToggle(row)}
                        className="h-6 w-6 shrink-0 accent-indigo-600"
                      />
                      {/* A minimum width, never min-w-0: the floor is what makes the
                          buttons wrap. Without it the name shrinks to a sliver and the
                          COMBO badge is clipped. */}
                      <span
                        className={`min-w-[9rem] flex-1 text-base ${row.checked ? 'text-neutral-400 line-through' : ''}`}
                      >
                        {row.food.name}
                        {row.food.isCombo ? (
                          <ComboBadge
                            edited={row.hasComboOverride}
                            linkTo={{ comboId: row.food.id, rowId: row.id }}
                          />
                        ) : null}
                        {row.qty !== 1 ? (
                          <span className="text-sm text-neutral-500"> x {formatQty(row.qty)}</span>
                        ) : null}
                        {/* Inside the name span so it wraps with the name rather
                            than pushing the action buttons around. Not struck
                            through when the row is checked: "contains gluten" is
                            just as true after you have eaten it, and greying it
                            out would read as "no longer applies". */}
                        <AllergenChips allergens={row.food.allergens} />
                      </span>
                      {/* One group, so the actions wrap together and stay
                          right-aligned rather than orphaning a single button. */}
                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                      {row.food.isCombo ? (
                        <button
                          type="button"
                          aria-label={`Edit ${row.food.name} for today`}
                          onClick={(e) => {
                            e.preventDefault()
                            onEditCombo(row)
                          }}
                          className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
                        >
                          Edit
                        </button>
                      ) : null}
                      <button
                        type="button"
                        aria-label={`Amount for ${row.food.name}`}
                        onClick={(e) => {
                          e.preventDefault()
                          onEditAmount(row)
                        }}
                        data-testid={`row-amount-${row.id}`}
                        className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
                      >
                        Amount
                      </button>
                      <button
                        type="button"
                        aria-label={`Swap ${row.food.name}`}
                        onClick={(e) => {
                          e.preventDefault()
                          onSwap(row)
                        }}
                        className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
                      >
                        Swap
                      </button>
                      </div>
                    </label>
                    <RowMacros row={row} />
                  </li>
                ),
              )}
          </ul>
        </fieldset>
      ))}
    </section>
  )
}

/**
 * The searchable food list, shared by Swap and Add. One picker, one behavior:
 * swap passes onRemove (and so gets the Remove button); add passes a meal-slot
 * select as children and no onRemove, so no Remove button renders.
 *
 * `title` drives BOTH the dialog's accessible name and its heading, which is
 * what the swap e2e asserts on.
 */
function FoodPicker({
  title,
  description,
  foods,
  foodsError,
  excludeFoodId,
  busy,
  error,
  onPick,
  onClose,
  onRemove,
  rowDetail,
  children,
}: {
  title: string
  description: string
  /** Null until a list has loaded. */
  foods: FoodOption[] | null
  /**
   * Why the last load the member waited on failed. An older list may still be
   * shown, without the food just created, so nothing is said not to match.
   */
  foodsError: string | null
  excludeFoodId?: number
  busy: boolean
  /** Why the last write from this dialog failed. Kept outside the scroll area, so it is in sight. */
  error?: string | null
  onPick: (foodId: number) => void
  onClose: () => void
  onRemove?: () => void
  /** Extra line under a food's name (the add picker's per-serving macros). */
  rowDetail?: (food: FoodOption) => React.ReactNode
  children?: React.ReactNode
}) {
  const [search, setSearch] = useState('')
  const shownError = error ?? foodsError
  const matches = (foods ?? []).filter(
    (f) => f.id !== excludeFoodId && f.name.toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <div
      role="dialog"
      aria-label={title}
      className="fixed inset-0 z-10 flex flex-col bg-black/40 p-4"
    >
      <div className="mx-auto flex max-h-full w-full max-w-md flex-col gap-3 overflow-hidden rounded-lg bg-white p-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-neutral-500">{description}</p>
        {/* One scroll area from the children down to the last food, with the
            search stuck to its top and Cancel kept below it, so the Add
            dialog's quick entry block cannot squeeze the list to nothing or
            push the search and Cancel out of reach on a short phone screen or
            above an open keyboard (wellness#52). */}
        <div className="-mx-4 flex min-h-0 flex-col gap-3 overflow-y-auto px-4">
          {children}
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search foods"
            aria-label="Search foods"
            className="sticky top-0 z-10 min-h-[44px] rounded border border-neutral-300 bg-white px-3 text-base"
          />
          <ul className="flex flex-col gap-1">
            {matches.map((food) => (
              <li key={food.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onPick(food.id)}
                  className="min-h-[44px] w-full rounded border border-neutral-200 px-3 py-2 text-left text-base"
                >
                  {food.name}
                  {/* Plain text here: in a picker a tap means "choose this food",
                      so the badge must not hijack the gesture and navigate away. */}
                  {food.isCombo ? <ComboBadge /> : null}
                  {rowDetail?.(food)}
                  {/* What Open Food Facts said, carried from the scan. Renders
                      nothing for a food that was never scanned, which is most of
                      them. */}
                  <AllergenChips allergens={food.allergens} />
                </button>
              </li>
            ))}
            {matches.length === 0 && !foodsError ? (
              <li className="p-2 text-sm text-neutral-500">
                {foods ? (
                  'No foods match.'
                ) : (
                  <p className="animate-pulse" role="status">
                    Loading foods...
                  </p>
                )}
              </li>
            ) : null}
          </ul>
        </div>
        {shownError ? <ErrorLine message={shownError} /> : null}
        {onRemove ? (
          <button
            type="button"
            disabled={busy}
            onClick={onRemove}
            className="min-h-[44px] rounded-lg border border-red-200 bg-white px-4 text-sm text-red-700"
          >
            Remove from today
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] rounded border border-neutral-300 px-4 text-base"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function SwapPicker({
  row,
  caloriesOnly,
  foods,
  foodsError,
  busy,
  error,
  onPick,
  onRemove,
  onClose,
}: {
  row: FoodStateRow
  caloriesOnly: boolean
  foods: FoodOption[] | null
  foodsError: string | null
  busy: boolean
  error: string | null
  onPick: (foodId: number) => void
  onRemove: () => void
  onClose: () => void
}) {
  return (
    <FoodPicker
      title={`Swap ${row.food.name}`}
      description={
        caloriesOnly
          ? 'Keeps the amount. Today only.'
          : 'Keeps the meal slot, quantity, and checked state. Today only; the meal plan is not changed.'
      }
      foods={foods}
      foodsError={foodsError}
      excludeFoodId={row.food.id}
      busy={busy}
      error={error}
      onPick={onPick}
      onRemove={onRemove}
      onClose={onClose}
    />
  )
}

/**
 * Add an item that is not in today's plan. ONE control, with the meal slot
 * chosen in the dialog, rather than a button per slot: a per-slot button cannot
 * reach an EMPTY slot, and an extra protein shake in a slot with nothing else
 * in it is exactly the case this exists for.
 */
function AddPicker({
  foods,
  foodsError,
  initialFood,
  remaining,
  calorieTarget,
  consumedCalories,
  consumedCoverage,
  busy,
  error,
  onClearError,
  onPick,
  onQuickAdd,
  onClose,
  onScan,
  onNewCombo,
  caloriesOnly,
  mealSlot,
  onMealSlotChange,
}: {
  foods: FoodOption[] | null
  foodsError: string | null
  /** Open directly on this food's amount step (a scan hit or a just-created
      food). Back still reaches the full list. Mounted per focus via `key`. */
  initialFood?: FoodOption | null
  remaining: DailyState['remaining']
  calorieTarget: number | undefined
  consumedCalories: number
  consumedCoverage: MacroCoverage['consumed']
  busy: boolean
  error: string | null
  onClearError: () => void
  onPick: (foodId: number, amount: AmountValue) => void
  onQuickAdd: (entry: QuickEntryPair) => void
  onClose: () => void
  onScan: () => void
  onNewCombo: () => void
  /** No meal to pick, and calories only in every figure. */
  caloriesOnly: boolean
  mealSlot: string
  onMealSlotChange: (slot: string) => void
}) {
  // Per-serving macros for the list rows, so "what fits what's left" is
  // judgeable while browsing (Asana 1216558338669374, deliberately WITHOUT any
  // ranking: the human judges fit). One batched fetch for whatever the cache
  // is missing; a food the fetch cannot resolve simply shows no macro line.
  const [perUnit, setPerUnit] = useState<Map<string, PerUnitEntry>>(() => new Map(perUnitCache))
  useEffect(() => {
    const missing = (foods ?? []).filter((f) => !perUnitCache.has(String(f.id))).map((f) => f.id)
    if (missing.length === 0) return
    let cancelled = false
    void api(`/daily/per-unit?ids=${missing.join(',')}`)
      .then((res) => (res.ok ? (res.json() as Promise<Record<string, PerUnitEntry>>) : null))
      .then((json) => {
        if (!json) return
        for (const [id, entry] of Object.entries(json)) perUnitCache.set(id, entry)
        if (!cancelled) setPerUnit(new Map(perUnitCache))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [foods])
  // Loaded each time the dialog opens, so a quick entry removed or edited since
  // the last open is already gone or changed here.
  const [recents, setRecents] = useState<QuickEntryPair[]>([])
  useEffect(() => {
    let cancelled = false
    void api('/daily/quick-recent')
      .then((res) => (res.ok ? (res.json() as Promise<{ recents: QuickEntryPair[] }>) : null))
      .then((json) => {
        if (json && !cancelled) setRecents(json.recents)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  // The food is picked first, then its amount: the units on offer depend on the
  // food's serving weight, and a food with none is never offered grams (AC 14).
  const [pending, setPending] = useState<FoodOption | null>(initialFood ?? null)
  const [amount, setAmount] = useState<AmountValue>(() =>
    initialFood?.gramsPerServing
      ? { amount: '', unit: 'g' }
      : { amount: '1', unit: 'servings' },
  )

  if (pending) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Amount for ${pending.name}`}
        className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center"
      >
        <div className="w-full rounded-t-2xl bg-white p-4 sm:max-w-md sm:rounded-2xl">
          <h2 className="text-lg font-semibold">{pending.name}</h2>
          <p className="mb-3 text-sm text-neutral-500">
            {caloriesOnly ? 'Today only.' : `Meal ${mealSlot}. Today only.`}
          </p>

          <AmountField
            value={amount}
            onChange={setAmount}
            gramsPerServing={pending.gramsPerServing}
          />

          {error ? (
            <div className="mt-4">
              <ErrorLine message={error} />
            </div>
          ) : null}

          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={busy || !(Number(amount.amount) > 0)}
              onClick={() => onPick(pending.id, amount)}
              data-testid="add-confirm"
              className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => {
                onClearError()
                setPending(null)
              }}
              className="min-h-[44px] rounded-lg border border-neutral-300 px-4 text-base"
            >
              Back
            </button>
          </div>
        </div>
      </div>
    )
  }

  const calorieState = evaluateCalorieTarget(consumedCalories, calorieTarget)
  // "Left today" mirrors the totals bar's remaining values (calories through
  // evaluateCalorieTarget so target=0 and half-integer rounding agree with the
  // bar; macros from the server's remaining). The carbs remainder is target
  // minus NET carbs consumed (the carb target is net, 2026-07-16), so it is
  // labeled "net carbs". When everything eaten is quick entries, no macro is
  // known, so the macro parts drop out rather than show the full target left.
  const macrosUnknown = macroFigure(0, consumedCoverage) === '-'
  const macroExclusion = macrosUnknown ? null : macroExclusionLine(consumedCoverage.quickEntries)
  const leftParts = (
    [
      ['calories', 'cal'],
      ['protein', 'protein'],
      ['carbs', 'net carbs'],
      ['fat', 'fat'],
    ] as const
  ).flatMap(([key, label]) => {
    if ((caloriesOnly || macrosUnknown) && key !== 'calories') return []
    if (key === 'calories') {
      if (calorieState.diff === null) return []
      const left = calorieState.diff === 0 ? 0 : -calorieState.diff
      return [`${left} ${label}`]
    }
    const value = remaining[key]
    return typeof value === 'number' ? [`${Math.round(value)} ${label}`] : []
  })

  return (
    <FoodPicker
      title="Add an item"
      description={
        caloriesOnly
          ? 'Adds a food to today. It counts as eaten.'
          : 'Adds a food to today only; the meal plan is not changed. Adding a food that is already in that meal adds to it.'
      }
      foods={foods}
      foodsError={foodsError}
      busy={busy}
      error={error}
      rowDetail={(food) => {
        const entry = perUnit.get(String(food.id))
        if (!entry) return null
        return (
          <span className="block text-xs font-normal text-neutral-500">
            {caloriesOnly ? `${Math.round(entry.calories)} cal` : formatPerServing(entry)} per serving
          </span>
        )
      }}
      onPick={(foodId) => {
        const food = foods?.find((f) => f.id === foodId)
        if (!food) return
        // Default to the food's own unit: grams when it has a weight, otherwise
        // servings. Never grams for a food with no weight.
        setAmount(
          food.gramsPerServing ? { amount: '', unit: 'g' } : { amount: '1', unit: 'servings' },
        )
        setPending(food)
      }}
      onClose={onClose}
    >
      {leftParts.length > 0 ? (
        <p className="text-xs text-neutral-600" data-testid="left-today">
          Left today: {leftParts.join(', ')}
          {!caloriesOnly && macroExclusion !== null ? (
            <span className="block">{macroExclusion}</span>
          ) : null}
        </p>
      ) : null}

      {caloriesOnly ? null : (
        <label className="flex flex-col gap-1 text-sm text-neutral-600">
          Meal
          <select
            value={mealSlot}
            onChange={(e) => onMealSlotChange(e.target.value)}
            className="min-h-[44px] rounded border border-neutral-300 px-3 text-base"
          >
            {MEAL_SLOTS.map((slot) => (
              <option key={slot} value={slot}>
                Meal {slot}
              </option>
            ))}
          </select>
        </label>
      )}

      <QuickEntryForm busy={busy} onAdd={onQuickAdd} />
      <QuickRecents recents={recents} busy={busy} onPick={onQuickAdd} />

      {/* v2 phase 5: the food is not in the list yet? Scan its barcode instead of
          typing five numbers off the packet. */}
      <button
        type="button"
        onClick={onScan}
        data-testid="scan-food"
        className="min-h-[44px] w-full rounded-lg border border-indigo-300 bg-indigo-50 px-4 text-base font-medium text-indigo-800"
      >
        Scan a barcode to add a new food
      </button>

      <button
        type="button"
        onClick={onNewCombo}
        data-testid="new-combo"
        className="min-h-[44px] w-full rounded-lg border border-indigo-300 bg-indigo-50 px-4 text-base font-medium text-indigo-800"
      >
        Make a new combo
      </button>
    </FoodPicker>
  )
}


/**
 * Change how much of a row you actually had (v2 AC 22). Grams or ounces where
 * the food has a serving weight, servings otherwise - AmountField decides that,
 * so a servings-only food never even offers a gram box.
 *
 * Ephemeral: this writes to today's row, never back to the day template.
 */
function AmountDialog({
  row,
  busy,
  onSave,
  onClose,
}: {
  row: FoodStateRow
  busy: boolean
  onSave: (amount: AmountValue) => void
  onClose: () => void
}) {
  const [value, setValue] = useState<AmountValue>(() =>
    amountFromQty(row.qty, row.food.gramsPerServing),
  )

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Amount for ${row.food.name}`}
      className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center"
    >
      <div className="w-full rounded-t-2xl bg-white p-4 sm:max-w-md sm:rounded-2xl">
        <h2 className="text-lg font-semibold">{row.food.name}</h2>
        <p className="mb-3 text-sm text-neutral-500">
          Changes today only. The meal plan is not changed.
        </p>

        <AmountField
          value={value}
          onChange={setValue}
          gramsPerServing={row.food.gramsPerServing}
        />

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={busy || !(Number(value.amount) > 0)}
            onClick={() => onSave(value)}
            data-testid="amount-save"
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
          >
            Save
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

// Ephemeral combo editor: writes a comboOverride onto THIS member's own
// check-off row. Today only, this member only; a swap or regeneration of the
// unchecked row discards it. Server-side validation enforces combo-rows-only
// and plain-food components.
function ComboEditor({
  row,
  foods,
  onSaved,
  onClose,
}: {
  row: FoodStateRow
  foods: FoodOption[]
  onSaved: () => Promise<void> | void
  onClose: () => void
}) {
  // Each component carries its own unit (v2 AC 13): a component food with a
  // serving weight can be entered in grams, one without stays in servings. The
  // amount is held in the DISPLAY unit and converted to the stored serving
  // multiplier only at save, through the same module the server uses.
  const [components, setComponents] = useState<
    { foodId: number; name: string; amount: string; unit: Unit; gramsPerServing?: number | null }[] | null
  >(null)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  useEffect(() => {
    // Start from what the row currently computes with: the stored override
    // when one exists, the combo's definition otherwise.
    const source = row.hasComboOverride
      ? api(`/check-offs/${row.id}?depth=1`).then(async (res) => {
          if (!res.ok) throw new Error('could not load your override')
          const doc = (await res.json()) as {
            comboOverride?: {
            food: number | { id: number; name: string; gramsPerServing?: number | null }
            qty: number
          }[]
          }
          return doc.comboOverride ?? []
        })
      : api(`/foods/${row.food.id}?depth=1`).then(async (res) => {
          if (!res.ok) throw new Error('could not load the combo')
          const doc = (await res.json()) as {
            components?: {
            food: number | { id: number; name: string; gramsPerServing?: number | null }
            qty: number
          }[]
          }
          return doc.components ?? []
        })
    void source
      .then((rows) =>
        setComponents(
          // c.food can be null if its food was deleted out from under the
          // reference (deletes are blocked, but typeof null === 'object'
          // would crash here - belt and braces).
          rows
            .filter((c) => c.food != null)
            .map((c) => {
              const populated = typeof c.food === 'object' && c.food ? c.food : null
              const foodId = populated ? populated.id : (c.food as number)
              // Take the weight from the POPULATED food (these fetches use
              // depth=1), not from the `foods` list: that list loads
              // asynchronously and may still be empty when this runs, which
              // would leave a weighed food with no unit picker.
              const gps =
                populated?.gramsPerServing ??
                foods.find((f) => f.id === foodId)?.gramsPerServing ??
                null
              const start = amountFromQty(c.qty, gps)
              return {
                foodId,
                name: populated ? populated.name : `Food ${String(c.food)}`,
                amount: start.amount,
                unit: start.unit,
                gramsPerServing: gps,
              }
            }),
        ),
      )
      .catch((e: Error) => setEditError(e.message))
  }, [row])

  const addable = search
    ? foods.filter(
        (f) =>
          !f.isCombo &&
          !(components ?? []).some((c) => c.foodId === f.id) &&
          f.name.toLowerCase().includes(search.toLowerCase()),
      )
    : []

  const patchOverride = async (body: { food: number; qty: number }[]) => {
    setSaving(true)
    setEditError(null)
    try {
      const res = await api(`/check-offs/${row.id}?depth=0`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comboOverride: body }),
      })
      await expectPayloadOk(res, 'could not save your change')
      await onSaved()
    } catch (e) {
      setEditError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const save = async () => {
    if (!components || components.length === 0) {
      setEditError('Keep at least one component, or use Swap to replace the whole item.')
      return
    }
    // Convert to the stored serving multiplier HERE, through the shared module,
    // so the override is stored in exactly the units everything else reads.
    // An EMPTY box is not zero. Number('') is 0, so coercing it would PATCH the
    // component as a zero-macro row with no error at all - the same trap the
    // admin's qty box had.
    if (components.some((c) => c.amount.trim() === '')) {
      setEditError('Every component needs an amount.')
      return
    }
    let body: { food: number; qty: number }[]
    try {
      body = components.map((c) => ({
        food: c.foodId,
        qty: toQty(Number(c.amount), c.unit, c.gramsPerServing),
      }))
    } catch (e) {
      setEditError((e as Error).message)
      return
    }
    // Zero is ALLOWED, because the collection allows it (components[].qty is
    // min: 0) and a combo can legitimately carry a 0-qty component. Rejecting it
    // here would deadlock the editor: a member changing one component could not
    // save until they also bumped an untouched zero row they never touched. An
    // EMPTY box is still refused above - that is a missing value, not a zero.
    if (body.some((c) => !Number.isFinite(c.qty) || c.qty < 0)) {
      setEditError('Every component needs an amount of 0 or more.')
      return
    }
    await patchOverride(body)
  }

  return (
    <div
      role="dialog"
      aria-label={`Edit ${row.food.name} for today`}
      className="fixed inset-0 z-10 flex flex-col bg-black/40 p-4"
    >
      <div className="mx-auto flex max-h-full w-full max-w-md flex-col gap-3 overflow-hidden rounded-lg bg-white p-4">
        <h2 className="text-lg font-semibold">
          Edit {row.food.name}
          <ComboBadge edited={row.hasComboOverride} />
        </h2>
        <p className="text-sm text-neutral-500">
          Just for your day, today. The shared combo and the meal plan stay unchanged; totals
          recompute right away.
        </p>
        {editError ? <ErrorLine message={editError} /> : null}
        {components === null ? (
          <p className="animate-pulse text-sm text-neutral-500">Loading…</p>
        ) : (
          <ul className="flex flex-col gap-2 overflow-y-auto">
            {components.map((component) => (
              <li key={component.foodId} className="flex flex-wrap items-center gap-2">
                <span className="flex-1 text-base">
                  {component.name}
                  {/* AC 13: the real amount AND the multiplier it works out to,
                      on screen, so a unit is never a guess. */}
                  {(() => {
                    const amount = Number(component.amount)
                    if (!Number.isFinite(amount) || amount <= 0) return null
                    let qty: number
                    try {
                      qty = toQty(amount, component.unit, component.gramsPerServing)
                    } catch {
                      return null
                    }
                    const line = describeAmount(qty, component.unit, component.gramsPerServing)
                    return line ? (
                      <span
                        className="block text-xs text-neutral-500"
                        data-testid={`combo-preview-${component.foodId}`}
                      >
                        {line}
                      </span>
                    ) : null
                  })()}
                </span>
                <label className="flex items-center gap-1 text-sm">
                  <span className="sr-only">{`${component.name} amount`}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="any"
                    value={component.amount}
                    data-testid={`combo-amount-${component.foodId}`}
                    onChange={(e) =>
                      setComponents((prev) =>
                        (prev ?? []).map((c) =>
                          c.foodId === component.foodId ? { ...c, amount: e.target.value } : c,
                        ),
                      )
                    }
                    className="min-h-[44px] w-20 rounded-lg border border-neutral-300 bg-white px-2"
                  />
                  {/* No serving weight = no unit picker, so grams can never be
                      typed for a food the app would have to invent a weight for. */}
                  {supportsRealUnits(component.gramsPerServing) ? (
                    <select
                      aria-label={`${component.name} unit`}
                      data-testid={`combo-unit-${component.foodId}`}
                      value={component.unit}
                      onChange={(e) =>
                        setComponents((prev) =>
                          (prev ?? []).map((c) => {
                            if (c.foodId !== component.foodId) return c
                            // CONVERT, never reinterpret. Keeping the number and
                            // just swapping the label would turn 96 g into
                            // 96 oz: a 28x jump in what the row actually counts.
                            const next = convertUnit(
                              { amount: c.amount, unit: c.unit },
                              e.target.value as Unit,
                              c.gramsPerServing,
                            )
                            return { ...c, amount: next.amount, unit: next.unit }
                          }),
                        )
                      }
                      className="min-h-[44px] rounded-lg border border-neutral-300 bg-white pl-2 pr-8 text-base"
                    >
                      <option value="g">g</option>
                      <option value="oz">oz</option>
                      <option value="servings">servings</option>
                    </select>
                  ) : (
                    <span className="text-sm text-neutral-500">servings</span>
                  )}
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setComponents((prev) =>
                      (prev ?? []).filter((c) => c.foodId !== component.foodId),
                    )
                  }
                  className="inline-flex min-h-[44px] items-center rounded-lg bg-red-50 px-3 text-sm font-medium text-red-700"
                >
                  Remove
                </button>
              </li>
            ))}
            {components.length === 0 ? (
              <li className="text-sm text-neutral-500">No components yet; add one below.</li>
            ) : null}
          </ul>
        )}
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Add a food…"
          aria-label="Add a food"
          className="min-h-[44px] rounded border border-neutral-300 px-3 text-base"
        />
        {addable.length > 0 ? (
          <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
            {addable.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => {
                    // A newly added component starts in ITS OWN unit: grams when
                    // the food has a serving weight, servings when it does not.
                    const start = amountFromQty(1, f.gramsPerServing)
                    setComponents((prev) => [
                      ...(prev ?? []),
                      {
                        foodId: f.id,
                        name: f.name,
                        amount: start.amount,
                        unit: start.unit,
                        gramsPerServing: f.gramsPerServing ?? null,
                      },
                    ])
                    setSearch('')
                  }}
                  className="min-h-[44px] w-full rounded border border-neutral-200 px-3 py-2 text-left text-base"
                >
                  {f.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={saving || components === null}
            onClick={() => void save()}
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save for today'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] flex-1 rounded-lg border border-neutral-300 px-4 text-base"
          >
            Cancel
          </button>
        </div>
        {row.hasComboOverride ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void patchOverride([])}
            className="min-h-[44px] self-start rounded-lg border border-neutral-300 px-4 text-sm"
          >
            Reset to the plan's version
          </button>
        ) : null}
      </div>
    </div>
  )
}

/**
 * What this one item contributes, quantity already applied (spec AC 1). Every
 * number here is computed by the API and carried on the row; the site only
 * rounds at the display edge.
 */
function RowMacros({ row }: { row: StateRow }) {
  return (
    <p
      data-testid={`row-macros-${row.id}`}
      className="flex flex-wrap gap-x-3 gap-y-0.5 pb-2 pl-12 pr-3 text-xs text-neutral-500"
    >
      {FIGURES.map(({ key, short }) => {
        const value = row.macros[key]
        return (
          <span key={key} data-testid={`row-${key}-${row.id}`}>
            <span className="font-medium text-neutral-600">
              {value === null ? '-' : Math.round(value)}
            </span>{' '}
            {short}
          </span>
        )
      })}
    </p>
  )
}
