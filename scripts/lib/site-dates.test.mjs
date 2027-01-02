// The site's day labels (wellness#133). The site has no unit runner of its own,
// and the cms suite can't import from the site: the cms image does not hold it,
// and `next build` type-checks the tests (wellness#149). What the pages render is
// `site-messages.e2e.spec.ts`, which CI does not run.

import assert from 'node:assert/strict'
import { it } from 'node:test'

import { humanDate } from '../../apps/site/src/lib/dates.ts'

it("names a day by the household's date it is given", () => {
  assert.equal(humanDate('2026-07-08', '2026-07-08'), 'today')
  assert.equal(humanDate('2026-07-08', '2026-07-09'), 'yesterday')
  assert.equal(humanDate('2026-02-28', '2026-03-01'), 'yesterday')
  assert.equal(humanDate('2026-07-08', '2026-07-10'), 'Wed, Jul 8')
  assert.equal(humanDate('2026-07-08', '2026-07-07'), 'Wed, Jul 8')
})

// The clock stands on the day in question, so a label read from it fails here.
it("claims no day when the household's date is unknown", (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 8, 12, 0, 0) })
  assert.equal(humanDate('2026-07-08', null), 'Wed, Jul 8')
  assert.equal(humanDate('2026-07-07', null), 'Tue, Jul 7')
})
