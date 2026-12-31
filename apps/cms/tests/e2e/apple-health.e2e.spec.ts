import { expect, test, type Page } from '@playwright/test'

import { PHONE, api, enrollAndLand, gotoHydrated, myUser, resetOwnWeight } from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// wellness#115 in the browser: what the site shows about the Apple Health
// connection, in an ordinary browser and inside the iPhone app. The app is
// stood in for by the message handler WKWebView would add, and by the event the
// app sends after a sync. The token is made and used the way the app does it:
// made from the signed-in page, then sent with no cookie and no Origin.
//
// What it does not prove: the app's own half (apps/ios has its unit tests and
// the Simulator check), and passkeys inside the app, which need a real phone.
//
// Order-independent (docs/specs/e2e-order-independence.md): each test provisions
// by revoking its member's token first, and revokes again in teardown.
// lastSyncedAt stays set afterwards, because no client can write it, and no
// other spec asserts on it.

type AppWindow = Window & { appMessages: string[] }

// A string, because tsx rewrites a function with a helper the page doesn't have.
const actAsIosApp = (page: Page) =>
  page.addInitScript({
    content: `
      window.appMessages = []
      window.webkit = {
        messageHandlers: { wellness: { postMessage: (m) => window.appMessages.push(m) } },
      }`,
  })

const appMessages = (page: Page) => page.evaluate(() => (window as unknown as AppWindow).appMessages)

const appFinishesASync = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event('wellness:health-synced')))

const createToken = async (page: Page) =>
  (await api<{ token: string }>(page, '/api/health-sync/token', { method: 'POST' })).token

test('Apple can read the app association file signed out, as JSON with no redirect', async ({
  request,
}) => {
  const res = await request.get(`${SITE_URL}/.well-known/apple-app-site-association`, {
    maxRedirects: 0,
  })
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/json')
  expect(await res.json()).toEqual({
    webcredentials: { apps: ['YOURTEAMID.com.example.wellness'] },
  })
})

test('in a browser, /account shows the last sync and can disconnect Apple Health', async ({
  browser,
  request,
}, testInfo) => {
  testInfo.setTimeout(120_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, 'sam@example.com')
  const ingest = (token: string) =>
    request.post(`${CMS_URL}/api/health-sync/ingest`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {},
    })

  try {
    await api(sam, '/api/health-sync/token', { method: 'DELETE' })
    await gotoHydrated(sam, `${SITE_URL}/account`)
    const section = sam.getByTestId('apple-health-section')
    const disconnect = section.getByRole('button', { name: 'Disconnect Apple Health' })
    await expect(section.getByTestId('health-connection')).toContainText(
      'Open the Wellness app on your iPhone',
    )
    await expect(section.getByRole('button')).toHaveCount(0)

    const token = await createToken(sam)
    const synced = await ingest(token)
    expect(synced.status()).toBe(200)
    const { syncedAt } = (await synced.json()) as { syncedAt: string }

    await gotoHydrated(sam, `${SITE_URL}/account`)
    await expect(section.getByTestId('health-connection')).toContainText('Connected')
    await expect(section.locator('[data-testid="sync-last-synced"] time')).toHaveAttribute(
      'datetime',
      syncedAt,
    )

    await disconnect.click()
    await expect(section.getByTestId('health-connection')).toContainText('Not connected')
    await expect(disconnect).toHaveCount(0)
    expect((await ingest(token)).status()).toBe(401)
  } finally {
    await api(sam, '/api/health-sync/token', { method: 'DELETE' })
    await ctx.close()
  }
})

test('in the iPhone app, /account opens the app Health screen, follows its syncs and tells it about a disconnect', async ({
  browser,
  request,
}, testInfo) => {
  testInfo.setTimeout(120_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, 'sam@example.com')

  try {
    await api(sam, '/api/health-sync/token', { method: 'DELETE' })
    await actAsIosApp(sam)
    await gotoHydrated(sam, `${SITE_URL}/account`)
    const section = sam.getByTestId('apple-health-section')

    const connect = section.getByRole('button', { name: 'Connect Apple Health', exact: true })
    await connect.click()
    expect(await appMessages(sam)).toEqual(['open-health'])

    const token = await createToken(sam)
    const synced = await request.post(`${CMS_URL}/api/health-sync/ingest`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {},
    })
    const { syncedAt } = (await synced.json()) as { syncedAt: string }
    await appFinishesASync(sam)
    await expect(section.locator('[data-testid="sync-last-synced"] time')).toHaveAttribute(
      'datetime',
      syncedAt,
    )
    await expect(section.getByRole('button', { name: 'Apple Health settings' })).toBeVisible()

    await section.getByRole('button', { name: 'Disconnect Apple Health' }).click()
    await expect(connect).toBeVisible()
    expect(await appMessages(sam)).toEqual(['open-health', 'health-disconnected'])
  } finally {
    await api(sam, '/api/health-sync/token', { method: 'DELETE' })
    await ctx.close()
  }
})

test('a weight the app syncs shows on an open weight page without a reload', async ({
  browser,
  request,
}, testInfo) => {
  testInfo.setTimeout(120_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  const { id } = await myUser(alex)

  try {
    await resetOwnWeight(alex)
    await api(alex, `/api/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ weightTrackerEnabled: true }),
    })
    await actAsIosApp(alex)
    await gotoHydrated(alex, `${SITE_URL}/weight`)
    const fromHealth = alex
      .getByTestId('weight-readings-list')
      .getByText('Apple Health', { exact: true })
    await expect(fromHealth).toHaveCount(0)

    const token = await createToken(alex)
    const synced = await request.post(`${CMS_URL}/api/health-sync/ingest`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { weights: [{ recordedAt: new Date(Date.now() - 60_000).toISOString(), weightKg: 80 }] },
    })
    expect(synced.status()).toBe(200)
    await appFinishesASync(alex)

    await expect(fromHealth).toHaveCount(1)
  } finally {
    await api(alex, '/api/health-sync/token', { method: 'DELETE' })
    await resetOwnWeight(alex)
    // Deleting an Apple Health reading records the deletion, so it is this
    // spec's to remove too.
    const { docs } = await api<{ docs: { id: number }[] }>(
      alex,
      '/api/weight-reading-deletions?depth=0&limit=1000',
    )
    for (const doc of docs) {
      await api(alex, `/api/weight-reading-deletions/${doc.id}`, { method: 'DELETE' })
    }
    await ctx.close()
  }
})
