'use client'

import { Button, ReactSelect } from '@payloadcms/ui'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import type { Food, MealDayTemplate } from '@/payload-types'
import { toBuilderRows } from '@/lib/builderRows'
import { getJson } from './adminFetch'
import { type FoodOption, type PickedFood } from './FoodPicker'
import { listNames, LoadError } from './LoadError'
import {
  type Catalog,
  type CopyRow,
  MealCard,
  type MealCardHandle,
  type MealCardInitial,
  type SelectOption,
} from './MealCard'
import { relationshipId } from './relationshipId'

// The meal-builder workspace (Phase 3). Owns the SHARED, load-once concerns - the
// food catalog (so a food created inline in one card is instantly selectable in
// every card), the member/dinner lists, and the desktop guard - and renders the
// per-template cards. A top member FILTER loads that member's templates as
// vertical cards; `+ New template` adds an empty one; each card copies its
// selected rows into another card (or a new one); switching the filter with
// unsaved edits warns first.

type FoodDoc = Pick<Food, 'id' | 'name' | 'isCombo' | 'gramsPerServing'>

type TemplateDoc = Pick<
  MealDayTemplate,
  'id' | 'title' | 'member' | 'dinner' | 'withGate' | 'rows'
>

type CardDesc = { id: string; label: string; initial?: MealCardInitial }

const cardLabel = (doc: Pick<TemplateDoc, 'id' | 'title'>): string =>
  doc.title ?? `Template ${doc.id}`

const templateToCard = (doc: TemplateDoc): CardDesc => ({
  id: crypto.randomUUID(),
  label: cardLabel(doc),
  initial: {
    loadedId: String(doc.id),
    memberId: relationshipId(doc.member),
    dinnerId: relationshipId(doc.dinner),
    withGate: Boolean(doc.withGate),
    rows: (doc.rows ?? []).map((r) => ({
      key: crypto.randomUUID(),
      mealSlot: r.mealSlot,
      foodId: relationshipId(r.food),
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
  const [foodsById, setFoodsById] = useState<Record<string, PickedFood>>({})

  // The shared lists whose last load failed, by the name the message gives them.
  const [failedLists, setFailedLists] = useState<string[]>([])
  const [listsAttempt, setListsAttempt] = useState(0)

  // The member whose templates are in the cards below.
  const [filterMemberId, setFilterMemberId] = useState<string>('')
  // A picked member whose templates are still on their way, and one whose load
  // failed. The cards keep what they hold through both.
  const [loadingMemberId, setLoadingMemberId] = useState<string | null>(null)
  const [failedMemberId, setFailedMemberId] = useState<string | null>(null)
  // Counts the picks, so the answer to an earlier one can be told apart and dropped.
  const latestPick = useRef(0)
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

  // Load members, dinners, and the FULL food list once, at the workspace level,
  // and again when the person asks for another try. A list that fails leaves the
  // one in hand alone.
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
      setFailedLists([
        ...(users.ok ? [] : ['members']),
        ...(dinnerDocs.ok ? [] : ['dinners']),
        ...(foods.ok ? [] : ['foods']),
      ])
      if (users.ok) {
        setMembers(users.data.docs.map((u) => ({ label: u.name, value: String(u.id) })))
      }
      if (dinnerDocs.ok) {
        setDinners(dinnerDocs.data.docs.map((d) => ({ label: d.name, value: String(d.id) })))
      }
      if (!foods.ok) return
      // Added to, not replaced: a food created while this was on its way is not
      // in the answer.
      setFoodsById((prev) => ({
        ...prev,
        ...Object.fromEntries(
          foods.data.docs.map((f) => [
            String(f.id),
            {
              id: String(f.id),
              name: f.name,
              gramsPerServing: f.gramsPerServing ?? null,
              isCombo: f.isCombo ?? false,
            } satisfies PickedFood,
          ]),
        ),
      }))
    })
    return () => {
      cancelled = true
    }
  }, [listsAttempt])

  const foodOptions = useMemo<FoodOption[]>(
    () =>
      Object.values(foodsById)
        .map((food) => ({ label: food.name, value: food.id }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [foodsById],
  )

  const plainFoodOptions = useMemo(
    () => foodOptions.filter((o) => !foodsById[o.value]?.isCombo),
    [foodOptions, foodsById],
  )

  const onFoodCreated = (food: PickedFood) =>
    setFoodsById((prev) => ({ ...prev, [food.id]: food }))

  const catalog: Catalog = { foodOptions, foodsById, plainFoodOptions, onFoodCreated }

  // Load a member's templates as cards (or one empty card if they have none).
  // `discard` = the person has said the unsaved edits may go.
  const doSwitch = async (memberId: string, discard = false) => {
    const pick = ++latestPick.current
    setLoadingMemberId(memberId)
    setFailedMemberId(null)
    setPendingMember(null)
    const res = await getJson<{ docs: TemplateDoc[] }>(
      `/api/meal-day-templates?where[member][equals]=${memberId}&depth=0&limit=200&sort=title`,
    )
    if (pick !== latestPick.current) return
    setLoadingMemberId(null)
    if (!res.ok) {
      setFailedMemberId(memberId)
      return
    }
    // The cards stay editable during the load, so this may be the first moment
    // there is something to lose.
    if (!discard && anyDirty()) {
      setPendingMember(memberId)
      return
    }
    setFilterMemberId(memberId)
    const { docs } = res.data
    setCards(docs.length > 0 ? docs.map(templateToCard) : [newCard(memberId)])
  }

  const pickedMemberId = loadingMemberId ?? filterMemberId

  const anyDirty = () => [...cardsRef.current.values()].some((h) => h.isDirty())

  const switchMember = (memberId: string) => {
    if (!memberId || memberId === pickedMemberId) return
    // This pick overrules one that is still loading.
    latestPick.current += 1
    setLoadingMemberId(null)
    if (memberId === filterMemberId) {
      setPendingMember(null)
      return
    }
    // Warn before discarding unsaved card edits (Alex's call).
    if (anyDirty()) setPendingMember(memberId)
    else void doSwitch(memberId)
  }

  // New cards go to the TOP so a just-added template is immediately in view.
  const addCard = (initial?: MealCardInitial, label?: string) =>
    setCards((prev) => [{ id: crypto.randomUUID(), label: label ?? 'New template', initial }, ...prev])

  // Copy a card's selected rows into `target` (another card, or 'new').
  const onCopy = (target: string, rows: CopyRow[]) => {
    if (rows.length === 0) return
    if (target === 'new') {
      addCard({ memberId: filterMemberId || undefined, rows: toBuilderRows(rows) })
      return
    }
    cardsRef.current.get(target)?.appendRows(rows)
  }

  // Duplicate a whole card (all rows + dinner + gate) into a new card with NO
  // member preset, so the user picks the new member before saving. Works the same
  // for a saved or an unsaved source card.
  const onDuplicate = (rows: CopyRow[], dinnerId: string, withGate: boolean) =>
    addCard({ dinnerId, withGate, rows: toBuilderRows(rows) })

  const optionFor = (opts: SelectOption[], value: string) =>
    opts.find((o) => o.value === value) ?? undefined

  return (
    <>
      {/* custom.scss shows one of these two by window width. Both stay mounted, so
          a narrow window never throws unsaved edits away. */}
      <div
        className="field-type meal-builder-desktop-only"
        data-testid="meal-builder-desktop-only"
        style={{ maxWidth: '32rem' }}
      >
        The meal builder is a computer-only tool. Open it on a wider screen to
        edit day templates.
      </div>
      <div className="field-type meal-builder-workspace" data-testid="meal-workspace">
        {/* Workspace header: the member filter + New template, vertically centered. */}
        <div style={{ marginBottom: '1.25rem' }}>
          <div style={{ fontSize: '0.8rem', opacity: 0.7, marginBottom: '0.25rem' }}>
            Load a member&apos;s templates
          </div>
          <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ minWidth: '14rem' }} data-testid="workspace-member">
              <ReactSelect
                options={members}
                // Empty, never undefined: without a value react-select shows the last
                // option clicked, so after a failed or cancelled switch the filter
                // would name a member whose cards are not below.
                value={optionFor(members, pickedMemberId) ?? []}
                isClearable={false}
                isLoading={loadingMemberId !== null}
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

        {failedLists.length > 0 ? (
          <LoadError
            testId="lists-error"
            message={`Could not load the ${listNames(failedLists)}.`}
            onRetry={() => {
              setFailedLists([])
              setListsAttempt((attempt) => attempt + 1)
            }}
          />
        ) : null}

        {failedMemberId ? (
          <LoadError
            testId="templates-error"
            message={`Could not load ${optionFor(members, failedMemberId)?.label ?? 'this member'}'s templates. The cards below have not changed.`}
            onRetry={() => switchMember(failedMemberId)}
          />
        ) : null}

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
                onClick={() => void doSwitch(pendingMember, true)}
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
            onCopy={onCopy}
            onDelete={() => setCards((prev) => prev.filter((c) => c.id !== card.id))}
            onSaved={(doc) =>
              setCards((prev) =>
                prev.map((c) => (c.id === card.id ? { ...c, label: cardLabel(doc) } : c)),
              )
            }
            onDuplicate={onDuplicate}
            defaultCollapsed={cards.length > 1 && index > 0}
          />
        ))}
      </div>
    </>
  )
}
