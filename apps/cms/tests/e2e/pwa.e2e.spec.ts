import { expect, test } from '@playwright/test'

import { SITE_URL } from './helpers/urls'

// The installed-app icon (Asana: "Wellness - logo doesn't show for PWA").
//
// WHAT WENT WRONG, because the fix looks like boilerplate and is not. The site
// had `favicon.svg` and `favicon.ico` and nothing else: no manifest, and no
// apple-touch-icon. iOS reads NEITHER of those for a home-screen icon and never
// reads the manifest at all, so "Add to Home Screen" fell back to screenshotting
// the page. The app was on the phone with no logo on it.
//
// These run on /login: the tags live on the root route, and the sign-in screen
// is public, so this needs no passkey ceremony.
//
// THE LIMIT OF THIS FILE. It proves the tags are served and the bytes are real
// PNGs of the right size. It cannot prove iOS renders them, because no headless
// browser implements "Add to Home Screen". The phone remains the acceptance
// pass; what is automated here is the part that silently regresses, which is a
// link going missing or an icon 404ing after a path change.

test('the installed-app icons are declared and actually served', async ({ page }) => {
  await page.goto(`${SITE_URL}/login`)

  // --- iOS. The one that was missing. ---
  const appleIcon = page.locator('link[rel="apple-touch-icon"]')
  await expect(appleIcon).toHaveCount(1)
  const appleHref = await appleIcon.getAttribute('href')
  expect(appleHref).toBe('/apple-touch-icon.png')

  // A .svg here would pass a "the tag exists" check and still show nothing on
  // the phone: iOS ignores SVG for this rel. Assert the format, not the presence.
  expect(appleHref).toMatch(/\.png$/)

  // --- Android / Chrome. ---
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1)
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#4f46e5')

  // --- Standalone mode, which is what makes it an app rather than a bookmark. ---
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute(
    'content',
    'yes',
  )
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
    'content',
    'Wellness',
  )
})

test('every icon the manifest promises resolves, and is the size it claims', async ({
  page,
  request,
}) => {
  await page.goto(`${SITE_URL}/login`)

  const manifestRes = await request.get(`${SITE_URL}/manifest.webmanifest`)
  expect(manifestRes.status()).toBe(200)
  const manifest = (await manifestRes.json()) as {
    display: string
    icons: { src: string; sizes: string; purpose?: string }[]
  }

  // `standalone` is the difference between an app window and Safari with a
  // bookmark. Losing it is invisible until you install it again.
  expect(manifest.display).toBe('standalone')

  // Android crops a launcher icon to its own shape and only guarantees the
  // central 80%. Without a maskable entry it letterboxes the icon inside a white
  // rounded square instead, which is the Android form of this same bug.
  expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true)

  // A manifest listing an icon that 404s is worse than no manifest: the install
  // prompt appears and the icon is blank.
  for (const icon of [...manifest.icons, { src: '/apple-touch-icon.png', sizes: '180x180' }]) {
    const res = await request.get(`${SITE_URL}${icon.src}`)
    expect(res.status(), `${icon.src} should be served`).toBe(200)

    const body = await res.body()
    // PNG magic number. A 200 that returns the SPA's HTML shell (which is what a
    // missing static file looks like on a catch-all router) would otherwise sail
    // through a status check.
    expect(body.subarray(0, 8), `${icon.src} should be a real PNG`).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )

    // The IHDR chunk carries width and height as big-endian uint32 at offsets 16
    // and 20. A 512 icon that is actually 32px upscaled by the launcher is the
    // blurry-logo bug, and it looks fine in a file listing.
    const [declared] = icon.sizes.split(' ')
    const [w, h] = declared.split('x').map(Number)
    expect(body.readUInt32BE(16), `${icon.src} width`).toBe(w)
    expect(body.readUInt32BE(20), `${icon.src} height`).toBe(h)
  }
})
