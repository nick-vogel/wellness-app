'use client'

import { Button, ReactSelect } from '@payloadcms/ui'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import type { Food } from '@/payload-types'
import { type BuilderRow } from '@/lib/builderRows'
import { type FoodOption, type PickedFood } from './FoodPicker'
import {
  type Catalog,
  type CopyRow,
  MealCard,
  type MealCardHandle,
  type MealCardInitial,
  type SelectOption,
} from './MealCard'

// The meal-builder workspace (Phase 3). Owns the SHARED, load-once concerns - the
// food catalog (so a food created inline in one card is instantly selectable in
// every card), the member/dinner lists, and the desktop guard - and renders the
// per-template cards. A top member FILTER loads that member's templates as
// vertical cards; `+ New template` adds an empty one; each card copies its
// selected rows into another card (or a new one); switching the filter with
// unsaved edits warns first.

const getJson = async <T,>(path: string): Promise<T | null> => {
  try {
    const res = await fetch(path, { credentials: 'include' })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

type FoodDoc = Pick<Food, 'id' | 'name' | 'isCombo' | 'gramsPerServing'>

type TemplateDoc = {
  id: number | string
  title?: string | null
  member: number | string
  dinner: number | string
  withGate?: boolean | null
  rows?: { mealSlot: string; food: number | string; qty: number }[]
}

type CardDesc = { id: string; label: string; initial?: MealCardInitial }

const copyRowsToBuilder = (rows: CopyRow[]): BuilderRow[] =>
  rows.map((r) => ({ key: crypto.randomUUID(), mealSlot: r.mealSlot, foodId: r.foodId, qty: r.qty }))

const templateToCard = (doc: TemplateDoc): CardDesc => ({
  id: crypto.randomUUID(),
  label: doc.title ?? `Template ${doc.id}`,
  initial: {
    loadedId: String(doc.id),
    memberId: String(doc.member),
    dinnerId: String(doc.dinner),
    withGate: Boolean(doc.withGate),
    rows: (doc.rows ?? []).map((r) => ({
      key: crypto.randomUUID(),
      mealSlot: r.mealSlot,
      foodId: String(r.food),
      qty: r.qty,
    })),
  },
})

const newCard = (memberId?: string): CardDesc => ({
  id: crypto.randomUUID(),
  label: 'New template',
  initial: memberId ? { memberId } : undefined,
})

export const MealBuilderClient: React.FC = () => {
  const [members, setMembers] = useState<SelectOption[]>([])
  const [dinners, setDinners] = useState<SelectOption[]>([])
  const [foodOptions, setFoodOptions] = useState<FoodOption[]>([])
  const [foodsById, setFoodsById] = useState<Record<string, PickedFood>>({})

  const [filterMemberId, setFilterMemberId] = useState<string>('')
  // Starts with one empty card so the screen is immediately usable before a
  // member is filtered.
  // A STABLE id for the initial card: this state is server-rendered then
  // hydrated, and a `crypto.randomUUID()` here would differ between server and
  // client, tripping a React hydration mismatch (the card/row subtree then never
  // patches, and clicks right after load are lost). Client-created cards
  // (New template, copy, load) use random ids - they never SSR.
  const [cards, setCards] = useState<CardDesc[]>(() => [{ id: 'card-0', label: 'New template' }])
  // A member switch the user must confirm because a card has unsaved edits.
  const [pendingMember, setPendingMember] = useState<string | null>(null)

  // Imperative handles onto each card, keyed by card id, for the dirty check and
  // for copy-into-an-existing-card.
  const cardsRef = useRef<Map<string, MealCardHandle>>(new Map())

  const [tooNarrow, setTooNarrow] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)')
    const update = () => setTooNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // Load members, dinners, and the FULL food list once, at the workspace level.
  useEffect(() => {
    let cancelled = false
    void Promise.all([
      getJson<{ docs: { id: number | string; name: string }[] }>('/api/users?limit=10&depth=0'),
      getJson<{ docs: { id: number | string; name: string }[] }>(
        '/api/dinners?limit=200&depth=0&sort=name',
      ),
      getJson<{ docs: FoodDoc[] }>('/api/foods?limit=1000&depth=0&sort=name'),
    ]).then(([users, dinnerDocs, foods]) => {
      if (cancelled) return
      setMembers((users?.docs ?? []).map((u) => ({ label: u.name, value: String(u.id) })))
      setDinners((dinnerDocs?.docs ?? []).map((d) => ({ label: d.name, value: String(d.id) })))
      const docs = foods?.docs ?? []
      setFoodOptions(docs.map((f) => ({ label: f.name, value: String(f.id) })))
      setFoodsById(
        Object.fromEntries(
          docs.map((f) => [
            String(f.id),
            {
              id: String(f.id),
              name: f.name,
              gramsPerServing: f.gramsPerServing ?? null,
              isCombo: f.isCombo ?? false,
            } satisfies PickedFood,
          ]),
        ),
      )
    })
    return () => {
      cancelled = true
    }
  }, [])

  const plainFoodOptions = useMemo(
    () => foodOptions.filter((o) => !foodsById[o.value]?.isCombo),
    [foodOptions, foodsById],
  )

  const onFoodCreated = (food: PickedFood) => {
    setFoodsById((prev) => ({ ...prev, [food.id]: food }))
    setFoodOptions((prev) =>
      [...prev, { label: food.name, value: food.id }].sort((a, b) => a.label.localeCompare(b.label)),
    )
  }

  const catalog: Catalog = { foodOptions, foodsById, plainFoodOptions, onFoodCreated }

  // Load a member's templates as cards (or one empty card if they have none).
  const doSwitch = async (memberId: string) => {
    setFilterMemberId(memberId)
    setPendingMember(null)
    const res = await getJson<{ docs: TemplateDoc[] }>(
      `/api/meal-day-templates?where[member][equals]=${memberId}&depth=0&limit=200&sort=title`,
    )
    const docs = res?.docs ?? []
    setCards(docs.length > 0 ? docs.map(templateToCard) : [newCard(memberId)])
  }

  const anyDirty = () => [...cardsRef.current.values()].some((h) => h.isDirty())

  const switchMember = (memberId: string) => {
    if (!memberId || memberId === filterMemberId) return
    // Warn before discarding unsaved card edits (Alex's call).
    if (anyDirty()) setPendingMember(memberId)
    else void doSwitch(memberId)
  }

  // New cards go to the TOP so a just-added template is immediately in view.
  const addCard = (initial?: MealCardInitial, label?: string) =>
    setCards((prev) => [{ id: crypto.randomUUID(), label: label ?? 'New template', initial }, ...prev])

  // Move the source card's selected rows into `target` (another card, or 'new').
  const onCopy = (sourceId: string, target: string, rows: CopyRow[]) => {
    if (rows.length === 0) return
    if (target === 'new') {
      addCard({ memberId: filterMemberId || undefined, rows: copyRowsToBuilder(rows) })
      return
    }
    cardsRef.current.get(target)?.appendRows(rows)
  }

  // Duplicate a whole card (all rows + dinner + gate) into a new card with NO
  // member preset, so the user picks the new member before saving. Works the same
  // for a saved or an unsaved source card.
  const onDuplicate = (rows: CopyRow[], dinnerId: string, withGate: boolean) =>
    addCard({ dinnerId, withGate, rows: copyRowsToBuilder(rows) })

  const optionFor = (opts: SelectOption[], value: string) =>
    opts.find((o) => o.value === value) ?? undefined

  if (tooNarrow) {
    return (
      <div className="field-type" data-testid="meal-builder-desktop-only" style={{ maxWidth: '32rem' }}>
        The meal builder is a computer-only tool. Open it on a wider screen to
        edit day templates.
      </div>
    )
  }

  return (
    <div className="field-type" data-testid="meal-workspace">
      {/* Workspace header: the member filter + New template, vertically centered. */}
      <div style={{ marginBottom: '1.25rem' }}>
        <div style={{ fontSize: '0.8rem', opacity: 0.7, marginBottom: '0.25rem' }}>
          Load a member&apos;s templates
        </div>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ minWidth: '14rem' }} data-testid="workspace-member">
            <ReactSelect
              options={members}
              value={filterMemberId ? optionFor(members, filterMemberId) : undefined}
              placeholder="Pick a member"
              onChange={(opt) => (opt && !Array.isArray(opt) ? switchMember(String(opt.value)) : undefined)}
            />
          </div>
          <Button
            buttonStyle="secondary"
            size="small"
            icon={['plus']}
            iconPosition="left"
            id="new-card"
            onClick={() => addCard(filterMemberId ? { memberId: filterMemberId } : undefined)}
          >
            New template
          </Button>
        </div>
      </div>

      {pendingMember ? (
        <div
          data-testid="switch-confirm"
          style={{
            border: '1px solid var(--theme-warning-500, var(--theme-elevation-150))',
            borderRadius: '4px',
            padding: '0.75rem 1rem',
            marginBottom: '1rem',
          }}
        >
          <div style={{ marginBottom: '0.5rem' }}>
            Some templates have unsaved changes. Switch member and discard them?
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <Button
              buttonStyle="error"
              size="small"
              id="switch-discard"
              onClick={() => void doSwitch(pendingMember)}
            >
              Discard and switch
            </Button>
            <Button buttonStyle="secondary" size="small" id="switch-cancel" onClick={() => setPendingMember(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {cards.map((card, index) => (
        <MealCard
          key={card.id}
          ref={(h) => {
            if (h) cardsRef.current.set(card.id, h)
            else cardsRef.current.delete(card.id)
          }}
          index={index}
          members={members}
          dinners={dinners}
          catalog={catalog}
          initial={card.initial}
          label={card.label}
          copyTargets={cards.filter((c) => c.id !== card.id).map((c) => ({ label: c.label, value: c.id }))}
          onCopy={(target, rows) => onCopy(card.id, target, rows)}
          onDelete={() => setCards((prev) => prev.filter((c) => c.id !== card.id))}
          onDuplicate={onDuplicate}
          defaultCollapsed={cards.length > 1 && index > 0}
        />
      ))}
    </div>
  )
}
