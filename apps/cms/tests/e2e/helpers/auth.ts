import { execSync } from 'child_process'
import type { BrowserContext, CDPSession, Page } from '@playwright/test'

import { E2E_DATABASE_URL } from '../../../playwright.config'
import { gotoHydrated } from './page'
import { SITE_URL } from './urls'

// The auth harness every signed-in spec shares. Extracted verbatim from the 7
// spec files that each carried a copy; see docs/plans/e2e-order-independence/.

/**
 * The ONE privileged seam in `helpers/`, and it is pre-existing rather than
 * introduced by this harness: no HTTP route mints an enrollment link (the auth
 * endpoints are enroll/options, enroll/verify, login/options, login/verify,
 * add/options, add/verify and logout), so a passkey cannot be bootstrapped over
 * HTTP at all. `pnpm enroll` boots Payload and performs an unscoped Local API
 * write. Nothing else here leaves the browser.
 */
export const issueEnrollmentLink = (email: string): string => {
  // process.cwd() is the config directory (apps/cms); ESM tests have no
  // __dirname.
  const out = execSync(`pnpm enroll ${email}`, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: E2E_DATABASE_URL,
      NODE_OPTIONS: '--no-deprecation',
      // The script prints `${publicSiteUrl}/enroll#<token>`, and publicSiteUrl
      // (src/lib/auth/webauthn.ts) reads PUBLIC_SITE_URL, not SITE_PORT.
      // playwright.config.ts sets PUBLIC_SITE_URL on the two webServers only,
      // so this worker process does not carry it: without this line a lane on
      // SITE_PORT=3100 gets a link pointing at the port 3000 site.
      PUBLIC_SITE_URL: SITE_URL,
    },
    encoding: 'utf8',
  })
  // Built with `new RegExp` rather than written as a literal because the origin
  // is now a value, not a constant. The interpolation is escaped so the dots and
  // the slashes of the URL match themselves instead of acting as metacharacters.
  const link = out.match(
    new RegExp(`${SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/enroll#[\\w-]+`),
  )?.[0]
  if (!link) throw new Error(`no enrollment link in output:\n${out}`)
  return link
}

export const AUTHENTICATOR_OPTIONS = {
  protocol: 'ctap2',
  transport: 'internal',
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  automaticPresenceSimulation: true,
} as const

/**
 * Attaches Chrome's CDP WebAuthn virtual authenticator to the page.
 *
 * Returns `{client, authenticatorId}` because `passkey.e2e.spec.ts` swaps
 * authenticators mid-test and needs both handles. The three call sites that
 * previously declared this `Promise<void>` simply ignore the return; the
 * observable behavior is identical either way.
 */
export const addVirtualAuthenticator = async (
  page: Page,
): Promise<{ client: CDPSession; authenticatorId: string }> => {
  const client = await page.context().newCDPSession(page)
  await client.send('WebAuthn.enable')
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
    options: AUTHENTICATOR_OPTIONS,
  })
  return { client, authenticatorId }
}

/**
 * Enrolls `email` and runs the passkey creation ceremony on an EXISTING page,
 * leaving it signed in and landed on the site root.
 *
 * The session cookie is host-scoped (localhost), so it authenticates both the
 * site (SITE_URL) and the cms admin (CMS_URL).
 */
export const signIn = async (page: Page, email: string): Promise<void> => {
  await addVirtualAuthenticator(page)
  await gotoHydrated(page, issueEnrollmentLink(email))
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)
}

/** `signIn` on a NEW page in `context`, returning that page. */
export const enrollAndLand = async (context: BrowserContext, email: string): Promise<Page> => {
  const page = await context.newPage()
  await signIn(page, email)
  return page
}
