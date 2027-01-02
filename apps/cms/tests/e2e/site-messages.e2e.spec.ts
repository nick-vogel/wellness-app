import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Browser, type BrowserContextOptions, type Page, type Request, type Route } from '@playwright/test'

import {
  HOOK_TIMEOUT,
  PHONE,
  api,
  createFood,
  deleteFixturesByPrefix,
  enrollAndLand,
  getOwnTrackingMode,
  gotoHydrated,
  myUser,
  provisionOwnDay,
  resetOwnDay,
  resetOwnSessionLogs,
  setOwnTrackingMode,
  type TrackingMode,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#133: the pages keep what a member typed and say what really happened
// when a request is slow, late or refused. Only a browser can see any of it, and
// CI does not run this suite.
//
// It writes only Alex's own day, tracking mode and session logs, plus foods that
// carry FIXTURE, and removes them again (contract rules 1, 2 and 4).

const FIXTURE = 'SM133'
const MACROS = { calories: 100, protein: 10, carbs: 5, fat: 2, fiber: 1 }
const HOUSEHOLD_ZONE = 'America/New_York'

/** How long a wrong answer gets to reach the screen before "it did not" counts. */
const SETTLE_MS = 700

type SignedIn = Awaited<ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>>
let signedIn: SignedIn
/** Alex's tracking mode before this spec touched it, restored in afterAll. */
let seededMode: TrackingMode | undefined

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  const ctx = await browser.newContext({ viewport: PHONE })
  const page = await enrollAndLand(ctx, 'alex@example.com')
  seededMode = await getOwnTrackingMode(page)
  signedIn = await ctx.storageState()
  await ctx.close()
})

test.afterAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  if (!seededMode) return
  const page = await openAsAlex(browser, '/')
  await deleteFixturesByPrefix(page, FIXTURE)
  await resetOwnSessionLogs(page)
  await setOwnTrackingMode(page, seededMode)
  await page.context().close()
})

const openAsAlex = async (
  browser: Browser,
  path: string,
  options: BrowserContextOptions = {},
): Promise<Page> => {
  const ctx = await browser.newContext({ viewport: PHONE, storageState: signedIn, ...options })
  const page = await ctx.newPage()
  await gotoHydrated(page, `${SITE_URL}${path}`)
  return page
}

const dayIn = (timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())

/**
 * A zone whose calendar day is not the one in `zone` right now. One is 14 hours
 * ahead of UTC and the other 11 behind, so at any hour one of them differs.
 */
const zoneOnAnotherDay = (zone: string): string =>
  ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((other) => dayIn(other) !== dayIn(zone))!

/** What the browser does when a phone wakes on an open page. */
const wake = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

/** A gate the test opens: a held request waits on `opened`. */
const gate = () => {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

/** Logs a session for Alex with one entry per exercise, by name. */
const logSession = async (
  page: Page,
  entries: Record<string, Record<string, unknown>>,
): Promise<number> => {
  const { id: member } = await myUser(page)
  const { docs } = await api<{ docs: { id: number; name: string }[] }>(
    page,
    '/api/exercises?depth=0&limit=200',
  )
  const { doc } = await api<{ doc: { id: number } }>(page, '/api/session-logs', {
    method: 'POST',
    body: JSON.stringify({
      member,
      entries: Object.entries(entries).map(([name, entry]) => ({
        exercise: docs.find((doc) => doc.name === name)!.id,
        ...entry,
      })),
    }),
  })
  return doc.id
}

/** Picks A Legs on the workouts page and returns its squat card. */
const openLegs = async (page: Page) => {
  await page.getByRole('button', { name: /A week 5x5/ }).click()
  await page.getByRole('button', { name: 'A Legs', exact: true }).click()
  return page.locator('fieldset', { hasText: 'BB Back Squat' })
}

/** Holds each new session's save until the gate opens, then answers it with `answer`. */
const holdSaves = async (page: Page, answer: (route: Route) => Promise<void>) => {
  const held = gate()
  await page.route('**/api/session-logs?**', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held.opened
    await answer(route)
  })
  return held
}

test('a half-filled set blocks the save on both workout pages and is never dropped', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/workouts')
  await resetOwnSessionLogs(page)
  const squat = await openLegs(page)
  const reps = squat.locator('input[inputmode="numeric"]')
  const weight = squat.locator('input[inputmode="decimal"]')
  await reps.nth(0).fill('5')
  await weight.nth(0).fill('100')
  await reps.nth(1).fill('8')

  await page.getByRole('button', { name: 'Save session' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'BB Back Squat set 2 needs both reps and weight (or clear both to drop it).',
  )
  await expect(page.getByRole('alert')).toBeInViewport()
  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(reps.nth(1)).toHaveValue('8')

  // A bodyweight set is logged with a weight of 0.
  await weight.nth(1).fill('0')
  await page.getByRole('button', { name: 'Save session' }).click()
  await expect(page.getByRole('status')).toContainText('Session logged for')
  const { id: member } = await myUser(page)
  const { docs } = await api<{
    docs: { id: number; entries: { sets: { reps: number; weight: number }[] }[] }[]
  }>(page, `/api/session-logs?depth=0&where[member][equals]=${member}`)
  expect(docs).toHaveLength(1)
  expect(docs[0]!.entries[0]!.sets.map((set) => [set.reps, set.weight])).toEqual([
    [5, 100],
    [8, 0],
  ])

  await gotoHydrated(page, `${SITE_URL}/workouts/${docs[0]!.id}`)
  // Enough sets that the top of the page is off screen at Save.
  for (let set = 3; set <= 12; set++) await page.getByRole('button', { name: 'Add a set' }).click()
  await reps.nth(2).fill('6')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'BB Back Squat set 3 needs both reps and weight (or clear both to drop it).',
  )
  await expect(page.getByRole('alert')).toBeInViewport()
  await page.context().close()
})

test('a workout save that fails is reported, whatever was tapped while it was out', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/workouts')
  const squat = await openLegs(page)
  await squat.locator('input[inputmode="numeric"]').first().fill('5')
  await squat.locator('input[inputmode="decimal"]').first().fill('100')
  const held = await holdSaves(page, (route) => route.fulfill({ status: 500, body: '{}' }))
  await page.getByRole('button', { name: 'Save session' }).click()
  // Forced, because Playwright waits for a disabled button and a finger does not.
  await page.getByRole('button', { name: /C week 3x8-12/ }).click({ force: true })
  held.open()
  await expect(page.getByRole('alert')).toHaveText('could not save the session')
  await expect(squat.locator('input[inputmode="numeric"]').first()).toHaveValue('5')
  await expect(page.getByRole('button', { name: 'Save session' })).toBeEnabled()
  await page.context().close()
})

const MAY_BE_SAVED =
  'No answer came back, so this may be saved. Check Logged sessions before you save again.'

/** The cms stores the session, whatever the page is then told. */
const store = (route: Route) =>
  route.fetch({ headers: { ...route.request().headers(), origin: SITE_URL } })

const CORS = {
  'Access-Control-Allow-Origin': SITE_URL,
  'Access-Control-Allow-Credentials': 'true',
}

for (const kind of ['strength', 'cardio'] as const) {
  test(`a stored ${kind} workout whose answer is lost shows as logged, and says to check`, async ({
    browser,
  }) => {
    const page = await openAsAlex(browser, '/workouts')
    await resetOwnSessionLogs(page)
    const strength = kind === 'strength'
    if (strength) {
      const squat = await openLegs(page)
      await squat.locator('input').nth(0).fill('5')
      await squat.locator('input').nth(1).fill('100')
    } else {
      await page.getByRole('button', { name: 'Walk', exact: true }).click()
      await page.getByLabel('Distance (mi)').fill('5')
    }
    const held = await holdSaves(page, async (route) => {
      await store(route)
      await route.abort('connectionreset')
    })
    held.open()
    const save = page.getByRole('button', { name: strength ? 'Save session' : 'Save', exact: true })
    await save.click()
    await expect(page.getByRole('alert')).toHaveText(MAY_BE_SAVED)
    await expect(save).toBeEnabled()
    await expect(page.locator('a[href^="/workouts/"]')).toHaveCount(1)
    await page.context().close()
  })
}

/** Saves 5 miles of Walk, which the cms stores, and has `answer` decide what the page hears. */
const saveWalk = async (
  browser: Browser,
  answer: (route: Route, page: Page) => Promise<void>,
): Promise<Page> => {
  const page = await openAsAlex(browser, '/workouts')
  await resetOwnSessionLogs(page)
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('5')
  const held = await holdSaves(page, async (route) => {
    await store(route)
    await answer(route, page)
  })
  held.open()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  return page
}

test('a lost answer whose reload fails too does not send the member to the old list', async ({
  browser,
}) => {
  const page = await saveWalk(browser, async (route, open) => {
    await open.route('**/api/session-logs?*', (list) => list.abort('internetdisconnected'))
    await route.abort('connectionreset')
  })
  await expect(page.getByRole('alert')).toHaveText(
    'No answer came back, so this may be saved. Reload the page to check before you save again.',
  )
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await page.context().close()
})

test('with no session logged yet, a lost answer names a list that is on the page', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/account')
  await resetOwnSessionLogs(page)
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('5')
  const held = await holdSaves(page, (route) => route.abort('internetdisconnected'))
  held.open()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(MAY_BE_SAVED)
  await expect(page.getByRole('region', { name: 'Logged sessions' })).toContainText(
    'No sessions logged yet.',
  )
  await page.context().close()
})

test('a connection cut while the workout is being stored still ends with it in the list', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/workouts')
  await resetOwnSessionLogs(page)
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('5')
  let storing: Promise<unknown> = Promise.resolve()
  const held = await holdSaves(page, async (route) => {
    storing = store(route)
    await route.abort('connectionreset')
  })
  held.open()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(MAY_BE_SAVED)
  expect(await page.locator('a[href^="/workouts/"]').count()).toBe(1)
  await storing
  await page.context().close()
})

test('a page-load answer that lands after the lost-answer warning changes neither it nor the list', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE, storageState: signedIn })
  const page = await ctx.newPage()
  await gotoHydrated(page, `${SITE_URL}/account`)
  await resetOwnSessionLogs(page)
  const load = gate()
  let loading = true
  let asked = false
  await page.route('**/api/session-logs?*limit=20*', async (route) => {
    const early = loading
    asked = true
    const response = await store(route)
    if (early) await load.opened
    await route.fulfill({ response })
  })
  await page.route('**/api/week-programs?*', async (route) => {
    await load.opened
    await route.abort('connectionreset')
  })
  await page.goto(`${SITE_URL}/workouts`)
  await expect.poll(() => asked).toBe(true)
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('5')
  const held = await holdSaves(page, async (route) => {
    loading = false
    await store(route)
    await route.abort('connectionreset')
  })
  held.open()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const warning = page.getByRole('alert').filter({ hasText: MAY_BE_SAVED })
  await expect(warning).toBeVisible()
  const sessions = page.locator('a[href^="/workouts/"]')
  await expect(sessions).toHaveCount(1)
  load.open()
  await expect(page.getByRole('alert').filter({ hasText: 'Failed to fetch' })).toBeVisible()
  await page.waitForTimeout(SETTLE_MS)
  await expect(warning).toBeVisible()
  await expect(sessions).toHaveCount(1)
  await ctx.close()
})

test("a proxy's error after the workout was stored says it may be saved", async ({ browser }) => {
  const page = await saveWalk(browser, (route) =>
    route.fulfill({ status: 502, headers: CORS, body: 'Bad Gateway' }),
  )
  await expect(page.getByRole('alert')).toHaveText(MAY_BE_SAVED)
  await expect(page.locator('a[href^="/workouts/"]')).toHaveCount(1)
  await page.context().close()
})

test('an answer cut off while it is read says the workout may be saved', async ({ browser }) => {
  // `route.fulfill` cannot cut an answer short, so a small server does.
  const cutOff = createServer((_req, res) => {
    res.writeHead(201, { ...CORS, 'Content-Type': 'application/json', 'Content-Length': '500' })
    res.write('{"doc":{"id":')
    setTimeout(() => res.destroy(), 100)
  })
  await new Promise<void>((resolve) => cutOff.listen(0, '127.0.0.1', resolve))
  const { port } = cutOff.address() as AddressInfo
  const page = await saveWalk(browser, (route) =>
    route.continue({ url: `http://127.0.0.1:${port}/` }),
  )
  await expect(page.getByRole('alert')).toHaveText(MAY_BE_SAVED)
  await expect(page.locator('a[href^="/workouts/"]')).toHaveCount(1)
  await page.context().close()
  cutOff.close()
})

test("one day's unfinished-set error does not show in another day", async ({ browser }) => {
  const page = await openAsAlex(browser, '/workouts')
  const squat = await openLegs(page)
  await squat.locator('input[inputmode="numeric"]').first().fill('5')
  await page.getByRole('button', { name: 'Save session' }).click()
  await expect(page.getByRole('alert')).toContainText('BB Back Squat')
  const days = page.locator('section', { hasText: 'Which day?' }).getByRole('button')
  await days.nth(1).click()
  await expect(squat).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save session' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

for (const kind of ['strength', 'cardio'] as const) {
  test(`what the ${kind} form shows while it saves is what is stored`, async ({ browser }) => {
    const page = await openAsAlex(browser, '/workouts')
    await resetOwnSessionLogs(page)
    const strength = kind === 'strength'
    if (strength) {
      const squat = await openLegs(page)
      await squat.locator('input[inputmode="decimal"]').first().fill('100')
    } else await page.getByRole('button', { name: 'Walk', exact: true }).click()
    const input = strength
      ? page.locator('fieldset', { hasText: 'BB Back Squat' }).locator('input').first()
      : page.getByLabel('Distance (mi)')
    await input.fill('5')
    const held = await holdSaves(page, (route) => route.continue())
    await page.getByRole('button', { name: strength ? 'Save session' : 'Save', exact: true }).click()
    await input.click({ force: true })
    await page.keyboard.type('8')
    const shown = Number(await input.inputValue())
    held.open()
    await expect(page.getByRole('status')).toContainText('Session logged for')
    const { id: member } = await myUser(page)
    const { docs } = await api<{
      docs: { entries: { distance?: number; sets?: { reps: number }[] }[] }[]
    }>(page, `/api/session-logs?depth=0&where[member][equals]=${member}`)
    const entry = docs[0]!.entries[0]!
    expect(strength ? entry.sets![0]!.reps : entry.distance).toBe(shown)
    await page.context().close()
  })
}

test('a last-session answer that arrives late shows under its own exercise only', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/workouts')
  await resetOwnSessionLogs(page)
  await logSession(page, { Walk: { distance: 3.3 } })

  // Lookups asked while `holding` wait for the gate; later ones go through.
  let holding = true
  let held = 0
  let answered = 0
  let late = gate()
  await page.route(/\/api\/session-logs\?.*entries\.exercise/, async (route) => {
    if (!holding) return route.continue()
    const response = await route.fetch()
    held++
    await late.opened
    await route.fulfill({ response })
    answered++
  })
  const releaseLate = async () => {
    late.open()
    await expect.poll(() => answered).toBe(held)
    await page.waitForTimeout(SETTLE_MS)
  }

  const line = page.locator('section', { hasText: 'Quick cardio' }).getByText(/^(Last|No prior)/)
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await expect.poll(() => held).toBe(1)
  holding = false
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(line).toHaveText('No prior session.')
  await releaseLate()
  await expect(line).toHaveText('No prior session.')

  holding = true
  held = 0
  answered = 0
  late = gate()
  await page.getByRole('button', { name: /A week 5x5/ }).click()
  const days = page.locator('section', { hasText: 'Which day?' }).getByRole('button')
  await days.nth(0).click()
  const cards = page.locator('fieldset', { has: page.getByRole('button', { name: 'Add a set' }) })
  await expect.poll(async () => held === (await cards.count()) && held > 0).toBe(true)
  holding = false
  await days.nth(1).click()
  const secondDay = await cards.count()
  await expect(cards.getByText('No prior session.')).toHaveCount(secondDay)
  await releaseLate()
  await expect(cards.getByText('No prior session.')).toHaveCount(secondDay)
  // Picking a day leaves the open cardio line alone.
  await expect(line).toHaveText('No prior session.')

  // An answer read before a session was logged never replaces the one after it.
  holding = true
  held = 0
  answered = 0
  late = gate()
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await expect.poll(() => held).toBe(1)
  holding = false
  await logSession(page, { Walk: { distance: 2 } })
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await expect(line).toHaveText('Last: today - 2 mi')
  await releaseLate()
  await expect(line).toHaveText('Last: today - 2 mi')
  await page.context().close()
})

test('the session page says a session is gone only when it is', async ({ browser }) => {
  const page = await openAsAlex(browser, '/workouts')
  await resetOwnSessionLogs(page)
  const id = await logSession(page, { Walk: { distance: 2 } })
  const gone = page.getByText('This session does not exist (anymore).')
  const refuseReads = (route: Route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, body: '{}' })
      : route.fallback()
  const sessionUrl = `**/api/session-logs/${id}?**`

  await page.route(sessionUrl, refuseReads)
  await gotoHydrated(page, `${SITE_URL}/workouts/${id}`)
  await expect(page.getByRole('alert')).toHaveText('could not load the session')
  await expect(gone).toHaveCount(0)
  await expect(page.getByText('Loading the session...')).toHaveCount(0)

  // A good save whose reload fails keeps the session on screen.
  await page.unroute(sessionUrl)
  await gotoHydrated(page, `${SITE_URL}/workouts/${id}`)
  await page.route(sessionUrl, refuseReads)
  await page.getByLabel('Distance (mi)').fill('2.5')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('alert')).toHaveText('could not load the session')
  await expect(page.getByRole('status')).toHaveText('Session updated.')
  await expect(page.getByLabel('Distance (mi)')).toHaveValue('2.5')

  await gotoHydrated(page, `${SITE_URL}/workouts/99999999`)
  await expect(gone).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

for (const [during, moment] of [
  ['PATCH', 'saves'],
  ['GET', 'reloads after a save'],
] as const) {
  test(`a value typed while a session ${moment} is kept`, async ({ browser }) => {
    const page = await openAsAlex(browser, '/')
    await resetOwnSessionLogs(page)
    const id = await logSession(page, { Walk: { distance: 2 } })
    await gotoHydrated(page, `${SITE_URL}/workouts/${id}`)
    const distance = page.getByLabel('Distance (mi)')
    const save = page.getByRole('button', { name: 'Save changes' })

    const held = { PATCH: gate(), GET: gate() }
    const asked: string[] = []
    let reloaded = false
    await page.route(`**/api/session-logs/${id}**`, async (route) => {
      const method = route.request().method() as 'PATCH' | 'GET'
      asked.push(method)
      await held[method].opened
      await route.continue()
      if (method === 'GET') reloaded = true
    })

    await distance.fill('2.5')
    await save.click()
    await expect.poll(() => asked).toEqual(['PATCH'])
    if (during === 'PATCH') await distance.fill('3')
    held.PATCH.open()
    await expect.poll(() => asked).toEqual(['PATCH', 'GET'])
    if (during === 'GET') await distance.fill('3')
    held.GET.open()
    await expect.poll(() => reloaded).toBe(true)
    await expect(save).toBeEnabled()
    await expect(distance).toHaveValue('3')
    // 2.5 was saved and 3 was not, so the page does not say it is done.
    await expect(page.getByRole('status')).toHaveCount(0)

    await save.click()
    await expect(page.getByRole('status')).toHaveText('Session updated.')
    await expect(save).toBeEnabled()
    await expect(distance).toHaveValue('3')
    await page.context().close()
  })
}

test('a good save whose reload fails says so beside Save, on a long session', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await resetOwnSessionLogs(page)
  const sets = Array.from({ length: 12 }, () => ({ reps: 5, weight: 100 }))
  const id = await logSession(page, { 'BB Back Squat': { sets } })
  await gotoHydrated(page, `${SITE_URL}/workouts/${id}`)
  await page.route(`**/api/session-logs/${id}?**`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, body: '{}' })
      : route.fallback(),
  )
  await page.locator('input[inputmode="numeric"]').last().fill('6')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('alert')).toHaveText('could not load the session')
  await expect(page.getByRole('status')).toHaveText('Session updated.')
  await expect(page.getByRole('status')).toBeInViewport()
  await page.context().close()
})

test('a save that fails does not leave "Session updated." from the one before', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await resetOwnSessionLogs(page)
  const id = await logSession(page, { Walk: { distance: 2 } })
  await gotoHydrated(page, `${SITE_URL}/workouts/${id}`)
  const save = page.getByRole('button', { name: 'Save changes' })
  await save.click()
  await expect(page.getByRole('status')).toHaveText('Session updated.')
  await expect(save).toBeEnabled()
  await page.route(`**/api/session-logs/${id}?**`, (route) =>
    route.fulfill({ status: 500, body: '{}' }),
  )
  await save.click()
  await expect(page.getByRole('alert')).toHaveText('could not save the session')
  await expect(page.getByRole('status')).toHaveCount(0)
  await page.context().close()
})

test('an exercise cleared by a save and still on screen keeps its last session', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await resetOwnSessionLogs(page)
  const id = await logSession(page, {
    'BB Back Squat': { sets: [{ reps: 5, weight: 100 }] },
    Walk: { distance: 2 },
  })
  await gotoHydrated(page, `${SITE_URL}/workouts/${id}`)
  const squat = page.locator('fieldset', { hasText: 'BB Back Squat' })
  await expect(squat.getByText('No prior session.')).toBeVisible()
  const reload = gate()
  let reloads = 0
  await page.route(`**/api/session-logs/${id}?**`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    reloads++
    await reload.opened
    await route.continue()
  })
  await squat.locator('input[inputmode="numeric"]').fill('')
  await squat.locator('input[inputmode="decimal"]').fill('')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => reloads).toBe(1)
  await page.getByLabel('Distance (mi)').fill('3')
  const lookup = page.waitForResponse(/\/api\/session-logs\?.*entries\.exercise/)
  reload.open()
  await lookup
  await page.waitForTimeout(SETTLE_MS)
  await expect(squat.getByText('No prior session.')).toBeVisible()
  await page.context().close()
})

test('the workouts page says so when its sessions or cardio cannot load', async ({ browser }) => {
  const page = await openAsAlex(browser, '/workouts')
  await resetOwnSessionLogs(page)
  await logSession(page, { Walk: { distance: 2 } })
  const refuse = (route: Route) =>
    route.fulfill({ status: 500, body: '{}' })

  await page.route('**/api/session-logs?**', refuse)
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  await expect(page.getByRole('alert')).toHaveText('could not load your logged sessions')
  await page.unroute('**/api/session-logs?**')

  await page.route('**/api/exercises?**', refuse)
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  await expect(page.getByRole('alert')).toHaveText('could not load cardio exercises')
  await page.unroute('**/api/exercises?**')

  // The refresh after a save stays quiet, and the list on screen stays.
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  await page.route('**/api/session-logs?**', (route) =>
    route.request().method() === 'GET' ? refuse(route) : route.fallback(),
  )
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('1')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Session logged for')
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Walk/ })).toHaveCount(1)
  await page.context().close()
})

test("a workout logged now reads today on a phone that is on another day than the household's", async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/', { timezoneId: zoneOnAnotherDay(HOUSEHOLD_ZONE) })
  await resetOwnSessionLogs(page)
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('2')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Session logged for today.')
  const row = page.getByRole('link', { name: /today: Walk/i })
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await expect(page.getByText('Last: today - 2 mi')).toBeVisible()
  await row.click()
  await page.waitForURL(/\/workouts\/\d+/)
  await expect(page.locator('main').getByText('today', { exact: true })).toBeVisible()
  await page.context().close()
})

test("a passkey's date is the phone's day, and the account page hydrates with it", async ({
  browser,
}) => {
  // The site's server formats in this machine's zone, so the phone gets another.
  const phoneZone = zoneOnAnotherDay(Intl.DateTimeFormat().resolvedOptions().timeZone)
  const page = await openAsAlex(browser, '/', { timezoneId: phoneZone })
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))

  await gotoHydrated(page, `${SITE_URL}/account`)
  expect(problems.filter((text) => /hydrat/i.test(text))).toEqual([])
  const added = new Intl.DateTimeFormat('en-US', {
    timeZone: phoneZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date())
  await expect(page.getByLabel('Registered passkeys').locator('li').last()).toContainText(
    `added ${added}`,
  )
  await page.context().close()
})

test("the day page and the workouts page name a workout without getting the member's record", async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await resetOwnSessionLogs(page)
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  const squat = await openLegs(page)
  await squat.locator('input[inputmode="numeric"]').first().fill('5')
  await squat.locator('input[inputmode="decimal"]').first().fill('100')
  await page.getByRole('button', { name: 'Save session' }).click()
  await expect(page.getByRole('status')).toContainText('Session logged for today')

  // Read on the way to the page: once the page moves on, the browser no longer
  // has the answer of the one before.
  const answers: { docs: object[] }[] = []
  await page.route('**/api/session-logs?**', async (route) => {
    const response = await route.fetch()
    answers.push(await response.json())
    await route.fulfill({ response })
  })
  await gotoHydrated(page, `${SITE_URL}/`)
  await expect(page.getByRole('region', { name: "Today's workout" })).toContainText(
    'Workout: A Legs (A week 5x5), 1 exercise logged',
  )
  await gotoHydrated(page, `${SITE_URL}/workouts`)
  await expect(page.getByRole('link', { name: /^today: A Legs *A week 5x5/ })).toBeVisible()
  await openLegs(page)
  await expect(page.getByText('Last: today (A week 5x5) - 5x100 lbs')).toBeVisible()

  await page.unrouteAll({ behavior: 'wait' })

  expect(answers.length).toBeGreaterThanOrEqual(3)
  for (const { docs } of answers) {
    for (const session of docs) expect(session).not.toHaveProperty('member')
  }
  await page.context().close()
})

test('the day page drops its first load error once the day and the dinners are back', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await setOwnTrackingMode(page, 'macros')
  await resetOwnDay(page)
  await page.route('**/api/daily/state', (route) => route.abort())
  await page.route('**/api/dinners?**', (route) => route.abort())
  await gotoHydrated(page, `${SITE_URL}/`)
  await expect(page.getByRole('alert')).toBeVisible()

  // The day is back and the dinners are not: the question has no answers to
  // offer, so the page still says something failed.
  await page.unroute('**/api/daily/state')
  await wake(page)
  await expect(page.getByRole('heading', { name: "What's for dinner tonight?" })).toBeVisible()
  await expect(page.getByRole('alert')).toBeVisible()

  await page.unroute('**/api/dinners?**')
  await wake(page)
  // Not exact: the button also says so when Sam has picked the same dinner.
  const tacos = page.getByRole('button', { name: /^Tacos/ })
  await expect(tacos).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)

  // A refused answer reloads the day too, and that reload must not hide it.
  await page.route('**/api/daily/answers', (route) => route.fulfill({ status: 500, body: '{}' }))
  await tacos.click()
  await expect(page.getByRole('alert')).toHaveText('could not save the answer')
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveText('could not save the answer')
  await page.context().close()
})

/** Leaves a refused action's message on the page, for the next change to replace. */
const refuseReset = async (page: Page) => {
  await page.route('**/api/daily/reset', (route) => route.fulfill({ status: 500, body: '{}' }))
  await page.getByRole('button', { name: 'Reset my day' }).click()
  await page.getByRole('button', { name: /^Tap again to reset/ }).click()
  await expect(page.getByRole('alert')).toHaveText('could not reset your day')
  await page.unroute('**/api/daily/reset')
}

test('a combo edit whose reload fails says so until the day is back', async ({ browser }) => {
  const page = await openAsAlex(browser, '/')
  await deleteFixturesByPrefix(page, FIXTURE)
  await provisionOwnDay(page)
  // No seeded template puts a combo on this day.
  const part = await createFood(page, { name: `${FIXTURE} Part`, macros: MACROS })
  const combo = await createFood(page, {
    name: `${FIXTURE} Combo`,
    isCombo: true,
    components: [{ food: part, qty: 1 }],
  })
  await api(page, '/api/daily/add', {
    method: 'POST',
    body: JSON.stringify({ mealSlot: '1', foodId: combo, amount: 1, unit: 'servings' }),
  })
  await gotoHydrated(page, `${SITE_URL}/`)
  await refuseReset(page)
  const editName = `Edit ${FIXTURE} Combo for today`
  await page.getByRole('button', { name: editName }).click()
  const editor = page.getByRole('dialog', { name: editName })
  await expect(editor.locator('input[type="number"]').first()).toBeVisible()

  await page.route('**/api/daily/state', (route) =>
    route.fulfill({ status: 500, body: '{}' }),
  )
  await editor.getByRole('button', { name: /^Save/ }).click()
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveText('could not load your day')

  await page.unroute('**/api/daily/state')
  await wake(page)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

const DAY_CHANGES: [string, (page: Page) => Promise<void>][] = [
  ['check-off', (page) => page.getByRole('checkbox').first().click()],
  [
    'quick entry',
    async (page) => {
      await page.getByTestId('add-item').click()
      await page.getByTestId('quick-calories').fill('150')
      await page.getByTestId('quick-add').click()
    },
  ],
  [
    'swap',
    async (page) => {
      await page.getByRole('button', { name: /^Swap / }).first().click()
      const swap = page.getByRole('dialog', { name: /^Swap / })
      await swap.getByRole('list').getByRole('button').first().click()
    },
  ],
  [
    'removal',
    async (page) => {
      await page.getByRole('button', { name: /^Swap / }).first().click()
      await page.getByRole('button', { name: 'Remove from today' }).click()
    },
  ],
  [
    'new amount',
    async (page) => {
      await page.getByRole('button', { name: /^Amount for / }).first().click()
      await page.getByTestId('amount-save').click()
    },
  ],
  [
    'dinner answer',
    async (page) => {
      await page.getByRole('button', { name: 'Change' }).first().click()
      await page.getByRole('button', { name: /^Tacos/ }).click()
    },
  ],
  [
    'reset',
    async (page) => {
      await page.getByRole('button', { name: 'Reset my day' }).click()
      await page.getByRole('button', { name: /^Tap again to reset/ }).click()
    },
  ],
]

for (const [change, make] of DAY_CHANGES) {
  test(`a saved ${change} whose reload fails says so until the day is back`, async ({
    browser,
  }) => {
    const page = await openAsAlex(browser, '/')
    await provisionOwnDay(page)
    await gotoHydrated(page, `${SITE_URL}/`)
    await expect(page.getByRole('checkbox').first()).toBeVisible()
    await refuseReset(page)

    await page.route('**/api/daily/state', (route) => route.abort())
    await make(page)
    await expect(page.getByRole('alert')).toHaveText('could not load your day')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: "What's for dinner tonight?" })).toHaveCount(0)

    await page.unroute('**/api/daily/state')
    await wake(page)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.context().close()
  })
}

test('a refused check-off that cannot reload keeps its message until the next tap', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  const box = page.getByRole('checkbox').first()
  await expect(box).not.toBeChecked()
  const refuse = (route: Route) => route.fulfill({ status: 500, body: '{}' })
  await page.route('**/api/check-offs/*', refuse)
  await page.route('**/api/daily/state', refuse)
  await box.click()
  await expect(page.getByRole('alert')).toHaveText('could not sync your check-off')

  await page.unroute('**/api/daily/state')
  await wake(page)
  await expect(box).not.toBeChecked()
  await expect(page.getByRole('alert')).toHaveText('could not sync your check-off')

  await page.unroute('**/api/check-offs/*')
  await box.click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(box).toBeChecked()
  await page.context().close()
})

test('a refused check-off says so when a wake overtakes its reload and fails', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  const box = page.getByRole('checkbox').first()
  await expect(box).toBeVisible()
  await page.route('**/api/check-offs/*', (route) => route.fulfill({ status: 500, body: '{}' }))
  let asked = 0
  let rolledBack = false
  const rollback = gate()
  await page.route('**/api/daily/state', async (route) => {
    if (++asked > 1) return route.fulfill({ status: 500, body: '{}' })
    const response = await route.fetch()
    await rollback.opened
    await route.fulfill({ response })
    rolledBack = true
  })
  await box.click()
  await expect.poll(() => asked).toBe(1)
  await wake(page)
  await expect.poll(() => asked).toBe(2)
  rollback.open()
  await expect.poll(() => rolledBack).toBe(true)
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveText('could not load your day')
  await page.context().close()
})

test('a reload the member waits on reports its failure when a wake overtakes it', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  await expect(page.getByRole('checkbox').first()).toBeVisible()

  let asked = 0
  let held = Promise.resolve()
  await page.route('**/api/daily/state', async (route) => {
    asked++
    await held
    await route.fulfill({ status: 500, body: '{}' })
  })
  // A wake that fails on its own says nothing: the day on screen is good.
  await wake(page)
  await expect.poll(() => asked).toBe(1)
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveCount(0)

  const both = gate()
  held = both.opened
  await page.getByTestId('add-item').click()
  await page.getByTestId('quick-calories').fill('150')
  await page.getByTestId('quick-add').click()
  await expect.poll(() => asked).toBe(2)
  await wake(page)
  await expect.poll(() => asked).toBe(3)
  both.open()
  await expect(page.getByRole('alert')).toHaveText('could not load your day')

  await page.unroute('**/api/daily/state')
  await wake(page)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

test('only the newest food list request decides the list and its error', async ({ browser }) => {
  const page = await openAsAlex(browser, '/')
  await deleteFixturesByPrefix(page, FIXTURE)
  await provisionOwnDay(page)
  await createFood(page, { name: `${FIXTURE} Part`, macros: MACROS })
  await gotoHydrated(page, `${SITE_URL}/`)

  // Each food list request takes the next plan, and goes through without one.
  const plans: { fails: boolean; until: Promise<void> }[] = []
  let asked = 0
  let answered = 0
  await page.route('**/api/foods?**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    asked++
    const plan = plans.shift()
    const response = plan?.fails ? { status: 500, body: '{}' } : { response: await route.fetch() }
    await plan?.until
    await route.fulfill(response)
    answered++
  })
  const now = Promise.resolve()
  const picker = page.getByRole('dialog', { name: 'Add an item' })
  const cancel = picker.getByRole('button', { name: 'Cancel' })
  const part = { label: `${FIXTURE} Part` }
  const makeCombo = async (name: string) => {
    await page.getByTestId('new-combo').click()
    await page.getByTestId('combo-name').fill(`${FIXTURE} ${name}`)
    await page.getByTestId('combo-food-0').selectOption(part)
    await page.getByTestId('combo-save').click()
  }

  const swap = page.getByRole('dialog', { name: /^Swap / })

  // The first list lands after a newer request failed: there is nothing else to show.
  const first = gate()
  plans.push({ fails: false, until: first.opened }, { fails: true, until: now })
  await page.getByTestId('add-item').click()
  await expect.poll(() => asked).toBe(1)
  await cancel.click()
  await page.getByRole('button', { name: /^Swap / }).first().click()
  await expect(page.getByRole('alert')).toHaveText('could not load foods')
  first.open()
  await expect(swap.getByRole('button', { name: `${FIXTURE} Part` })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveText('could not load foods')
  await swap.getByRole('button', { name: 'Cancel' }).click()
  await page.getByTestId('add-item').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await cancel.click()
  await refuseReset(page)

  // The list asked for before the combo was saved lands after the reload fails.
  const early = gate()
  plans.push({ fails: false, until: early.opened }, { fails: true, until: now })
  await page.getByTestId('add-item').click()
  await expect.poll(() => asked).toBe(4)
  await makeCombo('First')
  await expect(page.getByRole('alert')).toHaveText('could not load foods')
  await expect.poll(() => answered).toBe(4)
  early.open()
  await expect.poll(() => answered).toBe(5)
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveText('could not load foods')
  await cancel.click()

  // A reload that fails late says nothing once a newer list is on screen.
  const late = gate()
  plans.push({ fails: false, until: now }, { fails: true, until: late.opened })
  await page.getByTestId('add-item').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await makeCombo('Second')
  await expect.poll(() => asked).toBe(7)
  await page.getByRole('button', { name: /^Swap / }).first().click()
  await expect(swap.getByRole('button', { name: `${FIXTURE} Second` })).toBeVisible()
  late.open()
  await expect.poll(() => answered).toBe(8)
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

test('a food list that fails after a new combo says so until a list loads', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await deleteFixturesByPrefix(page, FIXTURE)
  await provisionOwnDay(page)
  await createFood(page, { name: `${FIXTURE} Part`, macros: MACROS })
  await gotoHydrated(page, `${SITE_URL}/`)
  await page.getByTestId('add-item').click()
  await page.getByTestId('new-combo').click()
  await page.getByTestId('combo-name').fill(`${FIXTURE} New Combo`)
  await page.getByTestId('combo-food-0').selectOption({ label: `${FIXTURE} Part` })

  await page.route('**/api/foods?**', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, body: '{}' })
      : route.fallback(),
  )
  await page.getByTestId('combo-save').click()
  const picker = page.getByRole('dialog', { name: 'Add an item' })
  await expect(picker.getByRole('alert')).toHaveText('could not load foods')
  await expect(page.getByRole('alert')).toHaveCount(1)
  // The list on screen is from before the combo, so it cannot say there is none.
  await expect(picker.getByRole('button', { name: `${FIXTURE} Part` })).toBeVisible()
  await picker.getByLabel('Search foods').fill(`${FIXTURE} New Combo`)
  await expect(picker.getByRole('button', { name: `${FIXTURE} Part` })).toHaveCount(0)
  await expect(picker.getByText('No foods match.')).toHaveCount(0)

  await page.unroute('**/api/foods?**')
  await picker.getByRole('button', { name: 'Cancel' }).click()
  await page.getByTestId('add-item').click()
  await picker.getByLabel('Search foods').fill(FIXTURE)
  await expect(picker.getByRole('button', { name: `${FIXTURE} New Combo` })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

test('a picker says the list is loading until it arrives, and only then that no food matches', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  const list = gate()
  await page.route('**/api/foods?**', async (route) => {
    await list.opened
    await route.continue()
  })
  const noMatch = 'No foods match.'

  const swap = page.getByRole('dialog', { name: /^Swap / })
  await page.getByRole('button', { name: /^Swap / }).first().click()
  await expect(swap.getByRole('status')).toHaveText('Loading foods...')
  await expect(swap.getByText(noMatch)).toHaveCount(0)
  await swap.getByRole('button', { name: 'Cancel' }).click()

  const picker = page.getByRole('dialog', { name: 'Add an item' })
  await page.getByTestId('add-item').click()
  await picker.getByLabel('Search foods').fill('no food has this name')
  await expect(picker.getByRole('status')).toHaveText('Loading foods...')
  await expect(picker.getByText(noMatch)).toHaveCount(0)

  list.open()
  await expect(picker.getByText(noMatch)).toBeVisible()
  await expect(picker.getByRole('status')).toHaveCount(0)
  await page.context().close()
})

test('a first food list that fails says so in Swap, then on the page once Swap closes', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  await page.route('**/api/foods?**', (route) => route.abort())
  await page.getByRole('button', { name: /^Swap / }).first().click()
  const swap = page.getByRole('dialog', { name: /^Swap / })
  await expect(swap.getByRole('alert')).toHaveText('could not load foods')
  await expect(page.getByRole('alert')).toHaveCount(1)
  await expect(swap.getByRole('status')).toHaveCount(0)
  await swap.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('alert')).toHaveText('could not load foods')
  await page.context().close()
})

test('a failed swap or remove says so in the Swap dialog, ahead of a failed food list', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await deleteFixturesByPrefix(page, FIXTURE)
  await provisionOwnDay(page)
  await createFood(page, { name: `${FIXTURE} Part`, macros: MACROS })
  await gotoHydrated(page, `${SITE_URL}/`)
  await page.getByTestId('add-item').click()
  await page.getByTestId('new-combo').click()
  await page.getByTestId('combo-name').fill(`${FIXTURE} New Combo`)
  await page.getByTestId('combo-food-0').selectOption({ label: `${FIXTURE} Part` })
  await page.route('**/api/foods?**', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, body: '{}' })
      : route.fallback(),
  )
  await page.getByTestId('combo-save').click()
  const picker = page.getByRole('dialog', { name: 'Add an item' })
  await expect(picker.getByRole('alert')).toHaveText('could not load foods')
  await picker.getByRole('button', { name: 'Cancel' }).click()

  const refuse = (route: Route) => route.fulfill({ status: 500, body: '{}' })
  await page.route('**/api/daily/swap', refuse)
  await page.route('**/api/check-offs/*', refuse)
  const swap = page.getByRole('dialog', { name: /^Swap / })
  const swapButtons = page.getByRole('button', { name: /^Swap / })
  await swapButtons.first().click()
  await expect(swap.getByRole('alert')).toHaveText('could not load foods')
  await swap.getByRole('button', { name: `${FIXTURE} Part` }).click()
  await expect(swap.getByRole('alert')).toHaveText('could not swap the item')
  await expect(page.getByRole('alert')).toHaveCount(1)
  await swap.getByRole('button', { name: 'Remove from today' }).click()
  await expect(swap.getByRole('alert')).toHaveText('could not remove the item')
  await expect(page.getByRole('alert')).toHaveCount(1)

  await swap.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('alert')).toHaveText('could not load foods')
  await swapButtons.nth(1).click()
  await expect(swap.getByRole('alert')).toHaveText('could not load foods')
  await page.context().close()
})

test('an add that fails after its dialog closed says so on the page, and not in the next dialog', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  const answer = gate()
  let asked = false
  await page.route('**/api/daily/quick', async (route) => {
    asked = true
    await answer.opened
    await route.fulfill({ status: 500, body: '{}' })
  })
  const picker = page.getByRole('dialog', { name: 'Add an item' })
  await page.getByTestId('add-item').click()
  await page.getByTestId('quick-calories').fill('150')
  await page.getByTestId('quick-add').click()
  await expect.poll(() => asked).toBe(true)
  await picker.getByRole('button', { name: 'Cancel' }).click()
  answer.open()
  await expect(page.getByRole('alert')).toHaveText('could not add the quick entry')
  await page.getByTestId('add-item').click()
  await expect(picker).toBeVisible()
  await expect(picker.getByRole('alert')).toHaveCount(0)

  // The next try's own error takes the place of the one on the page.
  await page.getByTestId('quick-calories').fill('150')
  await page.getByTestId('quick-add').click()
  await expect(picker.getByRole('alert')).toHaveText('could not add the quick entry')
  await expect(page.getByRole('alert')).toHaveCount(1)
  await page.context().close()
})

test('an add that lands after its dialog closed leaves the next dialog open', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  const answer = gate()
  let asked = false
  await page.route('**/api/daily/quick', async (route) => {
    asked = true
    await answer.opened
    await route.continue()
  })
  const picker = page.getByRole('dialog', { name: 'Add an item' })
  await page.getByTestId('add-item').click()
  await page.getByTestId('quick-calories').fill('150')
  await page.getByTestId('quick-add').click()
  await expect.poll(() => asked).toBe(true)
  await picker.getByRole('button', { name: 'Cancel' }).click()

  await page.getByTestId('add-item').click()
  const search = picker.getByLabel('Search foods')
  await search.fill('typed for the next one')
  answer.open()
  await expect(page.getByTestId('total-calories')).toHaveText('150')
  await expect(search).toHaveValue('typed for the next one')
  await page.context().close()
})

test('a picker shows its list at once, then the foods added since, and keeps the search', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await deleteFixturesByPrefix(page, FIXTURE)
  await provisionOwnDay(page)
  const foods = '**/api/foods?**'

  // No list to show yet, so a failed load is worth saying.
  await page.route(foods, (route) => route.abort())
  await gotoHydrated(page, `${SITE_URL}/`)
  const picker = page.getByRole('dialog', { name: 'Add an item' })
  const cancel = picker.getByRole('button', { name: 'Cancel' })
  await page.getByTestId('add-item').click()
  await expect(picker.getByRole('alert')).toHaveText('could not load foods')
  await page.unroute(foods)

  await cancel.click()
  await page.getByTestId('add-item').click()
  const items = picker.getByRole('list').last().getByRole('button')
  await expect(items.first()).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await cancel.click()

  await createFood(page, {
    name: `${FIXTURE} Late Food`,
    macros: MACROS,
  })
  const refresh = gate()
  await page.route(foods, async (route) => {
    await refresh.opened
    await route.continue()
  })
  await page.getByTestId('add-item').click()
  await expect(items.first()).toBeVisible({ timeout: 1_000 })
  await picker.getByLabel('Search foods').fill(FIXTURE)
  await expect(picker.getByText('No foods match.')).toBeVisible()
  refresh.open()
  await expect(picker.getByRole('button', { name: `${FIXTURE} Late Food` })).toBeVisible()
  await expect(picker.getByLabel('Search foods')).toHaveValue(FIXTURE)
  await cancel.click()
  await page.unroute(foods)

  // A refresh that fails leaves the older list and says nothing.
  await page.route(foods, (route) => route.abort())
  await page.getByRole('button', { name: /^Swap / }).first().click()
  const swap = page.getByRole('dialog', { name: /^Swap / })
  await expect(swap.getByRole('button', { name: `${FIXTURE} Late Food` })).toBeVisible()
  await page.waitForTimeout(SETTLE_MS)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

test('a row stays checked while its own save is in flight, whatever reloads', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  const boxes = page.getByRole('region', { name: "Today's food" }).getByRole('checkbox')
  expect(await boxes.count()).toBeGreaterThanOrEqual(4)
  for (const index of [0, 1, 2, 3]) await expect(boxes.nth(index)).not.toBeChecked()

  // One lasting route each, not `times: 1`: Playwright lets a held request go
  // when its one-shot route expires.
  let nextSave: Promise<void> | null = null
  await page.route('**/api/check-offs/*', async (route) => {
    const held = nextSave
    nextSave = null
    if (held) await held
    await route.continue()
  })
  /** Holds the next check-off save until the returned gate opens. */
  const holdNextSave = () => {
    const save = gate()
    nextSave = save.opened
    return save
  }
  let nextReload: Promise<void> | null = null
  let reloadRead = false
  await page.route('**/api/daily/state', async (route) => {
    const held = nextReload
    nextReload = null
    if (!held) return route.continue()
    const response = await route.fetch()
    reloadRead = true
    await held
    await route.fulfill({ response })
  })
  const saved = () => page.waitForResponse((res) => res.request().method() === 'PATCH')

  // The first save finishes while the second is still going.
  const firstSaved = saved()
  await boxes.nth(0).click()
  await firstSaved
  const second = holdNextSave()
  await boxes.nth(1).click()
  await page.waitForTimeout(SETTLE_MS)
  await expect(boxes.nth(1)).toBeChecked()
  const reloaded = page.waitForResponse('**/api/daily/state')
  second.open()
  await reloaded

  // A reload that read the day before the save, and lands during it.
  const reload = gate()
  nextReload = reload.opened
  await boxes.nth(2).click()
  await expect.poll(() => reloadRead).toBe(true)
  const fourth = holdNextSave()
  await boxes.nth(3).click()
  reload.open()
  await page.waitForTimeout(SETTLE_MS)
  await expect(boxes.nth(3)).toBeChecked()
  fourth.open()

  // The last save reloads the day, so the totals count all four rows.
  type Day = { rows: { checked: boolean }[]; totals: { consumed: { calories: number } } }
  const readDay = () => api<Day>(page, '/api/daily/state')
  await expect
    .poll(async () => (await readDay()).rows.filter((row) => row.checked).length)
    .toBe(4)
  await expect(page.getByTestId('total-calories')).toHaveText(
    String(Math.round((await readDay()).totals.consumed.calories)),
  )
  for (const index of [0, 1, 2, 3]) await expect(boxes.nth(index)).toBeChecked()
  await page.context().close()
})

/**
 * Opens the day and stops it before any of its JavaScript runs, once the day has
 * been asked for. Only that first request gets `answer`, and the later ones wait
 * for `answerLater`.
 */
const openDayBeforeItStarts = async (
  page: Page,
  answer = (route: Route) => route.continue(),
) => {
  const scripts = gate()
  const later = gate()
  const day = { asked: 0, start: scripts.open, answerLater: later.open }
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() === 'script') await scripts.opened
    await route.fallback()
  })
  await page.route('**/api/daily/state', async (route) => {
    if (++day.asked === 1) return answer(route)
    await later.opened
    await route.continue()
  })
  let answered = false
  const onAnswer = (request: Request) => {
    if (request.url().endsWith('/api/daily/state')) answered = true
  }
  page.on('requestfinished', onAnswer)
  page.on('requestfailed', onAnswer)
  await page.goto(`${SITE_URL}/`, { waitUntil: 'commit' })
  await expect.poll(() => answered).toBe(true)
  expect(day.asked).toBe(1)
  return day
}

test('an open asks for the day once, before the page starts, and shows that answer', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  const day = await openDayBeforeItStarts(page)

  day.start()
  await expect(page.getByRole('checkbox').first()).toBeVisible()
  await page.waitForTimeout(SETTLE_MS)
  expect(day.asked).toBe(1)

  // The answer is used up, so the next load asks again.
  day.answerLater()
  await wake(page)
  await expect.poll(() => day.asked).toBe(2)
  await page.context().close()
})

/** Gives a stored session another date, as a member correcting it in the admin does. */
const redate = (page: Page, id: number, date: string) =>
  api(page, `/api/session-logs/${id}`, { method: 'PATCH', body: JSON.stringify({ date }) })

const countWorkoutAsks = (page: Page) => {
  const workouts = { asked: 0 }
  page.on('request', (request) => {
    if (request.url().includes('/api/session-logs?')) workouts.asked++
  })
  return workouts
}

test("today's workouts are asked for with the day, and only the day's own show", async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await resetOwnSessionLogs(page)
  // The day's own workout is stored first, before as many older ones as are asked for.
  await logSession(page, { Walk: { distance: 2 } })
  const older: number[] = []
  for (let day = 10; day < 20; day++) {
    const id = await logSession(page, { Run: { distance: 1 } })
    await redate(page, id, `2026-01-${day}`)
    older.push(id)
  }

  const workouts = countWorkoutAsks(page)
  const day = await openDayBeforeItStarts(page)
  await expect.poll(() => workouts.asked, 'asked for before the page starts').toBe(1)
  day.start()
  const box = page.getByRole('region', { name: "Today's workout" })
  await expect(box).toHaveText('Workout: Walk (2 mi), 1 exercise loggedView')
  await page.waitForLoadState('networkidle')
  expect(workouts.asked).toBe(1)

  // The page stays open until a later day, with a workout logged somewhere else.
  await redate(page, older[0]!, '2099-01-01')
  await page.route('**/api/daily/state', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), date: '2099-01-01' } })
  })
  await wake(page)
  await expect(box).toHaveText('Workout: Run (1 mi), 1 exercise loggedView')
  await page.context().close()
})

test('a day that only comes on a later try shows the workouts logged since the first', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await resetOwnSessionLogs(page)
  const workouts = countWorkoutAsks(page)
  const day = await openDayBeforeItStarts(page, (route) => route.abort())
  await expect.poll(() => workouts.asked, 'asked for before the page starts').toBe(1)
  day.start()
  await expect(page.getByRole('alert')).toHaveText('could not load your day')

  await logSession(page, { Walk: { distance: 2 } })
  day.answerLater()
  await wake(page)
  await expect(page.getByRole('region', { name: "Today's workout" })).toContainText('Walk')
  await page.context().close()
})

const syncHealth = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event('wellness:health-synced')))

for (const [event, happen] of [
  ['wake', wake],
  ['health sync', syncHealth],
] as const) {
  test(`a ${event} that overtakes a day that hangs shows the workouts logged since`, async ({
    browser,
  }) => {
    const page = await openAsAlex(browser, '/')
    await provisionOwnDay(page)
    await resetOwnSessionLogs(page)
    let days = 0
    await page.route('**/api/daily/state', async (route) => {
      // The first request never gets an answer.
      if (++days > 1) await route.continue()
    })
    const workouts = countWorkoutAsks(page)
    const answered = page.waitForResponse('**/api/session-logs?*')
    // The page asks for the dinners itself, so it has started by then.
    const started = page.waitForRequest('**/api/dinners?*')
    await page.goto(`${SITE_URL}/`)
    await started
    await expect.poll(() => workouts.asked, 'asked for while the day is out').toBe(1)
    await answered

    await logSession(page, { Walk: { distance: 2 } })
    await happen(page)
    await expect(page.getByRole('region', { name: "Today's workout" })).toContainText('Walk')
    await page.context().close()
  })
}

test('an early request that fails is the answer: the page says so, and a wake loads the day', async ({
  browser,
}) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  const uncaught: string[] = []
  page.on('pageerror', (error) => uncaught.push(error.message))
  // The workouts fail for good, which is nothing the member needs to hear about.
  await page.route('**/api/session-logs?*', (route) => route.abort())
  const day = await openDayBeforeItStarts(page, (route) => route.abort())
  // Both fail before the page is there to handle it.
  await page.waitForTimeout(SETTLE_MS)
  expect(uncaught).toEqual([])

  day.start()
  await expect(page.getByRole('alert')).toHaveText('could not load your day')
  expect(day.asked).toBe(1)

  day.answerLater()
  await wake(page)
  await expect(page.getByRole('checkbox').first()).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.context().close()
})

test('going back to the day shows what changed since it was last open', async ({ browser }) => {
  const page = await openAsAlex(browser, '/')
  await provisionOwnDay(page)
  await gotoHydrated(page, `${SITE_URL}/`)
  await expect(page.getByTestId('total-calories')).toHaveText('0')
  await gotoHydrated(page, `${SITE_URL}/privacy`)
  await api(page, '/api/daily/quick', {
    method: 'POST',
    body: JSON.stringify({ calories: 150, mealSlot: '1' }),
  })

  // No route here: Playwright turns the HTTP cache off on a page with one, and a
  // browser may answer from that cache when it goes back.
  await page.goBack()
  await expect(page.getByTestId('total-calories')).toHaveText('150')
  await page.context().close()
})

const OUTDATED: [string, (page: Page) => Promise<void>][] = [
  [
    // What a phone that slept before the page started finds when it wakes.
    'is over ten seconds old',
    (page) =>
      page.evaluate(() => {
        const now = Date.now
        Date.now = () => now() + 10_001
      }),
  ],
  [
    'was read before a health sync finished',
    (page) => page.evaluate(() => void window.dispatchEvent(new Event('wellness:health-synced'))),
  ],
]

for (const [why, outdate] of OUTDATED) {
  test(`an early answer that ${why} is never shown`, async ({ browser }) => {
    const page = await openAsAlex(browser, '/')
    await provisionOwnDay(page)
    const day = await openDayBeforeItStarts(page)
    await outdate(page)

    day.start()
    await expect.poll(() => day.asked).toBe(2)
    await page.waitForTimeout(SETTLE_MS)
    await expect(page.getByText('Loading your day...')).toBeVisible()

    day.answerLater()
    await expect(page.getByRole('checkbox').first()).toBeVisible()
    await page.context().close()
  })
}
