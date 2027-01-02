'use client'

import { Button, CheckboxInput, ReactSelect } from '@payloadcms/ui'
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'

import type { MealDayTemplate } from '@/payload-types'
import { comparisonBasis, netCarbs, roundForDisplay, rowMacros, type MacroSet } from '@/lib/macros'
import { MEAL_SLOT_OPTIONS } from '@/lib/mealSlots'
import { templateTotals } from '@/lib/templateTotals'
import {
  addRow,
  collapseRows,
  moveRow,
  removeRow,
  setRowFood,
  toBuilderRows,
  updateRow,
  type BuilderRow,
} from '@/lib/builderRows'
import { writeDoc } from './adminFetch'
import { ComboDialog, type SeedComponent } from './ComboDialog'
import { FoodPicker, type FoodOption, type PickedFood } from './FoodPicker'
import { listNames } from './LoadError'
import { NewFoodDialog } from './NewFoodDialog'
import { QtyInput } from './QtyInput'
import {
  TARGET_KEYS,
  TARGET_LABELS,
  useMemberTargets,
  usePerUnitMacros,
} from './useMealMacros'

// One meal-day-template editor (Phase 3). The workspace renders several at once,
// so every element id/testid is SCOPED with the card's `-c<index>` suffix (a
// duplicate `id` would otherwise cross-wire label/htmlFor between cards). The
// card owns ONE template's state (member/dinner/gate header - the member picker
// is PER CARD - rows, selection, combo dialog, save/PATCH-in-place) and exposes
// isDirty / appendRows via ref so the workspace can guard a
// member switch and copy rows between cards. The shared food catalog and the
// member/dinner lists come from the workspace as props, so a food created inline
// in one card is instantly selectable in every card.

export type SelectOption = { label: string; value: string }

export type Catalog = {
  foodOptions: FoodOption[]
  foodsById: Record<string, PickedFood>
  plainFoodOptions: FoodOption[]
  onFoodCreated: (food: PickedFood) => void
}

export type MealCardInitial = {
  loadedId?: string | null
  memberId?: string
  dinnerId?: string
  withGate?: boolean
  rows?: BuilderRow[]
}

// A row copied between cards: identity (the array-row key) is dropped; only the
// data travels. A food with no amount yet travels without one, and the card it
// lands in asks for it.
export type CopyRow = { mealSlot: string; foodId: string; qty?: number }

// The imperative surface the workspace drives: whether the card has unsaved
// edits (member-switch guard), and appending rows (copy target).
export type MealCardHandle = {
  isDirty: () => boolean
  appendRows: (rows: CopyRow[]) => void
}

const emptyRow = (): BuilderRow => ({ key: crypto.randomUUID(), mealSlot: '1' })

export const MealCard = forwardRef<
  MealCardHandle,
  {
    index: number
    members: SelectOption[]
    dinners: SelectOption[]
    catalog: Catalog
    initial?: MealCardInitial
    label: string
    // Other loaded cards this card can copy selected rows into ('new' is added
    // by the control itself).
    copyTargets: SelectOption[]
    onCopy: (target: string, rows: CopyRow[]) => void
    onDelete: () => void
    /** The saved document, whose server-made title names the card from now on. */
    onSaved: (doc: Pick<MealDayTemplate, 'id' | 'title'>) => void
    // Duplicate this whole card into a new one (all rows + dinner + gate), member
    // left for the user to pick.
    onDuplicate: (rows: CopyRow[], dinnerId: string, withGate: boolean) => void
    defaultCollapsed?: boolean
  }
>(function MealCard(
  { index, members, dinners, catalog, initial, label, copyTargets, onCopy, onDelete, onSaved, onDuplicate, defaultCollapsed },
  ref,
) {
  const { foodOptions, foodsById, plainFoodOptions, onFoodCreated } = catalog
  // Scope every id/testid to this card.
  const k = (base: string) => `${base}-c${index}`

  const [memberId, setMemberId] = useState<string>(initial?.memberId ?? '')
  const [dinnerId, setDinnerId] = useState<string>(initial?.dinnerId ?? '')
  const [withGate, setWithGate] = useState(initial?.withGate ?? false)

  // A STABLE key for the default row: this state SSRs then hydrates, and a random
  // key here would differ server vs client and trip a hydration mismatch. Rows
  // added later (client-only) use random keys.
  const [rows, setRows] = useState<BuilderRow[]>(() => initial?.rows ?? [{ key: 'seed', mealSlot: '1' }])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [newFoodFor, setNewFoodFor] = useState<{ rowKey: string; query: string } | null>(null)
  const [comboOpen, setComboOpen] = useState<{
    // One id per open, and the dialog's React key. The dialog copies its seed on
    // mount, so without it a second Build combo click would change the rows to
    // replace and leave the old components (wellness#131). The row keys are not
    // enough: they stay the same when a row's food changes.
    id: string
    seed: SeedComponent[]
    excludedComboCount: number
    // The rows as they were when the dialog opened.
    sourceRows: BuilderRow[]
  } | null>(null)

  const [loadedId, setLoadedId] = useState<string | null>(initial?.loadedId ?? null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedOk, setSavedOk] = useState(false)
  const [collapsed, setCollapsed] = useState(defaultCollapsed ?? false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [toggleHover, setToggleHover] = useState(false)

  // Dirty = the editable state differs from the last saved/loaded baseline.
  // DERIVED from a snapshot, never a flag set in an effect, so an edit that is
  // reverted reads clean again. A card with no loadedId compares against one
  // empty row, so copied rows read as unsaved.
  const snapshot = (m: string, d: string, g: boolean, rs: BuilderRow[]) =>
    JSON.stringify({ m, d, g, rows: rs.map((r) => ({ s: r.mealSlot, f: r.foodId ?? null, q: r.qty ?? null })) })
  const baselineRef = useRef(
    snapshot(
      initial?.memberId ?? '',
      initial?.dinnerId ?? '',
      initial?.withGate ?? false,
      initial?.loadedId ? (initial?.rows ?? [{ key: 'seed', mealSlot: '1' }]) : [{ key: 'seed', mealSlot: '1' }],
    ),
  )
  const dirty = snapshot(memberId, dinnerId, withGate, rows) !== baselineRef.current

  const pickFood = (rowKey: string, foodId: string | undefined) =>
    setRows((prev) => setRowFood(prev, rowKey, foodId))

  const toggleSelected = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const dropRow = (key: string) => {
    setRows((prev) => removeRow(prev, key))
    setSelected((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }

  const selectedCount = selected.size

  // A row with no food holds nothing to copy.
  const copyPayload = (from: BuilderRow[]): CopyRow[] =>
    from.flatMap(({ mealSlot, foodId, qty }) => (foodId ? [{ mealSlot, foodId, qty }] : []))

  useImperativeHandle(
    ref,
    () => ({
      isDirty: () => dirty,
      appendRows: (incoming: CopyRow[]) =>
        setRows((prev) => [...prev, ...toBuilderRows(incoming)]),
    }),
    [dirty],
  )

  const openCombo = () => {
    const picked = rows.filter((row) => selected.has(row.key) && row.foodId)
    const plain = picked.filter((row) => !foodsById[row.foodId as string]?.isCombo)
    setComboOpen({
      id: crypto.randomUUID(),
      seed: plain.map((row) => ({ foodId: row.foodId as string, qty: row.qty })),
      excludedComboCount: picked.length - plain.length,
      sourceRows: plain,
    })
  }

  const onComboCreated = (food: PickedFood, replace: boolean) => {
    onFoodCreated(food)
    if (replace && comboOpen) {
      const comboRow = { key: crypto.randomUUID(), foodId: food.id, qty: 1 }
      // A row edited since the dialog opened is not what went into the combo, so
      // it stays in the grid.
      const inCombo = (row: BuilderRow) =>
        comboOpen.sourceRows.some(
          (source) => source.key === row.key && source.foodId === row.foodId && source.qty === row.qty,
        )
      setRows((prev) => collapseRows(prev, prev.filter(inCombo).map((row) => row.key), comboRow))
    }
    setSelected(new Set())
    setComboOpen(null)
  }

  const foodIds = rows.flatMap((row) => (row.foodId ? [row.foodId] : []))
  const { perUnitById, loading, failed: perUnitFailed } = usePerUnitMacros(foodIds)
  const { targets, failed: targetsFailed } = useMemberTargets(memberId)

  const rowMacroFor = (row: BuilderRow): MacroSet | null => {
    if (!row.foodId) return null
    const perUnit = perUnitById.get(row.foodId)
    return perUnit ? rowMacros(perUnit, row.qty ?? 0) : null
  }

  const totals = templateTotals(
    rows.map((row) => ({ foodId: row.foodId, qty: row.qty ?? 0 })),
    perUnitById,
  )
  const totalsFailed = perUnitFailed || targetsFailed

  const figures: [string, number][] = [
    ['Calories', totals.calories],
    ['Protein', totals.protein],
    ['Carbs', totals.carbs],
    ['Fat', totals.fat],
    ['Fiber', totals.fiber],
    ['Net carbs', totals.netCarbs],
  ]

  const optionFor = (opts: SelectOption[], value: string) =>
    opts.find((o) => o.value === value) ?? undefined

  // The save sends the whole list of rows, so a food left out of it is deleted.
  const missingAmount = [
    ...new Set(
      rows.flatMap((row, index) =>
        row.foodId && row.qty === undefined
          ? [foodsById[row.foodId]?.name ?? `the food in row ${index + 1}`]
          : [],
      ),
    ),
  ]

  const missingFood = rows.flatMap((row, index) => (row.foodCleared ? [`row ${index + 1}`] : []))

  const canSave =
    Boolean(memberId && dinnerId) && missingAmount.length === 0 && missingFood.length === 0

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setSaveError(null)
    setSavedOk(false)
    const body = {
      member: Number(memberId),
      dinner: Number(dinnerId),
      withGate,
      rows: rows
        .filter((r) => r.foodId)
        .map((r) => ({ mealSlot: r.mealSlot, food: Number(r.foodId), qty: r.qty })),
    }
    try {
      const doc = await writeDoc<Pick<MealDayTemplate, 'id' | 'title'>>(
        loadedId ? 'PATCH' : 'POST',
        loadedId ? `/api/meal-day-templates/${loadedId}` : '/api/meal-day-templates',
        body,
        'Could not save the template.',
      )
      setLoadedId(String(doc.id))
      setSavedOk(true)
      onSaved(doc)
      // The saved state is the new clean baseline.
      baselineRef.current = snapshot(memberId, dinnerId, withGate, rows)
    } catch (e) {
      setSaveError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  // Delete: a saved template is removed from the server (behind a confirm, since
  // it is destructive); an unsaved card is just dropped from the workspace. The
  // card is removed from the workspace ONLY if the server delete succeeded - a
  // failed delete must not silently vanish a record that still exists.
  const doDelete = async () => {
    if (loadedId) {
      setSaveError(null)
      try {
        await writeDoc(
          'DELETE',
          `/api/meal-day-templates/${loadedId}`,
          undefined,
          'Could not delete this template.',
        )
      } catch (e) {
        setSaveError((e as Error).message)
        setConfirmDelete(false)
        return
      }
    }
    onDelete()
  }

  // Collapsed summary: the four targeted-ish figures at a glance (design ref).
  const summary = totalsFailed
    ? 'totals unavailable'
    : loading
      ? 'resolving...'
      : `Cal ${roundForDisplay(totals.calories)} · P ${roundForDisplay(totals.protein)} · NC ${roundForDisplay(
          totals.netCarbs,
        )} · F ${roundForDisplay(totals.fat)}`

  return (
    <div
      className="field-type"
      data-testid={k('meal-card')}
      style={{
        border: '1px solid var(--theme-elevation-150)',
        borderRadius: '4px',
        padding: '0.75rem 1rem',
        marginBottom: '1rem',
      }}
    >
      {/* Card top bar: collapse toggle, label + collapsed summary, Save. Always
          visible so a collapsed card can still be saved. */}
      <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
        {/* The whole label/summary region toggles collapse - a wide target, not
            just the triangle. The action buttons sit outside it, so they never
            toggle the card. */}
        <div
          role="button"
          tabIndex={0}
          id={k('card-toggle')}
          onClick={() => setCollapsed((c) => !c)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setCollapsed((c) => !c)
            }
          }}
          onMouseEnter={() => setToggleHover(true)}
          onMouseLeave={() => setToggleHover(false)}
          style={{
            display: 'flex',
            gap: '1rem',
            alignItems: 'center',
            flex: 1,
            minWidth: 0,
            cursor: 'pointer',
            // A tall hit area (padding) with a negative margin so the card does
            // not visually grow much; a hover fill signals it is clickable.
            padding: '0.75rem 0.5rem',
            margin: '-0.5rem -0.25rem',
            borderRadius: '4px',
            background: toggleHover ? 'var(--theme-elevation-50)' : 'transparent',
            transition: 'background 0.1s ease',
          }}
        >
          <span aria-hidden style={{ opacity: 0.7 }}>
            {collapsed ? '▶' : '▼'}
          </span>
          <span style={{ fontWeight: 600 }} data-testid={k('card-label')}>
            {label}
          </span>
          <span
            style={{ fontSize: '0.85rem', opacity: 0.75, fontVariantNumeric: 'tabular-nums' }}
            data-testid={k('card-summary')}
          >
            {summary}
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          {savedOk && !dirty && canSave ? (
            <span data-testid={k('save-ok')} style={{ color: 'var(--theme-success-500)', fontSize: '0.85rem' }}>
              Saved.
            </span>
          ) : null}
          <Button
            id={k('save-day')}
            buttonStyle="primary"
            size="small"
            disabled={!canSave || saving}
            onClick={() => void save()}
          >
            {saving ? 'Saving...' : loadedId ? 'Save changes' : 'Save day'}
          </Button>
          <Button
            id={k('duplicate-card')}
            buttonStyle="secondary"
            size="small"
            onClick={() => onDuplicate(copyPayload(rows), dinnerId, withGate)}
          >
            Duplicate to member
          </Button>
          <Button
            id={k('delete-card')}
            buttonStyle="secondary"
            size="small"
            icon={['x']}
            onClick={() => (loadedId ? setConfirmDelete(true) : onDelete())}
          >
            Delete
          </Button>
        </div>
      </div>

      {confirmDelete ? (
        <div
          data-testid={k('delete-confirm')}
          style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.5rem' }}
        >
          <span style={{ fontSize: '0.85rem' }}>Delete this saved template?</span>
          <Button id={k('delete-confirm-yes')} buttonStyle="error" size="small" onClick={() => void doDelete()}>
            Yes, delete
          </Button>
          <Button buttonStyle="secondary" size="small" onClick={() => setConfirmDelete(false)}>
            Cancel
          </Button>
        </div>
      ) : null}

      {/* All outside the body, because Save and Delete work on a collapsed card too. */}
      {missingAmount.length > 0 ? (
        <div
          data-testid={k('amount-note')}
          style={{ fontSize: '0.85rem', color: 'var(--theme-error-500)', marginTop: '0.75rem' }}
        >
          Give {listNames(missingAmount)} an amount or remove the row before you save.
        </div>
      ) : null}
      {missingFood.length > 0 ? (
        <div
          data-testid={k('food-note')}
          style={{ fontSize: '0.85rem', color: 'var(--theme-error-500)', marginTop: '0.75rem' }}
        >
          Pick a food for {listNames(missingFood)} or remove the row before you save.
        </div>
      ) : null}
      {saveError ? (
        <div
          role="alert"
          data-testid={k('save-error')}
          style={{ color: 'var(--theme-error-500)', marginTop: '0.75rem' }}
        >
          {saveError}
        </div>
      ) : null}

      {collapsed ? null : (
        <div data-testid={k('meal-builder')} style={{ marginTop: '1rem' }}>
          {/* Sticky day-totals bar. */}
          <div
            data-testid={k('builder-totals')}
            style={{
              position: 'sticky',
              top: 0,
              zIndex: 5,
              background: 'var(--theme-elevation-0)',
              borderBottom: '1px solid var(--theme-elevation-150)',
              padding: '0.75rem 0',
              marginBottom: '1.25rem',
            }}
          >
            <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
              {/* The meal (dinner + gate) rides along in the sticky bar, so you
                  always see which day you are editing while scrolling. */}
              <span style={{ fontWeight: 600 }} data-testid={k('sticky-meal')}>
                {optionFor(dinners, dinnerId)?.label
                  ? `${optionFor(dinners, dinnerId)?.label}${withGate ? ' · with gate' : ''}`
                  : 'Day totals'}
              </span>
              {totalsFailed ? (
                <span data-testid={k('builder-totals-error')}>
                  Could not load totals. Reload the page to try again.
                </span>
              ) : loading ? (
                <span data-testid={k('builder-totals-loading')}>Resolving foods...</span>
              ) : (
                <>
                  {figures.map(([lbl, value]) => (
                    <span key={lbl} style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'baseline' }}>
                      <span style={{ fontSize: '0.72rem', opacity: 0.7 }}>{lbl}</span>
                      <span
                        style={{ fontSize: '1.05rem', fontVariantNumeric: 'tabular-nums' }}
                        data-testid={k(`total-${lbl.toLowerCase().replace(' ', '-')}`)}
                      >
                        {roundForDisplay(value)}
                      </span>
                    </span>
                  ))}
                  {memberId && targets ? (
                    <span
                      style={{ display: 'inline-flex', gap: '1rem', alignItems: 'baseline', flexWrap: 'wrap' }}
                      data-testid={k('builder-delta')}
                    >
                      <span style={{ fontSize: '0.72rem', opacity: 0.7, fontWeight: 600 }}>
                        {optionFor(members, memberId)?.label
                          ? `${optionFor(members, memberId)?.label}'s allowance`
                          : 'Allowance'}
                      </span>
                      {TARGET_KEYS.map((key) => {
                        const target = targets[key]
                        if (typeof target !== 'number') return null
                        const delta = comparisonBasis(totals, key) - target
                        const over = delta > 0
                        return (
                          <span key={key} style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'baseline' }}>
                            <span style={{ fontSize: '0.72rem', opacity: 0.7 }}>{TARGET_LABELS[key]}</span>
                            {/* The allowance (target) itself, then the signed diff. */}
                            <span
                              style={{ fontSize: '1.05rem', fontVariantNumeric: 'tabular-nums' }}
                              data-testid={k(`target-${key}`)}
                            >
                              {roundForDisplay(target)}
                            </span>
                            <span
                              style={{
                                fontSize: '0.85rem',
                                fontVariantNumeric: 'tabular-nums',
                                color: over ? 'var(--theme-error-500)' : 'var(--theme-elevation-500)',
                              }}
                              data-testid={k(`delta-${key}`)}
                            >
                              {over ? '+' : ''}
                              {roundForDisplay(delta)}
                            </span>
                          </span>
                        )
                      })}
                    </span>
                  ) : null}
                </>
              )}
            </div>
          </div>

          {/* Header: member (per card), dinner, gate. */}
          <div
            style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '1.25rem' }}
          >
            <div style={{ minWidth: '12rem' }}>
              <div style={{ fontSize: '0.8rem', opacity: 0.7, marginBottom: '0.25rem' }}>Member</div>
              <div data-testid={k('meal-member')}>
                <ReactSelect
                  options={members}
                  value={optionFor(members, memberId)}
                  placeholder="Pick a member"
                  onChange={(opt) => setMemberId(opt && !Array.isArray(opt) ? String(opt.value) : '')}
                />
              </div>
            </div>

            <div style={{ minWidth: '14rem' }}>
              <div style={{ fontSize: '0.8rem', opacity: 0.7, marginBottom: '0.25rem' }}>Dinner</div>
              <div data-testid={k('meal-dinner')}>
                <ReactSelect
                  options={dinners}
                  value={optionFor(dinners, dinnerId)}
                  placeholder="Pick a dinner"
                  onChange={(opt) => setDinnerId(opt && !Array.isArray(opt) ? String(opt.value) : '')}
                />
              </div>
            </div>

            <div style={{ marginBottom: '0.4rem' }}>
              <CheckboxInput
                id={k('meal-gate')}
                label="With gate"
                checked={withGate}
                onToggle={(e) => setWithGate(e.target.checked)}
              />
            </div>
          </div>

          {/* The grid. */}
          <table style={{ width: '100%', borderCollapse: 'collapse' }} data-testid={k('meal-grid')}>
            <thead>
              <tr style={{ textAlign: 'left', fontSize: '0.8rem', opacity: 0.7 }}>
                <th style={{ padding: '0.4rem 0.5rem' }} />
                <th style={{ padding: '0.4rem 0.5rem' }}>Meal</th>
                <th style={{ padding: '0.4rem 0.5rem' }}>Food</th>
                <th style={{ padding: '0.4rem 0.5rem' }}>Qty</th>
                <th style={{ padding: '0.4rem 0.5rem', textAlign: 'right' }}>Cal</th>
                <th style={{ padding: '0.4rem 0.5rem', textAlign: 'right' }}>P</th>
                <th style={{ padding: '0.4rem 0.5rem', textAlign: 'right' }}>NC</th>
                <th style={{ padding: '0.4rem 0.5rem', textAlign: 'right' }}>F</th>
                <th style={{ padding: '0.4rem 0.5rem' }} />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => {
                const rowMac = rowMacroFor(row)
                const cell = (testid: string, value: number | null) => (
                  <td
                    data-testid={testid}
                    style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', padding: '0.4rem 0.5rem' }}
                  >
                    {value === null ? '-' : roundForDisplay(value)}
                  </td>
                )
                return (
                  <tr
                    key={row.key}
                    data-testid={k(`row-${row.key}`)}
                    style={{ borderTop: '1px solid var(--theme-elevation-100)' }}
                  >
                    <td style={{ padding: '0.4rem 0.5rem' }}>
                      <CheckboxInput
                        id={k(`row-select-${rowIndex}`)}
                        label=""
                        checked={selected.has(row.key)}
                        onToggle={() => toggleSelected(row.key)}
                      />
                    </td>
                    <td style={{ padding: '0.4rem 0.5rem' }}>
                      <div style={{ minWidth: '7rem' }} data-testid={k(`row-slot-${rowIndex}`)}>
                        <ReactSelect
                          options={MEAL_SLOT_OPTIONS}
                          value={optionFor(MEAL_SLOT_OPTIONS, row.mealSlot)}
                          isSearchable={false}
                          isClearable={false}
                          onChange={(opt) =>
                            opt &&
                            !Array.isArray(opt) &&
                            setRows((prev) => updateRow(prev, row.key, { mealSlot: String(opt.value) }))
                          }
                        />
                      </div>
                    </td>
                    <td style={{ padding: '0.4rem 0.5rem' }}>
                      <FoodPicker
                        value={row.foodId ? foodsById[row.foodId] : undefined}
                        options={foodOptions}
                        onPick={(foodId) => pickFood(row.key, foodId)}
                        onAddNew={(query) => setNewFoodFor({ rowKey: row.key, query })}
                        testId={k(`row-food-${rowIndex}`)}
                      />
                    </td>
                    <td style={{ padding: '0.4rem 0.5rem' }}>
                      <QtyInput
                        value={row.qty}
                        gramsPerServing={row.foodId ? foodsById[row.foodId]?.gramsPerServing : null}
                        onChange={(qty) => setRows((prev) => updateRow(prev, row.key, { qty }))}
                        inputTestId={k(`row-qty-${row.key}`)}
                        unitTestId={k(`row-unit-${row.key}`)}
                      />
                    </td>
                    {cell(k(`row-cal-${rowIndex}`), rowMac ? rowMac.calories : null)}
                    {cell(k(`row-p-${rowIndex}`), rowMac ? rowMac.protein : null)}
                    {cell(k(`row-nc-${rowIndex}`), rowMac ? netCarbs(rowMac) : null)}
                    {cell(k(`row-f-${rowIndex}`), rowMac ? rowMac.fat : null)}
                    <td style={{ padding: '0.4rem 0.5rem' }}>
                      <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                        <Button
                          buttonStyle="secondary"
                          size="small"
                          id={k(`row-up-${rowIndex}`)}
                          disabled={rowIndex === 0}
                          onClick={() => setRows((prev) => moveRow(prev, row.key, -1))}
                        >
                          Up
                        </Button>
                        <Button
                          buttonStyle="secondary"
                          size="small"
                          id={k(`row-down-${rowIndex}`)}
                          disabled={rowIndex === rows.length - 1}
                          onClick={() => setRows((prev) => moveRow(prev, row.key, 1))}
                        >
                          Down
                        </Button>
                        <Button
                          buttonStyle="error"
                          size="small"
                          icon={['x']}
                          id={k(`row-remove-${rowIndex}`)}
                          onClick={() => dropRow(row.key)}
                        >
                          Remove
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <Button
              buttonStyle="primary"
              size="small"
              icon={['plus']}
              iconPosition="left"
              id={k('add-row')}
              onClick={() => setRows((prev) => addRow(prev, emptyRow()))}
            >
              Add row
            </Button>
            {selectedCount > 0 ? (
              <Button
                buttonStyle="secondary"
                size="small"
                icon={['plus']}
                iconPosition="left"
                id={k('build-combo')}
                onClick={openCombo}
              >
                Build combo from {selectedCount} selected
              </Button>
            ) : null}
            {selectedCount > 0 ? (
              <span style={{ fontSize: '0.85rem', opacity: 0.7 }} data-testid={k('selected-count')}>
                {selectedCount} selected
              </span>
            ) : null}
            {/* Copy the selected rows into another card (or a new one). Does NOT
                clear the selection, so the same rows can go to several targets. */}
            {selectedCount > 0 ? (
              <div style={{ minWidth: '16rem' }} data-testid={k('copy-to')}>
                <ReactSelect
                  options={[...copyTargets, { label: 'New template', value: 'new' }]}
                  value={undefined}
                  placeholder={`Copy ${selectedCount} selected to...`}
                  onChange={(opt) =>
                    opt && !Array.isArray(opt)
                      ? onCopy(String(opt.value), copyPayload(rows.filter((r) => selected.has(r.key))))
                      : undefined
                  }
                />
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Hidden with the body, not unmounted with it: they hold what was typed. */}
      {comboOpen || newFoodFor ? (
        <div hidden={collapsed}>
          {comboOpen ? (
            <ComboDialog
              key={comboOpen.id}
              scopedId={k}
              seedComponents={comboOpen.seed}
              excludedComboCount={comboOpen.excludedComboCount}
              replaceableCount={comboOpen.sourceRows.length}
              foodsById={foodsById}
              plainFoodOptions={plainFoodOptions}
              onCancel={() => setComboOpen(null)}
              onCreated={onComboCreated}
            />
          ) : null}

          {newFoodFor ? (
            <NewFoodDialog
              // Another row, or another search, is another food. The same row and
              // text again keeps the figures already typed.
              key={`${newFoodFor.rowKey}:${newFoodFor.query}`}
              seedName={newFoodFor.query}
              onCancel={() => setNewFoodFor(null)}
              onCreated={(food) => {
                onFoodCreated(food)
                pickFood(newFoodFor.rowKey, food.id)
                setNewFoodFor(null)
              }}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
