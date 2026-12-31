import { expect, test, type Page } from '@playwright/test'

import type { User } from '@/payload-types'
import { api, createFood, deleteFixturesByPrefix, signIn } from './helpers'
import { CMS_URL } from './helpers/urls'

// v2 Phase 3 (spec AC 10, 11): live totals and the target delta on the admin's
// day-template screen. Runs after passkey.e2e.spec.ts (z- prefix; that suite
// asserts exact passkey counts, so it must see the accounts first).
//
// The fixture is built HERE, via the API, not in the nutrition seed: the seed is
// the household's real eating data, and this needs a template shaped to catch a
// specific bug (a fiber-heavy row beside a carb-heavy one). Phase 2 hit the same
// wall and solved it the same way.

const totalOf = async (page: Page, key: string): Promise<number> =>
  Number(await page.getByTestId(`total-${key}`).textContent())

// Hand-computed, and the numbers are chosen so a per-row net-carb floor and an
// aggregate floor DISAGREE:
//   psyllium  20 cal,  5 carbs, 10 fiber, qty 1  -> net max(0, 5-10)  =  0
//   bread    100 cal, 10 carbs,  0 fiber, qty 1  -> net              = 10
//   bowl (combo = 2 x bread)                     -> net              = 20
//   honey     60 cal, 17 carbs,  0 fiber, qty 1  -> net              = 17
//   honey                                  qty 2 -> net              = 34
// per-row floor  -> 0 + 10 + 20 + 17 + 34 = 81   <- correct
// aggregate floor-> max(0, 86 - 10)       = 76   <- the bug
const EXPECTED = { calories: 500, protein: 12, carbs: 86, fat: 3, fiber: 10, 'net-carbs': 81 }
const AGGREGATE_FLOOR_BUG = 76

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
  await deleteFixturesByPrefix(page, 'TT ', 'meal')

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
  const dinner = await api<{ doc: { id: number } }>(page, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: 'TT Dinner (e2e)' }),
  }).then((r) => r.doc.id)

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

  // Stated as its own assertion, because this is the whole reason the fixture is
  // shaped this way: a fiber-heavy row must NOT offset another row's carbs.
  expect(await totalOf(page, 'net-carbs')).not.toBe(AGGREGATE_FLOOR_BUG)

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
  // The qty control is now QtyWithUnits (phase 4), so it no longer renders a
  // name="rows.0.qty" input. Locate it by the testid the component exposes.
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

  // Zeros, not blanks and not NaN.
  for (const key of ['calories', 'protein', 'carbs', 'fat', 'fiber', 'net-carbs']) {
    expect(await totalOf(page, key), `new template ${key}`).toBe(0)
  }
  // No member picked: no delta section at all, rather than a delta against
  // undefined.
  await expect(page.getByTestId('template-delta')).toHaveCount(0)

  // A row whose food is not picked yet: still no crash, still zeros.
  await page.locator('#field-rows .array-field__add-row').click()
  await expect(page.getByTestId('qty-rows.0.qty')).toBeVisible()
  await page.getByTestId('qty-rows.0.qty').fill('3')
  await page.getByTestId('qty-rows.0.qty').blur()
  expect(await totalOf(page, 'calories')).toBe(0)
  expect(await totalOf(page, 'net-carbs')).toBe(0)
  await expect(page.getByTestId('template-totals-error')).toHaveCount(0)

  // --- A dead per-unit fetch must STAY dead, even when the other fetch
  //     succeeds. The panel used to share one `failed` flag between its two
  //     fetches, so switching member (which AC 11 invites) let the users fetch
  //     resolve, clear the error, and repaint the panel as zeros with a
  //     confident delta of 0 - target. Confident wrong numbers on the one screen
  //     this panel exists to make trustworthy. ---
  await page.route('**/api/daily/per-unit**', (route) => route.abort())
  await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)

  await expect(page.getByTestId('template-totals-error')).toBeVisible()
  // No figures at all: not zeros dressed up as real numbers.
  await expect(page.getByTestId('total-calories')).toHaveCount(0)
  await expect(page.getByTestId('template-delta')).toHaveCount(0)

  // The users fetch now succeeds on a member switch. The error must survive it.
  await page.locator('#field-member .rs__control').click()
  await page.locator('.rs__option').filter({ hasText: 'Sam' }).first().click()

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

