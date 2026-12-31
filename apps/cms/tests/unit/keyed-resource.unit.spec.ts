import { describe, expect, it } from 'vitest'

import {
  emptyResource,
  failedFor,
  NOTHING_REQUESTED,
  settled,
  viewOf,
} from '@/lib/keyedResource'

// The oracle for every rule below is the behaviour the six admin components
// documented in comments before issue #28 moved it here: the Craisins
// conversion guard in QtyWithUnits, the member-switch delta guard and the
// two-flag rule in TemplateTotals, and the empty-request failure clear both of
// them carried.
//
// LIMIT OF THIS SUITE: both vitest configs in apps/cms set environment 'node',
// so nothing here renders a component. That these views reach the DOM is proved
// only by the Playwright suite, which CI does not run. The human step is
// `pnpm test:e2e` in apps/cms, before the pull request opens.

describe('viewOf', () => {
  it('nothing requested reads as settled with no data, never as pending', () => {
    expect(viewOf(emptyResource<string>(), NOTHING_REQUESTED)).toEqual({
      settled: true,
      pending: false,
      failed: false,
      data: null,
    })
  })

  it('a held key that matches the requested key hands over its data', () => {
    expect(viewOf(settled('1,2', 'totals'), '1,2')).toMatchObject({
      settled: true,
      pending: false,
      data: 'totals',
    })
  })

  it('a held key for the OUTGOING request reads as pending, not as data', () => {
    // The member-switch guard: Alex's targets are in hand, Sam is on screen, so
    // no delta may paint until Sam's response lands.
    expect(viewOf(settled('alex', 'targets'), 'sam')).toMatchObject({
      settled: false,
      pending: true,
      data: null,
    })
  })

  it('a response for a superseded key does not settle the current one', () => {
    // The Craisins guard: the 20 g food's weight landing late must not answer
    // for the 100 g food now in the row.
    const late = settled('craisins', 20)
    expect(viewOf(late, 'hundred-gram-food').settled).toBe(false)
  })

  it('a failure is bound to the key that failed', () => {
    expect(viewOf(failedFor<string>('1,2'), '1,2')).toMatchObject({
      failed: true,
      pending: false,
      settled: false,
    })
  })

  it('a failure for one key does not fail a different key', () => {
    // Changing the rows after a failure is a retry, not a permanent error.
    expect(viewOf(failedFor<string>('1,2'), '1,3')).toMatchObject({
      failed: false,
      pending: true,
    })
  })

  it('emptying the request clears a previous failure with no extra code', () => {
    // Removing every row after a failed fetch must not leave the panel stuck on
    // "Could not load totals" with nothing to retry.
    expect(viewOf(failedFor<string>('1,2'), NOTHING_REQUESTED)).toMatchObject({
      failed: false,
      settled: true,
      data: null,
    })
  })

  it('a failure drops the data it replaces, so no partial answer can paint', () => {
    const afterFailure = failedFor<string>('1,2')
    expect(afterFailure.data).toBeNull()
    expect(afterFailure.key).toBeNull()
  })

  it('settling after a failure of the same key clears the failure', () => {
    expect(viewOf(settled('1,2', 'totals'), '1,2').failed).toBe(false)
  })

  it('a fresh resource is pending for any real request', () => {
    expect(viewOf(emptyResource<string>(), '1,2')).toMatchObject({
      pending: true,
      settled: false,
      failed: false,
    })
  })

  it('settled data may itself be null, which is an ANSWER and not an absence', () => {
    // A food with no serving weight resolves to null. The quantity box must
    // enable on that answer, not stay disabled waiting for a weight that will
    // never come.
    expect(viewOf(settled<number | null>('food-1', null), 'food-1')).toMatchObject({
      settled: true,
      pending: false,
      data: null,
    })
  })
})
