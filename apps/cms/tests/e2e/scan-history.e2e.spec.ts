import { expect, test, type Page } from '@playwright/test'

import {
  PHONE,
  api,
  deleteFixturesByPrefix,
  enrollAndLand,
  gotoHydrated,
  primeDecode,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// The scan screen and the shared scan history (#31).
//
// A separate file from `scan.e2e.spec.ts` on purpose. That one drives the "Add
// an item" flow on the daily view, which ends in a food. This one drives `/scan`,
// which ends in a history entry and writes nothing to `foods` at all.
//
// The lookup is served from `tests/fixtures/e2e-scan/`, one file per barcode,
// because the lookup now happens in the cms and Playwright cannot intercept a
// request the server makes. See the seam in `playwright.config.ts`.
//
// WHAT THIS FILE DOES NOT PROVE. It is the ONLY coverage of `apps/site/src/lib/
// scan.ts` and of the heuristic wording in `allergens.tsx`, because `apps/site`
// has no test runner and both vitest configs in `apps/cms` run in node. This
// suite is a LOCAL gate that CI does not run, so a green pull request proves
// none of it. The human step is `pnpm test:e2e` in `apps/cms`, run here before
// the pull request opens.
//
// WHY THIS FILE TEARS DOWN NO SCAN, and why that still satisfies the
// independence contract. `scans` denies delete to everyone (ADR 0001: slice one
// prunes nothing, deliberately), so a spec CANNOT clean up a scan and the
// contract's rule 2 has nothing to act on there. Rule 3 does the work instead:
// every assertion below is scoped to this file's own barcodes, and every history
// locator takes `.first()`, so a rerun against a kept database adds rows without
// making any locator ambiguous. No assertion counts the history or reads its
// first row unscoped.
//
// THE FOOD slice two creates is a different matter: `foods` IS deletable, so the
// one test that saves one provisions delete-then-create per rule 4. Without that
// a rerun would meet its own food from the previous run, the add action would
// already be gone, and the test would report a pass it never earned.

// One barcode per behaviour, each with its own fixture file. Distinct barcodes
// rather than a shared one, so a rerun cannot make one test's history entry the
// thing another test asserts on.
const HISTORY = '5000000000001' // 101 History Bar
const SHARED = '5000000000002' // 102 Shared Bar
const REPEAT = '5000000000003' // 103 Repeat Bar
const HEURISTIC = '5000000000004' // 104 Heuristic Flakes: gluten only in the ingredients
const ADD = '5000000000005' // 105 Add From History Bar, the one test that saves a food
/** The saved food's name starts with this, so the teardown deletes only it. */
const ADD_PREFIX = '105 '
const UNNAMED = '5000000000006' // no product_name, gluten in the tags
const CANCELLED = '5000000000007' // 107 Cancelled Bar
const ONE_LOOKUP = '5000000000008' // 108 One Lookup Bar
// No fixture file, so it is a miss. The duplicate check is what is under test,
// not the product, and a miss still writes the history row the test needs.
const UNANSWERED = '5000000000019'
// No fixture file, which is how Open Food Facts answers an unknown barcode.
const MISSING = '5000000000009'

/** Opens `/scan` with the decode seam primed, and scans once. */
const scanOnce = async (page: Page, barcode: string): Promise<void> => {
  await primeDecode(page, barcode)
  await gotoHydrated(page, `${SITE_URL}/scan`)
  await page.getByTestId('scan-open').click()
  await expect(page.getByTestId('scan-sheet')).toBeVisible()
  await expect(page.getByTestId('scan-result')).toBeVisible()
}

/**
 * Holds every `POST /api/scan` open until `release` is called, and counts them.
 *
 * The gap between the decode and the answer is where Cancel and a camera restart
 * went wrong, and against a fixture lookup it is too short to act in.
 */
const holdLookups = async (page: Page) => {
  let count = 0
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/scan', async (route) => {
    count += 1
    await released
    await route.continue()
  })
  return { count: () => count, release }
}

/** Sends the page to the background or back, as iOS does on an app switch. */
const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)

const cameraIsLive = (page: Page) =>
  page.getByTestId('scan-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject as MediaStream | null
    return stream?.getTracks().some((track) => track.readyState === 'live') ?? false
  })

// A restarted camera decodes the injected barcode within one 125 ms tick, so a
// second lookup shows up well inside this.
const RESTART_WINDOW_MS = 1_500

/** This barcode's newest history entry. Scoped, and `.first()` for a rerun. */
const entryFor = (page: Page, barcode: string) =>
  page.getByTestId('scan-history').locator(`[data-barcode="${barcode}"]`).first()

test('a scan shows the reading, records it, and creates no food', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await scanOnce(alex, HISTORY)

  // The reading, on the result panel. Gluten is in allergens_tags and milk is in
  // traces_tags, so one scan exercises both of the states that must never be
  // reported as each other.
  const result = alex.getByTestId('scan-result')
  await expect(result.getByTestId('scan-result-name')).toContainText('101 History Bar')
  await expect(result.getByTestId('scan-allergen-gluten')).toHaveAttribute(
    'data-status',
    'contains',
  )
  await expect(result.getByTestId('scan-allergen-dairy')).toHaveAttribute('data-status', 'traces')
  // Nothing on this screen ever claims a food is free of anything.
  await expect(result.getByTestId('scan-allergens')).not.toContainText(/free/i)

  // ...and the history now holds it, with the reading recorded at scan time.
  const entry = entryFor(alex, HISTORY)
  await expect(entry).toBeVisible()
  await expect(entry.getByTestId('scan-entry-name')).toContainText('101 History Bar')
  await expect(entry.getByTestId('scan-entry-when')).toContainText('Alex')
  await expect(entry.getByTestId('scan-allergen-gluten')).toHaveAttribute(
    'data-status',
    'contains',
  )

  // THE WHOLE POINT OF THE SCREEN. Checking a packet must not cost a food
  // record for something nobody bought.
  const foods = await api<{ totalDocs: number }>(
    alex,
    `/api/foods?limit=1&depth=0&where[barcode][equals]=${HISTORY}`,
  )
  expect(foods.totalDocs).toBe(0)

  await ctx.close()
})

test('the history shows the OTHER member\'s scan, because the pantry is shared', async ({
  browser,
}) => {
  // A per-member history answers the question half the time: Sam picking up a
  // packet Alex already checked is exactly the repeat this screen prevents.
  const samCtx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const sam = await enrollAndLand(samCtx, 'sam@example.com')
  await scanOnce(sam, SHARED)
  await expect(entryFor(sam, SHARED)).toBeVisible()
  await samCtx.close()

  const alexCtx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(alexCtx, 'alex@example.com')
  await gotoHydrated(alex, `${SITE_URL}/scan`)

  const entry = entryFor(alex, SHARED)
  await expect(entry).toBeVisible()
  await expect(entry.getByTestId('scan-entry-name')).toContainText('102 Shared Bar')
  // The entry says WHO, so Alex knows whether Sam checked the packet.
  await expect(entry.getByTestId('scan-entry-when')).toContainText('Sam')

  await alexCtx.close()
})

test('a repeat scan names the earlier check, which is the question in a shop', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await scanOnce(alex, REPEAT)
  await scanOnce(alex, REPEAT)

  // Deliberately NOT "the first scan reports no earlier check". That assertion
  // is only true on a fresh database, and this suite has to survive a rerun
  // against a kept one. What holds either way is that the SECOND scan names one.
  const previous = alex.getByTestId('scan-result').getByTestId('scan-previous')
  await expect(previous).toBeVisible()
  await expect(previous).toContainText('Alex')

  await ctx.close()
})

test('a contains read off the INGREDIENTS is worded more weakly than a tagged one', async ({
  browser,
}) => {
  // ADR 0001's product shape: empty allergen tags, gluten only in the structured
  // ingredient list. The old rule reported this as gluten absent, which is the
  // wrong free-from claim the four state model exists to prevent.
  //
  // The heuristic that catches it is crude by design and the ADR names a false
  // positive it accepts, so the screen has to say which rule spoke. A member who
  // learns the check overstates stops reading it.
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await scanOnce(alex, HEURISTIC)

  const gluten = alex.getByTestId('scan-result').getByTestId('scan-allergen-gluten')
  await expect(gluten).toHaveAttribute('data-status', 'contains')
  await expect(gluten).toHaveAttribute('data-source', 'ingredients')
  await expect(gluten).toContainText('ingredient list')
  // It must still not read as a free-from claim, and must not read as `absent`.
  await expect(gluten).not.toContainText(/free/i)

  await ctx.close()
})

test('a barcode the database does not have is recorded as a miss, not as free from', async ({
  browser,
}) => {
  // "We looked this up and it is not there" is the single most valuable thing
  // not to repeat in a shop, so a miss gets a history entry too.
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await scanOnce(alex, MISSING)

  const note = alex.getByTestId('scan-result-note')
  await expect(note).toHaveAttribute('data-reason', 'miss')
  await expect(note).toContainText('does not have')
  // No allergen line at all. A product nobody has entered data for must show
  // nothing rather than a reassuring phrase.
  await expect(alex.getByTestId('scan-result').getByTestId('scan-allergens')).toHaveCount(0)

  await expect(entryFor(alex, MISSING)).toBeVisible()

  await ctx.close()
})

test('a product with no name keeps its reading, live and in the history', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await scanOnce(alex, UNNAMED)

  await expect(alex.getByTestId('scan-result-name')).toHaveText(`Product with no name (${UNNAMED})`)

  const entry = entryFor(alex, UNNAMED)
  await expect(entry.getByTestId('scan-entry-name')).toHaveText(`Product with no name (${UNNAMED})`)
  await expect(entry.getByTestId('scan-allergen-gluten')).toHaveAttribute('data-status', 'contains')

  await entry.getByTestId('scan-entry-add').click()
  await expect(alex.getByTestId('food-name')).toHaveValue('')
  await expect(alex.getByTestId('food-calories')).toHaveValue('210')

  await ctx.close()
})

test('Cancel during a lookup cancels, and the late answer opens nothing', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  const lookups = await holdLookups(alex)
  await primeDecode(alex, CANCELLED)
  await gotoHydrated(alex, `${SITE_URL}/scan`)

  await alex.getByTestId('scan-open').click()
  await expect(alex.getByTestId('scan-lookup')).toBeVisible()
  await alex.getByTestId('scan-sheet').getByRole('button', { name: 'Cancel' }).click()
  await expect(alex.getByTestId('scan-sheet')).toHaveCount(0)

  const answered = alex.waitForResponse('**/api/scan')
  lookups.release()
  expect((await answered).status()).toBe(200)
  await alex.waitForTimeout(500)
  await expect(alex.getByTestId('scan-result')).toHaveCount(0)

  await ctx.close()
})

test('leaving the page during a lookup drops the late answer', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  const lookups = await holdLookups(alex)
  await primeDecode(alex, CANCELLED)
  await gotoHydrated(alex, `${SITE_URL}/`)
  await alex.getByRole('link', { name: 'Scan' }).click()
  await alex.getByTestId('scan-open').click()
  await expect(alex.getByTestId('scan-lookup')).toBeVisible()

  // Back, or the edge swipe, takes the sheet away without a Cancel.
  await alex.goBack()
  await expect(alex.getByTestId('scan-sheet')).toHaveCount(0)

  // An answer the page still acted on would reload the history it just left.
  const reloads: string[] = []
  alex.on('request', (request) => {
    if (request.url().includes('/api/scans?')) reloads.push(request.url())
  })
  const answered = alex.waitForResponse('**/api/scan')
  lookups.release()
  expect((await answered).status()).toBe(200)
  await alex.waitForTimeout(500)
  expect(reloads).toEqual([])

  await ctx.close()
})

test('a page render during a lookup does not scan the packet twice', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  const lookups = await holdLookups(alex)

  // The history arriving late is what renders the page under the open sheet.
  let sendHistory = () => {}
  const historyHeld = new Promise<void>((resolve) => {
    sendHistory = resolve
  })
  await alex.route('**/api/scans?**', async (route) => {
    await historyHeld
    await route.continue()
  })
  await primeDecode(alex, ONE_LOOKUP)
  // Not `gotoHydrated`: it waits for the network to go idle, and the held history
  // request keeps it busy. The retried click covers a button not yet hydrated.
  await alex.goto(`${SITE_URL}/scan`)
  await expect(async () => {
    await alex.getByTestId('scan-open').click({ timeout: 1_000 })
    await expect(alex.getByTestId('scan-sheet')).toBeVisible({ timeout: 1_000 })
  }).toPass()

  await expect(alex.getByTestId('scan-lookup')).toBeVisible()
  sendHistory()
  await expect(alex.getByText('Loading...')).toHaveCount(0)
  await alex.waitForTimeout(RESTART_WINDOW_MS)
  expect(lookups.count()).toBe(1)
  await expect(alex.getByTestId('scan-lookup')).toBeVisible()

  lookups.release()
  await expect(alex.getByTestId('scan-result-name')).toContainText('108 One Lookup Bar')
  expect(lookups.count()).toBe(1)

  await ctx.close()
})

test('the camera stops when the app is hidden and restarts on return, but not during a lookup', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  const lookups = await holdLookups(alex)
  await primeDecode(alex, null)
  await gotoHydrated(alex, `${SITE_URL}/scan`)
  await alex.getByTestId('scan-open').click()

  await expect(alex.getByTestId('scan-hint')).toBeVisible()
  await expect.poll(() => cameraIsLive(alex)).toBe(true)
  await setVisibility(alex, 'hidden')
  await expect.poll(() => cameraIsLive(alex)).toBe(false)
  await setVisibility(alex, 'visible')
  await expect.poll(() => cameraIsLive(alex)).toBe(true)

  // The restarted camera decodes, which is what proves it came back scanning.
  await alex.evaluate((code) => {
    ;(globalThis as { __wellnessDecode__?: string | null }).__wellnessDecode__ = code
  }, ONE_LOOKUP)
  await expect(alex.getByTestId('scan-lookup')).toBeVisible()

  await setVisibility(alex, 'hidden')
  await expect.poll(() => cameraIsLive(alex)).toBe(false)
  await setVisibility(alex, 'visible')
  await alex.waitForTimeout(RESTART_WINDOW_MS)
  expect(lookups.count()).toBe(1)
  await expect(alex.getByTestId('scan-lookup')).toBeVisible()

  lookups.release()
  await expect(alex.getByTestId('scan-result-name')).toContainText('108 One Lookup Bar')

  await ctx.close()
})

test('an entry leads to the existing confirm form, and then reads as already added', async ({
  browser,
}) => {
  // Slice two (#32), and the ONLY path by which the scanner writes to `foods`.
  //
  // The point of routing it through the SAME confirm-and-correct form the daily
  // view's scan ends in is that there is one save path: one set of rules about
  // what a food may claim, and one place the member can fix a wrong value before
  // it is saved.
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  // Rule 4: delete-then-create, so a rerun does not inherit its own food and
  // find the add action already gone.
  await deleteFixturesByPrefix(alex, ADD_PREFIX)

  await scanOnce(alex, ADD)

  const entry = entryFor(alex, ADD)
  await expect(entry.getByTestId('scan-entry-add')).toBeVisible()
  await entry.getByTestId('scan-entry-add').click()

  const form = alex.getByTestId('new-food-form')
  await expect(form).toBeVisible()
  await expect(alex.getByTestId('food-name')).toHaveValue('105 Add From History Bar')
  // serving_size "60 g", so the macros are the per-100 g figures scaled by 0.6.
  await expect(alex.getByTestId('food-grams')).toHaveValue('60')
  await expect(alex.getByTestId('food-calories')).toHaveValue('210')
  // The reading RECORDED AT SCAN TIME travels with the entry onto the form,
  // which is what keeps a persisted allergen value sourced rather than typed.
  await expect(form.getByTestId('scan-allergen-gluten')).toHaveAttribute('data-status', 'contains')
  await expect(form.getByTestId('scan-allergen-dairy')).toHaveAttribute('data-status', 'traces')

  await alex.getByTestId('food-save').click()
  await expect(form).toBeHidden()

  // The member STAYS on /scan. Someone standing in a shop is not eating the
  // packet yet, so they are never dropped onto the amount step.
  await expect(alex).toHaveURL(`${SITE_URL}/scan`)
  await expect(entry.getByTestId('scan-entry-known')).toBeVisible()
  // ...and the entry no longer offers to add it a second time.
  await expect(entry.getByTestId('scan-entry-add')).toHaveCount(0)

  // ON A COLD LOAD TOO, which is the case the whole duplicate check exists for.
  // The assertion above only proves the state the save left behind in one page
  // session; this one proves the barcode is recognised by a page that was not
  // there when the food was created.
  await gotoHydrated(alex, `${SITE_URL}/scan`)
  await expect(entryFor(alex, ADD).getByTestId('scan-entry-known')).toBeVisible()
  await expect(entryFor(alex, ADD).getByTestId('scan-entry-add')).toHaveCount(0)

  // The food carries the reading, not a blank one.
  const foods = await api<{ docs: { allergens?: { gluten?: string; dairy?: string } }[] }>(
    alex,
    `/api/foods?limit=1&depth=0&where[barcode][equals]=${ADD}`,
  )
  expect(foods.docs[0]?.allergens?.gluten).toBe('contains')
  expect(foods.docs[0]?.allergens?.dairy).toBe('traces')

  await deleteFixturesByPrefix(alex, ADD_PREFIX)
  await ctx.close()
})

test('an unanswered duplicate check hides the add action rather than guessing', async ({
  browser,
}) => {
  // The failure this pins is a duplicate food, which is what the unique barcode
  // index exists to prevent. If the `foods` check cannot answer, an empty result
  // and a failed request must NOT look the same: treating a failure as "none of
  // these are foods" would offer to add every entry again, including the ones
  // that already have a food.
  //
  // The history itself still renders. It is the part worth reading in a shop,
  // and it does not depend on `foods` at all.
  //
  // The whole-list assertion below is safe under contract rule 3 even though
  // this file does not own the history: with the request aborted, no row of any
  // origin can produce an add action, so another spec's scans cannot break it.
  const ctx = await browser.newContext({ viewport: PHONE, permissions: ['camera'] })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  // Rule 1: provision the state asserted on. A fresh seed has no scans at all,
  // and the empty history renders no entries to assert about.
  await scanOnce(alex, UNANSWERED)

  await alex.route('**/api/foods?**', (route) => route.abort())
  await gotoHydrated(alex, `${SITE_URL}/scan`)

  await expect(alex.getByTestId('scan-history')).toBeVisible()
  await expect(entryFor(alex, UNANSWERED)).toBeVisible()
  await expect(alex.getByTestId('scan-entry-add')).toHaveCount(0)
  await expect(alex.getByTestId('scan-entry-known')).toHaveCount(0)

  await ctx.close()
})
