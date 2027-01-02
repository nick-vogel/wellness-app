import { expect, test, type Locator, type Page } from '@playwright/test'

import {
  HOOK_TIMEOUT,
  PHONE,
  api,
  enrollAndLand,
  getOwnTrackingMode,
  gotoHydrated,
  provisionOwnDay,
  resetOwnDay,
  setOwnTrackingMode,
  shotDir,
  type TrackingMode,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#52 in the browser: Alex logs a food with just a calorie number,
// repeats it from the recents in one tap, edits it, removes it, and does the
// same in calories mode. The int suite (daily-quick-entry.int.spec.ts) owns the
// exact figures and the server's rules; this spec owns what only a browser can
// see: the "-" macro figures, the exclusion line, the recents, the dialogs, the
// 44 px tap targets, and the fixed totals bar never covering the last control.
//
// It writes only Alex's own day and tracking mode, and puts both back in
// afterAll (contract rules 1, 2 and 4). Its recents assertions name its own
// quick entry, never the whole list (rule 3).

const SHOTS = shotDir('quick-entry')
const LATTE = 'QE Latte'

/** Alex's tracking mode before this spec touched it, restored in afterAll. */
let seededMode: TrackingMode | undefined

const totalsBar = (page: Page) => page.locator('[aria-label="Running totals"]')

const totalCalories = async (page: Page): Promise<number> =>
  Number(await totalsBar(page).getByTestId('total-calories').textContent())

const mealGroup = (page: Page, legend: RegExp) =>
  page.locator('fieldset', { has: page.locator('legend', { hasText: legend }) })

const rowId = async (row: Locator): Promise<string> =>
  ((await row.getAttribute('data-testid')) ?? '').replace(/^\D+/, '')

const expectTapTarget = async (locator: Locator) => {
  const box = await locator.boundingBox()
  expect(box!.height).toBeGreaterThanOrEqual(44)
  expect(box!.width).toBeGreaterThanOrEqual(44)
}

/** Creates one of Alex's quick entries for today through the endpoint the dialog posts to. */
const createQuickEntry = async (
  page: Page,
  body: { calories: number; name: string; mealSlot?: string },
): Promise<number> =>
  (await api<{ id: number }>(page, '/api/daily/quick', {
    method: 'POST',
    body: JSON.stringify(body),
  })).id

/**
 * A tap at the centre of `locator`, landing on whatever is drawn on top there.
 * The page is scrolled to put it mid-screen first, clear of the fixed totals bar.
 */
const tapCentre = async (page: Page, locator: Locator) => {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const box = (await locator.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

/**
 * Whether `target` is drawn whole: inside the viewport, with its own top and
 * bottom edges on top. A box clipped by a scroll area or hidden overflow, or
 * collapsed to nothing, fails.
 */
const isWhollyShown = (target: Locator): Promise<boolean> =>
  target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return false
    if (r.top < 0 || r.bottom > window.innerHeight) return false
    const x = r.left + r.width / 2
    return [r.top + 2, r.bottom - 2].every((y) => {
      const hit = document.elementFromPoint(x, y)
      return hit !== null && (hit === el || el.contains(hit))
    })
  })

/**
 * Scrolls the way a member does, with the wheel at the middle of the screen,
 * until `target` is shown whole. A program can scroll hidden overflow; a
 * finger cannot, so this never calls scrollIntoView.
 */
const expectReachableByScrolling = async (page: Page, target: Locator) => {
  const { width, height } = page.viewportSize()!
  await page.mouse.move(width / 2, height / 2)
  for (let step = 0; step < 60 && !(await isWhollyShown(target)); step++) {
    const box = await target.boundingBox()
    await page.mouse.wheel(0, box && box.y < height / 2 ? -80 : 80)
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
  }
  expect(await isWhollyShown(target), `${target} at ${width} x ${height}`).toBe(true)
}

/** 390 x 844 and 375 x 667 phones, and what an open keyboard leaves of the first. */
const SMALL_SCREENS = [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 390, height: 450 },
]

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  const ctx = await browser.newContext({ viewport: PHONE })
  seededMode = await getOwnTrackingMode(await enrollAndLand(ctx, 'alex@example.com'))
  await ctx.close()
})

// The restore runs here, not as a trailing statement in the test, so a failing
// assertion cannot leak calories mode or quick entries into another spec. The
// day reset removes today's quick entries along with every other row.
test.afterAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  if (!seededMode) return
  const ctx = await browser.newContext({ viewport: PHONE })
  const page = await enrollAndLand(ctx, 'alex@example.com')
  await setOwnTrackingMode(page, seededMode)
  await resetOwnDay(page)
  const restored = await getOwnTrackingMode(page)
  await ctx.close()
  expect(restored).toBe(seededMode)
})

test('a quick entry is added, repeated, edited and removed in a few taps, in both modes', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await provisionOwnDay(alex)
  await alex.evaluate(() => window.localStorage.setItem('wellness.totalsMode', 'eaten'))
  await gotoHydrated(alex, `${SITE_URL}/`)
  const bar = totalsBar(alex)
  await expect(bar.getByText('Eaten so far')).toBeVisible()
  const start = await totalCalories(alex)

  // --- Macros mode: add "QE Latte" 250 into Meal 2 from the Add dialog. ---
  await alex.getByTestId('add-item').click()
  let picker = alex.getByRole('dialog', { name: 'Add an item' })
  await picker.getByRole('combobox').selectOption('2')
  const calories = picker.getByTestId('quick-calories')
  const add = picker.getByTestId('quick-add')
  await expect(add).toBeDisabled()
  await calories.fill('250')
  await picker.getByTestId('quick-name').fill(LATTE)
  for (const control of [calories, picker.getByTestId('quick-name'), add]) {
    await expectTapTarget(control)
  }
  // A fieldset sizes to its content's min width, so the two inputs once pushed
  // the quick-entry box past the dialog's right edge at 390 px.
  const nameBox = (await picker.getByTestId('quick-name').boundingBox())!
  const searchBox = (await picker.getByLabel('Search foods').boundingBox())!
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(searchBox.x + searchBox.width)
  await add.click()
  await expect(picker).toHaveCount(0)

  const latteRow = mealGroup(alex, /^Meal 2$/).locator('[data-testid^="quick-row-"]')
  await expect(latteRow).toHaveCount(1)
  await expect(latteRow).toContainText(LATTE)
  const latteId = await rowId(latteRow)
  await expect(alex.getByTestId(`row-calories-${latteId}`)).toHaveText('250 cal')
  await expect(alex.getByTestId(`row-protein-${latteId}`)).toHaveText('- protein')
  await expect(latteRow.getByRole('checkbox')).toHaveCount(0)
  await expectTapTarget(latteRow.getByRole('button', { name: `Change or remove ${LATTE}` }))

  // The eaten basis holds only the quick entry, so no macro on it is known.
  await expect(bar.getByTestId('total-calories')).toHaveText(String(start + 250))
  await expect(bar.getByTestId('total-protein')).toHaveText('-')
  await expect(bar.getByTestId('compare-protein')).toHaveText('-')
  await expect(bar.getByTestId('macro-exclusion')).toHaveText(
    'Protein, net carbs and fat exclude 1 quick entry',
  )

  // The bar is fixed; the page reserves 9.5rem for it. With the exclusion line
  // showing at 390 px it must fit that, and never cover the last control.
  const barBox = await bar.boundingBox()
  expect(barBox!.height).toBeLessThanOrEqual(9.5 * 16)
  await alex.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  const reset = alex.getByRole('button', { name: 'Reset my day' })
  const resetBox = await reset.boundingBox()
  const barTop = (await bar.boundingBox())!.y
  expect(resetBox!.y + resetBox!.height).toBeLessThanOrEqual(barTop)
  await alex.screenshot({ path: `${SHOTS}/01-quick-entry-in-meal-2.png`, fullPage: true })

  // --- One tap on a recent adds it again, into the dialog's meal. ---
  await alex.getByTestId('add-item').click()
  picker = alex.getByRole('dialog', { name: 'Add an item' })
  const recent = picker.getByRole('button', { name: `Add ${LATTE} 250 cal` })
  await expect(recent).toBeVisible()
  await expectTapTarget(recent)
  await alex.screenshot({ path: `${SHOTS}/02-recents.png` })
  await recent.click()
  await expect(picker).toHaveCount(0)
  await expect(bar.getByTestId('total-calories')).toHaveText(String(start + 500))
  await expect(bar.getByTestId('macro-exclusion')).toHaveText(
    'Protein, net carbs and fat exclude 2 quick entries',
  )

  // --- Tap the row: change it to 300, then remove it. ---
  await latteRow.getByRole('button', { name: `Change or remove ${LATTE}` }).click()
  let dialog = alex.getByRole('dialog', { name: `Quick entry ${LATTE}` })
  await dialog.getByTestId('quick-edit-calories').fill('300')
  for (const id of ['quick-edit-calories', 'quick-edit-name', 'quick-save', 'quick-remove']) {
    await expectTapTarget(dialog.getByTestId(id))
  }
  await dialog.getByTestId('quick-save').click()
  await expect(dialog).toHaveCount(0)
  await expect(bar.getByTestId('total-calories')).toHaveText(String(start + 550))
  await expect(alex.getByTestId(`row-calories-${latteId}`)).toHaveText('300 cal')

  await latteRow.getByRole('button', { name: `Change or remove ${LATTE}` }).click()
  dialog = alex.getByRole('dialog', { name: `Quick entry ${LATTE}` })
  await dialog.getByTestId('quick-remove').click()
  await expect(dialog).toHaveCount(0)
  await expect(latteRow).toHaveCount(0)
  await expect(bar.getByTestId('total-calories')).toHaveText(String(start + 250))

  // --- Calories mode: a nameless 400 lands last in the log. ---
  await setOwnTrackingMode(alex, 'calories')
  await gotoHydrated(alex, `${SITE_URL}/`)
  await alex.getByTestId('add-item').click()
  picker = alex.getByRole('dialog', { name: 'Add an item' })
  await expect(picker.getByRole('combobox')).toHaveCount(0)
  await picker.getByTestId('quick-calories').fill('400')
  await picker.getByTestId('quick-add').click()
  await expect(picker).toHaveCount(0)

  const logRows = alex.locator('[data-testid^="log-row-"]')
  await expect(logRows.last()).toContainText('Quick entry')
  await expect(logRows.last()).toContainText('400')
  const nameless = logRows.last()
  const namelessId = await rowId(nameless)
  await expectTapTarget(nameless.getByRole('button', { name: 'Change or remove Quick entry' }))

  const rowCalories = await alex.locator('[data-testid^="log-calories-"]').allTextContents()
  const sum = rowCalories.reduce((total, text) => total + Number.parseInt(text, 10), 0)
  await expect(bar.getByTestId('total-calories')).toHaveText(String(sum))
  await alex.screenshot({ path: `${SHOTS}/03-calories-log.png`, fullPage: true })

  await nameless.getByRole('button', { name: 'Change or remove Quick entry' }).click()
  dialog = alex.getByRole('dialog', { name: 'Quick entry Quick entry' })
  await expect(dialog.getByTestId('quick-edit-calories')).toHaveValue('400')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)

  // --- Back to macros: the nameless entry sits under "Logged". ---
  await setOwnTrackingMode(alex, 'macros')
  await gotoHydrated(alex, `${SITE_URL}/`)
  await expect(
    mealGroup(alex, /^Logged$/).getByTestId(`quick-row-${namelessId}`),
  ).toContainText('Quick entry')
  await alex.screenshot({ path: `${SHOTS}/04-back-to-macros.png`, fullPage: true })

  await ctx.close()
})

test('the Add dialog keeps its quick entry, search, foods and Cancel reachable on small phones', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await provisionOwnDay(alex)
  // A recent makes the dialog as tall as it gets.
  await createQuickEntry(alex, { calories: 90, name: 'QE Small Screen Tea', mealSlot: '1' })

  for (const screen of SMALL_SCREENS) {
    await alex.setViewportSize(screen)
    await gotoHydrated(alex, `${SITE_URL}/`)

    await alex.getByTestId('add-item').click()
    const picker = alex.getByRole('dialog', { name: 'Add an item' })
    const firstFood = picker.getByRole('list').last().getByRole('button').first()
    await expect(firstFood).toBeAttached()
    // The fast path is at the top, shown before any scrolling (assumption A1).
    expect(
      await isWhollyShown(picker.getByTestId('quick-calories')),
      `calories shown unscrolled at ${screen.width} x ${screen.height}`,
    ).toBe(true)
    for (const target of [
      picker.getByTestId('quick-add'),
      picker.getByRole('button', { name: 'Add QE Small Screen Tea 90 cal' }),
      picker.getByLabel('Search foods'),
      firstFood,
      picker.getByRole('button', { name: 'Cancel' }),
      picker.getByTestId('quick-calories'),
    ]) {
      await expectReachableByScrolling(alex, target)
    }
    await alex.screenshot({ path: `${SHOTS}/05-add-${screen.width}x${screen.height}.png` })
    await picker.getByRole('button', { name: 'Cancel' }).click()
    await expect(picker).toHaveCount(0)

    // Swap shares the picker. It has no quick entry block, and keeps its
    // search, foods, Remove and Cancel reachable too.
    await alex.getByRole('button', { name: /^Swap / }).first().click()
    const swap = alex.getByRole('dialog', { name: /^Swap / })
    const firstSwapFood = swap.getByRole('list').getByRole('button').first()
    await expect(firstSwapFood).toBeAttached()
    expect(
      await isWhollyShown(swap.getByLabel('Search foods')),
      `swap search shown unscrolled at ${screen.width} x ${screen.height}`,
    ).toBe(true)
    for (const target of [
      firstSwapFood,
      swap.getByRole('button', { name: 'Remove from today' }),
      swap.getByRole('button', { name: 'Cancel' }),
      swap.getByLabel('Search foods'),
    ]) {
      await expectReachableByScrolling(alex, target)
    }
    await swap.getByRole('button', { name: 'Cancel' }).click()
    await expect(swap).toHaveCount(0)
  }

  await ctx.close()
})

test('a tap anywhere on a quick row opens it, in both modes', async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await provisionOwnDay(alex)
  const name = 'QE Tap Anywhere'
  const id = await createQuickEntry(alex, { calories: 180, name, mealSlot: '3' })
  const dialog = alex.getByRole('dialog', { name: `Quick entry ${name}` })

  await gotoHydrated(alex, `${SITE_URL}/`)
  const row = alex.getByTestId(`quick-row-${id}`)
  await expect(row.getByRole('button')).toHaveCount(1)
  await expect(row.locator('button button')).toHaveCount(0)
  for (const figure of [`row-calories-${id}`, `row-protein-${id}`, `row-fat-${id}`]) {
    await tapCentre(alex, alex.getByTestId(figure))
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
  }

  await setOwnTrackingMode(alex, 'calories')
  await gotoHydrated(alex, `${SITE_URL}/`)
  const logRow = alex.getByTestId(`log-row-${id}`)
  await expect(alex.getByTestId(`log-calories-${id}`)).toHaveText('180 cal')
  await expect(logRow.getByRole('button')).toHaveCount(2)
  await expect(logRow.locator('button button')).toHaveCount(0)
  await tapCentre(alex, alex.getByTestId(`log-calories-${id}`))
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)

  await ctx.close()
})

test('a failed quick entry action says why inside the open dialog and keeps what was typed', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await provisionOwnDay(alex)
  const teaName = 'QE Refused Tea'
  const teaId = await createQuickEntry(alex, { calories: 120, name: teaName, mealSlot: '1' })
  await gotoHydrated(alex, `${SITE_URL}/`)

  // Each refusal answers 400 with its own message, so a message left over
  // from an earlier step cannot pass for this one. `release` holds a request
  // open, so the cleared message can be seen while a retry is in flight.
  let message = ''
  let release: Promise<void> = Promise.resolve()
  const refuse = (url: string, method: string) =>
    alex.route(url, async (route) => {
      if (route.request().method() !== method) return route.fallback()
      await release
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: message }),
      })
    })
  const expectOnlyInside = async (dialog: Locator, text: string) => {
    await expect(dialog.getByRole('alert')).toHaveText(text)
    await expect(alex.getByText(text)).toHaveCount(1)
    expect(await isWhollyShown(dialog.getByRole('alert'))).toBe(true)
  }

  // Add.
  await refuse('**/api/daily/quick', 'POST')
  message = 'QE add refused'
  await alex.getByTestId('add-item').click()
  let picker = alex.getByRole('dialog', { name: 'Add an item' })
  await picker.getByTestId('quick-calories').fill('250')
  await picker.getByTestId('quick-name').fill('QE Refused Latte')
  await picker.getByTestId('quick-add').click()
  await expectOnlyInside(picker, message)
  await expect(picker.getByTestId('quick-calories')).toHaveValue('250')
  await expect(picker.getByTestId('quick-name')).toHaveValue('QE Refused Latte')

  // A retry clears the message while it is in flight.
  let letGo = () => {}
  release = new Promise((done) => (letGo = done))
  message = 'QE retry refused'
  await picker.getByTestId('quick-add').click()
  await expect(picker.getByRole('alert')).toHaveCount(0)
  letGo()
  await expectOnlyInside(picker, message)
  release = Promise.resolve()

  // One-tap recent.
  message = 'QE recent refused'
  await picker.getByRole('button', { name: `Add ${teaName} 120 cal` }).click()
  await expectOnlyInside(picker, message)

  // Closing clears it.
  await picker.getByRole('button', { name: 'Cancel' }).click()
  await alex.getByTestId('add-item').click()
  picker = alex.getByRole('dialog', { name: 'Add an item' })
  await expect(picker.getByTestId('quick-add')).toBeVisible()
  await expect(alex.getByRole('alert')).toHaveCount(0)

  // A food added from the same dialog.
  await refuse('**/api/daily/add', 'POST')
  message = 'QE food add refused'
  await picker.getByRole('list').last().getByRole('button').first().click()
  const amount = alex.getByRole('dialog', { name: /^Amount for / })
  await amount.getByTestId('amount-input').fill('2')
  await amount.getByTestId('add-confirm').click()
  await expectOnlyInside(amount, message)
  await expect(amount.getByTestId('amount-input')).toHaveValue('2')
  // Back to the list is a fresh start, so the message goes with it.
  await amount.getByRole('button', { name: 'Back' }).click()
  await expect(alex.getByRole('alert')).toHaveCount(0)
  await picker.getByRole('button', { name: 'Cancel' }).click()

  // Edit.
  await refuse('**/api/daily/quick-edit', 'POST')
  message = 'QE edit refused'
  const teaRow = alex.getByTestId(`quick-row-${teaId}`)
  await teaRow.getByRole('button', { name: `Change or remove ${teaName}` }).click()
  let dialog = alex.getByRole('dialog', { name: `Quick entry ${teaName}` })
  await dialog.getByTestId('quick-edit-calories').fill('333')
  await dialog.getByTestId('quick-save').click()
  await expectOnlyInside(dialog, message)
  await expect(dialog.getByTestId('quick-edit-calories')).toHaveValue('333')

  // Remove, from the same open dialog: the retry replaces the edit's message.
  await refuse(`**/api/check-offs/${teaId}?**`, 'DELETE')
  message = 'QE remove refused'
  await dialog.getByTestId('quick-remove').click()
  await expectOnlyInside(dialog, message)

  // Closing clears it.
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await teaRow.getByRole('button', { name: `Change or remove ${teaName}` }).click()
  dialog = alex.getByRole('dialog', { name: `Quick entry ${teaName}` })
  await expect(dialog.getByTestId('quick-save')).toBeVisible()
  await expect(alex.getByRole('alert')).toHaveCount(0)

  // Nothing was written.
  await expect(alex.getByTestId(`row-calories-${teaId}`)).toHaveText('120 cal')
  await alex.unrouteAll()
  await ctx.close()
})
