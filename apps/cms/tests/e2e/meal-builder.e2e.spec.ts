import { expect, test, type Page } from '@playwright/test'

import {
  HOOK_TIMEOUT,
  api,
  createDinner,
  createFood,
  deleteFixturesByPrefix,
  signIn,
} from './helpers'
import { CMS_URL } from './helpers/urls'

// Meal-day-template builder.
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

// Sign in ONCE for the whole spec: beforeAll enrolls Alex and saves the session,
// and every test reuses it via `storageState`, which spares each one a Payload
// boot and a ceremony. The session cookie is host-scoped (localhost), so it
// authenticates both the site (SITE_URL) and the cms admin (CMS_URL). The route
// test below opts out (it must observe the signed-OUT redirect).
const AUTH_STATE = 'tests/e2e/.auth/meal-builder.json'

test.use({ storageState: AUTH_STATE })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  // Empty on purpose: a context made here takes `storageState` from `test.use`, so
  // without this the hook needs the file it is about to write.
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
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

// Users are invite-only (no REST create), so a test can't mint a fresh member. A
// filter-a-member test works against Sam, whose seeded cards load next to the
// test's own, so it finds its cards by label (`cardsForDinner`).

/**
 * The indices of the workspace cards whose label names `dinner`.
 *
 * Card indices are POSITIONAL, and `MealBuilderClient` loads every template the
 * selected member has, sorted by title. The label carries the template's
 * generated title, `"<member> - <dinner> - <gate label>"`, so the fixture DINNER
 * name is what identifies a card this spec owns.
 */
const cardsForDinner = async (page: Page, dinner: string, expected: number): Promise<number[]> => {
  const matching = page.locator('[data-testid^="card-label-c"]').filter({ hasText: dinner })

  // `toHaveCount` retries: the workspace renders one empty default card at once
  // and swaps in the member's templates when the fetch lands.
  await expect(matching, `${expected} workspace card(s) naming "${dinner}"`).toHaveCount(expected)

  // One read of all the testids: a card that detached between two reads would
  // throw "Element is not attached".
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
 * The state is read from the toggle's own glyph, because `isVisible()` on the
 * body does not wait: it could miss a card that had not painted yet, and the
 * click would then collapse it. The glyph and the body render in one commit.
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

  // 180s: it loads the server-rendered admin twice, and signs in.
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
  await deleteFixturesByPrefix(page, 'MB4')

  await createFood(page, {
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
  // A per-row net-carb floor gives 81. A floor on the whole day would give 76.
  await expect(total(page, 0, 'net-carbs')).toHaveText('81')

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
  await deleteFixturesByPrefix(page, 'MB7')
  await createFood(page, {
    name: 'MB7 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const dinnerId = await createDinner(page, 'MB7 Dinner (e2e)')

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
  await deleteFixturesByPrefix(page, 'MC1 ')

  await createFood(page, {
    name: 'MC1 Bread (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  await createFood(page, {
    name: 'MC1 Rice (e2e)',
    macros: { calories: 120, protein: 3, carbs: 26, fat: 0, fiber: 1 },
  })

  await OPEN(page)
  await pickFood(page, 0, 0, 'MC1 Bread (e2e)')
  await setQty(page, 0, 0, '1.5')
  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 1, 'MC1 Rice (e2e)')
  await setQty(page, 0, 1, '2')

  await selectRow(page, 0, 0)
  await selectRow(page, 0, 1)
  await page.locator('#build-combo-c0').click()
  await expect(page.getByTestId('combo-dialog')).toBeVisible()

  const qtys = page.locator('[data-testid^="combo-qty-"]')
  await expect(qtys.nth(0)).toHaveValue('1.5')
  await expect(qtys.nth(1)).toHaveValue('2')

  await page.getByTestId('combo-name').fill('MC1 My Combo (e2e)')
  await page.locator('#combo-create-c0').click()
  await expect(page.getByTestId('combo-dialog')).toHaveCount(0)

  await expect(cardBody(page).locator('[data-testid^="row-qty-"]')).toHaveCount(2)
  await expect(rsValue(page, 'row-food-0-c0')).toHaveText('MC1 Bread (e2e)')
  await expect(rsValue(page, 'row-food-1-c0')).toHaveText('MC1 Rice (e2e)')

  await page.locator('#add-row-c0').click()
  await pickFood(page, 0, 2, 'MC1 My Combo (e2e)')
  await setQty(page, 0, 2, '1')
  await expect(page.getByTestId('row-cal-2-c0')).toHaveText('390')
})

test('meal builder: a selected combo row is excluded and an all-combo selection cannot build', async ({
  page,
}) => {

  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'CB2')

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
  await expect(page.locator('#combo-create-c0')).toBeDisabled()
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
  await deleteFixturesByPrefix(page, 'MW1')
  const member = await memberId(page, 'Sam')
  const food = await createFood(page, {
    name: 'MW1 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const dinner = await createDinner(page, 'MW1 Dinner (e2e)')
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

  // Only the first card in the workspace is expanded on load, and a seeded card
  // may be it.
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
  await deleteFixturesByPrefix(page, 'MW2')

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
  // Nothing was loaded, so the filter must not name Alex.
  await expect(rsValue(page, 'workspace-member')).toHaveCount(0)

  // Switch again and confirm -> the cards reload for the member (edit gone).
  await selectFromRs(page, 'workspace-member', 'Alex')
  await expect(page.getByTestId('switch-confirm')).toBeVisible()
  await page.locator('#switch-discard').click()
  await expect(page.getByTestId('switch-confirm')).toHaveCount(0)
  // The dialog closes before the cards load, so look at the cards.
  await expect(page.getByTestId('card-label-c0')).toContainText('Alex')
  await expect(
    page.locator('[data-testid^="row-food-"]').filter({ hasText: 'MW2 Food (e2e)' }),
  ).toHaveCount(0)
})

// AC 17: copy selected rows into a NEW card (source selection preserved), which
// then saves as a real record. New cards PREPEND, so the seeded card becomes c0
// and the source shifts to c1.
test('meal builder: copy selected rows into a new card', async ({ page }, testInfo) => {
  testInfo.setTimeout(180_000)

  // Delete only this test's own fixtures first, so a rerun against the same
  // database starts clean (the contract's rule 4).
  await deleteFixturesByPrefix(page, 'MW3')

  await createFood(page, {
    name: 'MW3 Food (e2e)',
    macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
  })
  const dinner = await createDinner(page, 'MW3 Dinner (e2e)')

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
// The cards stay mounted behind it (wellness#131), so the checks are on what a
// person can reach: nothing in the workspace may take focus or be announced.
test('meal builder: a narrow window shows the message and puts the workspace out of reach', async ({
  page,
}) => {
  await OPEN(page)
  const newTemplate = page.getByRole('button', { name: 'New template', exact: true })
  await expect(newTemplate).toBeVisible()
  await expect(page.getByTestId('meal-builder-desktop-only')).toBeHidden()

  await page.setViewportSize({ width: 700, height: 900 })
  await expect(page.getByTestId('meal-builder-desktop-only')).toBeVisible()
  await expect(page.getByTestId('meal-workspace')).toBeHidden()
  // By role: the accessibility tree leaves a hidden button out.
  await expect(newTemplate).toHaveCount(0)
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Tab')
    const inWorkspace = await page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="meal-workspace"]')),
    )
    expect(inWorkspace, `Tab ${i + 1} landed in the hidden workspace`).toBe(false)
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByTestId('meal-workspace')).toBeVisible()
  await expect(page.getByTestId('meal-builder-desktop-only')).toBeHidden()
})

// --- wellness#131: the builder keeps unsaved work and says when something fails ---

const PLAIN_MACROS = { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 }

const createTemplate = (page: Page, body: unknown) =>
  api<{ doc: { id: number } }>(page, '/api/meal-day-templates', {
    method: 'POST',
    body: JSON.stringify(body),
  }).then((r) => r.doc.id)

const templateRows = (page: Page, id: number) =>
  api<{ rows: { food: number; qty: number }[] }>(
    page,
    `/api/meal-day-templates/${id}?depth=0`,
  ).then((t) => t.rows.map((r) => [r.food, r.qty]))

const comboComponents = (page: Page, name: string) =>
  api<{ docs: { components: { food: number; qty: number }[] }[] }>(
    page,
    `/api/foods?where[name][equals]=${encodeURIComponent(name)}&depth=0&limit=1`,
  ).then((r) => r.docs[0]!.components.map((c) => [c.food, c.qty]))

const rowQtys = (page: Page, card: number) =>
  cardBody(page, card).locator('[data-testid^="row-qty-"]')

/** Types the name in the row's picker, then saves it through New food. */
const createFoodInRow = async (page: Page, row: number, name: string) => {
  await page.getByTestId(`row-food-${row}-c0`).locator('.rs__control').click()
  await page.keyboard.type(name)
  await page.locator(`#row-food-${row}-c0-add-new`).click()
  await expect(page.getByTestId('new-food-name')).toHaveValue(name)
  for (const [macro, value] of Object.entries(PLAIN_MACROS)) {
    await page.getByTestId(`new-food-${macro}`).fill(String(value))
  }
  await page.getByRole('button', { name: 'Add food', exact: true }).click()
  await expect(page.getByTestId('new-food-dialog')).toHaveCount(0)
}

/** A saved template for Sam, its foods in meals 2 and 3, open in the builder. */
const openTemplate = async (page: Page, prefix: string, qtys: [number, number]) => {
  await deleteFixturesByPrefix(page, prefix)
  const oats = await createFood(page, { name: `${prefix} Oats (e2e)`, macros: PLAIN_MACROS })
  const milk = await createFood(page, { name: `${prefix} Milk (e2e)`, macros: PLAIN_MACROS })
  const template = await createTemplate(page, {
    member: await memberId(page, 'Sam'),
    dinner: await createDinner(page, `${prefix} Dinner (e2e)`),
    withGate: false,
    rows: [
      { mealSlot: '2', food: oats, qty: qtys[0] },
      { mealSlot: '3', food: milk, qty: qtys[1] },
    ],
  })
  await OPEN(page)
  await selectFromRs(page, 'workspace-member', 'Sam')
  const card = await cardForDinner(page, `${prefix} Dinner (e2e)`)
  await expandCard(page, card)
  return { oats, milk, template, card }
}

test.describe('meal builder: unsaved work and failures', () => {
  test.describe.configure({ timeout: 180_000 })

  test('rebuilding a combo with the dialog open takes the rows selected now', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'RB1')
    const ids: Record<string, number> = {}
    for (const name of ['A', 'B', 'C', 'D']) {
      ids[name] = await createFood(page, { name: `RB1 ${name} (e2e)`, macros: PLAIN_MACROS })
    }

    await OPEN(page)
    for (const [row, name] of ['A', 'B', 'C'].entries()) {
      if (row > 0) await page.locator('#add-row-c0').click()
      await pickFood(page, 0, row, `RB1 ${name} (e2e)`)
      await setQty(page, 0, row, String(row + 1))
    }
    await selectRow(page, 0, 0)
    await selectRow(page, 0, 1)
    await page.locator('#build-combo-c0').click()
    const components = page.locator('[data-testid^="combo-component-"]')
    await expect(components).toHaveCount(2)

    // A third row joins the selection while the dialog is open.
    await selectRow(page, 0, 2)
    await page.locator('#build-combo-c0').click()
    await expect(components).toHaveCount(3)

    // The same three rows, one with another food: the row keys do not change.
    await pickFood(page, 0, 0, 'RB1 D (e2e)')
    await page.locator('#build-combo-c0').click()
    await expect(page.getByTestId(`combo-component-${ids.D}`)).toBeVisible()
    await expect(components).toHaveCount(3)

    await page.getByTestId('combo-name').fill('RB1 Combo (e2e)')
    await page.locator('#combo-replace-c0').check()
    await page.locator('#combo-create-c0').click()
    await expect(page.getByTestId('combo-dialog')).toHaveCount(0)

    await expect(rowQtys(page, 0)).toHaveCount(1)
    await expect(rsValue(page, 'row-food-0-c0')).toHaveText('RB1 Combo (e2e)')
    expect(await comboComponents(page, 'RB1 Combo (e2e)')).toEqual([
      [ids.D, 1],
      [ids.B, 2],
      [ids.C, 3],
    ])
  })

  test('replace leaves a row that was changed after the combo dialog opened', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'RB2')
    for (const name of ['A', 'B', 'C']) {
      await createFood(page, { name: `RB2 ${name} (e2e)`, macros: PLAIN_MACROS })
    }

    await OPEN(page)
    await pickFood(page, 0, 0, 'RB2 A (e2e)')
    await setQty(page, 0, 0, '1')
    await page.locator('#add-row-c0').click()
    await pickFood(page, 0, 1, 'RB2 B (e2e)')
    await setQty(page, 0, 1, '1')
    await selectRow(page, 0, 0)
    await selectRow(page, 0, 1)
    await page.locator('#build-combo-c0').click()

    // The combo holds A and B, so C is in no component.
    await pickFood(page, 0, 1, 'RB2 C (e2e)')
    await page.getByTestId('combo-name').fill('RB2 Combo (e2e)')
    await page.locator('#combo-replace-c0').check()
    await page.locator('#combo-create-c0').click()
    await expect(page.getByTestId('combo-dialog')).toHaveCount(0)

    await expect(rsValue(page, 'row-food-0-c0')).toHaveText('RB2 Combo (e2e)')
    await expect(rsValue(page, 'row-food-1-c0')).toHaveText('RB2 C (e2e)')
  })

  test('a narrow window keeps unsaved edits and what was saved', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'NW1')
    const food = await createFood(page, { name: 'NW1 Food (e2e)', macros: PLAIN_MACROS })
    const dinner = await createDinner(page, 'NW1 Dinner (e2e)')
    await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner,
      withGate: false,
      rows: [1, 2, 3].map((qty) => ({ mealSlot: '1', food, qty })),
    })
    const narrowThenWide = async () => {
      await page.setViewportSize({ width: 700, height: 900 })
      await expect(page.getByTestId('meal-builder-desktop-only')).toBeVisible()
      await page.setViewportSize({ width: 1280, height: 900 })
      await expect(page.getByTestId('meal-workspace')).toBeVisible()
    }

    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    const card = await cardForDinner(page, 'NW1 Dinner (e2e)')
    await expandCard(page, card)
    await page.locator(`#row-remove-0-c${card}`).click()
    await expect(rowQtys(page, card)).toHaveCount(2)

    await narrowThenWide()
    await expandCard(page, card)
    await expect(rowQtys(page, card)).toHaveCount(2)
    await expect(rowQtys(page, card).nth(0)).toHaveValue('2')

    // After a save, a resize must not bring the first-loaded rows back.
    await page.locator(`#save-day-c${card}`).click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()
    await narrowThenWide()
    await expandCard(page, card)
    await expect(rowQtys(page, card)).toHaveCount(2)
  })

  test('a failed template load keeps the cards, names the member and can be tried again', async ({
    page,
  }) => {
    await deleteFixturesByPrefix(page, 'FL1')
    const food = await createFood(page, { name: 'FL1 Food (e2e)', macros: PLAIN_MACROS })
    const dinner = await createDinner(page, 'FL1 Dinner (e2e)')
    await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner,
      withGate: false,
      rows: [{ mealSlot: '1', food, qty: 1 }],
    })

    await OPEN(page)
    await pickFood(page, 0, 0, 'FL1 Food (e2e)')
    await setQty(page, 0, 0, '7')

    const templates = /\/api\/meal-day-templates\?/
    await page.route(templates, (route) => route.fulfill({ status: 500, body: 'down' }))
    await selectFromRs(page, 'workspace-member', 'Sam')
    await page.locator('#switch-discard').click()
    await expect(page.getByTestId('templates-error')).toContainText("Sam's templates")
    await expect(rowQtys(page, 0).nth(0)).toHaveValue('7')
    // The cards are not Sam's, so the filter must not say they are.
    await expect(rsValue(page, 'workspace-member')).toHaveCount(0)

    await page.unroute(templates)
    await page.getByTestId('templates-error').getByRole('button', { name: 'Try again' }).click()
    await page.locator('#switch-discard').click()
    await cardForDinner(page, 'FL1 Dinner (e2e)')
    await expect(rsValue(page, 'workspace-member')).toHaveText('Sam')
    await expect(page.getByTestId('templates-error')).toHaveCount(0)

    // An empty list from a load that worked is an empty list, not a failure.
    await page.route(templates, (route) => route.fulfill({ json: { docs: [] } }))
    await selectFromRs(page, 'workspace-member', 'Alex')
    await expect(page.getByTestId('card-label-c0')).toHaveText('New template')
    await expect(page.getByTestId('meal-card-c1')).toHaveCount(0)
    await expect(rsValue(page, 'meal-member-c0')).toHaveText('Alex')
    await expect(page.getByTestId('templates-error')).toHaveCount(0)
  })

  test('a list that fails to load is named, and the others still work', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'FL2')
    await createFood(page, { name: 'FL2 Food (e2e)', macros: PLAIN_MACROS })
    await createDinner(page, 'FL2 Dinner (e2e)')

    const dinners = /\/api\/dinners\?/
    await page.route(dinners, (route) => route.abort())
    await OPEN(page)
    await expect(page.getByTestId('lists-error')).toContainText('Could not load the dinners.')
    await pickFood(page, 0, 0, 'FL2 Food (e2e)')
    await setQty(page, 0, 0, '7')

    await page.unroute(dinners)
    await page.getByTestId('lists-error').getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByTestId('lists-error')).toHaveCount(0)
    await selectFromRs(page, 'meal-dinner-c0', 'FL2 Dinner (e2e)')
    await expect(rowQtys(page, 0).nth(0)).toHaveValue('7')
  })

  test('a food created while the lists load again stays in the pickers', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'FL3')

    const dinners = /\/api\/dinners\?/
    await page.route(dinners, (route) => route.abort())
    await OPEN(page)
    await expect(page.getByTestId('lists-error')).toBeVisible()
    await page.unroute(dinners)

    // The second try has its foods, and waits here for the dinners.
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(dinners, async (route) => {
      await held
      await route.continue()
    })
    const foodsAnswer = page.waitForResponse((res) => res.url().includes('/api/foods?limit=1000'))
    await page.getByTestId('lists-error').getByRole('button', { name: 'Try again' }).click()
    await (await foodsAnswer).finished()

    await createFoodInRow(page, 0, 'FL3 Food (e2e)')
    await expect(rsValue(page, 'row-food-0-c0')).toHaveText('FL3 Food (e2e)')

    const dinnersAnswer = page.waitForResponse((res) => dinners.test(res.url()))
    release()
    await (await dinnersAnswer).finished()
    // The dinners are in hand, so the whole answer has been taken in.
    await page.getByTestId('meal-dinner-c0').locator('.rs__control').click()
    await expect(page.locator('.rs__option').filter({ hasText: 'Tacos' }).first()).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(rsValue(page, 'row-food-0-c0')).toHaveText('FL3 Food (e2e)')
    await page.locator('#add-row-c0').click()
    await pickFood(page, 0, 1, 'FL3 Food (e2e)')
    await expect(rsValue(page, 'row-food-1-c0')).toHaveText('FL3 Food (e2e)')
  })

  test('templates for a member who is no longer picked are dropped', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'SW1')
    const food = await createFood(page, { name: 'SW1 Food (e2e)', macros: PLAIN_MACROS })
    const alex = await memberId(page, 'Alex')
    for (const name of ['Alex', 'Sam']) {
      await createTemplate(page, {
        member: await memberId(page, name),
        dinner: await createDinner(page, `SW1 ${name} dinner (e2e)`),
        withGate: false,
        rows: [{ mealSlot: '1', food, qty: 1 }],
      })
    }

    await OPEN(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const isAlexs = (url: string) =>
      url.includes('/api/meal-day-templates?') && url.includes(`=${alex}&`)
    await page.route(
      (url) => isAlexs(url.href),
      async (route) => {
        await held
        await route.continue()
      },
    )

    await selectFromRs(page, 'workspace-member', 'Alex')
    await selectFromRs(page, 'workspace-member', 'Sam')
    await cardForDinner(page, 'SW1 Sam dinner (e2e)')

    const alexsAnswer = page.waitForResponse((res) => isAlexs(res.url()))
    release()
    await (await alexsAnswer).finished()
    // Two frames, so a render from the late answer would be on screen by now.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    await expect(rsValue(page, 'workspace-member')).toHaveText('Sam')
    await cardForDinner(page, 'SW1 Sam dinner (e2e)')
    await cardsForDinner(page, 'SW1 Alex dinner (e2e)', 0)
  })

  test('an edit made while templates load is not discarded without asking', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'SW2')
    await createFood(page, { name: 'SW2 Food (e2e)', macros: PLAIN_MACROS })

    await OPEN(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(/\/api\/meal-day-templates\?/, async (route) => {
      await held
      await route.continue()
    })
    await selectFromRs(page, 'workspace-member', 'Sam')
    await pickFood(page, 0, 0, 'SW2 Food (e2e)')
    await setQty(page, 0, 0, '7')
    release()

    await expect(page.getByTestId('switch-confirm')).toBeVisible()
    await expect(rowQtys(page, 0).nth(0)).toHaveValue('7')
  })

  test('a combo needs an amount for every component', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CQ1')
    const food = await createFood(page, { name: 'CQ1 Food (e2e)', macros: PLAIN_MACROS })

    await OPEN(page)
    await pickFood(page, 0, 0, 'CQ1 Food (e2e)')
    await selectRow(page, 0, 0)
    await page.locator('#build-combo-c0').click()
    await page.getByTestId('combo-name').fill('CQ1 Combo (e2e)')
    await expect(page.locator('#combo-create-c0')).toBeDisabled()
    await expect(page.getByTestId('combo-amount-note')).toBeVisible()

    await page.getByTestId(`combo-qty-${food}`).fill('2')
    await expect(page.getByTestId('combo-amount-note')).toHaveCount(0)
    await page.locator('#combo-create-c0').click()
    await expect(page.getByTestId('combo-dialog')).toHaveCount(0)
    expect(await comboComponents(page, 'CQ1 Combo (e2e)')).toEqual([[food, 2]])
  })

  test('a food with no amount holds the save back until it has one or its row is removed', async ({
    page,
  }) => {
    await deleteFixturesByPrefix(page, 'CA1')
    const oats = await createFood(page, { name: 'CA1 Oats (e2e)', macros: PLAIN_MACROS })
    const milk = await createFood(page, { name: 'CA1 Milk (e2e)', macros: PLAIN_MACROS })
    const template = await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner: await createDinner(page, 'CA1 Dinner (e2e)'),
      withGate: false,
      rows: [
        { mealSlot: '1', food: oats, qty: 2 },
        { mealSlot: '1', food: milk, qty: 3 },
      ],
    })
    const storedRows = () => templateRows(page, template)

    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    const card = await cardForDinner(page, 'CA1 Dinner (e2e)')
    await expandCard(page, card)
    const save = page.locator(`#save-day-c${card}`)
    const note = page.getByTestId(`amount-note-c${card}`)

    await setQty(page, card, 1, '')
    await expect(note).toHaveText(
      'Give CA1 Milk (e2e) an amount or remove the row before you save.',
    )
    await expect(save).toBeDisabled()
    await expect(rowQtys(page, card)).toHaveCount(2)
    expect(await storedRows()).toEqual([
      [oats, 2],
      [milk, 3],
    ])

    // Save stays in reach on a collapsed card, so its reason has to as well.
    await page.locator(`#card-toggle-c${card}`).click()
    await expect(cardBody(page, card)).toHaveCount(0)
    await expect(note).toBeVisible()
    await expandCard(page, card)

    await setQty(page, card, 1, '4')
    await expect(note).toHaveCount(0)
    await save.click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()
    expect(await storedRows()).toEqual([
      [oats, 2],
      [milk, 4],
    ])

    await setQty(page, card, 1, '')
    await expect(save).toBeDisabled()
    await page.locator(`#row-remove-1-c${card}`).click()
    // A row never given a food holds nothing back, and is not saved.
    await page.locator(`#add-row-c${card}`).click()
    await expect(rowQtys(page, card)).toHaveCount(2)
    await expect(note).toHaveCount(0)
    await save.click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()
    expect(await storedRows()).toEqual([[oats, 2]])
  })

  test('a saved card that asks for a food does not say Saved', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CF2')
    const oats = await createFood(page, { name: 'CF2 Oats (e2e)', macros: PLAIN_MACROS })
    await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner: await createDinner(page, 'CF2 Dinner (e2e)'),
      withGate: false,
      rows: [{ mealSlot: '1', food: oats, qty: 2 }],
    })

    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    const card = await cardForDinner(page, 'CF2 Dinner (e2e)')
    await expandCard(page, card)
    await page.locator(`#add-row-c${card}`).click()
    await page.locator(`#save-day-c${card}`).click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()

    await pickFood(page, card, 1, 'CF2 Oats (e2e)')
    await page.getByTestId(`row-food-1-c${card}`).locator('.clear-indicator').click()
    await expect(page.getByTestId(`food-note-c${card}`)).toBeVisible()
    await expect(page.getByTestId(`save-ok-c${card}`)).toHaveCount(0)
  })

  test('a saved row whose food was cleared holds the save back until it has one or is removed', async ({
    page,
  }) => {
    await deleteFixturesByPrefix(page, 'CF1')
    const oats = await createFood(page, { name: 'CF1 Oats (e2e)', macros: PLAIN_MACROS })
    const milk = await createFood(page, { name: 'CF1 Milk (e2e)', macros: PLAIN_MACROS })
    const template = await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner: await createDinner(page, 'CF1 Dinner (e2e)'),
      withGate: false,
      rows: [
        { mealSlot: '1', food: oats, qty: 2 },
        { mealSlot: '1', food: milk, qty: 3 },
      ],
    })

    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    const card = await cardForDinner(page, 'CF1 Dinner (e2e)')
    await expandCard(page, card)
    const save = page.locator(`#save-day-c${card}`)
    const note = page.getByTestId(`food-note-c${card}`)
    const clearSecond = () =>
      page.getByTestId(`row-food-1-c${card}`).locator('.clear-indicator').click()

    await clearSecond()
    await expect(note).toHaveText('Pick a food for row 2 or remove the row before you save.')
    await expect(save).toBeDisabled()
    await page.locator(`#card-toggle-c${card}`).click()
    await expect(cardBody(page, card)).toHaveCount(0)
    await expect(note).toBeVisible()
    await expandCard(page, card)

    await pickFood(page, card, 1, 'CF1 Oats (e2e)')
    await expect(note).toHaveCount(0)
    await save.click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()
    expect(await templateRows(page, template)).toEqual([
      [oats, 2],
      [oats, 3],
    ])

    await clearSecond()
    await expect(save).toBeDisabled()
    await page.locator(`#row-remove-1-c${card}`).click()
    await expect(note).toHaveCount(0)
    await save.click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()
    expect(await templateRows(page, template)).toEqual([[oats, 2]])
  })

  test('a food whose name is not known is asked about by its row', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CA4')
    const oats = await createFood(page, { name: 'CA4 Oats (e2e)', macros: PLAIN_MACROS })
    const milk = await createFood(page, { name: 'CA4 Milk (e2e)', macros: PLAIN_MACROS })
    await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner: await createDinner(page, 'CA4 Dinner (e2e)'),
      withGate: false,
      rows: [
        { mealSlot: '1', food: oats, qty: 2 },
        { mealSlot: '1', food: milk, qty: 3 },
      ],
    })

    await page.route(/\/api\/foods\?/, (route) => route.abort())
    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    const card = await cardForDinner(page, 'CA4 Dinner (e2e)')
    await expandCard(page, card)
    await setQty(page, card, 1, '')
    await expect(page.getByTestId(`amount-note-c${card}`)).toHaveText(
      'Give the food in row 2 an amount or remove the row before you save.',
    )
    await expect(page.locator(`#save-day-c${card}`)).toBeDisabled()
  })

  test('an amount of 0 saves, and every food with no amount is named', async ({ page }) => {
    const { oats, milk, template, card } = await openTemplate(page, 'CA5', [0, 3])
    await setQty(page, card, 1, '4')
    await page.locator(`#save-day-c${card}`).click()
    await expect(page.getByTestId(`save-ok-c${card}`)).toBeVisible()
    expect(await templateRows(page, template)).toEqual([
      [oats, 0],
      [milk, 4],
    ])

    await setQty(page, card, 0, '')
    await setQty(page, card, 1, '')
    await expect(page.getByTestId(`amount-note-c${card}`)).toHaveText(
      'Give CA5 Oats (e2e) and CA5 Milk (e2e) an amount or remove the row before you save.',
    )
  })

  test('Duplicate takes every row with its meal, whatever is selected', async ({ page }) => {
    const { card } = await openTemplate(page, 'CA6', [2, 3])
    await selectRow(page, card, 0)
    await page.locator(`#duplicate-card-c${card}`).click()
    await expect(page.getByTestId('card-label-c0')).toHaveText('New template')
    await expect.soft(rowQtys(page, 0)).toHaveCount(2)
    await expect.soft(rsValue(page, 'row-slot-0-c0')).toHaveText('Meal 2')
  })

  for (const [how, copy] of [
    ['copied', (page: Page) => selectFromRs(page, 'copy-to-c0', 'New template')],
    ['duplicated', (page: Page) => page.locator('#duplicate-card-c0').click()],
  ] as const) {
    test(`a food with no amount is ${how} with its amount still to fill in`, async ({ page }) => {
      await deleteFixturesByPrefix(page, 'CA3')
      await createFood(page, { name: 'CA3 Oats (e2e)', macros: PLAIN_MACROS })
      await createFood(page, { name: 'CA3 Milk (e2e)', macros: PLAIN_MACROS })

      await OPEN(page)
      await pickFood(page, 0, 0, 'CA3 Oats (e2e)')
      await setQty(page, 0, 0, '2')
      await page.locator('#add-row-c0').click()
      await pickFood(page, 0, 1, 'CA3 Milk (e2e)')
      await selectRow(page, 0, 0)
      await selectRow(page, 0, 1)

      // The new card goes on top, so the copy is c0.
      await copy(page)
      await expect(page.getByTestId('meal-card-c1')).toBeVisible()
      await expect(rowQtys(page, 0)).toHaveCount(2)
      await expect(rowQtys(page, 0).nth(0)).toHaveValue('2')
      await expect(page.getByTestId('row-food-1-c0')).toContainText('CA3 Milk (e2e)')
      await expect(rowQtys(page, 0).nth(1)).toHaveValue('')
      await expect(page.getByTestId('amount-note-c0')).toContainText('CA3 Milk (e2e)')
    })
  }

  test('New food opens with the text typed in that row', async ({ page }) => {
    await OPEN(page)
    await page.locator('#add-row-c0').click()
    const search = async (row: number, text: string) => {
      await page.getByTestId(`row-food-${row}-c0`).locator('.rs__control').click()
      await page.keyboard.type(text)
      await page.locator(`#row-food-${row}-c0-add-new`).click()
    }

    await search(0, 'NF1 Lentils')
    await expect(page.getByTestId('new-food-name')).toHaveValue('NF1 Lentils')
    // Another row's search while the dialog is open belongs to that row.
    await search(1, 'NF1 Barley')
    await expect(page.getByTestId('new-food-name')).toHaveValue('NF1 Barley')
  })

  test('New food opens empty once the last new food is in the row', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'NF2')
    await OPEN(page)
    await createFoodInRow(page, 0, 'NF2 Lentils (e2e)')
    await expect(rsValue(page, 'row-food-0-c0')).toHaveText('NF2 Lentils (e2e)')

    await page.getByTestId('row-food-0-c0').locator('.clear-indicator').click()
    await page.locator('#row-food-0-c0-add-new').click()
    await expect(page.getByTestId('new-food-name')).toHaveValue('')
  })

  // A row always has a meal, and the filter names whose cards are below, so
  // neither can be emptied. Payload's select offers a clear button by default.
  test('only a select that can be emptied has a clear button', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CL2')
    await createFood(page, { name: 'CL2 Food (e2e)', macros: PLAIN_MACROS })

    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    await expect(rsValue(page, 'workspace-member')).toHaveText('Sam')
    await page.locator('#new-card').click()
    await pickFood(page, 0, 0, 'CL2 Food (e2e)')
    const clearButtons = (testId: string) => page.getByTestId(testId).locator('.clear-indicator')
    await expect(clearButtons('row-food-0-c0')).toHaveCount(1)
    await expect(rsValue(page, 'row-slot-0-c0')).toHaveText('Meal 1')
    await expect(clearButtons('row-slot-0-c0')).toHaveCount(0)
    await expect(clearButtons('workspace-member')).toHaveCount(0)
  })

  test('collapsing a card keeps what was typed in its dialogs', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CD1')
    await createFood(page, { name: 'CD1 Food (e2e)', macros: PLAIN_MACROS })

    await OPEN(page)
    await pickFood(page, 0, 0, 'CD1 Food (e2e)')
    await setQty(page, 0, 0, '1')
    await selectRow(page, 0, 0)
    await page.locator('#build-combo-c0').click()
    await page.getByTestId('combo-name').fill('CD1 Combo')
    await page.locator('#row-food-0-c0-add-new').click()
    await page.getByTestId('new-food-calories').fill('123')

    await page.locator('#card-toggle-c0').click()
    await expect(page.getByTestId('combo-name')).toBeHidden()
    await expect(page.getByTestId('new-food-calories')).toBeHidden()

    await page.locator('#card-toggle-c0').click()
    await expect(page.getByTestId('combo-name')).toBeVisible()
    await expect(page.getByTestId('combo-name')).toHaveValue('CD1 Combo')
    await expect(page.getByTestId('new-food-calories')).toHaveValue('123')
  })

  test('the Replace text ticks the box of its own dialog', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CD2')
    await createFood(page, { name: 'CD2 Food (e2e)', macros: PLAIN_MACROS })

    await OPEN(page)
    await page.locator('#new-card').click()
    for (const card of [0, 1]) {
      await expandCard(page, card)
      await pickFood(page, card, 0, 'CD2 Food (e2e)')
      await setQty(page, card, 0, '1')
      await selectRow(page, card, 0)
      await page.locator(`#build-combo-c${card}`).click()
    }

    await page.locator('#card-toggle-c0').click()
    await page.getByText('Replace the 1 selected row with this combo').last().click()
    const box = page.getByTestId('combo-dialog').locator('input[type="checkbox"]')
    await expect(box.nth(1)).toBeChecked()
    await expect(box.nth(0)).not.toBeChecked()
  })

  test('the clear button on a row food empties the row', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'CL1')
    await createFood(page, { name: 'CL1 Food (e2e)', macros: PLAIN_MACROS })

    await OPEN(page)
    await pickFood(page, 0, 0, 'CL1 Food (e2e)')
    await setQty(page, 0, 0, '2')
    await expect(page.getByTestId('row-cal-0-c0')).toHaveText('200')

    await page.getByTestId('row-food-0-c0').locator('.clear-indicator').click()
    await expect(page.getByTestId('row-food-0-c0')).toContainText('Select or search a food')
    await expect(page.getByTestId('row-cal-0-c0')).toHaveText('-')
    await expect(total(page, 0, 'calories')).toHaveText('0')
    await expect(page.getByTestId('food-note-c0')).toContainText('Pick a food for row 1')
  })

  test('a delete that fails on the network says so on a collapsed card', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'DL1')
    const food = await createFood(page, { name: 'DL1 Food (e2e)', macros: PLAIN_MACROS })
    await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner: await createDinner(page, 'DL1 Dinner (e2e)'),
      withGate: false,
      rows: [{ mealSlot: '1', food, qty: 1 }],
    })

    await OPEN(page)
    await selectFromRs(page, 'workspace-member', 'Sam')
    const card = await cardForDinner(page, 'DL1 Dinner (e2e)')
    await expandCard(page, card)
    await page.locator(`#card-toggle-c${card}`).click()
    await expect(cardBody(page, card)).toHaveCount(0)

    await page.route(/\/api\/meal-day-templates\/\d+/, (route) => route.abort())
    await page.locator(`#delete-card-c${card}`).click()
    await page.locator(`#delete-confirm-yes-c${card}`).click()
    await expect(page.getByTestId(`save-error-c${card}`)).toHaveText(
      'Could not delete this template.',
    )
    await expect(page.getByTestId(`card-label-c${card}`)).toContainText('DL1 Dinner (e2e)')
  })

  test('a saved card and the Copy to lists take the saved title', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'TI1')
    await createFood(page, { name: 'TI1 Food (e2e)', macros: PLAIN_MACROS })
    await createDinner(page, 'TI1 First (e2e)')
    await createDinner(page, 'TI1 Second (e2e)')

    await OPEN(page)
    await selectFromRs(page, 'meal-member-c0', 'Sam')
    await selectFromRs(page, 'meal-dinner-c0', 'TI1 First (e2e)')
    await pickFood(page, 0, 0, 'TI1 Food (e2e)')
    await setQty(page, 0, 0, '1')
    await page.locator('#save-day-c0').click()
    await expect(page.getByTestId('card-label-c0')).toContainText('Sam - TI1 First (e2e)')

    await selectFromRs(page, 'meal-dinner-c0', 'TI1 Second (e2e)')
    await page.locator('#save-day-c0').click()
    await expect(page.getByTestId('card-label-c0')).toContainText('Sam - TI1 Second (e2e)')

    // A new card goes on top, so the saved one is now c1.
    await page.locator('#new-card').click()
    await selectRow(page, 0, 0)
    await page.getByTestId('copy-to-c0').locator('.rs__control').click()
    await expect(
      page.locator('.rs__option').filter({ hasText: 'Sam - TI1 Second (e2e)' }),
    ).toBeVisible()
  })

  test('the combo macro panel prices its components, and says so when it cannot', async ({
    page,
  }) => {
    await deleteFixturesByPrefix(page, 'CP1')
    const psyllium = await createFood(page, {
      name: 'CP1 Psyllium (e2e)',
      macros: { calories: 20, protein: 0, carbs: 5, fat: 0, fiber: 10 },
    })
    const bread = await createFood(page, { name: 'CP1 Bread (e2e)', macros: PLAIN_MACROS })
    const combo = await createFood(page, {
      name: 'CP1 Combo (e2e)',
      isCombo: true,
      components: [
        { food: psyllium, qty: 1 },
        { food: bread, qty: 2 },
      ],
    })
    const panel = page.getByTestId('food-macros')
    const url = `${CMS_URL}/admin/collections/foods/${combo}`

    await page.goto(url)
    // Net carbs floor on the combo's total (25 - 10), not per component (0 + 20).
    await expect(panel).toContainText('Calories220')
    await expect(panel).toContainText('Net carbs15')

    // A combo cannot be a component. The save refuses it, so the panel leaves it
    // out rather than price a combo that can never be stored.
    await createFood(page, {
      name: 'CP1 Nested (e2e)',
      isCombo: true,
      components: [{ food: bread, qty: 5 }],
    })
    await page.locator('#field-components__0__food .rs__control').click()
    await page.keyboard.type('CP1 Nested')
    await page.locator('.rs__option').filter({ hasText: 'CP1 Nested (e2e)' }).first().click()
    await expect(panel).toContainText('Calories200')

    const perUnit = '**/api/daily/per-unit**'
    await page.route(perUnit, (route) => route.abort())
    await page.goto(url)
    await expect(panel.getByTestId('food-macros-error')).toBeVisible()
    await page.unroute(perUnit)

    // An answer that leaves a component out cannot be summed either.
    // Asked from the page, as Payload answers a request with neither `Origin` nor
    // `Sec-Fetch-Site` as signed out.
    const answer = await api<Record<string, unknown>>(
      page,
      `/api/daily/per-unit?ids=${psyllium},${bread}`,
    )
    expect(Object.keys(answer).sort()).toEqual([psyllium, bread].map(String).sort())
    const { [String(bread)]: _left, ...partial } = answer
    await page.route(perUnit, (route) => route.fulfill({ json: partial }))
    await page.goto(url)
    await expect(panel.getByTestId('food-macros-error')).toBeVisible()
    await expect(panel).not.toContainText('Calories')
  })

  test('the Duplicate panel names what failed to load and can try again', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'DP1')
    const food = await createFood(page, { name: 'DP1 Food (e2e)', macros: PLAIN_MACROS })
    const dinner = await createDinner(page, 'DP1 Dinner (e2e)')
    const other = await createDinner(page, 'DP1 Other (e2e)')
    const template = await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner,
      withGate: true,
      rows: [{ mealSlot: '1', food, qty: 1 }],
    })

    const users = /\/api\/users\?limit=10/
    await page.route(users, (route) => route.fulfill({ status: 500, body: 'down' }))
    await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)
    const failure = page.getByTestId('duplicate-load-error')
    await expect(failure).toContainText('Could not load the members.')
    await expect(page.getByTestId('duplicate-dinner')).toHaveValue(String(dinner))

    // Trying again fills the gap and keeps the choice made meanwhile.
    await page.getByTestId('duplicate-dinner').selectOption(String(other))
    await page.unroute(users)
    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(failure).toHaveCount(0)
    await expect(page.getByTestId('duplicate-member').locator('option:checked')).toHaveText('Sam')
    await expect(page.getByTestId('duplicate-dinner')).toHaveValue(String(other))

    const source = new RegExp(`/api/meal-day-templates/${template}\\?depth=0`)
    await page.route(source, (route) => route.abort())
    await page.reload()
    await expect(failure).toContainText('Could not load this template.')
    await page.unroute(source)
    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByTestId('duplicate-dinner')).toHaveValue(String(dinner))
    await expect(page.getByTestId('duplicate-with-gate')).toBeChecked()
  })

  test('trying again in the Duplicate panel fills only what was not picked', async ({ page }) => {
    await deleteFixturesByPrefix(page, 'DP2')
    const other = await createDinner(page, 'DP2 Other (e2e)')
    const template = await createTemplate(page, {
      member: await memberId(page, 'Sam'),
      dinner: await createDinner(page, 'DP2 Dinner (e2e)'),
      withGate: true,
    })

    const source = new RegExp(`/api/meal-day-templates/${template}\\?depth=0`)
    await page.route(source, (route) => route.abort())
    await page.goto(`${CMS_URL}/admin/collections/meal-day-templates/${template}`)
    const failure = page.getByTestId('duplicate-load-error')
    await expect(failure).toContainText('Could not load this template.')
    await page.getByTestId('duplicate-dinner').selectOption(String(other))

    await page.unroute(source)
    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByTestId('duplicate-with-gate')).toBeChecked()
    await expect(page.getByTestId('duplicate-member').locator('option:checked')).toHaveText('Sam')
    await expect(page.getByTestId('duplicate-dinner')).toHaveValue(String(other))
  })
})
