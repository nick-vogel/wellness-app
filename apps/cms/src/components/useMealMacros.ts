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
import { getJson } from './adminFetch'

/** One food as /api/daily/per-unit answers it. */
export type PerUnitMacros = MacroSet & { isCombo?: boolean }

// One identity for "nothing resolved", so a pending render does not hand the
// caller a fresh Map every time and invalidate its memos.
const NO_PER_UNIT: ReadonlyMap<string, PerUnitMacros> = new Map()

// The per-unit macros behind every admin total, with one gate (`resolutionState`)
// for when they can be shown. Combos resolve server-side via /api/daily/per-unit,
// and this hook never re-implements that walk: a second resolution order is the
// drift that produced the v2 net-carbs bug.

export type PerUnitState = { perUnitById: ReadonlyMap<string, PerUnitMacros> } & PerUnitResolution

export const usePerUnitMacros = (foodIds: readonly string[]): PerUnitState => {
  // Recomputed each render (cheap); the STRING is the stable effect dep, so a qty
  // edit that leaves the id set unchanged does not refetch.
  const requestedKey = perUnitKey(foodIds)

  // The map and the id set it answers are held TOGETHER, so an answer for the
  // outgoing id set can never be read as an answer for this one.
  const [resource, setResource] = useState<KeyedResource<ReadonlyMap<string, PerUnitMacros>>>(emptyResource)

  useEffect(() => {
    if (requestedKey === '') return
    let cancelled = false
    void getJson<Record<string, PerUnitMacros>>(`/api/daily/per-unit?ids=${requestedKey}`).then(
      (res) => {
        if (cancelled) return
        // A failed fetch must surface, never leave partial totals.
        setResource(
          res.ok
            ? settled(requestedKey, new Map(Object.entries(res.data)))
            : failedFor(requestedKey),
        )
      },
    )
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
// Users.macroTargets, TARGET_LABELS stops compiling until it is given a label,
// rather than silently never rendering. Fiber has no target. The `carbs` target
// is a NET-carb target (2026-07-16), so it is compared with the net figure and
// labelled to match.
type Targets = NonNullable<User['macroTargets']>

export const TARGET_LABELS: Record<keyof Targets, string> = {
  calories: 'Calories',
  protein: 'Protein',
  carbs: 'Net carbs',
  fat: 'Fat',
}

export const TARGET_KEYS = Object.keys(TARGET_LABELS) as (keyof Targets)[]

export const useMemberTargets = (memberId: string): { targets: Targets | null; failed: boolean } => {
  // Keyed on the member, so the OUTGOING member's targets stop being readable
  // the instant the member changes. The delta therefore never paints against
  // the wrong member for the width of a fetch.
  const [resource, setResource] = useState<KeyedResource<Targets>>(emptyResource)

  useEffect(() => {
    if (!memberId) return
    let cancelled = false
    void getJson<Pick<User, 'macroTargets'>>(`/api/users/${memberId}?depth=0`).then((res) => {
      if (cancelled) return
      setResource(res.ok ? settled(memberId, res.data.macroTargets ?? {}) : failedFor(memberId))
    })
    return () => {
      cancelled = true
    }
  }, [memberId])

  const view = viewOf(resource, memberId)

  return { targets: view.data, failed: view.failed }
}
