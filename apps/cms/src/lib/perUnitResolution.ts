import type { MacroSet } from './macros'

// The "never show a wrong total" gate, extracted as a pure function so the
// builder and the document editor's TemplateTotals panel share ONE decision
// (v2's net-carbs bug came from two copies of resolution logic drifting apart).
//
// The distinction this encodes: `templateTotals()`/`sumDay()` silently SKIP a
// row whose per-unit macros are not in the map. That is correct while a fetch is
// still outstanding (an ordinary mid-edit state), but WRONG once the response
// has landed and an id is still absent - the endpoint omits ids it cannot
// resolve, so "absent after the answer" means the food is GONE, and a total that
// quietly drops it is a confident wrong number. So:
//
//   - loading:            the response for the CURRENT id set is still out; some
//                         requested id is not in the map yet. Show a loading
//                         state, never figures (zeros-as-real-numbers are wrong
//                         numbers).
//   - missingAfterAnswer: the response landed but a requested id is still absent
//                         -> that row cannot be priced -> surface an error.
//   - failed:             the fetch errored, OR missingAfterAnswer. Show the
//                         could-not-load state, never a partial total.
//
// `requestedKey` is the sorted, comma-joined unique id set the map is expected
// to answer; `resolvedKey` is the id set the map in hand actually answers. They
// match only when the in-hand map is the answer to the current rows.

export type PerUnitResolution = {
  answered: boolean
  loading: boolean
  missingAfterAnswer: boolean
  failed: boolean
}

export const resolutionState = (params: {
  requestedIds: readonly string[]
  requestedKey: string
  resolvedKey: string | null
  perUnitById: ReadonlyMap<string, MacroSet>
  perUnitFailed: boolean
}): PerUnitResolution => {
  const { requestedIds, requestedKey, resolvedKey, perUnitById, perUnitFailed } = params
  const answered = resolvedKey === requestedKey
  const someMissing = requestedIds.some((id) => !perUnitById.has(id))
  const loading = !answered && someMissing
  const missingAfterAnswer = answered && someMissing
  const failed = perUnitFailed || missingAfterAnswer
  return { answered, loading, missingAfterAnswer, failed }
}

/** The sorted, comma-joined unique id set - the key both sides compare on. */
export const perUnitKey = (foodIds: readonly string[]): string =>
  [...new Set(foodIds)].sort().join(',')
