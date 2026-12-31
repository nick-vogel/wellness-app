'use client'

import { useEffect, useState } from 'react'

import type { User } from '@/payload-types'
import type { MacroSet } from '@/lib/macros'
import {
  emptyResource,
  failedFor,
  settled,
  viewOf,
  type KeyedResource,
} from '@/lib/keyedResource'
import { perUnitKey, resolutionState, type PerUnitResolution } from '@/lib/perUnitResolution'

// One identity for "nothing resolved", so a pending render does not hand the
// caller a fresh Map every time and invalidate its memos.
const NO_PER_UNIT: ReadonlyMap<string, MacroSet> = new Map()

// The builder's macro resolution, mirroring TemplateTotals' behavior but sharing
// its gate through the pure `resolutionState` (so the two cannot drift - the v2
// net-carbs lesson). Combos resolve server-side via /api/daily/per-unit; this
// hook never re-implements that walk.

export type PerUnitState = { perUnitById: ReadonlyMap<string, MacroSet> } & PerUnitResolution

export const usePerUnitMacros = (foodIds: readonly string[]): PerUnitState => {
  // Recomputed each render (cheap); the STRING is the stable effect dep, so a qty
  // edit that leaves the id set unchanged does not refetch.
  const requestedKey = perUnitKey(foodIds)

  // The map and the id set it answers are held TOGETHER, so an answer for the
  // outgoing id set can never be read as an answer for this one. Before #28
  // that guarantee came from clearing the map inside the effect.
  const [resource, setResource] = useState<KeyedResource<ReadonlyMap<string, MacroSet>>>(emptyResource)

  useEffect(() => {
    if (requestedKey === '') return
    let cancelled = false
    fetch(`/api/daily/per-unit?ids=${requestedKey}`, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status))
        return res.json()
      })
      .then((json: Record<string, MacroSet>) => {
        if (!cancelled) setResource(settled(requestedKey, new Map(Object.entries(json))))
      })
      // NOT swallowed: a failed fetch must surface, never leave partial totals.
      .catch(() => {
        if (!cancelled) setResource(failedFor(requestedKey))
      })
    return () => {
      cancelled = true
    }
  }, [requestedKey])

  const view = viewOf(resource, requestedKey)
  const perUnitById = view.data ?? NO_PER_UNIT

  const state = resolutionState({
    requestedIds: [...new Set(foodIds)],
    requestedKey,
    resolvedKey: view.settled ? requestedKey : null,
    perUnitById,
    perUnitFailed: view.failed,
  })

  return { perUnitById, ...state }
}

// The generated shape, never re-declared: if a target key is ever added to
// Users.macroTargets, the builder's TARGET_LABELS stops compiling until it is
// given a label, rather than silently never rendering (the TemplateTotals rule).
export type Targets = NonNullable<User['macroTargets']>

export const useMemberTargets = (memberId: string): { targets: Targets | null; failed: boolean } => {
  // Keyed on the member, so the OUTGOING member's targets stop being readable
  // the instant the member changes. The delta therefore never paints against
  // the wrong member for the width of a fetch (the same rule TemplateTotals
  // holds); before #28 that came from clearing the targets inside the effect.
  const [resource, setResource] = useState<KeyedResource<Targets>>(emptyResource)

  useEffect(() => {
    if (!memberId) return
    let cancelled = false
    fetch(`/api/users/${memberId}?depth=0`, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status))
        return res.json()
      })
      .then((json: { macroTargets?: Targets }) => {
        if (!cancelled) setResource(settled(memberId, json.macroTargets ?? {}))
      })
      .catch(() => {
        if (!cancelled) setResource(failedFor(memberId))
      })
    return () => {
      cancelled = true
    }
  }, [memberId])

  const view = viewOf(resource, memberId)

  return { targets: view.data, failed: view.failed }
}
