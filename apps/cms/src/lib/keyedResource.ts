// The "is what I hold an answer to what is on screen NOW?" decision, pure and in
// one place, so no component answers it with a synchronous clear inside an
// effect again (issue #28).
//
// The pattern this replaces: every fetching admin component used to drop its
// state at the top of the effect, so that "in hand" and "current" could never
// disagree. That clear is what `react-hooks/set-state-in-effect` flags, and it
// was load bearing, so the rule was downgraded rather than obeyed. Holding the
// KEY the data answers, next to the data, makes the same guarantee by
// comparison at render time instead of by mutation inside an effect.
//
// The failure is keyed too, and that is not decoration. A boolean flag has to be
// cleared by hand when the request set empties, or the panel stays stuck on
// "Could not load totals" with nothing left to retry. A failure bound to the key
// it belongs to stops matching the moment the requested key changes, so that
// case needs no code at all.

/** Data, the key it answers, and the key whose fetch failed. */
export type KeyedResource<T> = {
  key: string | null
  data: T | null
  failedKey: string | null
}

/** What the render should do with it, given the key the screen wants now. */
export type KeyedView<T> = {
  /** The held data answers `requestedKey`. `data` is meaningful only here. */
  settled: boolean
  /** A response for `requestedKey` is outstanding. Show the loading state. */
  pending: boolean
  /** The fetch for `requestedKey` errored. Show the could-not-load state. */
  failed: boolean
  data: T | null
}

export const emptyResource = <T,>(): KeyedResource<T> => ({
  key: null,
  data: null,
  failedKey: null,
})

/** The resource after a response for `key` lands. */
export const settled = <T,>(key: string, data: T): KeyedResource<T> => ({
  key,
  data,
  failedKey: null,
})

/** The resource after the fetch for `key` errors. The old data is dropped: a
 *  partial answer painted as a whole one is the wrong number this guards. */
export const failedFor = <T,>(key: string): KeyedResource<T> => ({
  key: null,
  data: null,
  failedKey: key,
})

/**
 * The empty request key. Nothing is asked for, so nothing is outstanding: this
 * reads as SETTLED with no data, never as pending. A panel with no rows is not
 * loading.
 */
export const NOTHING_REQUESTED = ''

export const viewOf = <T,>(
  resource: KeyedResource<T>,
  requestedKey: string,
): KeyedView<T> => {
  if (requestedKey === NOTHING_REQUESTED) {
    return { settled: true, pending: false, failed: false, data: null }
  }
  if (resource.failedKey === requestedKey) {
    return { settled: false, pending: false, failed: true, data: null }
  }
  if (resource.key === requestedKey) {
    return { settled: true, pending: false, failed: false, data: resource.data }
  }
  return { settled: false, pending: true, failed: false, data: null }
}
