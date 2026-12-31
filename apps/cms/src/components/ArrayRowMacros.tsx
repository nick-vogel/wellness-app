'use client'

import { useRowLabel } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { MacroSet } from '@/lib/macros'
import {
  emptyResource,
  settled as settledResource,
  viewOf,
  type KeyedResource,
} from '@/lib/keyedResource'
import { formatRowLabel } from '@/lib/rowLabel'

// Collapsed-row labels with the row's macros for the template `rows` and combo
// `components` arrays. A row label can only see its OWN form values ({ food:
// <id>, qty, mealSlot? }) - no food name, no macros - so each label resolves
// its food through GET /daily/per-unit, which is where combo resolution
// already lives server-side (re-deriving it in the browser is the drift that
// produced the v2 net-carbs bug).
//
// All labels on the screen share one per-tick batched fetch (setTimeout 0):
// every id that asks in the same tick goes out as a single ?ids=... request,
// so a 12-row template costs one round trip, not 12. Entries are cached for
// the admin session, an accepted tradeoff: edit a food's macros and client-
// navigate to a template using it, and its collapsed label shows the OLD
// figures until a reload - tolerable for a collapsed-row label whose expanded
// row is always live. An unresolved or failed id falls back to the generic
// label, never to zeros.

type PerUnitEntry = MacroSet & { name: string }

const settled = new Map<string, PerUnitEntry>()
const waiters = new Map<string, ((entry: PerUnitEntry | null) => void)[]>()
let pending: Set<string> | null = null

const flush = () => {
  const ids = [...(pending ?? [])]
  pending = null
  if (ids.length === 0) return
  void fetch(`/api/daily/per-unit?ids=${ids.join(',')}`, { credentials: 'include' })
    .then((res) => (res.ok ? (res.json() as Promise<Record<string, PerUnitEntry>>) : null))
    .catch(() => null)
    .then((json) => {
      for (const id of ids) {
        const entry = json?.[id] ?? null
        if (entry) settled.set(id, entry)
        for (const resolve of waiters.get(id) ?? []) resolve(entry)
        waiters.delete(id)
      }
    })
}

const resolvePerUnit = (id: string): Promise<PerUnitEntry | null> => {
  const hit = settled.get(id)
  if (hit) return Promise.resolve(hit)
  return new Promise((resolve) => {
    const list = waiters.get(id) ?? []
    list.push(resolve)
    waiters.set(id, list)
    if (!pending) {
      pending = new Set([id])
      setTimeout(flush, 0)
    } else {
      pending.add(id)
    }
  })
}

const idOf = (value: unknown): string | undefined => {
  if (value == null || value === '') return undefined
  if (typeof value === 'object' && 'id' in value) {
    return String((value as { id: string | number }).id)
  }
  return String(value)
}

export const ArrayRowMacros: React.FC = () => {
  const { data, rowNumber } = useRowLabel<{
    mealSlot?: string
    food?: unknown
    qty?: unknown
  }>()

  const foodId = idOf(data?.food)
  const qty = typeof data?.qty === 'number' ? data.qty : NaN
  const slot = typeof data?.mealSlot === 'string' ? `Meal ${data.mealSlot} - ` : ''

  // The id this label currently wants an answer for. Empty means no food is
  // picked, which reads as answered-with-nothing rather than as loading.
  const requestedId = foodId ?? ''

  const [resource, setResource] = useState<KeyedResource<PerUnitEntry | null>>(() => {
    const cached = foodId ? settled.get(foodId) : undefined
    return cached ? settledResource(foodId as string, cached) : emptyResource()
  })

  useEffect(() => {
    if (!requestedId) return
    let cancelled = false
    void resolvePerUnit(requestedId).then((resolved) => {
      if (!cancelled) setResource(settledResource(requestedId, resolved))
    })
    return () => {
      cancelled = true
    }
  }, [requestedId])

  // An answer for the OUTGOING food reads as no entry, so the label falls back
  // to the generic one instead of naming the food that is no longer in the row.
  const entry = viewOf(resource, requestedId).data

  // Loading, an unpicked food, or a failed resolve: the generic label. Honest
  // and unstyled beats a confident row of zeros.
  if (!foodId || !entry || !Number.isFinite(qty)) {
    return (
      <span>
        {slot}
        Row {(rowNumber ?? 0) + 1}
      </span>
    )
  }

  return <span>{formatRowLabel(entry.name, qty, entry, data?.mealSlot)}</span>
}
