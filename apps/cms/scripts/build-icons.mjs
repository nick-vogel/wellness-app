// Rasterise apps/site/icons/*.svg into the site's PWA icons in
// apps/site/public/ and the iPhone app's icon in apps/ios. Run
// `pnpm build:icons` from apps/cms after changing either SVG.
//
// The PNGs are COMMITTED, so a normal build and CI never run this. The phone
// needs real PNGs (iOS ignores an SVG for a home-screen icon), and generating
// them per deploy would put a browser download on the critical path.
//
// It lives in the cms because Chromium is already a dev dependency here, and
// the site's image installs from the site's own lockfile.

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '@playwright/test'

const here = dirname(fileURLToPath(import.meta.url))
const site = join(here, '..', '..', 'site')
const iconsDir = join(site, 'icons')
const publicDir = join(site, 'public')
const iosIconDir = join(here, '..', '..', 'ios', 'WellnessSync', 'Assets.xcassets', 'AppIcon.appiconset')

// Each entry is [source svg, output directory, output png, pixel size].
//
// 180 is the size iOS actually wants for apple-touch-icon (@3x of 60pt). 192 and
// 512 are the two the manifest spec calls for, and 512 is also what Android uses
// for the splash screen. 1024 is the one size Xcode makes every iPhone app icon
// from.
const TARGETS = [
  ['icon.svg', publicDir, 'apple-touch-icon.png', 180],
  ['icon.svg', publicDir, 'icon-192.png', 192],
  ['icon.svg', publicDir, 'icon-512.png', 512],
  ['icon-maskable.svg', publicDir, 'icon-maskable-512.png', 512],
  ['icon.svg', iosIconDir, 'AppIcon.png', 1024],
]

// The same browser the e2e suite installs and runs (playwright.config.ts). A bare
// launch() wants the separate headless shell, which that suite never downloads.
const browser = await chromium.launch({ channel: 'chromium' })

try {
  for (const [source, outputDir, output, size] of TARGETS) {
    const svg = await readFile(join(iconsDir, source), 'utf8')

    const page = await browser.newPage({
      viewport: { width: size, height: size },
      // Render at 1x into a viewport that IS the target size, so the vector is
      // rasterised at its final resolution rather than scaled up from 32px.
      deviceScaleFactor: 1,
    })

    // iOS needs an opaque icon, so the page has a solid background.
    await page.setContent(
      `<!doctype html><style>
         html,body{margin:0;padding:0;background:#4f46e5}
         svg{display:block;width:${size}px;height:${size}px}
       </style>${svg}`,
    )

    const png = await page.screenshot()
    await writeFile(join(outputDir, output), png)
    await page.close()

    console.log(`${output}  ${size}x${size}  ${png.length} bytes`)
  }
} finally {
  await browser.close()
}
