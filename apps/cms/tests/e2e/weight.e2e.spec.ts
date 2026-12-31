import { expect, test, type Page } from '@playwright/test'

import {
  HOOK_TIMEOUT,
  PHONE,
  api,
  enrollAndLand,
  gotoHydrated,
  householdDaysAgoIso,
  myUser,
  resetOwnWeight,
} from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// wellness#53 in the browser: opt-in weight tracker toggle, conditional header
// links without overflow at 390 px and 375 px, quick entry, summary cards,
// 90-day SVG chart, same-day second reading notice, zero-drift edit, delete,
// and cross-member privacy.

const assertHeaderFitsWithoutOverlap = async (page: Page, path: string, width: number) => {
  await page.setViewportSize({ width, height: 844 })
  await gotoHydrated(page, `${SITE_URL}${path}`)

  const layout = await page.evaluate(() => {
    const scrollWidth = document.documentElement.scrollWidth
    const innerWidth = window.innerWidth
    const header = document.querySelector('header')
    if (!header) return { scrollWidth, innerWidth, missingHeader: true, boxes: [], navBoxes: [] }

    const items = Array.from(header.querySelectorAll('h1, span, a'))
    const boxes = items.map((el) => {
      const r = el.getBoundingClientRect()
      return {
        text: (el.textContent ?? '').trim(),
        tag: el.tagName,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      }
    })
    const navBoxes = boxes.filter((b) => b.tag === 'A')
    return { scrollWidth, innerWidth, missingHeader: false, boxes, navBoxes }
  })

  expect(layout.missingHeader, `${path} at ${width}px must render a header`).toBe(false)
  expect(layout.scrollWidth, `${path} at ${width}px must not overflow horizontally`).toBeLessThanOrEqual(
    layout.innerWidth,
  )

  for (const link of layout.navBoxes) {
    expect(link.width, `${path} link "${link.text}" width at ${width}px`).toBeGreaterThanOrEqual(44)
    expect(link.height, `${path} link "${link.text}" height at ${width}px`).toBeGreaterThanOrEqual(44)
    expect(link.right, `${path} link "${link.text}" right edge at ${width}px`).toBeLessThanOrEqual(
      width + 1,
    )
  }

  for (let i = 0; i < layout.boxes.length; i++) {
    for (let j = i + 1; j < layout.boxes.length; j++) {
      const a = layout.boxes[i]!
      const b = layout.boxes[j]!
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      expect(
        overlapX > 1 && overlapY > 1,
        `${path} at ${width}px header items "${a.text}" and "${b.text}" overlap`,
      ).toBe(false)
    }
  }
}

test.afterAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  for (const email of ['alex@example.com', 'sam@example.com']) {
    const ctx = await browser.newContext({ viewport: PHONE })
    const page = await enrollAndLand(ctx, email)
    await resetOwnWeight(page)
    await ctx.close()
  }
})

test('opt-in toggle, header layout at 390px and 375px, quick entry, chart, zero-drift edit, and delete', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  try {
    await resetOwnWeight(alex)

    // With tracker off, Weight link is absent from Today, Workouts, and Account,
    // and visiting /weight directly shows the disabled state.
    for (const path of ['/', '/workouts', '/account']) {
      await gotoHydrated(alex, `${SITE_URL}${path}`)
      await expect(alex.locator('header').getByRole('link', { name: 'Weight' })).toHaveCount(0)
    }
    await gotoHydrated(alex, `${SITE_URL}/weight`)
    await expect(alex.getByTestId('weight-disabled')).toBeVisible()

    // Switch weight tracker on in /account.
    await gotoHydrated(alex, `${SITE_URL}/account`)
    const toggle = alex.getByTestId('weight-tracker-toggle')
    const toggleLabelBox = await alex.locator('label:has([data-testid="weight-tracker-toggle"])').boundingBox()
    expect(toggleLabelBox!.height).toBeGreaterThanOrEqual(44)
    expect(toggleLabelBox!.width).toBeGreaterThanOrEqual(44)

    await Promise.all([
      alex.waitForResponse(
        (res) => res.url().includes('/api/users/') && res.request().method() === 'PATCH',
      ),
      toggle.check(),
    ])
    await expect(toggle).toBeChecked()
    await expect(alex.locator('header').getByRole('link', { name: 'Weight' })).toBeVisible()

    // Header layout check at 390px and 375px across all four pages.
    for (const width of [390, 375]) {
      for (const path of ['/', '/workouts', '/account', '/weight']) {
        await assertHeaderFitsWithoutOverlap(alex, path, width)
      }
    }

    await alex.setViewportSize(PHONE)
    await gotoHydrated(alex, `${SITE_URL}/weight`)
    await expect(alex.getByTestId('weight-average-card')).toContainText('No weigh-ins yet')
    await expect(alex.getByTestId('weight-chart-empty')).toBeVisible()

    // Record first reading with one number (defaults to now).
    await alex.getByLabel('Weight (lb)').fill('164.6')
    await Promise.all([
      alex.waitForResponse(
        (res) => res.url().includes('/api/weight/readings') && res.request().method() === 'POST',
      ),
      alex.getByRole('button', { name: 'Log weight' }).click(),
    ])

    await expect(alex.getByTestId('weight-average-card')).toContainText('164.6 lb')
    await expect(alex.getByTestId('weight-average-card')).toContainText('1 weigh-in')
    await expect(alex.getByTestId('weight-change-card')).toContainText(
      'Need at least 2 weigh-ins to show a change',
    )
    await expect(alex.getByTestId('weight-chart')).toBeVisible()
    await expect(alex.getByTestId('weight-chart-latest-label')).toHaveText('164.6')

    // Seed two earlier readings (one raw-kg manual 10 days ago, one apple-health
    // 5 days ago, plus a later same-day manual reading 5 days ago) to verify
    // average, 90-day change, polyline, Apple Health badge, same-day notice, and
    // zero-drift edit.
    const alexMe = await myUser(alex)
    // The zone the server buckets readings by, so each seed lands on the
    // household day the assertions below count.
    const { timezone } = await api<{ timezone: string }>(alex, '/api/weight/summary')
    const rawKg = 76.475674 // ~168.6 lb (exact raw kg not matching 1-dp)
    const rawManual = await api<{ doc: { id: number } }>(alex, '/api/weight-readings', {
      method: 'POST',
      body: JSON.stringify({
        member: alexMe.id,
        recordedAt: householdDaysAgoIso(timezone, 10, 12),
        weightKg: rawKg,
        source: 'manual',
      }),
    })
    const healthRow = await api<{ doc: { id: number } }>(alex, '/api/weight-readings', {
      method: 'POST',
      body: JSON.stringify({
        member: alexMe.id,
        recordedAt: householdDaysAgoIso(timezone, 5, 12),
        weightKg: 75.568489, // 166.6 lb
        source: 'apple-health',
      }),
    })
    const sameDayLater = await api<{ doc: { id: number } }>(alex, '/api/weight-readings', {
      method: 'POST',
      body: JSON.stringify({
        member: alexMe.id,
        recordedAt: householdDaysAgoIso(timezone, 5, 22),
        weightKg: 78.017888, // 172.0 lb
        source: 'manual',
      }),
    })

    await gotoHydrated(alex, `${SITE_URL}/weight`)
    await expect(alex.getByTestId('weight-average-card')).toContainText('166.6 lb')
    await expect(alex.getByTestId('weight-average-card')).toContainText('last 3 weigh-ins, over 11 days')
    await expect(alex.getByTestId('weight-change-card')).toContainText('-4.0 lb')
    await expect(alex.locator('[data-testid="weight-chart"] polyline')).toHaveCount(1)

    // Apple Health row displays badge and has no Edit/Delete controls.
    const healthItem = alex.getByTestId(`weight-reading-${healthRow.doc.id}`)
    await expect(healthItem).toContainText('Apple Health')
    await expect(healthItem.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await expect(healthItem.getByRole('button', { name: 'Delete' })).toHaveCount(0)

    // Later reading on the same day shows the not-counted note.
    const laterItem = alex.getByTestId(`weight-reading-${sameDayLater.doc.id}`)
    await expect(laterItem).toContainText('Later the same day, not counted')

    // Tap target check on Edit and Delete buttons.
    const rawItem = alex.getByTestId(`weight-reading-${rawManual.doc.id}`)
    for (const name of ['Edit', 'Delete']) {
      const box = await rawItem.getByRole('button', { name }).boundingBox()
      expect(box!.width).toBeGreaterThanOrEqual(44)
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }

    // Open inline edit, verify invalid input shows error right inside the edit form.
    await rawItem.getByRole('button', { name: 'Edit' }).click()
    const editWeightInput = rawItem.getByLabel('Weight (lb)')
    const originalEditText = await editWeightInput.inputValue()
    await editWeightInput.fill('-5')
    await rawItem.getByRole('button', { name: 'Save' }).click()
    await expect(rawItem.getByRole('alert')).toBeVisible()

    // Restore untouched weight text and change only the time: stored weightKg must not drift.
    await editWeightInput.fill(originalEditText)
    const editTimeInput = rawItem.getByLabel('Date and time')
    const currentLocalTime = await editTimeInput.inputValue()
    const shiftedTime = currentLocalTime.endsWith(':00')
      ? `${currentLocalTime.slice(0, -2)}15`
      : `${currentLocalTime.slice(0, -2)}00`
    await editTimeInput.fill(shiftedTime)
    await Promise.all([
      alex.waitForResponse(
        (res) =>
          res.url().includes(`/api/weight/readings/${rawManual.doc.id}`) &&
          res.request().method() === 'PATCH',
      ),
      rawItem.getByRole('button', { name: 'Save' }).click(),
    ])
    const afterTimeEdit = await api<{ weightKg: number }>(
      alex,
      `/api/weight-readings/${rawManual.doc.id}`,
    )
    expect(afterTimeEdit.weightKg).toBe(rawKg)

    // Edit weight on the later same-day manual reading, then delete it.
    await laterItem.getByRole('button', { name: 'Edit' }).click()
    await laterItem.getByLabel('Weight (lb)').fill('171.2')
    await Promise.all([
      alex.waitForResponse(
        (res) =>
          res.url().includes(`/api/weight/readings/${sameDayLater.doc.id}`) &&
          res.request().method() === 'PATCH',
      ),
      laterItem.getByRole('button', { name: 'Save' }).click(),
    ])
    await expect(laterItem).toContainText('171.2 lb')

    await laterItem.getByRole('button', { name: 'Delete' }).click()
    const confirmBox = await laterItem.getByRole('button', { name: 'Confirm delete' }).boundingBox()
    expect(confirmBox!.width).toBeGreaterThanOrEqual(44)
    expect(confirmBox!.height).toBeGreaterThanOrEqual(44)
    await Promise.all([
      alex.waitForResponse(
        (res) =>
          res.url().includes(`/api/weight/readings/${sameDayLater.doc.id}`) &&
          res.request().method() === 'DELETE',
      ),
      laterItem.getByRole('button', { name: 'Confirm delete' }).click(),
    ])
    await expect(alex.getByTestId(`weight-reading-${sameDayLater.doc.id}`)).toHaveCount(0)
  } finally {
    await resetOwnWeight(alex)
    await ctx.close()
  }
})

test('other member sees nothing new with tracker off and gets nothing through REST, GraphQL, or custom endpoints', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const alexCtx = await browser.newContext({ viewport: PHONE })
  const samCtx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(alexCtx, 'alex@example.com')
  const sam = await enrollAndLand(samCtx, 'sam@example.com')

  try {
    await resetOwnWeight(alex)
    await resetOwnWeight(sam)

    const created = await api<{ id: number }>(alex, '/api/weight/readings', {
      method: 'POST',
      body: JSON.stringify({ weightLbs: 165.4 }),
    })

    // Sam leaves tracker off: sees no Weight link anywhere.
    for (const path of ['/', '/workouts', '/account']) {
      await gotoHydrated(sam, `${SITE_URL}${path}`)
      await expect(sam.locator('header').getByRole('link', { name: 'Weight' })).toHaveCount(0)
    }

    // Sam queries REST, GraphQL, and custom weight endpoints: gets zero readings / 404.
    const probe = await sam.evaluate(
      async ({ cms, id }) => {
        const listRes = await fetch(`${cms}/api/weight-readings`, { credentials: 'include' })
        const listBody = await listRes.json()

        const byIdRes = await fetch(`${cms}/api/weight-readings/${id}`, { credentials: 'include' })

        const gqlRes = await fetch(`${cms}/api/graphql`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: 'query { WeightReadings { docs { id weightKg } totalDocs } }',
          }),
        })
        const gqlBody = await gqlRes.json()

        const summaryRes = await fetch(`${cms}/api/weight/summary`, { credentials: 'include' })
        const summaryBody = await summaryRes.json()

        return {
          listDocs: listBody.docs,
          byIdStatus: byIdRes.status,
          gqlDocs: gqlBody.data?.WeightReadings?.docs ?? [],
          summaryReadings: summaryBody.readings,
        }
      },
      { cms: CMS_URL, id: created.id },
    )

    expect(probe.listDocs).toEqual([])
    expect(probe.byIdStatus).toBe(404)
    expect(probe.gqlDocs).toEqual([])
    expect(probe.summaryReadings).toEqual([])
  } finally {
    await resetOwnWeight(alex)
    await resetOwnWeight(sam)
    await alexCtx.close()
    await samCtx.close()
  }
})
