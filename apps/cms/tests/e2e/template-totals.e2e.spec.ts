import { expect, test, type Page } from '@playwright/test'

import type { User } from '@/payload-types'
import { api, createDinner, createFood, deleteFixturesByPrefix, signIn } from './helpers'
import { CMS_URL } from './helpers/urls'

// Live totals (spec AC 10, 11) and the target delta on the admin's
// day-template screen.
//
// The fixture is built HERE, via the API, not in the nutrition seed: the seed is
// the household's real eating data, and this needs a template shaped to catch a
// specific bug (a fiber-heavy row beside a carb-heavy one).

const totalOf = async (page: Page, key: string): Promise<number> =>
  Number(await page.getByTestId(`total-${key}`).textContent())

// Hand-computed. A per-row net-carb floor gives 81 here, and a floor on the whole
// day gives 76: a fiber-heavy row must not offset another row's carbs.
//   psyllium  20 cal,  5 carbs, 10 fiber, qty 1  -> net max(0, 5-10)  =  0
//   bread    100 cal, 10 carbs,  0 fiber, qty 1  -> net              = 10
//   bowl (combo = 2 x bread)                     -> net              = 20
//   honey     60 cal, 17 carbs,  0 fiber, qty 1  -> net              = 17
//   honey                                  qty 2 -> net              = 34
const EXPECTED = { calories: 500, protein: 12, carbs: 86, fat: 3, fiber: 10, 'net-carbs': 81 }

test('v2: live day-template totals, the target delta, and the create state', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(240_000)
  await signIn(page, 'alex@example.com')

  // Delete this spec's own fixtures before creating them, so the same test run
  // twice against one database passes both times (the contract's rule 4).
  // `Foods.name` and `Dinners.name` are unique, so without this the second run
  // fails on the first `createFood` with a 400 and never reaches an assertion.
  // The teardown honors the reference guards' order, and it resets Alex's day
  // first, which is what releases the check-offs that point at these foods.
  await deleteFixturesByPrefix(page, 'TT ')

  // --- Fixture: the four food shapes the gate needs. ---
  const psyllium = await createFood(page, {
    name: 'TT Psyllium (e2e)',
    macros: { calories: 20, protein: 0, carbs: 5, fat: 0, fiber: 10 },
  })
  const bread = await createFood(page, {
    name: 'TT Bread (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const honey = await createFood(page, {
    name: 'TT Honey (e2e)',
    macros: { calories: 60, protein: 0, carbs: 17, fat: 0, fiber: 0 },
  })
  const bowl = await createFood(page, {
    name: 'TT Bowl (e2e)',
    isCombo: true,
    components: [{ food: bread, qty: 2 }],
  })

  const users = await api<{ docs: { id: number; name: string }[] }>(
    page,
    '/api/users?depth=0&limit=10',
  )
  const alexId = users.docs.find((u) => u.name === 'Alex')!.id
  const samId = users.docs.find((u) => u.name === 'Sam')!.id

  // A dedicated dinner, so the collection's compound-unique guard on
  // (member, dinner, withGate) cannot collide with a seeded template.
  const dinner = await createDinner(page, 'TT Dinner (e2e)')

  const template = await api<{ doc: { id: number } }>(page, '/api/meal-day-templates', {
    method: 'POST',
    body: JSON.stringify({
      member: alexId,
      dinner,
      withGate: false,
      rows: [
        { mealSlot: '1', food: psyllium, qty: 1 },
        { mealSlot: '1', food: bread, qty: 1 },
        { mealSlot: '2', food: bowl, qty: 1 },
        // The SAME food twice, at different quantities. Summing per unique food
        // instead of per row would silently drop one.
        { mealSlot: '3', food: honey, qty: 1 },
        { mealSlot: '3', food: honey, qty: 2 },
      ],
    }),
  }).then((r) => r.doc.id)

  // --- AC 10: totals match the hand-computed sum. ---
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)
  await expect(page.getByTestId('template-totals')).toBeVisible()
  // Figures do not render while rows are still resolving, so wait on a real
  // value rather than on the loading caption vanishing (which is also true
  // before the fetch has even started).
  await expect(page.getByTestId('total-calories'), 'A: initial load').toHaveText(String(EXPECTED.calories))

  for (const [key, expected] of Object.entries(EXPECTED)) {
    expect(await totalOf(page, key), `total ${key}`).toBe(expected)
  }

  // --- Array row labels name the food and apply the qty (ArrayRowMacros). ---
  // A plain row: bread at qty 1, its own macros straight through.
  await expect(
    page.getByText('Meal 1 - TT Bread (e2e) - 100 cal 4P 10NC 1F'),
  ).toBeVisible()
  // A combo row: resolved THROUGH its components (bread x2), which only the
  // server can do - a label showing zeros here would mean the per-unit fetch
  // silently failed.
  await expect(
    page.getByText('Meal 2 - TT Bowl (e2e) - 200 cal 8P 20NC 2F'),
  ).toBeVisible()
  // The qty-applied case: honey x2 must read 120 cal, not the per-unit 60.
  await expect(
    page.getByText('Meal 3 - TT Honey (e2e) x 2 - 120 cal 0P 34NC 0F'),
  ).toBeVisible()

  // --- AC 10: the numbers move BEFORE save, on qty / add / remove. ---
  // QtyWithUnits exposes a testid, not a name="rows.0.qty" input.
  const qty0 = page.getByTestId('qty-rows.0.qty')
  await qty0.fill('3')
  await qty0.blur()
  // Psyllium x3 = 60 cal, up from 20: +40, with no save in between.
  await expect(page.getByTestId('total-calories')).toHaveText('540')
  // ...and it still floors to 0 net carbs (15 carbs vs 30 fiber), so net carbs
  // are unchanged. An aggregate floor would have moved here.
  expect(await totalOf(page, 'net-carbs')).toBe(81)

  await qty0.fill('1')
  await qty0.blur()
  await expect(page.getByTestId('total-calories')).toHaveText('500')

  // Remove the last row (honey x2, 120 cal) -> 380, pre-save.
  await page
    .locator('#field-rows .array-actions__button')
    .last()
    .click()
  await page.getByRole('button', { name: 'Remove', exact: true }).last().click()
  await expect(page.getByTestId('total-calories')).toHaveText('380')

  // --- AC 11: the delta bases on THIS template's member's targets. ---
  const alexTargets = await api<User>(page, `/api/users/${alexId}?depth=0`)
  const samTargets = await api<User>(page, `/api/users/${samId}?depth=0`)
  // Both real accounts are seeded with macroTargets (nutrition seed); asserted
  // non-null rather than typed loosely, since the User type allows either
  // field to be absent for accounts that predate seeding.
  const alexMacroTargets = alexTargets.macroTargets!
  const samMacroTargets = samTargets.macroTargets!
  // If the two members had identical targets, the re-base assertion below would
  // be a tautology. Assert they differ, so the test cannot silently rot.
  expect(samMacroTargets.calories).not.toBe(alexMacroTargets.calories)

  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('total-calories'), 'B: after reload').toHaveText(String(EXPECTED.calories))
  await expect(page.getByTestId('template-delta')).toBeVisible()

  const deltaFor = async (targetCalories: number) =>
    (await totalOf(page, 'calories')) - targetCalories
  const shownDelta = Number(await page.getByTestId('delta-calories').textContent())
  expect(shownDelta).toBe(await deltaFor(alexMacroTargets.calories!))

  // The carbs delta bases on NET carbs (2026-07-16): this fixture plans 86 raw
  // but 81 net (psyllium's 5c/10f floors to 0), so a raw-based delta would be
  // exactly 5 higher than what must show here.
  const shownCarbDelta = Number(await page.getByTestId('delta-carbs').textContent())
  expect(shownCarbDelta).toBe(EXPECTED['net-carbs'] - alexMacroTargets.carbs!)
  // The LABEL, not just the value: relabeling back to "Carbs vs target" while
  // staying net-valued would pass the assertion above silently.
  await expect(page.getByTestId('template-delta')).toContainText('Net carbs vs target')

  // --- AC 11: switching member on an UNSAVED form re-bases the delta. ---
  // Payload's relationship field is react-select: no role="option", so drive it
  // through its own classnames.
  await page.locator('#field-member .rs__control').click()
  await page.locator('.rs__option').filter({ hasText: 'Sam' }).first().click()
  await expect
    .poll(async () => Number(await page.getByTestId('delta-calories').textContent()))
    .toBe(await deltaFor(samMacroTargets.calories!))

  // --- ...and it must not paint the OUTGOING member's delta while the incoming
  //     member's targets are in flight. The poll above tolerates that transient
  //     by design, so assert it directly: stall the users fetch, switch member,
  //     and the delta section must HIDE rather than keep showing Sam's number
  //     as though it were Alex's. ---
  // Match ONLY the panel's own targets fetch (/api/users/:id?depth=0). A blanket
  // **/api/users/** also swallows the admin's /api/users/me poll, which knocks
  // the whole admin shell over and takes the panel with it.
  const isTargetsFetch = (url: URL) =>
    /^\/api\/users\/\d+$/.test(url.pathname) && url.searchParams.get('depth') === '0'

  // Delayed, not held open (see the per-unit block below for why).
  await page.route(isTargetsFetch, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })

  await page.locator('#field-member .rs__control').click()
  await page.locator('.rs__option').filter({ hasText: 'Alex' }).first().click()

  // Sam's delta is gone the moment the member changes, not when the fetch lands.
  // (Deliberately NOT asserting the figures here: changing `member` makes Payload
  // remount the ui field, so the panel briefly re-enters its loading state. That
  // is a remount, not a wrong number, and racing it would make this test flaky.)
  await expect(page.getByTestId('template-delta')).toHaveCount(0)


  await expect
    .poll(async () => Number(await page.getByTestId('delta-calories').textContent()))
    .toBe(await deltaFor(alexMacroTargets.calories!))
  await page.unroute(isTargetsFetch)

  // --- Create state: a brand-new template has no id, no member, and no rows. ---
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/create`)
  await expect(page.getByTestId('template-totals')).toBeVisible()

  // Zeros, not blanks and not NaN. Read as text: Number('') is 0 too.
  for (const key of ['calories', 'protein', 'carbs', 'fat', 'fiber', 'net-carbs']) {
    await expect(page.getByTestId(`total-${key}`), `new template ${key}`).toHaveText('0')
  }
  // No member picked: no delta section at all, rather than a delta against
  // undefined.
  await expect(page.getByTestId('template-delta')).toHaveCount(0)

  // A row whose food is not picked yet: still no crash, still zeros.
  await page.locator('#field-rows .array-field__add-row').click()
  await expect(page.getByTestId('qty-rows.0.qty')).toBeVisible()
  await page.getByTestId('qty-rows.0.qty').fill('3')
  await page.getByTestId('qty-rows.0.qty').blur()
  await expect(page.getByTestId('total-calories')).toHaveText('0')
  await expect(page.getByTestId('total-net-carbs')).toHaveText('0')
  await expect(page.getByTestId('template-totals-error')).toHaveCount(0)

  // --- A dead per-unit fetch must STAY dead, even when the other fetch
  //     succeeds. Each fetch owns its own error, so a users fetch that resolves
  //     on a member switch (AC 11) must not clear a per-unit failure and repaint
  //     the panel as zeros with a confident delta of 0 - target. ---
  await page.route('**/api/daily/per-unit**', (route) => route.abort())
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)

  await expect(page.getByTestId('template-totals-error')).toBeVisible()
  // No figures at all: not zeros dressed up as real numbers.
  await expect(page.getByTestId('total-calories')).toHaveCount(0)
  await expect(page.getByTestId('template-delta')).toHaveCount(0)

  // The users fetch now succeeds on a member switch. The error must survive it,
  // so wait for Sam's answer to arrive and for the page to paint what it did.
  const samAnswer = page.waitForResponse((res) => {
    const url = new URL(res.url())
    return isTargetsFetch(url) && url.pathname === `/api/users/${samId}`
  })
  await page.locator('#field-member .rs__control').click()
  await page.locator('.rs__option').filter({ hasText: 'Sam' }).first().click()
  const answered = await samAnswer
  expect(answered.status()).toBe(200)
  await answered.finished()
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )

  await expect(page.getByTestId('template-totals-error')).toBeVisible()
  await expect(page.getByTestId('total-calories')).toHaveCount(0)
  await expect(page.getByTestId('template-delta')).toHaveCount(0)

  await page.unroute('**/api/daily/per-unit**')

  // --- While the per-unit response is OUTSTANDING, no figure is on screen.
  //     Zeros rendered as real numbers (and, with a member already picked, a
  //     delta of 0 - target) are wrong numbers, not a loading state. ---
  // DELAY the response rather than holding it open and releasing it by hand: a
  // held-open request can be cancelled by the browser (the panel refetches when
  // Payload remounts the ui field), and then continuing it resolves nothing and
  // the figures never return. A delay lets every request complete on its own.
  await page.route('**/api/daily/per-unit**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)

  // While the response is outstanding: the loading state, and NOT a single
  // figure. Zeros rendered as real numbers would be wrong numbers.
  await expect(page.getByTestId('template-totals-loading')).toBeVisible()
  await expect(page.getByTestId('total-calories')).toHaveCount(0)
  await expect(page.getByTestId('template-delta')).toHaveCount(0)

  // ...and once it lands, the real figures, with no reload.
  await expect(page.getByTestId('total-calories'), 'C: after the delayed per-unit lands').toHaveText(
    String(EXPECTED.calories),
  )
  await page.unroute('**/api/daily/per-unit**')

  // --- An id the endpoint OMITS (a food deleted out from under an unsaved row)
  //     must surface as an error, not spin forever. The endpoint omits ids it
  //     cannot resolve by design, so "missing from the map" after the response
  //     has landed means GONE, not slow. Without this the panel would sit on
  //     "Resolving foods..." permanently: blank, with no error and no recovery. ---
  await page.route('**/api/daily/per-unit**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  )
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)

  await expect(page.getByTestId('template-totals-error')).toBeVisible()
  await expect(page.getByTestId('template-totals-loading')).toHaveCount(0)
  await expect(page.getByTestId('total-calories')).toHaveCount(0)

  await page.unroute('**/api/daily/per-unit**')
})


test('targets that cannot load stop the totals on their own, for that member only', async ({
  page,
}) => {
  await signIn(page, 'alex@example.com')
  await page.goto(`${CMS_URL}/admin`)
  await deleteFixturesByPrefix(page, 'TF1 ')
  const bread = await createFood(page, {
    name: 'TF1 Bread (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const users = await api<{ docs: Pick<User, 'id' | 'name' | 'macroTargets'>[] }>(
    page,
    '/api/users?depth=0&limit=10',
  )
  const alex = users.docs.find((u) => u.name === 'Alex')!
  const sam = users.docs.find((u) => u.name === 'Sam')!
  const dinner = await api<{ doc: { id: number } }>(page, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: 'TF1 Dinner (e2e)' }),
  }).then((r) => r.doc.id)
  const template = await api<{ doc: { id: number } }>(page, '/api/meal-day-templates', {
    method: 'POST',
    body: JSON.stringify({
      member: alex.id,
      dinner,
      withGate: false,
      rows: [{ mealSlot: '1', food: bread, qty: 2 }],
    }),
  }).then((r) => r.doc.id)

  // Only Alex's targets are down. The macros answer throughout.
  await page.route(
    (url) => url.pathname === `/api/users/${alex.id}` && url.searchParams.get('depth') === '0',
    (route) => route.fulfill({ status: 500, body: 'down' }),
  )
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)
  await expect(page.getByTestId('template-totals-error')).toBeVisible()
  await expect(page.getByTestId('total-calories')).toHaveCount(0)

  await page.locator('#field-member .rs__control').click()
  await page.locator('.rs__option').filter({ hasText: 'Sam' }).first().click()
  await expect(page.getByTestId('total-calories')).toHaveText('200')
  await expect(page.getByTestId('delta-calories')).toHaveText(
    String(200 - sam.macroTargets!.calories!),
  )
  await expect(page.getByTestId('template-totals-error')).toHaveCount(0)
})

test('a row quantity waits for its food weight, opens each food in its own unit, and is no value when emptied', async ({
  page,
}) => {
  await signIn(page, 'alex@example.com')
  await page.goto(`${CMS_URL}/admin`)
  await deleteFixturesByPrefix(page, 'TQ1 ')
  const macros = { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 }
  const bread = await createFood(page, { name: 'TQ1 Bread (e2e)', gramsPerServing: 48, macros })
  await createFood(page, { name: 'TQ1 Raisins (e2e)', gramsPerServing: 20, macros })
  const users = await api<{ docs: { id: number; name: string }[] }>(
    page,
    '/api/users?depth=0&limit=10',
  )
  const dinner = await api<{ doc: { id: number } }>(page, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: 'TQ1 Dinner (e2e)' }),
  }).then((r) => r.doc.id)
  const template = await api<{ doc: { id: number } }>(page, '/api/meal-day-templates', {
    method: 'POST',
    body: JSON.stringify({
      member: users.docs.find((u) => u.name === 'Alex')!.id,
      dinner,
      withGate: false,
      rows: [{ mealSlot: '1', food: bread, qty: 1 }],
    }),
  }).then((r) => r.doc.id)
  const storedQtys = () =>
    api<{ rows: { qty: number }[] }>(page, `/api/meal-day-templates/${template}?depth=0`).then(
      (doc) => doc.rows.map((row) => row.qty),
    )

  // Every food weight waits here until the test lets it through.
  let release = () => {}
  let held = Promise.resolve()
  const hold = () => {
    held = new Promise((resolve) => (release = resolve))
  }
  await page.route(
    (url) => /^\/api\/foods\/\d+$/.test(url.pathname) && url.searchParams.get('depth') === '0',
    async (route) => {
      await held
      await route.continue()
    },
  )
  const box = page.getByTestId('qty-rows.0.qty')
  const unit = page.getByTestId('qty-unit-rows.0.qty')

  hold()
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)
  await expect(box).toBeDisabled()
  await expect(unit).toHaveCount(0)
  release()
  await expect(box).toBeEnabled()
  await expect(box).toHaveValue('48')
  await expect(unit).toHaveValue('g')

  // Ounces were picked for the bread. The raisins open in grams, at 20 g a serving.
  await unit.selectOption('oz')
  hold()
  await page.locator('#field-rows__0__food .rs__control').click()
  await page.keyboard.type('TQ1 Raisins')
  await page.locator('.rs__option').filter({ hasText: 'TQ1 Raisins (e2e)' }).first().click()
  await expect(box).toBeDisabled()
  release()
  await expect(box).toBeEnabled()
  await expect(unit).toHaveValue('g')
  await box.fill('30')
  await box.blur()
  await page.locator('#action-save').click()
  await expect.poll(storedQtys).toEqual([1.5])

  // A new row whose amount was typed and then cleared has none, so it cannot be
  // saved.
  await page.locator('#field-rows .array-field__add-row').click()
  await page.locator('#field-rows__1__mealSlot .rs__control').click()
  await page.locator('.rs__option').filter({ hasText: 'Meal 2' }).click()
  await page.locator('#field-rows__1__food .rs__control').click()
  await page.keyboard.type('TQ1 Bread')
  await page.locator('.rs__option').filter({ hasText: 'TQ1 Bread (e2e)' }).first().click()
  const newBox = page.getByTestId('qty-rows.1.qty')
  await expect(page.getByTestId('qty-unit-rows.1.qty')).toHaveValue('g')
  await newBox.fill('96')
  await newBox.fill('')
  await newBox.blur()
  await expect(newBox).toHaveValue('')
  await page.locator('#action-save').click()
  await expect(page.locator('.payload-toast-container')).toContainText(/invalid.*Qty/i)
  expect(await storedQtys()).toEqual([1.5])
})

test('clearing the amount on a saved row stops the save, and the row keeps its stored amount', async ({
  page,
}) => {
  await signIn(page, 'alex@example.com')
  await page.goto(`${CMS_URL}/admin`)
  await deleteFixturesByPrefix(page, 'TQ2 ')
  const food = await createFood(page, {
    name: 'TQ2 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const users = await api<{ docs: User[] }>(page, '/api/users?depth=0&limit=10')
  const { doc } = await api<{ doc: { id: number } }>(page, '/api/meal-day-templates', {
    method: 'POST',
    body: JSON.stringify({
      member: users.docs.find((u) => u.name === 'Alex')!.id,
      dinner: await createDinner(page, 'TQ2 Dinner (e2e)'),
      withGate: false,
      rows: [{ mealSlot: '1', food, qty: 2 }],
    }),
  })

  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${doc.id}`)
  const box = page.getByTestId('qty-rows.0.qty')
  await expect(box).toHaveValue('2')
  await box.fill('')
  await box.blur()
  await page.locator('#action-save').click()
  await expect(page.locator('.payload-toast-container')).toContainText(/invalid.*Qty/i)
  await expect(box).toHaveValue('')
  const stored = await api<{ rows: { qty: number }[] }>(
    page,
    `/api/meal-day-templates/${doc.id}?depth=0`,
  )
  expect(stored.rows.map((row) => row.qty)).toEqual([2])
})
