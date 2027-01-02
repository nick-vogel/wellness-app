import { expect, test, type Page } from '@playwright/test'

import {
  HOOK_TIMEOUT,
  PHONE,
  api,
  clearOwnWeightDeletions,
  enrollAndLand,
  gotoHydrated,
  householdDaysAgoIso,
  myUser,
  resetOwnWeight,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#53 in the browser: opt-in weight tracker toggle, conditional header
// links without overflow at 390 px and 375 px, quick entry, summary cards,
// 90-day SVG chart, same-day second reading notice, zero-drift edit and delete.
// Who may read a reading is covered by weight-access.int.spec.ts and
// weight-endpoints.int.spec.ts.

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
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  await resetOwnWeight(alex)
  await clearOwnWeightDeletions(alex)
  await ctx.close()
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
    // Beside a name of two words, each button keeps its word and its padding.
    await gotoHydrated(alex, `${SITE_URL}/`)
    const squeezed = await alex.locator('header').evaluate((header) => {
      header.querySelector('span')!.textContent = 'Alex Example'
      return [...header.querySelectorAll('a')]
        .filter((link) => {
          const word = document.createRange()
          word.selectNodeContents(link)
          const { paddingLeft, paddingRight } = getComputedStyle(link)
          const needed =
            word.getBoundingClientRect().width + parseFloat(paddingLeft) + parseFloat(paddingRight)
          return link.getBoundingClientRect().width < needed - 1
        })
        .map((link) => link.textContent)
    })
    expect(squeezed).toEqual([])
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

    // A year typed as 26 is in the field as 0026, and is refused, not saved as 1926.
    await alex.getByLabel('Weight (lb)').fill('170')
    await alex.getByRole('button', { name: 'Change date and time' }).click()
    await alex.getByLabel('Date and time').fill('0026-12-20T08:00')
    await alex.getByRole('button', { name: 'Log weight' }).click()
    await expect(alex.getByRole('alert')).toHaveText(
      'Check the date and time. The year must be 1900 or later.',
    )
    await gotoHydrated(alex, `${SITE_URL}/weight`)
    await expect(alex.getByTestId('weight-average-card')).toContainText('No weigh-ins yet')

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
    const rawRecordedAt = householdDaysAgoIso(timezone, 10, 12)
    const rawManual = await api<{ doc: { id: number } }>(alex, '/api/weight-readings', {
      method: 'POST',
      body: JSON.stringify({
        member: alexMe.id,
        recordedAt: rawRecordedAt,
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
    await expect(editTimeInput).toHaveValue(/T12:00$/)
    await editTimeInput.fill((await editTimeInput.inputValue()).replace(/:00$/, ':15'))
    const [timeEdit] = await Promise.all([
      alex.waitForResponse(
        (res) =>
          res.url().includes(`/api/weight/readings/${rawManual.doc.id}`) &&
          res.request().method() === 'PATCH',
      ),
      rawItem.getByRole('button', { name: 'Save' }).click(),
    ])
    expect(timeEdit.status()).toBe(200)
    const afterTimeEdit = await api<{ recordedAt: string; weightKg: number }>(
      alex,
      `/api/weight-readings/${rawManual.doc.id}`,
    )
    expect(Date.parse(afterTimeEdit.recordedAt) - Date.parse(rawRecordedAt)).toBe(15 * 60_000)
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
