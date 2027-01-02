import { expect, test, type Page } from '@playwright/test'

import {
  PHONE,
  HOOK_TIMEOUT,
  api,
  createDinner,
  createFood,
  deleteFixturesByPrefix,
  enrollAndLand,
  getOwnMacroTargets,
  gotoHydrated,
  provisionOwnDay,
  resetOwnDay,
  setOwnMacroTargets,
  setOwnTrackingMode,
  shotDir,
  type MacroTargets,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// The daily view walkthrough at a phone-width viewport
// (390px) against the real nutrition seed, and the day page after a target edit.

const SHOTS = shotDir('daily-walkthrough')

/** Every food and dinner this spec creates. Its teardown deletes these and nothing else. */
const PREFIX = 'DV '

const checkedCount = (page: Page) => page.locator('input[type="checkbox"]:checked').count()

/** Checks the first row with calories, and waits for the save to land. */
const checkRowWithCalories = async (page: Page) => {
  const row = page
    .locator('li', { has: page.locator('[data-testid^="row-macros-"]', { hasText: /^[1-9]/ }) })
    .first()
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/api/check-offs/') && res.request().method() === 'PATCH',
    ),
    row.getByRole('checkbox').check(),
  ])
}

/**
 * Alex's seeded macro targets, captured BEFORE any test mutates them.
 *
 * This spec is the only one in the suite that WRITES Alex's `macroTargets`
 * (calorie-mode writes Sam's), and the third test edits them through /account. Reading the expected value in
 * teardown would compare the leftover to itself, which is no check at all - so
 * it is captured here, ahead of every test, and the teardown compares against
 * this.
 */
let seededTargets: MacroTargets | undefined

/**
 * The captured baseline, or a loud failure naming the real cause.
 *
 * `beforeAll` throws when it cannot capture, so a test body can never see this
 * throw. It exists so the type stays honest rather than being asserted away with
 * a `!`. What lets `afterAll` tell "beforeAll never ran" from "the value is
 * wrong" is the `| undefined` on the variable, not this function.
 */
const seeded = (): MacroTargets => {
  if (!seededTargets) {
    throw new Error("daily-view: beforeAll did not capture Alex's macroTargets")
  }
  return seededTargets
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  const ctx = await browser.newContext({ viewport: PHONE })
  const page = await enrollAndLand(ctx, 'alex@example.com')
  const targets = await getOwnMacroTargets(page)
  // Every test here drives the macros day (questions, checkboxes, the plan
  // toggle), and drives it through the UI rather than provisionOwnDay, so it
  // sets both members' tracking mode itself (contract rule 1, wellness#50).
  await setOwnTrackingMode(page, 'macros')
  await ctx.close()
  const samCtx = await browser.newContext({ viewport: PHONE })
  await setOwnTrackingMode(await enrollAndLand(samCtx, 'sam@example.com'), 'macros')
  await samCtx.close()

  if (!targets) {
    throw new Error(
      'daily-view: Alex has no macroTargets to capture, so the AC 9 restore has no baseline. ' +
        'The nutrition seed sets them; this database is not seeded.',
    )
  }
  seededTargets = targets
})

/**
 * Restores Alex's targets, and proves the restore landed (spec AC 9).
 *
 * In `afterAll` rather than as a trailing statement in the third test, where a
 * failing assertion above it would skip the restore and leak an edited target
 * into every later spec and every later run.
 *
 * The restore runs FIRST and unconditionally, so even a failing assertion below
 * leaves the account clean for whatever runs next. The hook establishes its own
 * session because this spec creates and closes a context per test, so none
 * survives to here.
 */
test.afterAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  // Playwright runs afterAll even when beforeAll threw. Without this guard the
  // restore would PATCH `{}` (JSON.stringify drops undefined) and the assertion
  // would fail against `undefined`, burying the real cause under a second,
  // invented failure.
  if (!seededTargets) return

  const ctx = await browser.newContext({ viewport: PHONE })
  const page = await enrollAndLand(ctx, 'alex@example.com')
  await setOwnMacroTargets(page, seededTargets)
  const restored = await getOwnMacroTargets(page)
  await ctx.close()

  expect(restored).toEqual(seededTargets)
})

test('daily walkthrough at phone width: flow, pre-fill, controls, isolation, no-template', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const alexCtx = await browser.newContext({ viewport: PHONE })
  const samCtx = await browser.newContext({ viewport: PHONE })

  // BOTH members' days go back to the reachable baseline before ANY assertion,
  // and Sam is enrolled up here rather than at her own leg below to make that
  // possible: `resetOwnDay` is own-row, so only Sam can reset Sam's day.
  //
  // Alex's first tap depends on it. The dinner list renders "<dinner> <other
  // member>'s pick" once the other member has answered, so a leftover day of
  // Sam's turns "Tacos" into "Tacos Sam's pick" and the exact locator finds nothing.
  const sam = await enrollAndLand(samCtx, 'sam@example.com')
  await resetOwnDay(sam)

  // --- Alex: fresh day asks dinner, then the gate, then renders (AC 10). ---
  const alex = await enrollAndLand(alexCtx, 'alex@example.com')
  // Own fixtures out, own day back to the reachable baseline (a member-days row
  // with null answers and no check-offs), so this test can run twice against one
  // database. The teardown resets the day as its first act, which is what makes
  // the dinner question appear again on the reload below.
  await deleteFixturesByPrefix(alex, PREFIX)
  await alex.reload()
  await alex.waitForLoadState('networkidle')
  await expect(alex.getByRole('heading', { name: "What's for dinner tonight?" })).toBeVisible()
  await alex.screenshot({ path: `${SHOTS}/01-alex-dinner-question.png` })

  await alex.getByRole('button', { name: 'Tacos', exact: true }).click()
  await expect(
    alex.getByRole('heading', { name: 'Did you have Protein oats (48g) today?' }),
  ).toBeVisible()
  await alex.screenshot({ path: `${SHOTS}/02-alex-gate-question.png` })

  // The button text is lowercase in the DOM (CSS capitalize is visual only).
  await alex.getByRole('button', { name: 'yes', exact: true }).click()
  await expect(alex.getByRole('checkbox').first()).toBeVisible()
  await alex.screenshot({ path: `${SHOTS}/03-alex-day.png`, fullPage: true })

  // --- AC 12 controls: real labeled inputs, tap targets >= 44x44 px. ---
  const checkboxes = await alex.getByRole('checkbox').count()
  const labeled = await alex.locator('label:has(input[type="checkbox"])').count()
  expect(checkboxes).toBeGreaterThan(0)
  expect(labeled).toBe(checkboxes)
  for (const label of await alex.locator('label:has(input[type="checkbox"])').all()) {
    const box = await label.boundingBox()
    expect(box, 'label must be visible').not.toBeNull()
    expect(box!.height).toBeGreaterThanOrEqual(44)
    expect(box!.width).toBeGreaterThanOrEqual(44)
  }

  // Totals bar shows all six figures.
  const totalsBar = alex.locator('[aria-label="Running totals"]')
  await expect(totalsBar).toBeVisible()
  // Four figures with full labels (spec AC 4, amended 2026-07-13): raw carbs and
  // fiber are dropped from the display, since they exist to produce net carbs.
  for (const figure of ['Calories', 'Protein', 'Net carbs', 'Fat']) {
    await expect(totalsBar.getByText(figure, { exact: true })).toBeVisible()
  }

  // --- Alex checks his first item. ---
  const alexFirst = alex.getByRole('checkbox').first()
  await alexFirst.check()
  await expect(alexFirst).toBeChecked()

  // --- Sam: second member gets the dinner QUESTION with Alex's pick as a
  //     named SUGGESTION (per-member days AC 5) - not a pre-filled answer -
  //     her gate question starts blank (AC 4), her day generates only on
  //     her own taps, and Alex's check-off did not touch her list. ---
  // Her page has been open since the top of the test, so reload it to pick up
  // the dinner Alex has since chosen.
  await sam.reload()
  await sam.waitForLoadState('networkidle')
  await sam.screenshot({ path: `${SHOTS}/04a-sam-initial.png`, fullPage: true })
  // She IS asked the dinner question, with the suggestion line and the
  // suggested button visually distinct (chip named after Alex).
  await expect(sam.getByRole('heading', { name: "What's for dinner tonight?" })).toBeVisible()
  await expect(sam.getByTestId('dinner-suggestion')).toContainText('Alex picked Tacos')
  const suggestedButton = sam.getByRole('button', { name: /^Tacos Alex's pick$/ })
  await expect(suggestedButton).toBeVisible()
  await expect(suggestedButton).toHaveCSS('border-top-style', 'dashed')
  // A suggestion is not an answer.
  await expect(suggestedButton).toHaveAttribute('aria-pressed', 'false')
  // No rows exist for her yet: the suggestion is informational only.
  await expect(sam.getByRole('checkbox')).toHaveCount(0)
  await sam.screenshot({ path: `${SHOTS}/04b-sam-suggestion.png`, fullPage: true })

  // One tap takes the suggestion; the gate question opens with NEITHER
  // option chosen even though Alex answered his 'yes' earlier.
  await suggestedButton.click()
  await expect(
    sam.getByRole('heading', { name: 'Did you have Protein oats (48g) today?' }),
  ).toBeVisible()
  for (const answer of ['yes', 'no']) {
    await expect(sam.getByRole('button', { name: answer, exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  }
  await sam.screenshot({ path: `${SHOTS}/04c-sam-gate-blank.png` })

  // Her own gate answer completes the pair and generates HER day, unchecked.
  await sam.getByRole('button', { name: 'yes', exact: true }).click()
  await expect(sam.getByRole('checkbox').first()).toBeVisible()
  expect(await checkedCount(sam)).toBe(0)
  await sam.screenshot({ path: `${SHOTS}/04-sam-generated.png`, fullPage: true })

  // The reverse direction too: Sam checks one, Alex's list is unaffected.
  await sam.getByRole('checkbox').first().check()
  await alex.reload()
  await alex.waitForLoadState('networkidle')
  await expect(alex.getByRole('checkbox').first()).toBeChecked() // his own, persisted (AC 12)
  expect(await checkedCount(alex)).toBe(1) // exactly his one check, not Sam's

  // --- No-template state names the dinner and the gate answer (AC 10). ---
  // A dinner that has NO template for either member, created through the
  // admin REST API as a signed-in member (deterministic, seed-independent).
  await createDinner(alex, 'DV Only Dinner (e2e)')
  await alex.getByRole('button', { name: 'Change', exact: true }).nth(1).click()
  await expect(alex.getByRole('button', { pressed: true })).toHaveText('yes')
  await alex.getByRole('button', { name: 'yes', exact: true }).click()
  // The day is back, so the answer's reload cannot close the dinner list.
  await expect(alex.getByRole('checkbox').first()).toBeEnabled()
  await alex.getByRole('button', { name: 'Change' }).first().click()
  await expect(alex.getByRole('button', { pressed: true })).toHaveText('Tacos')
  await alex.getByRole('button', { name: 'DV Only Dinner (e2e)' }).click()
  await expect(alex.getByText('No meal plan exists for you for')).toBeVisible()
  await expect(alex.getByText('DV Only Dinner (e2e)').last()).toBeVisible()
  // Reset stays reachable with ZERO rows. The old guard keyed on rows, which
  // hid the button in exactly the states where reset is the way out.
  await expect(alex.getByRole('button', { name: 'Reset my day' })).toBeVisible()
  await alex.screenshot({ path: `${SHOTS}/05-alex-no-template.png`, fullPage: true })

  // Alex's dinner change is HIS alone: Sam's day is untouched until she
  // changes her own (the incident fix, in the UI).
  await sam.reload()
  await sam.waitForLoadState('networkidle')
  await expect(sam.locator('section', { hasText: 'No meal plan exists' })).toHaveCount(0)
  await expect(sam.locator('section', { hasText: 'Dinner:' }).first()).toContainText('Tacos')
  await expect(sam.getByRole('checkbox').first()).toBeVisible()

  // When Sam changes HER OWN dinner to the template-less one, the marker
  // names the dinner and HER gate answer.
  await sam.getByRole('button', { name: 'Change' }).first().click()
  await sam.getByRole('button', { name: 'DV Only Dinner (e2e)' }).click()
  const samMarker = sam.locator('section', { hasText: 'No meal plan exists' })
  await expect(samMarker).toContainText('DV Only Dinner (e2e)')
  await expect(samMarker).toContainText('Protein oats (48g)')
  await expect(samMarker).toContainText('yes')
  await sam.screenshot({ path: `${SHOTS}/06-sam-no-template.png`, fullPage: true })
  // Back to Tacos for Sam's own day.
  await sam.getByRole('button', { name: 'Change' }).first().click()
  await sam.getByRole('button', { name: 'Tacos', exact: true }).click()
  await expect(sam.getByRole('checkbox').first()).toBeVisible()

  // --- Back to Tacos: Alex's day regenerates on his own next load. ---
  await alex.getByRole('button', { name: 'Change' }).first().click()
  await alex.getByRole('button', { name: 'Tacos', exact: true }).click()
  await expect(alex.getByRole('checkbox').first()).toBeVisible()
  // Alex's checked row survived the round trip (AC 11 in the UI).
  expect(await checkedCount(alex)).toBe(1)

  // --- AC 20 manual gate: swap an item at phone width, watch totals move.
  //     A raisin variant food is created once (admin REST path), then
  //     swapped in for the craisins on Alex's day. ---
  await createFood(alex, {
    name: 'DV Raisins (e2e)',
    macros: { calories: 160, protein: 2, carbs: 42, fat: 0, fiber: 2 },
  })
  // The bar defaults to Eaten (consumed) now, and this row is unchecked, so a
  // swap must be watched in PLANNED mode for the figure to move. Reading the
  // wrong basis here is exactly the mode-aware trap the v2 plan called out.
  await alex.getByTestId('totals-mode-toggle').click()
  await expect(alex.getByText("Today's plan")).toBeVisible()
  const caloriesBefore = Number(await alex.getByTestId('total-calories').textContent())
  await alex.getByRole('button', { name: 'Swap Craisins (20g)' }).click()
  const dialog = alex.getByRole('dialog', { name: 'Swap Craisins (20g)' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Search foods').fill('DV Raisins (e2e)')
  await dialog.getByRole('button', { name: 'DV Raisins (e2e)' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(alex.getByText('DV Raisins (e2e)')).toBeVisible()
  await expect(alex.getByText('Craisins (20g)')).toHaveCount(0)
  // Exact figure assertions live in the int suite; the manual gate here is
  // that the totals MOVE to the new food's live macros.
  const caloriesAfter = Number(await alex.getByTestId('total-calories').textContent())
  expect(caloriesAfter).not.toBe(caloriesBefore)
  await alex.screenshot({ path: `${SHOTS}/08-alex-after-swap.png`, fullPage: true })
  // Back to the default basis for the rest of the walkthrough.
  await alex.getByTestId('totals-mode-toggle').click()
  await expect(alex.getByText('Eaten so far')).toBeVisible()

  // --- AC 12: same member on a second device (fresh browser context,
  //     enrolled via a new link) sees the same server-held state. ---
  const alex2Ctx = await browser.newContext({ viewport: PHONE })
  const alex2 = await enrollAndLand(alex2Ctx, 'alex@example.com')
  await expect(alex2.getByRole('checkbox').first()).toBeVisible()
  expect(await checkedCount(alex2)).toBe(1)
  await alex2.screenshot({ path: `${SHOTS}/07-alex-second-device.png` })
  await alex2Ctx.close()

  await alexCtx.close()
  await samCtx.close()
})

// v2 Phase 2 (spec AC 7, 8, 9): add an off-template item, and open a combo.
test('v2: add an ad-hoc item, and open a combo from its badge', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await deleteFixturesByPrefix(alex, PREFIX)
  await provisionOwnDay(alex)
  await alex.reload()
  await alex.waitForLoadState('networkidle')
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  const consumedCalories = () =>
    alex.getByTestId('total-calories').textContent().then((t) => Number(t))

  // --- Reset my day takes two taps, and it clears what was eaten. ---
  await checkRowWithCalories(alex)
  await expect.poll(consumedCalories).toBeGreaterThan(0)
  await alex.getByRole('button', { name: 'Reset my day' }).click()
  await alex
    .getByRole('button', { name: 'Tap again to reset (removes checks, swaps and quick entries)' })
    .click()
  await expect.poll(consumedCalories).toBe(0)
  expect(await checkedCount(alex)).toBe(0)

  // --- AC 7: add a food that is not in today's template. ---
  const shakeId = await createFood(alex, {
    name: 'DV Shake (e2e)',
    macros: { calories: 250, protein: 30, carbs: 8, fat: 4, fiber: 1 },
  })

  await alex.getByTestId('add-item').click()
  const addDialog = alex.getByRole('dialog', { name: 'Add an item' })
  await expect(addDialog).toBeVisible()
  // The meal slot is chosen HERE, which is what makes an empty slot reachable.
  await addDialog.getByLabel('Meal').selectOption('5')
  await addDialog.getByLabel('Search foods').fill('DV Shake (e2e)')
  await addDialog.getByRole('button', { name: 'DV Shake (e2e)' }).click()
  // v2 phase 4: picking the food now opens an amount step, so an ad-hoc add can
  // be entered in real units. This food has no serving weight, so the unit is
  // servings and there is no g/oz box at all (AC 14).
  const shakeAmount = alex.getByRole('dialog', { name: /Amount for DV Shake/ })
  await expect(shakeAmount).toBeVisible()
  await expect(shakeAmount.getByTestId('amount-unit')).toHaveCount(0)
  await shakeAmount.getByTestId('amount-input').fill('1')
  await shakeAmount.getByTestId('add-confirm').click()
  await expect(shakeAmount).toHaveCount(0)

  const added = alex.getByText('DV Shake (e2e)')
  await expect(added).toBeVisible()
  // It renders with its macros (phase 1's AC 1) and counts once checked. Target
  // the shake's OWN row: rows sort by meal slot, so it is not necessarily last.
  const shakeRow = alex.locator('li', { hasText: 'DV Shake (e2e)' }).first()
  await expect(shakeRow.locator('[data-testid^="row-macros-"]')).toContainText('250 cal')
  await shakeRow.getByRole('checkbox').check()
  await expect.poll(consumedCalories).toBe(250)
  await alex.screenshot({ path: `${SHOTS}/11-v2-added-item.png`, fullPage: true })

  // --- AC 9: the combo badge on a day row opens the combo. ---
  // Build the combo here rather than leaning on the seed: whether Alex's Tacos
  // template happens to contain a combo is not this test's business.
  await createFood(alex, {
    name: 'DV Bowl (e2e)',
    isCombo: true,
    components: [{ food: shakeId, qty: 2 }],
  })

  await alex.reload()
  await alex.waitForLoadState('networkidle')
  await alex.getByTestId('add-item').click()
  const addCombo = alex.getByRole('dialog', { name: 'Add an item' })
  await addCombo.getByLabel('Meal').selectOption('6')
  await addCombo.getByLabel('Search foods').fill('DV Bowl (e2e)')
  await addCombo.getByRole('button', { name: /DV Bowl \(e2e\)/ }).click()
  const bowlAmount = alex.getByRole('dialog', { name: /Amount for DV Bowl/ })
  await bowlAmount.getByTestId('amount-input').fill('1')
  await bowlAmount.getByTestId('add-confirm').click()
  await expect(bowlAmount).toHaveCount(0)

  // Edit the combo for TODAY, so the badge link's rowId is load-bearing: the
  // detail must show THIS member's edited version, not the saved combo. Without
  // an override in play, a link that silently dropped its rowId would still
  // look correct here.
  // The override goes in through the API and not the combo editor: filling its
  // controlled number input and saving in the same tick saves the old value.
  const { rows } = await api<{ rows: { id: number; food: { name: string } }[] }>(
    alex,
    '/api/daily/state',
  )
  const bowlRow = rows.find((r) => r.food?.name === 'DV Bowl (e2e)')!
  await api(alex, `/api/check-offs/${bowlRow.id}`, {
    method: 'PATCH',
    // Today only: 5 shakes instead of the saved 2.
    body: JSON.stringify({ comboOverride: [{ food: shakeId, qty: 5 }] }),
  })

  await alex.reload()
  await alex.waitForLoadState('networkidle')
  // The row's badge says the combo is edited for today, which is the state the
  // detail page must reflect.
  await expect(alex.getByText('combo · edited')).toBeVisible()

  const badge = alex.getByRole('link', { name: /View this combo/ }).first()
  await expect(badge).toBeVisible()
  await badge.click()
  await alex.waitForURL(/\/food\/\d+\?rowId=\d+/)

  // --- AC 8 + AC 9: components, their contributions, the per-unit total, and
  //     the OVERRIDE (this is what proves the rowId survived the link). ---
  await expect(alex.getByTestId('combo-overridden')).toBeVisible()
  await expect(alex.getByTestId('combo-components')).toBeVisible()
  const perUnit = alex.getByTestId('combo-per-unit')
  await expect(perUnit).toContainText('cal')
  await expect(perUnit).toContainText('net')
  // 5 shakes at 250 cal, the edited version, not the saved 2 x 250.
  await expect(perUnit).toContainText('1250 cal')
  await alex.screenshot({ path: `${SHOTS}/12-v2-combo-detail.png`, fullPage: true })

  // Back to the day, state intact (the checked shake is still checked).
  await alex.getByTestId('combo-back').click()
  await alex.waitForURL(`${SITE_URL}/`)
  await expect(alex.locator('li', { hasText: 'DV Shake (e2e)' }).first().getByRole('checkbox')).toBeChecked()

  // --- A plain food's id renders the not-a-combo state, never a blank page. ---
  await gotoHydrated(alex, `${SITE_URL}/food/${shakeId}`)
  await expect(alex.getByTestId('not-a-combo')).toBeVisible()

  await ctx.close()
})

/**
 * What a picker row says and how tall it is the moment it is first in the page,
 * before anything that loads later can add to it. Ask before the picker opens.
 */
const watchFirstRow = async (page: Page, name: string) => {
  const seen = await page.evaluateHandle((name) => {
    const first: { row?: { text: string; height: number } } = {}
    const observer = new MutationObserver(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[role="dialog"] li')].find((li) =>
        li.innerText.includes(name),
      )
      if (!row) return
      observer.disconnect()
      first.row = { text: row.innerText, height: row.offsetHeight }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return first
  }, name)
  return () => seen.evaluate((first) => first.row)
}

// wellness#262: the figures came in a second answer, which grew every row under
// the finger, and the page then kept them until it was reloaded.
test('the Add list opens with its figures, and the next open has the edited ones', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await deleteFixturesByPrefix(alex, PREFIX)
  await provisionOwnDay(alex)
  const macros = { calories: 100, protein: 10, carbs: 5, fat: 2, fiber: 1 }
  const part = await createFood(alex, { name: 'DV Part', macros })
  await createFood(alex, {
    name: 'DV Combo',
    isCombo: true,
    components: [{ food: part, qty: 2 }],
  })
  await gotoHydrated(alex, `${SITE_URL}/`)

  const dialog = alex.getByRole('dialog', { name: 'Add an item' })
  const row = (name: string) => dialog.getByRole('listitem').filter({ hasText: name })
  const first = await watchFirstRow(alex, 'DV Combo')
  await alex.getByTestId('add-item').click()
  await expect(row('DV Combo')).toContainText('200 cal 20P 8NC 4F per serving')
  expect(await first()).toEqual(
    await row('DV Combo').evaluate((li: HTMLElement) => ({
      text: li.innerText,
      height: li.offsetHeight,
    })),
  )

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await api(alex, `/api/foods/${part}`, {
    method: 'PATCH',
    body: JSON.stringify({ macros: { ...macros, calories: 300 } }),
  })
  await alex.getByTestId('add-item').click()
  await expect(row('DV Part')).toContainText('300 cal 10P 4NC 2F per serving')
  await expect(row('DV Combo')).toContainText('600 cal 20P 8NC 4F per serving')
  await ctx.close()
})

// Editable macro targets (Asana 1216565566592280): the /account page edits your
// OWN targets, and the day's target comparisons move with them. The value is
// asymmetric on purpose (not a doubling of anything on screen), so a
// deltas/remaining swap or a sign flip cannot pass by coincidence.
test('editing your targets on /account moves the day comparisons', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await provisionOwnDay(alex)
  await gotoHydrated(alex, `${SITE_URL}/`)
  await checkRowWithCalories(alex)

  await gotoHydrated(alex, `${SITE_URL}/account`)
  const caloriesBox = alex.getByTestId('target-calories')
  await expect(caloriesBox).toBeVisible()
  // The /account box renders the target the API holds. That is ALL this proves,
  // and the distinction matters: `seededTargets` was read from the database by
  // `beforeAll` in THIS invocation, so a target leaked by an EARLIER invocation
  // is already the captured value and this assertion would pass on it.
  //
  // Nothing inside a spec can detect that leak, because a spec cannot see past
  // the process it runs in. `gate-order`'s read-only probe is the detector, and
  // it is the only one: it snapshots after the chain's fresh invocation and
  // compares after every daily-view link.
  await expect(caloriesBox).toHaveValue(String(seeded().calories))

  await caloriesBox.fill('2345')
  await alex.getByTestId('targets-save').click()
  await expect(alex.getByTestId('targets-save')).toHaveText('Saved')

  // The day page compares what was eaten with the new target.
  await gotoHydrated(alex, `${SITE_URL}/`)
  const eaten = Number(await alex.getByTestId('total-calories').textContent())
  expect(eaten).toBeGreaterThan(0)
  await expect(alex.getByTestId('compare-calories')).toHaveText(`${2345 - eaten} left`)

  // A cleared box is an honest "no target": the comparison disappears rather
  // than comparing against zero (which would paint every day as over).
  await gotoHydrated(alex, `${SITE_URL}/account`)
  await caloriesBox.fill('')
  await alex.getByTestId('targets-save').click()
  await expect(alex.getByTestId('targets-save')).toHaveText('Saved')
  // The day page treats a saved zero as no target too, so read what was saved.
  expect((await getOwnMacroTargets(alex))?.calories).toBeNull()
  await gotoHydrated(alex, `${SITE_URL}/`)
  await expect(alex.getByTestId('set-calorie-target')).toBeVisible()
  await expect(alex.getByTestId('total-calories')).toHaveText(String(eaten))
  await expect(alex.getByTestId('compare-calories')).toHaveCount(0)

  // NO restore here. It lives in `test.afterAll`, so it runs even when an
  // assertion above this line throws - which a trailing statement never does.
  // That teardown also asserts the restore landed, against the value captured
  // before any test ran.

  await ctx.close()
})
