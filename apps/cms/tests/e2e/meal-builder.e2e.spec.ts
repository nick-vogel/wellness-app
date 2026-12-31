import { expect, test, type Page } from '@playwright/test'

import { HOOK_TIMEOUT, api, createFood, deleteFixturesByPrefix, signIn } from './helpers'
import { CMS_URL } from './helpers/urls'

// Meal-day-template builder. Runs AFTER passkey.e2e.spec.ts (z- prefix) because
// signing in mints a passkey, and that suite asserts exact passkey counts, so it
// must see the accounts first.
//
// Auth goes through the site origin (SITE_URL, 3000 by default) for the enroll
// ceremony; the builder itself is a cms admin route on the cms origin (CMS_URL,
// 3001 by default). The builder composes Payload's own primitives,
// so the selects are react-select (driven via .rs__control / .rs__option) and the
// buttons carry an id, not a testid (Payload's Button does not forward
// data-testid).
//
// Phase 3: the workspace renders one or more cards, so every card-scoped id and
// testid carries a `-c<index>` suffix (card 0 is the default single card). The
// helpers below take a card index; single-card tests pass 0.

// Sign in ONCE for the whole spec: enroll Alex and run the passkey ceremony a
// single time in beforeAll, save the session, and every test reuses it via
// `storageState`. This replaces a per-test `pnpm enroll` (a full Payload boot +
// ceremony, ~17x) with one, cutting the spec's CI time sharply. The session
// cookie is host-scoped (localhost), so it authenticates both the site (SITE_URL)
// and the cms admin (CMS_URL). The route test below opts out (it must observe the
// signed-OUT redirect).
const AUTH_STATE = 'tests/e2e/.auth/meal-builder.json'

test.use({ storageState: AUTH_STATE })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await signIn(page, 'alex@example.com')
  // Land on the cms admin so the session is fully established for CMS_URL before
  // the state is captured.
  await page.goto(`${CMS_URL}/admin`)
  await page.waitForLoadState('networkidle')
  await ctx.storageState({ path: AUTH_STATE })
  await ctx.close()
})

// Land each test on the cms admin first, so its page-context fetches (createFood,
// dinners, templates via `api()`) are same-origin to CMS_URL and carry the session
// cookie. Without a prior navigation the page sits at about:blank and a
// credentialed fetch from there is not authenticated.
test.beforeEach(async ({ page }) => {
  await page.goto(`${CMS_URL}/admin`)
})

// Users are invite-only (no REST create), so a test can't mint a fresh member.
// A filter-a-member test therefore works against Sam, who no other test saves a
// template for.
//
// **It used to clear ALL of Sam's templates first, seeded ones included**, so
// the workspace loaded exactly the templates the test had just created and
// "the fixture is card 0" was true. That is the AC 8 defect: a spec may delete
// only documents it created (the contract's rule 2), and the seeded cards are
// shared baseline that daily-view's generation depends on.
//
// So the clear is now `deleteFixturesByPrefix`, scoped to this test's own
// fixture dinner, and the two tests that read cards by index locate them by
// LABEL instead - see `cardsForDinner`. Those two changes are one change:
// neither is correct without the other.

/**
 * The indices of the workspace cards whose label names `dinner`.
 *
 * Card indices are POSITIONAL, and `MealBuilderClient` loads every template the
 * selected member has, sorted by title - so the moment this spec stopped
 * deleting Sam's seeded cards, "the fixture is card 0" stopped being true. The
 * label carries the template's generated title,
 * `"<member> - <dinner> - <gate label>"`, so the fixture DINNER name is what
 * identifies a card this spec owns.
 */
const cardsForDinner = async (page: Page, dinner: string, expected: number): Promise<number[]> => {
  const matching = page.locator('[data-testid^="card-label-c"]').filter({ hasText: dinner })

  // `toHaveCount` AUTO-RETRIES, and that is the whole reason the count is a
  // parameter rather than something this returns and the caller checks. The
  // workspace renders one empty default card immediately and swaps in the
  // member's templates when the fetch lands, so reading the labels the moment
  // any ONE of them is visible races that fetch: it found zero MW1 cards on a
  // warm chained run and passed on a cold one. Waiting for the expected count
  // also keeps the loud failure - a teardown that missed the previous run's
  // template shows up here as a count that never settles.
  await expect(matching, `${expected} workspace card(s) naming "${dinner}"`).toHaveCount(expected)

  // ONE atomic read of all the testids, rather than a handle-per-element loop.
  // An element that detaches between the count settling and its own
  // `getAttribute` throws "Element is not attached", which would surface as an
  // unrelated-looking error in a helper whose whole job is to be trustworthy.
  const testIds = await matching.evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).dataset.testid ?? null),
  )
  return testIds
    .map((id) => {
      // Unreachable through this locator, which selects on the attribute. It
      // THROWS rather than defaulting, because `Number(''.replace(...))` is 0 -
      // so the silent version of this reports card index 0, and a helper whose
      // job is to be trustworthy must not answer confidently when it cannot.
      if (id === null) throw new Error('a card label matched but carried no data-testid')
      return Number(id.replace('card-label-c', ''))
    })
    .sort((a, b) => a - b)
}

/** `cardsForDinner` where exactly one card is expected, and anything else is a bug. */
const cardForDinner = async (page: Page, dinner: string): Promise<number> =>
  (await cardsForDinner(page, dinner, 1))[0]!

/** The glyph the card toggle renders while collapsed. `▼` means expanded. */
const COLLAPSED_GLYPH = '▶'

/**
 * Expands a card if it is collapsed. Only the FIRST card is expanded on load.
 *
 * The state is read from the TOGGLE's own glyph, not from whether the body
 * happens to be visible yet. `isVisible()` does not auto-retry, so sampling the
 * body could see a card that had not painted, click a toggle that was already
 * expanded, and collapse it - the same one-shot-sample race this phase removed
 * from `cardsForDinner`. The glyph and the body render from one `collapsed`
 * state in a single commit, so once the toggle is on screen the reading is
 * consistent. It uses no new production testid, which AC 18 forbids.
 */
const expandCard = async (page: Page, card: number): Promise<void> => {
  const toggle = page.locator(`#card-toggle-c${card}`)
  await expect(toggle).toBeVisible()
  if (((await toggle.textContent()) ?? '').includes(COLLAPSED_GLYPH)) {
    await toggle.click()
  }
  await expect(cardBody(page, card)).toBeVisible()
}

const memberId = (page: Page, name: string) =>
  api<{ docs: { id: number }[] }>(page, `/api/users?where[name][equals]=${name}&depth=0&limit=1`).then(
    (r) => r.docs[0].id,
  )

// --- card-scoped helpers ---

const OPEN = async (page: Page) => {
  await page.goto(`${CMS_URL}/admin/meal-builder`)
  await expect(page.getByTestId('meal-workspace')).toBeVisible()
  // Wait for the client component to finish hydrating before a test clicks: a
  // button is visible before React attaches its handler, and on the slower CI
  // runner a click fired in that window is silently dropped (the repo's
  // gotoHydrated idiom). networkidle also covers the workspace's catalog fetch.
  await page.waitForLoadState('networkidle')
}

const cardBody = (page: Page, card = 0) => page.getByTestId(`meal-builder-c${card}`)

const selectFromRs = async (page: Page, wrapperTestId: string, optionText: string) => {
  await page.getByTestId(wrapperTestId).locator('.rs__control').click()
  await page.locator('.rs__option').filter({ hasText: optionText }).first().click()
}

const rsValue = (page: Page, wrapperTestId: string) =>
  page.getByTestId(wrapperTestId).locator('.rs__single-value')

const pickFood = async (page: Page, card: number, row: number, name: string) => {
  await page.getByTestId(`row-food-${row}-c${card}`).locator('.rs__control').click()
  await page.keyboard.type(name)
  await page.locator('.rs__option').filter({ hasText: name }).first().click()
}

const setQty = (page: Page, card: number, row: number, qty: string) =>
  cardBody(page, card).locator('[data-testid^="row-qty-"]').nth(row).fill(qty)

const total = (page: Page, card: number, key: string) => page.getByTestId(`total-${key}-c${card}`)

const selectRow = (page: Page, card: number, row: number) =>
  page.locator(`#row-select-${row}-c${card}`).check()

// AC 1: the custom view is reachable at its own admin route for a signed-in
// user, and unauthenticated access redirects to the admin login. This test must
// observe the SIGNED-OUT state, so it opts out of the spec's shared session and
// signs in itself.
test.describe('signed-out route', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  // 180s, matching the other admin-heavy tests in this file. This one ran on
  // Playwright's 30s default while doing more admin work than most: two
  // `page.goto` into the server-rendered Payload admin plus a full `signIn`,
  // which shells out to `pnpm enroll` and boots Payload before the ceremony even
  // starts. It failed at exactly 30.0s inside a full `gate-order` run.
  //
  // Same class as the `workout-admin` budget defect WELL-5 fixed: an
  // admin-driving test left on the default deadline. Found by the gate, which is
  // what the gate is for.
  test('meal builder: the route renders signed in and redirects signed out', async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(180_000)
    await page.goto(`${CMS_URL}/admin/meal-builder`)
    await page.waitForURL('**/admin/login**')
    await expect(page.getByRole('heading', { name: 'Meal builder' })).toHaveCount(0)

    await signIn(page, 'alex@example.com')
    await page.goto(`${CMS_URL}/admin/meal-builder`)
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('heading', { name: 'Meal builder' })).toBeVisible()
    await expect(page.locator('#nav-meal-builder')).toBeVisible()
  })
})

// AC 4, 5, 7, 8, 9: live per-row macros and day totals, per-row net-carb floor,
// member-target delta that re-bases, and the error state.
test('meal builder: live per-row macros, day totals, deltas, and the error state', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(180_000)

  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'MB4', 'meal')

  const psyllium = await createFood(page, {
    name: 'MB4 Psyllium (e2e)',
    macros: { calories: 20, protein: 0, carbs: 5, fat: 0, fiber: 10 },
  })
  const bread = await createFood(page, {
    name: 'MB4 Bread (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  await createFood(page, {
    name: 'MB4 Honey (e2e)',
    macros: { calories: 60, protein: 0, carbs: 17, fat: 0, fiber: 0 },
  })
  await createFood(page, {
    name: 'MB4 Bowl (e2e)',
    isCombo: true,
    components: [{ food: bread, qty: 2 }],
  })
  void psyllium

  await OPEN(page)
  await selectFromRs(page, 'meal-member-c0', 'Alex')

  await pickFood(page, 0, 0, 'MB4 Psyllium (e2e)')
  await setQty(page, 0, 0, '1')
  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 1, 'MB4 Bread (e2e)')
  await setQty(page, 0, 1, '1')
  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 2, 'MB4 Bowl (e2e)')
  await setQty(page, 0, 2, '1')
  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 3, 'MB4 Honey (e2e)')
  await setQty(page, 0, 3, '1')
  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 4, 'MB4 Honey (e2e)')
  await setQty(page, 0, 4, '2')

  await expect(total(page, 0, 'calories')).toHaveText('500')
  await expect(total(page, 0, 'net-carbs')).toHaveText('81')
  expect(Number(await total(page, 0, 'net-carbs').textContent())).not.toBe(76)

  await expect(page.getByTestId('row-nc-0-c0')).toHaveText('0')
  await expect(page.getByTestId('row-nc-2-c0')).toHaveText('20')
  await expect(page.getByTestId('row-cal-4-c0')).toHaveText('120')

  await setQty(page, 0, 0, '3')
  await expect(total(page, 0, 'calories')).toHaveText('540')
  await expect(total(page, 0, 'net-carbs')).toHaveText('81')
  await setQty(page, 0, 0, '1')

  const alex = await api<{ docs: { macroTargets: { calories: number; carbs: number } }[] }>(
    page,
    `/api/users?where[name][equals]=Alex&depth=0&limit=1`,
  ).then((r) => r.docs[0])
  await expect(page.getByTestId('builder-delta-c0')).toBeVisible()
  // The member's allowance (target) is shown, not just the delta.
  await expect(page.getByTestId('target-calories-c0')).toHaveText(String(alex.macroTargets.calories))
  expect(Number(await page.getByTestId('delta-calories-c0').textContent())).toBe(
    500 - alex.macroTargets.calories,
  )
  expect(Number(await page.getByTestId('delta-carbs-c0').textContent())).toBe(81 - alex.macroTargets.carbs)

  await selectFromRs(page, 'meal-member-c0', 'Sam')
  const sam = await api<{ docs: { macroTargets: { calories: number } }[] }>(
    page,
    `/api/users?where[name][equals]=Sam&depth=0&limit=1`,
  ).then((r) => r.docs[0])
  await expect
    .poll(async () => Number(await page.getByTestId('delta-calories-c0').textContent()))
    .toBe(500 - sam.macroTargets.calories)

  await page.route('**/api/daily/per-unit**', (route) => route.abort())
  await page.reload()
  await expect(cardBody(page)).toBeVisible()
  await selectFromRs(page, 'meal-member-c0', 'Alex')
  await pickFood(page, 0, 0, 'MB4 Bread (e2e)')
  await setQty(page, 0, 0, '1')
  await expect(page.getByTestId('builder-totals-error-c0')).toBeVisible()
  await expect(total(page, 0, 'calories')).toHaveCount(0)
  await page.unroute('**/api/daily/per-unit**')
})

// AC 10 + AC 11: save writes a real template (disabled until member + dinner);
// a duplicate surfaces the uniqueness hook; loading via the member filter and
// saving updates in place.
test('meal builder: save creates, uniqueness surfaces, load + save updates in place', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(180_000)

  // Delete only THIS test's fixtures, so a rerun starts clean and Sam's seeded
  // templates are left standing (AC 8). The reload leg below then finds its card
  // by label rather than assuming it is the only one.
  await deleteFixturesByPrefix(page, 'MB7', 'meal')
  await createFood(page, {
    name: 'MB7 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const dinnerId = await api<{ doc: { id: number } }>(page, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: 'MB7 Dinner (e2e)' }),
  }).then((r) => r.doc.id)

  await OPEN(page)
  await expect(page.locator('#save-day-c0')).toBeDisabled()
  await selectFromRs(page, 'meal-member-c0', 'Sam')
  await expect(page.locator('#save-day-c0')).toBeDisabled()
  await selectFromRs(page, 'meal-dinner-c0', 'MB7 Dinner (e2e)')
  await expect(page.locator('#save-day-c0')).toBeEnabled()

  await pickFood(page, 0, 0, 'MB7 Food (e2e)')
  await setQty(page, 0, 0, '2')
  await page.locator('#save-day-c0').click()
  await expect(page.getByTestId('save-ok-c0')).toBeVisible()

  const afterCreate = await api<{ docs: { id: number; rows: unknown[] }[] }>(
    page,
    `/api/meal-day-templates?where[dinner][equals]=${dinnerId}&depth=0&limit=10`,
  )
  expect(afterCreate.docs.length).toBe(1)
  expect(afterCreate.docs[0].rows.length).toBe(1)
  const savedId = afterCreate.docs[0].id

  // A fresh builder saving the SAME (member, dinner, gate) hits the uniqueness hook.
  await OPEN(page)
  await selectFromRs(page, 'meal-member-c0', 'Sam')
  await selectFromRs(page, 'meal-dinner-c0', 'MB7 Dinner (e2e)')
  await pickFood(page, 0, 0, 'MB7 Food (e2e)')
  await setQty(page, 0, 0, '1')
  await page.locator('#save-day-c0').click()
  await expect(page.getByTestId('save-error-c0')).toContainText('already exists')
  const afterDup = await api<{ docs: unknown[] }>(
    page,
    `/api/meal-day-templates?where[dinner][equals]=${dinnerId}&depth=0&limit=10`,
  )
  expect(afterDup.docs.length).toBe(1)

  // Load via the member filter, add a row, save -> updates in place. Each step is
  // asserted before the next so a still-settling card can't drop the added row.
  await OPEN(page)
  await selectFromRs(page, 'workspace-member', 'Sam')
  // Sam's SEEDED cards load alongside this one, so the fixture is not card 0 and
  // its index is not knowable in advance. Find it by its dinner name.
  const card = await cardForDinner(page, 'MB7 Dinner (e2e)')
  await expandCard(page, card)
  await expect(page.locator(`#save-day-c${card}`)).toHaveText('Save changes')
  // The loaded template's one row is present.
  await expect(cardBody(page, card).locator('[data-testid^="row-qty-"]')).toHaveCount(1)
  await page.locator(`#add-row-c${card}`).click()
  await expect(cardBody(page, card).locator('[data-testid^="row-qty-"]')).toHaveCount(2)
  await pickFood(page, card, 1, 'MB7 Food (e2e)')
  await expect(rsValue(page, `row-food-1-c${card}`)).toHaveText('MB7 Food (e2e)')
  await setQty(page, card, 1, '3')
  await page.locator(`#save-day-c${card}`).click()
  await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()

  const afterUpdate = await api<{ docs: { id: number; rows: unknown[] }[] }>(
    page,
    `/api/meal-day-templates?where[dinner][equals]=${dinnerId}&depth=0&limit=10`,
  )
  expect(afterUpdate.docs.length).toBe(1)
  expect(afterUpdate.docs[0].id).toBe(savedId)
  expect(afterUpdate.docs[0].rows.length).toBe(2)
})

// --- Phase 2: inline combo building (card 0) ---

test('meal builder: build a combo from selected rows, prefilled and immediately usable', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(180_000)

  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'CB ', 'meal')

  await createFood(page, {
    name: 'CB Bread (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  await createFood(page, {
    name: 'CB Rice (e2e)',
    macros: { calories: 120, protein: 3, carbs: 26, fat: 0, fiber: 1 },
  })

  await OPEN(page)
  await pickFood(page, 0, 0, 'CB Bread (e2e)')
  await setQty(page, 0, 0, '1.5')
  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 1, 'CB Rice (e2e)')
  await setQty(page, 0, 1, '2')

  await selectRow(page, 0, 0)
  await selectRow(page, 0, 1)
  await page.locator('#build-combo-c0').click()
  await expect(page.getByTestId('combo-dialog')).toBeVisible()

  const qtys = page.locator('[data-testid^="combo-qty-"]')
  await expect(qtys.nth(0)).toHaveValue('1.5')
  await expect(qtys.nth(1)).toHaveValue('2')

  await page.getByTestId('combo-name').fill('CB My Combo (e2e)')
  await page.locator('#combo-create').click()
  await expect(page.getByTestId('combo-dialog')).toHaveCount(0)

  await expect(cardBody(page).locator('[data-testid^="row-qty-"]')).toHaveCount(2)
  await expect(rsValue(page, 'row-food-0-c0')).toHaveText('CB Bread (e2e)')
  await expect(rsValue(page, 'row-food-1-c0')).toHaveText('CB Rice (e2e)')

  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 2, 'CB My Combo (e2e)')
  await setQty(page, 0, 2, '1')
  await expect(page.getByTestId('row-cal-2-c0')).toHaveText('390')
})

test('meal builder: a selected combo row is excluded and an all-combo selection cannot build', async ({
  page,
}) => {

  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'CB2', 'meal')

  const plain = await createFood(page, {
    name: 'CB2 Plain (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  await createFood(page, {
    name: 'CB2 Combo (e2e)',
    isCombo: true,
    components: [{ food: plain, qty: 1 }],
  })

  await OPEN(page)
  await pickFood(page, 0, 0, 'CB2 Combo (e2e)')
  await selectRow(page, 0, 0)
  await page.locator('#build-combo-c0').click()
  await expect(page.getByTestId('combo-dialog')).toBeVisible()

  await expect(page.getByTestId('combo-excluded-note')).toBeVisible()
  await expect(page.getByTestId('combo-empty-note')).toBeVisible()
  await expect(page.locator('#combo-create')).toBeDisabled()
})

// --- Phase 3: multi-template workspace ---

// AC 16: pick a member, its templates load as independent cards with independent
// totals; a food created inline in one card is instantly selectable in another
// (shared catalog).
test('meal builder: member load shows independent cards + a shared food catalog', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(180_000)

  // Delete only THIS test's fixtures. Sam's seeded cards load alongside the two
  // created below, so they are located by dinner name rather than by index.
  await deleteFixturesByPrefix(page, 'MW1', 'meal')
  const member = await memberId(page, 'Sam')
  const food = await createFood(page, {
    name: 'MW1 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const dinner = await api<{ doc: { id: number } }>(page, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: 'MW1 Dinner (e2e)' }),
  }).then((r) => r.doc.id)
  // Two variants of the same dinner: with-gate and without-gate.
  for (const withGate of [false, true]) {
    await api(page, '/api/meal-day-templates', {
      method: 'POST',
      body: JSON.stringify({
        member,
        dinner,
        withGate,
        rows: [{ mealSlot: '1', food, qty: withGate ? 2 : 1 }],
      }),
    })
  }

  await OPEN(page)
  await selectFromRs(page, 'workspace-member', 'Sam')

  // BOTH of this test's cards render, wherever they sit among Sam's seeded ones.
  const [first, second] = await cardsForDinner(page, 'MW1 Dinner (e2e)', 2)
  await expect(page.getByTestId(`meal-card-c${first}`)).toBeVisible()
  await expect(page.getByTestId(`meal-card-c${second}`)).toBeVisible()

  // Only the first card in the workspace is expanded on load, and these two are
  // no longer guaranteed to be it.
  await expandCard(page, first!)
  await expandCard(page, second!)

  // Independent totals: the two variants differ (qty 1 vs qty 2 -> 100 vs 200).
  const t0 = Number(await total(page, first!, 'calories').textContent())
  const t1 = Number(await total(page, second!, 'calories').textContent())
  expect(new Set([t0, t1])).toEqual(new Set([100, 200]))

  // Shared catalog: create a food inline in one card, then pick it in the other.
  await page.locator(`#add-row-c${first}`).click()
  const emptyRow0 = (await cardBody(page, first!).locator('[data-testid^="row-food-"]').count()) - 1
  await page.locator(`#row-food-${emptyRow0}-c${first}-add-new`).click()
  await page.getByTestId('new-food-name').fill('MW1 Shared (e2e)')
  await page.getByTestId('new-food-calories').fill('50')
  await page.getByTestId('new-food-protein').fill('1')
  await page.getByTestId('new-food-carbs').fill('1')
  await page.getByTestId('new-food-fat').fill('1')
  await page.getByTestId('new-food-fiber').fill('0')
  await page.getByRole('button', { name: 'Add food' }).click()
  await expect(page.getByTestId('new-food-dialog')).toHaveCount(0)

  // The other card: the just-created food is pickable with no reload.
  await page.locator(`#add-row-c${second}`).click()
  const emptyRow1 = (await cardBody(page, second!).locator('[data-testid^="row-food-"]').count()) - 1
  await pickFood(page, second!, emptyRow1, 'MW1 Shared (e2e)')
  await expect(rsValue(page, `row-food-${emptyRow1}-c${second}`)).toHaveText('MW1 Shared (e2e)')
})

// Step 3: switching the member filter with unsaved edits warns before discarding.
test('meal builder: member switch warns before discarding unsaved edits', async ({ page }) => {
  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'MW2', 'meal')

  await createFood(page, {
    name: 'MW2 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })

  await OPEN(page)
  // Dirty the default card.
  await pickFood(page, 0, 0, 'MW2 Food (e2e)')
  await setQty(page, 0, 0, '1')

  // Switching the member filter surfaces the confirm; cancel keeps the edit.
  await selectFromRs(page, 'workspace-member', 'Alex')
  await expect(page.getByTestId('switch-confirm')).toBeVisible()
  await page.locator('#switch-cancel').click()
  await expect(page.getByTestId('switch-confirm')).toHaveCount(0)
  await expect(cardBody(page, 0).locator('[data-testid^="row-qty-"]').nth(0)).toHaveValue('1')

  // Switch again and confirm -> the cards reload for the member (edit gone).
  await selectFromRs(page, 'workspace-member', 'Alex')
  await expect(page.getByTestId('switch-confirm')).toBeVisible()
  await page.locator('#switch-discard').click()
  await expect(page.getByTestId('switch-confirm')).toHaveCount(0)
})

// AC 17: copy selected rows into a NEW card (source selection preserved), which
// then saves as a real record. New cards PREPEND, so the seeded card becomes c0
// and the source shifts to c1.
test('meal builder: copy selected rows into a new card', async ({ page }, testInfo) => {
  testInfo.setTimeout(180_000)

  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'MW3', 'meal')

  await createFood(page, {
    name: 'MW3 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const dinner = await api<{ doc: { id: number } }>(page, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: 'MW3 Dinner (e2e)' }),
  }).then((r) => r.doc.id)

  await OPEN(page)
  await pickFood(page, 0, 0, 'MW3 Food (e2e)')
  await setQty(page, 0, 0, '2')
  await selectRow(page, 0, 0)

  // Copy into a new card. It prepends, so the seeded card is c0, the source c1.
  await selectFromRs(page, 'copy-to-c0', 'New template')
  await expect(page.getByTestId('meal-card-c1')).toBeVisible()
  // The new card (c0) carries the copied row with correct macros.
  await expect(page.getByTestId('row-cal-0-c0')).toHaveText('200')
  // The source card (now c1) keeps its selection (repeat-copy supported).
  await expect(page.getByTestId('selected-count-c1')).toBeVisible()

  // Pick member + dinner on the new card and save -> a real record exists.
  await selectFromRs(page, 'meal-member-c0', 'Alex')
  await selectFromRs(page, 'meal-dinner-c0', 'MW3 Dinner (e2e)')
  await page.locator('#save-day-c0').click()
  await expect(page.getByTestId('save-ok-c0')).toBeVisible()
  const saved = await api<{ docs: { rows: unknown[] }[] }>(
    page,
    `/api/meal-day-templates?where[dinner][equals]=${dinner}&depth=0&limit=10`,
  )
  expect(saved.docs.length).toBe(1)
  expect(saved.docs[0].rows.length).toBe(1)
})

// AC 12: below a desktop breakpoint the workspace shows a computer-only message.
test('meal builder: desktop-only guard', async ({ page }) => {
  await OPEN(page)

  await page.setViewportSize({ width: 700, height: 900 })
  await expect(page.getByTestId('meal-builder-desktop-only')).toBeVisible()
  await expect(page.getByTestId('meal-workspace')).toHaveCount(0)

  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByTestId('meal-workspace')).toBeVisible()
  await expect(page.getByTestId('meal-builder-desktop-only')).toHaveCount(0)
})
