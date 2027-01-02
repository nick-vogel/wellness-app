import { expect, test, type Page, type Request } from '@playwright/test'

import {
  PHONE,
  api,
  createFood,
  deleteFixturesByPrefix,
  enrollAndLand,
  primeDecode,
  provisionOwnDay,
} from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// v2 Phase 5 (spec AC 17, 18, 19 amended, 20, 21): barcode label scanning.
//
// WHAT IS AND IS NOT TESTED HERE. The decode is injected (lib/barcode.ts's seam),
// so these tests cover our behaviour and not zxing's. The lookup runs in the cms,
// where Playwright can't intercept it, so playwright.config.ts points it at one
// fixture file per barcode in `tests/fixtures/e2e-scan/`. A real phone scanning a
// real packet is a manual check.
//
// The four outcomes all land on the SAME form, which is the point: no branch
// dead-ends.

// Every food this spec saves carries a prefix, so a test's teardown deletes its
// own fixtures and nothing else (the independence contract's rule 2). The names
// come from the fixture files.
//
// Two things about the prefixes keep `gate-order`'s test-level pair able to fail:
//
// 1. One prefix PER TEST. With a shared one, the picker test's teardown would
//    delete the today test's bar before the picker test asserted anything.
// 2. They sort ahead of every seeded food (the first is `2% milk, fairlife,
//    (8oz)`). The picker lists foods by name, so an assertion that wrongly took
//    its first row would meet the other test's bar.
const SCAN_PREFIX = '001 '
const PICKER_PREFIX = '007 '
const TODAY_PREFIX = '008 '
const KNOWN_PREFIX = '009 '

/** A seeded food this spec never scans. */
const UNSCANNED_SEEDED_FOOD = 'Craisins (20g)'

/**
 * The precondition every test in this file has: Alex signed in, holding a
 * generated day, owning no leftover scanned foods of its OWN. With a `barcode`,
 * the camera decodes to it. Without one, the real decoder runs.
 *
 * The teardown runs BEFORE the provision, since it resets the day as its first
 * act; `alreadyReset` then stops the provision repeating that reset.
 */
const freshDay = async (page: Page, prefix: string, barcode?: string): Promise<void> => {
  await deleteFixturesByPrefix(page, prefix)
  await provisionOwnDay(page, { alreadyReset: true })
  if (barcode !== undefined) await primeDecode(page, barcode)
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('checkbox').first()).toBeVisible()
}

/**
 * Every request from here on that can carry a body, whatever the body is.
 * Selected by METHOD because Playwright reports no post data for a raw Blob,
 * which is how a camera frame would most likely be sent.
 */
const recordWrites = (page: Page): Request[] => {
  const writes: Request[] = []
  page.on('request', (request) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request)
  })
  return writes
}

const CRUESLY = '3168930010265' // 001 Cruesly, serving_size "45 g"
const SPARSE = '1111111111111' // 001 Sparse Bar: gluten listed, milk in traces, no fibre
const NO_DATA = '2222222222222' // 001 Unknown Loaf: nothing known about it
const PICKER = '3333333333333' // 007 Picker Bar
const TODAY = '4444444444444' // 008 Today Bar
const LOOKUP_DOWN = '6666666666666' // Open Food Facts answers 503
const KNOWN = '7777777777777' // no fixture file, so a miss, which still writes its history row

/** Several decodes, at one every 125 ms (ScanSheet.tsx). */
const DECODE_WINDOW_MS = 1_000

const openScan = async (page: Page) => {
  await page.getByTestId('add-item').click()
  await page.getByTestId('scan-food').click()
  await expect(page.getByTestId('scan-sheet')).toBeVisible()
}

test('v2: scan a barcode, confirm the prefill, and use the new food', async ({ browser }) => {
  const ctx = await browser.newContext({
    viewport: PHONE,
    permissions: ['camera'],
  })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, SCAN_PREFIX, CRUESLY)

  const writes = recordWrites(alex)
  await openScan(alex)

  // --- AC 17: the scan prefills a form the member confirms. ---
  const form = alex.getByTestId('new-food-form')
  await expect(form).toBeVisible()
  await expect(alex.getByTestId('food-name')).toHaveValue('001 Cruesly')
  // AC 20 on a scan that decodes: one lookup, and the barcode is all it sends.
  expect(writes.map((r) => ({ url: r.url(), body: r.postData() }))).toEqual([
    { url: `${CMS_URL}/api/scan`, body: JSON.stringify({ barcode: CRUESLY }) },
  ])
  // serving_size "45 g" is BARE - no parentheses. Phase 4's name parser would
  // have dropped it and fallen back to 100 g, which would put 462 cal here.
  await expect(alex.getByTestId('food-grams')).toHaveValue('45')
  await expect(alex.getByTestId('food-calories')).toHaveValue('207.9') // 462 x 0.45
  await expect(alex.getByTestId('food-fiber')).toHaveValue('4.5') // 10 x 0.45

  // The member is the authority: correct a value before saving.
  await alex.getByTestId('food-name').fill('001 Cruesly (edited)')
  await alex.getByTestId('food-save').click()
  await expect(form).toHaveCount(0)

  // --- AC 21, tightened by the auto-add change: saving lands DIRECTLY on the
  //     amount step for the new food. The member scanned it because they are
  //     eating it, so there is no list step to re-find it in. ---
  const amount = alex.getByRole('dialog', { name: /Amount for 001 Cruesly/ })
  await expect(amount).toBeVisible()
  // ...and because the scan supplied a serving weight, it takes GRAMS (phase 4).
  await expect(amount.getByTestId('amount-unit')).toHaveValue('g')
  await amount.getByTestId('amount-input').fill('90')
  await expect(amount.getByTestId('amount-preview')).toHaveText('90 g = 2 servings')
  await amount.getByTestId('add-confirm').click()

  await expect(alex.locator('li', { hasText: '001 Cruesly (edited)' }).first()).toBeVisible()

  await ctx.close()
})

test('v2: camera DENIED explains itself and still lets you add the food', async ({ browser }) => {
  // The permission is NOT granted. This is the outcome a member actually hits by
  // mis-tapping a permission prompt, and the one most likely to be skipped.
  const ctx = await browser.newContext({ viewport: PHONE, permissions: [] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, SCAN_PREFIX)

  await openScan(alex)

  // An explanation, not a broken screen and not a permission nag loop.
  await expect(alex.getByTestId('scan-denied')).toBeVisible()

  // ...and a way forward that always works.
  await alex.getByTestId('scan-manual').click()
  await expect(alex.getByTestId('new-food-form')).toBeVisible()
  await expect(alex.getByTestId('food-name')).toHaveValue('')

  await ctx.close()
})

test('v2: AC 20 - a scan sends no image anywhere, and the wasm is same-origin', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, SCAN_PREFIX)

  const requests: string[] = []
  alex.on('request', (req) => requests.push(req.url()))
  const responses: { url: string; status: number }[] = []
  alex.on('response', (res) => responses.push({ url: res.url(), status: res.status() }))
  const writes = recordWrites(alex)

  // No decode seam here: with it set, decodeFrame returns before zxing starts and
  // no wasm is fetched. The fake camera never shows a barcode, so the decoder runs
  // for as long as the sheet is open.
  await openScan(alex)
  await expect(alex.getByTestId('scan-hint')).toBeVisible()

  const isWasm = (url: string) => /zxing.*\.wasm/i.test(url)
  await expect
    .poll(() => responses.filter((r) => isWasm(r.url)).length, { timeout: 15_000 })
    .toBeGreaterThan(0)

  // The 200 matters as much as the origin. Under Vite dev a wrong wasm URL is
  // still same-origin, and it is a 404. The CDN default shows only in a build.
  for (const res of responses.filter((r) => isWasm(r.url))) {
    expect(res.status, `the wasm must actually load, not 404: ${res.url}`).toBe(200)
    expect(res.url).toContain(SITE_URL)
  }
  expect(requests.filter((url) => url.includes('jsdelivr'))).toEqual([])

  // AC 20: frames are decoded on the device. With the decoder up and no barcode
  // found there is nothing to look up, so nothing that can carry a body leaves.
  await alex.waitForTimeout(DECODE_WINDOW_MS)
  expect(writes.map((r) => `${r.method()} ${r.url()}`)).toEqual([])

  await ctx.close()
})

// A macro Open Food Facts does not have is filled with 0 (Alex, 2026-08-03),
// reversing the earlier leave-it-blank rule. The behaviour that has to hold is
// not "it says 0" - it is that the 0 ARRIVES LABELLED. The old blank box was
// buying one thing worth keeping, which is that a made-up number never passes as
// a measured one, and the flag is what carries that forward.
test('v2: a macro Open Food Facts lacks is prefilled 0 and SAYS it was', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, SCAN_PREFIX, SPARSE)
  await openScan(alex)

  const form = alex.getByTestId('new-food-form')
  await expect(form).toBeVisible()

  // The macros that DO exist are scaled to the 50 g serving as before.
  await expect(alex.getByTestId('food-calories')).toHaveValue('200') // 400 x 0.5
  await expect(alex.getByTestId('food-protein')).toHaveValue('4') // 8 x 0.5

  // The one that does not is 0 rather than empty...
  await expect(alex.getByTestId('food-fiber')).toHaveValue('0')
  // ...and is flagged, both per-field and in a note naming it.
  await expect(alex.getByTestId('food-fiber-zeroed')).toBeVisible()
  await expect(alex.getByTestId('scan-zeroed-note')).toContainText('fiber')

  // Only the missing one is flagged. If the flag appeared on a real reading it
  // would be noise, and noise is how a member learns to ignore it.
  await expect(alex.getByTestId('food-calories-zeroed')).toHaveCount(0)

  // The point of the 0: Save is reachable without typing it by hand. Under the
  // old rule this button was disabled here.
  await expect(alex.getByTestId('food-save')).toBeEnabled()

  // Taking ownership of the number drops the flag - it is no longer ours.
  await alex.getByTestId('food-fiber').fill('2.5')
  await expect(alex.getByTestId('food-fiber-zeroed')).toHaveCount(0)
  await expect(alex.getByTestId('scan-zeroed-note')).toHaveCount(0)

  await ctx.close()
})

// The gluten + dairy check. Three-state, and phrased so that "not listed" can
// never be read as "certified free from".
test('v2: the scan reports gluten and dairy per Open Food Facts, never as a verdict', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, SCAN_PREFIX, SPARSE)
  await openScan(alex)

  await expect(alex.getByTestId('new-food-form')).toBeVisible()

  // Gluten is in allergens_tags: an ingredient.
  const gluten = alex.getByTestId('scan-allergen-gluten')
  await expect(gluten).toHaveAttribute('data-status', 'contains')
  await expect(gluten).toContainText('per Open Food Facts')

  // Milk is in traces_tags only. Reporting that as "contains" overstates, and a
  // check that overstates gets ignored, which costs the reading that matters.
  const dairy = alex.getByTestId('scan-allergen-dairy')
  await expect(dairy).toHaveAttribute('data-status', 'traces')
  await expect(dairy).toContainText('traces')

  // No line anywhere claims the food is free of anything.
  await expect(alex.getByTestId('scan-allergens')).not.toContainText(/free/i)

  await ctx.close()
})

// The scan that has NOTHING to say must say nothing. A "gluten: unknown" line on
// every sparse product trains the member to skim the box that sometimes reads
// "contains gluten", and that is the one line that must never be skimmed.
test('v2: a product with no allergen data shows no allergen box at all', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, SCAN_PREFIX, NO_DATA)
  await openScan(alex)

  await expect(alex.getByTestId('new-food-form')).toBeVisible()
  await expect(alex.getByTestId('scan-allergens')).toHaveCount(0)

  await ctx.close()
})

// The reading has to survive the confirm screen (Alex, 2026-08-03). Seeing
// "contains gluten" once while adding a food is not much use a week later, when
// you are picking it off a list of 114.
test('v2: a scanned food carries its allergens into the picker', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, PICKER_PREFIX, PICKER)

  await openScan(alex)
  await expect(alex.getByTestId('new-food-form')).toBeVisible()
  await alex.getByTestId('food-save').click()

  // Saving lands on the amount step for the new food. Take it through so the
  // picker is reachable again.
  const amount = alex.getByRole('dialog', { name: /Amount for 007 Picker Bar/ })
  await expect(amount).toBeVisible()
  await amount.getByTestId('amount-input').fill('1')
  await amount.getByTestId('add-confirm').click()
  await expect(alex.locator('li', { hasText: '007 Picker Bar' }).first()).toBeVisible()

  // Now browse the food database. The chip must be on the row.
  await alex.getByTestId('add-item').click()
  const picker = alex.getByRole('dialog', { name: /Add an item/i })
  await expect(picker).toBeVisible()
  await picker.getByRole('searchbox', { name: 'Search foods' }).fill('007 Picker Bar')

  const row = picker.locator('li', { hasText: '007 Picker Bar' }).first()
  await expect(row.getByTestId('food-allergen-gluten')).toHaveAttribute('data-status', 'contains')
  await expect(row.getByTestId('food-allergen-dairy')).toHaveAttribute('data-status', 'traces')

  // The chip states the source's silence; it never turns it into a verdict.
  await expect(row.getByTestId('food-allergens')).not.toContainText(/free/i)

  // A food that was never scanned shows no chips at all, which is most of them.
  // Without this the feature could "pass" by rendering a badge on every row.
  //
  // Scoped to one named seeded food (the contract's rule 3): the next test saves
  // another bar with allergens, so "any other row" could be that one.
  await picker.getByRole('searchbox', { name: 'Search foods' }).fill(UNSCANNED_SEEDED_FOOD)
  const unscanned = picker.locator('li', { hasText: UNSCANNED_SEEDED_FOOD }).first()
  await expect(unscanned).toBeVisible()
  await expect(unscanned.getByTestId('food-allergens')).toHaveCount(0)

  await ctx.close()
})

// ...and onto the TODAY view (Alex, 2026-08-03). The picker is where you choose
// a food; the day list is where you look at what you are about to eat.
test('v2: a scanned food shows its allergens on the today row', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, TODAY_PREFIX, TODAY)

  await openScan(alex)
  await expect(alex.getByTestId('new-food-form')).toBeVisible()
  await alex.getByTestId('food-save').click()

  const amount = alex.getByRole('dialog', { name: /Amount for 008 Today Bar/ })
  await expect(amount).toBeVisible()
  await amount.getByTestId('amount-input').fill('1')
  await amount.getByTestId('add-confirm').click()

  // The day list, not the picker.
  const dayRow = alex.locator('li', { hasText: '008 Today Bar' }).first()
  await expect(dayRow).toBeVisible()
  await expect(dayRow.getByTestId('food-allergen-gluten')).toHaveAttribute('data-status', 'contains')
  await expect(dayRow.getByTestId('food-allergen-dairy')).toHaveAttribute('data-status', 'traces')

  // Checking the row off must not retire the warning. "Contains gluten" is just
  // as true after you have eaten it, and hiding it then would be the one moment
  // it mattered most.
  await dayRow.getByRole('checkbox').check()
  await expect(dayRow.getByTestId('food-allergen-gluten')).toBeVisible()

  await ctx.close()
})

// A packet that is already a food (wellness#253). Its food is made here by hand, so
// the amount step can only come from the barcode.
const createKnownFood = (page: Page, barcode: string) =>
  createFood(page, {
    name: `${KNOWN_PREFIX}Known Bar`,
    barcode,
    macros: { calories: 100, protein: 1, carbs: 1, fat: 1, fiber: 0 },
  })

const knownAmount = (page: Page) => page.getByRole('dialog', { name: /Amount for 009 Known Bar/ })

test('a known packet opens its amount step when Open Food Facts is down', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, KNOWN_PREFIX, LOOKUP_DOWN)
  await createKnownFood(alex, LOOKUP_DOWN)

  await openScan(alex)

  await expect(knownAmount(alex)).toBeVisible()

  await ctx.close()
})

test('a known packet does not wait for the lookup, and is still recorded once', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, KNOWN_PREFIX, KNOWN)
  await createKnownFood(alex, KNOWN)
  // Scans can't be deleted, so an earlier run's rows are still here.
  const historyRows = async () =>
    (
      await api<{ totalDocs: number }>(
        alex,
        `/api/scans?limit=1&depth=0&where[barcode][equals]=${KNOWN}`,
      )
    ).totalDocs
  const before = await historyRows()

  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await alex.route('**/api/scan', async (route) => {
    await released
    await route.continue()
  })
  await openScan(alex)
  await expect(knownAmount(alex)).toBeVisible()

  const answered = alex.waitForResponse('**/api/scan')
  release()
  expect((await answered).status()).toBe(200)
  expect(await historyRows()).toBe(before + 1)

  await ctx.close()
})

test('a food added since the list on screen was loaded is found by its barcode', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await freshDay(alex, KNOWN_PREFIX, LOOKUP_DOWN)

  await alex.getByTestId('add-item').click()
  const picker = alex.getByRole('dialog', { name: /Add an item/i })
  await expect(picker.locator('li', { hasText: UNSCANNED_SEEDED_FOOD }).first()).toBeVisible()
  await createKnownFood(alex, LOOKUP_DOWN)
  await alex.getByTestId('scan-food').click()

  await expect(knownAmount(alex)).toBeVisible()

  await ctx.close()
})
