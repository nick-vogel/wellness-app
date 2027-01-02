import { execSync } from 'child_process'
import type { BrowserContext, CDPSession, Page } from '@playwright/test'
import pg from 'pg'

import { generateEnrollmentToken, TOKEN_TTL_MS } from '../../../src/lib/auth/enrollment'
import { gotoHydrated } from './page'
import { E2E_DATABASE_URL, SITE_URL } from './urls'

/**
 * An enrollment link from the real operator command, which boots Payload.
 * `passkey.e2e.spec.ts` uses it, so the command stays covered. `signIn` uses
 * `quickEnrollmentLink`.
 *
 * Issuing a link is the ONE privileged seam in `helpers/`: no HTTP route mints
 * one (the auth endpoints are enroll/options, enroll/verify, login/options,
 * login/verify, add/options, add/verify and logout), so a passkey cannot be
 * bootstrapped over HTTP at all. Nothing else here leaves the browser.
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
  // Escaped, so the dots of the origin match themselves.
  const link = out.match(
    new RegExp(`${SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/enroll#[\\w-]+`),
  )?.[0]
  if (!link) throw new Error(`no enrollment link in output:\n${out}`)
  return link
}

/**
 * The same link without the 2 to 5 seconds `pnpm enroll` takes to boot Payload
 * (wellness#187): a full run signs in about 75 times. It writes the two columns
 * `issue-enrollment.ts` writes, in the e2e database only, and throws when no
 * account has that email.
 */
const quickEnrollmentLink = async (email: string): Promise<string> => {
  const { token, tokenHash } = generateEnrollmentToken()
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL })
  await client.connect()
  try {
    const { rowCount } = await client.query(
      'UPDATE users SET enrollment_token_hash = $1, enrollment_token_expires_at = $2 WHERE email = $3',
      [tokenHash, new Date(Date.now() + TOKEN_TTL_MS), email],
    )
    if (rowCount !== 1) throw new Error(`no user with email ${email} in the e2e database`)
  } finally {
    await client.end()
  }
  return `${SITE_URL}/enroll#${token}`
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
 * authenticators mid-test and needs both handles.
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
  await gotoHydrated(page, await quickEnrollmentLink(email))
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)
}

/** `signIn` on a NEW page in `context`, returning that page. */
export const enrollAndLand = async (context: BrowserContext, email: string): Promise<Page> => {
  const page = await context.newPage()
  await signIn(page, email)
  return page
}
