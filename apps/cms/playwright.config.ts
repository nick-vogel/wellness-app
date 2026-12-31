import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { defineConfig, devices } from '@playwright/test'

import 'dotenv/config'

import { prepareRunOutputDir } from './tests/e2e/helpers/run-output'
import { CMS_PORT, CMS_URL, E2E_DATABASE_URL, SITE_PORT, SITE_URL } from './tests/e2e/helpers/urls'

// The e2e suite runs both apps against an ISOLATED database (reset + reseeded
// in global-setup) so it never touches dev data. The cms webServer gets
// DATABASE_URL overridden; reuseExistingServer stays false for it so a dev
// server on the wrong database can never serve the tests.
//
// The ports and the database name come from `tests/e2e/helpers/urls.ts`, which
// reads SITE_PORT, CMS_PORT and E2E_DATABASE_URL. Re-exported here because
// this file was their home before #29 moved them.
export { E2E_DATABASE_URL }

// THE LOOKUP SEAM (#31). The scan lookup moved into the cms, and Playwright
// cannot intercept a request the cms server makes, so the six
// `page.route('**\/world.openfoodfacts.org/**')` interceptions the scan spec
// used are gone. This points the endpoint at recorded fixture files instead.
//
// Letting the suite hit the live API is not an option: Open Food Facts allows
// 15 product queries a minute per IP, so one run of the suite could rate limit
// itself, and the household shares that IP.
//
// It is set HERE and nowhere else. A lane dev server performs a real lookup, so
// a real packet can still be scanned against it.
const E2E_SCAN_FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'tests/fixtures/e2e-scan',
)

export default defineConfig({
  testDir: './tests/e2e',
  // The Simulator check for the iPhone app (apps/ios/README.md) waits for a
  // person driving the app, so it runs only when asked for, and alone. Its file
  // falls outside the default `*.spec.ts` match otherwise.
  ...(process.env.IOS_SIM_CHECK === '1' ? { testMatch: 'ios-sim-check.sim.ts' } : {}),
  globalSetup: './tests/e2e/global-setup.ts',
  // One directory per RUN, so re-running a failing spec does not delete the
  // trace of the run that failed (#29). See tests/e2e/helpers/run-output.ts.
  outputDir: prepareRunOutputDir(),
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Single worker: the specs share the two seeded accounts.
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: SITE_URL,
    // `retain-on-failure`, not `on-first-retry`: this suite is a LOCAL gate with
    // `retries: 0`, so on-first-retry meant NO trace was ever written here and
    // failures were diagnosed from a one-line error (#29). A trace costs disk
    // only when something actually fails, and `outputDir` above is what makes
    // the trace survive long enough to open.
    trace: 'retain-on-failure',
    // Pin the BROWSER's timezone to the household's. Day labels ("today",
    // "yesterday") are rendered from the device clock, while the dates
    // themselves are household-timezone dates from the server. On a CI runner
    // in UTC those disagree between 00:00 and 04:00 UTC, so a session logged
    // "today" in New York renders as "yesterday" and the suite fails purely
    // because of the hour it ran at. Alex's and Sam's phones are in the
    // household timezone, so this pins the test device to match reality.
    //
    // The underlying fragility is real but out of this phase's scope: a device
    // in a DIFFERENT timezone from the household would show the wrong day
    // label, which contradicts v1's rule that day boundaries are household
    // business (see humanDate in apps/site/src/lib/dates.ts). Tracked
    // separately rather than fixed by widening this phase.
    timezoneId: 'America/New_York',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        launchOptions: {
          // Headless Chromium has NO camera device, so getUserMedia throws
          // NotFoundError and the scan flow can never start. This gives it a fake
          // one (v2 phase 5).
          //
          // Deliberately NOT --use-fake-ui-for-media-stream: that auto-ACCEPTS the
          // permission prompt, which would silently defeat the camera-DENIED test.
          // Permission stays governed by the browser context, so a context created
          // with `permissions: []` still gets a real denial.
          args: ['--use-fake-device-for-media-stream'],
        },
      },
    },
  ],
  webServer: [
    {
      // CMS (this app), pinned to the e2e database. The bare `next dev`, NOT
      // `pnpm dev`: `pnpm dev` runs through scripts/with-env.mjs, whose SOPS
      // file sets the dev DATABASE_URL after this env, so the server would
      // serve and mutate the dev database while global-setup seeds the e2e one
      // (eng-pipeline#55). This server still gets PAYLOAD_SECRET, because
      // `pnpm test:e2e` runs through the wrapper and Playwright lays this `env`
      // over its own.
      command: `cross-env NODE_OPTIONS=--no-deprecation next dev -p ${CMS_PORT}`,
      env: {
        DATABASE_URL: E2E_DATABASE_URL,
        WELLNESS_SCAN_FIXTURE_DIR: E2E_SCAN_FIXTURE_DIR,
        // cors and csrf in payload.config.ts are built from these two. On a
        // lane running on its own ports, the DEFAULTS would reject every
        // credentialed fetch the site makes.
        PUBLIC_SITE_URL: SITE_URL,
        PUBLIC_CMS_URL: CMS_URL,
      },
      reuseExistingServer: false,
      url: `${CMS_URL}/api/access`,
      timeout: 120_000,
    },
    {
      // Site app. Reset NODE_OPTIONS: the test:e2e script's
      // --import=tsx/esm leaks into this child, and tsx is only installed in
      // apps/cms - the site dev process dies with ERR_MODULE_NOT_FOUND
      // unless it's stripped (become-u lesson).
      command: 'cross-env NODE_OPTIONS=--no-deprecation pnpm -C ../site dev',
      env: {
        // `vite dev --port` reads SITE_PORT; `vite.config.ts` turns CMS_PORT
        // into the VITE_CMS_URL the BROWSER bundle fetches the cms with, and
        // PAYLOAD_URL is what the site's SSR layer calls.
        SITE_PORT: String(SITE_PORT),
        CMS_PORT: String(CMS_PORT),
        PAYLOAD_URL: CMS_URL,
        PUBLIC_SITE_URL: SITE_URL,
      },
      reuseExistingServer: false,
      url: `${SITE_URL}/login`,
      timeout: 120_000,
    },
  ],
})
