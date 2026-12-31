import { expect, test, type Page } from '@playwright/test'

import { PHONE, deleteFixturesByPrefix, enrollAndLand, provisionOwnDay } from './helpers'
import { SITE_URL } from './helpers/urls'

// v2 Phase 5 (spec AC 17, 18, 19 amended, 20, 21): barcode label scanning.
//
// WHAT IS AND IS NOT TESTED HERE. The real camera decode is NOT driven in CI: it
// would mean shipping a barcode video fixture and hoping a WASM decode lands
// reliably headless, which tests zxing rather than our behaviour. The decode is
// injected (see lib/barcode.ts's seam) and Open Food Facts is intercepted, so all
// FOUR outcomes are deterministic. The genuinely live scan - a real phone, a real
// packet - is the human acceptance pass.
//
// The four outcomes all land on the SAME form, which is the point: no branch
// dead-ends.

// Every food this spec saves carries a prefix, so a test's teardown deletes its
// own fixtures and nothing else (the independence contract's rule 2). The
// scanned names come from the intercepted Open Food Facts payloads below, so the
// prefixes live in those payloads.
//
// TWO things about these names are load-bearing for AC 7, and neither is
// cosmetic. AC 7's coupling is that the allergen bar one scan test creates
// poisons another scan test's unscoped picker assertion, and the gate that
// proves it (`gate-order`'s test-level pair) can only FAIL if that poisoning is
// really reachable.
//
// 1. A prefix PER TEST, not one for the file. A file-wide prefix would have
//    test 7's teardown delete test 8's bar before test 7 asserted anything, so
//    the pair would pass with the poison removed rather than because the
//    assertion is correctly scoped.
// 2. Names that sort AHEAD of EVERY seeded food. The picker renders
//    `/api/foods?limit=300&depth=0&sort=name`
//    (`apps/site/src/routes/index.tsx:298`) and the unscoped assertion took the
//    FIRST row, so a bar named "Today Allergen Bar" could never BE that row.
//    The alphabetically first seeded food is `2% milk, fairlife, (8oz)`, checked
//    against the database rather than assumed, so these prefixes lead with
//    digits below `2` to sort in front of it. Without that the poisoning the
//    spec describes is simply unreachable, and the pair passes whether the
//    assertion is scoped or not - which is what it had been doing.
//
// Established by mutation, not by reasoning: restore the unscoped assertion and
// the test-level pair FAILS.
const SCAN_PREFIX = '001 '
const PICKER_PREFIX = '007 '
const TODAY_PREFIX = '008 '

/** A seeded food this spec never scans, for the "no chips" assertion in AC 7. */
const UNSCANNED_SEEDED_FOOD = 'Craisins (20g)'

/**
 * The precondition every test in this file has: Alex signed in, holding a
 * generated day, owning no leftover scanned foods of its OWN.
 *
 * All eight tests used to open on `getByRole('checkbox').first()` and none of
 * them generated the day - they inherited it from daily-view, which is the
 * coupling the Jira issue names. The teardown runs BEFORE the provision, since
 * it resets the day as its first act; `alreadyReset` then stops the provision
 * repeating that reset.
 */
const freshDay = async (page: Page, prefix: string): Promise<void> => {
  await deleteFixturesByPrefix(page, prefix, 'meal')
  await provisionOwnDay(page, { alreadyReset: true })
  await page.reload()
  await page.waitForLoadState('networkidle')
}

// THE LOOKUP IS NO LONGER INTERCEPTED HERE (#31, ADR 0001).
//
// The scan posts its barcode to `POST /api/scan` in the cms, which performs the
// lookup. Playwright cannot see a request the cms server makes, so the six
// `page.route('**\/world.openfoodfacts.org/**')` interceptions this file used
// are gone. The products live as fixture files in `tests/fixtures/e2e-scan/`,
// one per barcode, and `playwright.config.ts` points the endpoint at them.
//
// The decode seam is unchanged: `__wellnessDecode__` still injects the barcode,
// so what each test drives is the FIXTURE NAME chosen by the barcode below.
const CRUESLY = '3168930010265' // 001 Cruesly, serving_size "45 g"
const SPARSE = '1111111111111' // 001 Sparse Bar: gluten listed, milk in traces, no fibre
const NO_DATA = '2222222222222' // 001 Unknown Loaf: nothing known about it
const PICKER = '3333333333333' // 007 Picker Bar
const TODAY = '4444444444444' // 008 Today Bar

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
  await freshDay(alex, SCAN_PREFIX)
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  // Deterministic decode + deterministic lookup.
  await alex.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string }).__wellnessDecode__ = code
  }, CRUESLY)
  await alex.reload()
  await alex.waitForLoadState('networkidle')

  await openScan(alex)

  // --- AC 17: the scan prefills a form the member confirms. ---
  const form = alex.getByTestId('new-food-form')
  await expect(form).toBeVisible()
  await expect(alex.getByTestId('food-name')).toHaveValue('001 Cruesly')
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
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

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
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  const requests: { url: string; method: string; hasBody: boolean; bodySize: number }[] = []
  alex.on('request', (req) =>
    requests.push({
      url: req.url(),
      method: req.method(),
      hasBody: Boolean(req.postData()),
      bodySize: req.postData()?.length ?? 0,
    }),
  )
  // RESPONSES too, not just requests. Asserting only the request URL was vacuous:
  // see below.
  const responses: { url: string; status: number }[] = []
  alex.on('response', (res) => responses.push({ url: res.url(), status: res.status() }))

  // NO decode seam here, deliberately. The REAL zxing decoder loads and runs, so
  // its .wasm is really fetched - which is the only way to prove where from. With
  // the seam injected, decodeFrame returns before zxing is ever initialised, no
  // wasm is fetched at all, and a "no jsdelivr" assertion would pass even if the
  // locateFile override were deleted outright. That is the vacuous test this
  // replaces.
  //
  // The fake camera never produces a barcode, so it just decodes forever, which is
  // exactly what we want: the decoder is alive and we can watch its network.
  requests.length = 0
  await openScan(alex)
  await expect(alex.getByTestId('scan-hint')).toBeVisible()

  // Wait for the decoder to actually pull its binary.
  await expect
    .poll(() => requests.filter((r) => /zxing.*\.wasm/i.test(r.url)).length, { timeout: 15_000 })
    .toBeGreaterThan(0)

  // THE ASSERTION THAT MATTERS, and the reason the obvious one is not enough.
  //
  // Checking only that the wasm URL is same-origin PASSES EVEN WITH THE
  // locateFile OVERRIDE DELETED. Under Vite dev, zxing's own default loader also
  // resolves relative to the module URL - so it still asks localhost, 404s, and
  // the decoder is broken while a URL-only assertion goes green. (Mutation-tested:
  // removing the override left the whole suite passing.) The jsdelivr default only
  // bites in the BUILT bundle, which is exactly the regression nobody would catch.
  //
  // So assert the binary actually LOADED. A 404 means the override is gone.
  const wasmResponses = responses.filter((r) => /zxing.*\.wasm/i.test(r.url))
  expect(wasmResponses.length).toBeGreaterThan(0)
  for (const res of wasmResponses) {
    expect(res.status, `the wasm must actually load, not 404: ${res.url}`).toBe(200)
    expect(res.url).toContain(SITE_URL)
    expect(res.url).not.toContain('jsdelivr')
  }
  expect(requests.filter((r) => r.url.includes('jsdelivr'))).toHaveLength(0)

  // AC 20: no image goes ANYWHERE. Frames are decoded on-device, so nothing with
  // a body leaves the page except the app's own day writes and the scan lookup.
  //
  // `/api/scan` IS allowed a body now, and that is the one thing ADR 0001
  // changed here: the barcode goes to our cms instead of straight to Open Food
  // Facts. Its body is a barcode string and never a frame, which is what the
  // assertion below pins.
  const uploads = requests.filter(
    (r) =>
      r.hasBody &&
      (r.method === 'POST' || r.method === 'PUT') &&
      !r.url.includes('/api/daily') &&
      !r.url.includes('/api/scan'),
  )
  expect(uploads).toHaveLength(0)

  // Nothing at all went to our own cms carrying an image.
  expect(requests.filter((r) => r.url.includes('/api/foods') && r.hasBody)).toHaveLength(0)
  for (const scanRequest of requests.filter((r) => r.url.includes('/api/scan'))) {
    // A barcode is tens of bytes. A frame is hundreds of kilobytes, so a size
    // bound is a real check and not a restatement of the URL.
    expect(scanRequest.bodySize).toBeLessThan(200)
  }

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
  await freshDay(alex, SCAN_PREFIX)
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  await alex.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string }).__wellnessDecode__ = code
  }, SPARSE)
  await alex.reload()
  await alex.waitForLoadState('networkidle')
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
  await freshDay(alex, SCAN_PREFIX)
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  await alex.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string }).__wellnessDecode__ = code
  }, SPARSE)
  await alex.reload()
  await alex.waitForLoadState('networkidle')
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
  await freshDay(alex, SCAN_PREFIX)
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  await alex.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string }).__wellnessDecode__ = code
  }, NO_DATA)
  await alex.reload()
  await alex.waitForLoadState('networkidle')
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
  await freshDay(alex, PICKER_PREFIX)
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  await alex.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string }).__wellnessDecode__ = code
  }, PICKER)
  await alex.reload()
  await alex.waitForLoadState('networkidle')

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
  // SCOPED TO ONE NAMED SEEDED FOOD, per the independence contract's rule 3.
  // The old version cleared the search and took the first row that was not THIS
  // test's bar, which quantifies over a list this spec does not own. The very
  // next test scans a SECOND allergen-carrying bar, and that bar also satisfies
  // "not the Picker bar" - so whenever the two ran in the other order this
  // assertion picked up the other test's food and failed. That is AC 7's
  // coupling, and the reason a single scan test was never a valid check.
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
  await freshDay(alex, TODAY_PREFIX)
  await expect(alex.getByRole('checkbox').first()).toBeVisible()

  await alex.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string }).__wellnessDecode__ = code
  }, TODAY)
  await alex.reload()
  await alex.waitForLoadState('networkidle')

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
