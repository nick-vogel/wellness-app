// The amount control's unit switch (wellness#155, H-006): the same food in
// another unit, never the same number. `site-dates.test.mjs` says why this runs
// here. That the control calls it is not covered by any test CI runs.

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { it } from 'node:test'

// Node does not read the site's tsconfig paths.
const units = new URL('../../apps/cms/src/lib/units.ts', import.meta.url).href
registerHooks({
  resolve: (specifier, context, next) => next(specifier === '@wellness/units' ? units : specifier, context),
})
const { convertUnit } = await import('../../apps/site/src/lib/amount.ts')

it('converts the number with the unit: 96 g of a 48 g serving is 3.39 oz, or 2 servings', () => {
  const grams = { amount: '96', unit: 'g' }
  assert.deepEqual(convertUnit(grams, 'oz', 48), { amount: '3.39', unit: 'oz' })
  assert.deepEqual(convertUnit(grams, 'servings', 48), { amount: '2', unit: 'servings' })
  assert.deepEqual(convertUnit({ amount: '2', unit: 'servings' }, 'g', 48), grams)
})

it('changes only the label when no amount is typed', () => {
  for (const amount of ['', '0', 'x']) {
    assert.deepEqual(convertUnit({ amount, unit: 'g' }, 'oz', 48), { amount, unit: 'oz' })
  }
})

it('refuses a switch that would show a real amount as nothing', () => {
  const tiny = { amount: '0.1', unit: 'g' }
  assert.deepEqual(convertUnit(tiny, 'oz', 48), tiny)
})
