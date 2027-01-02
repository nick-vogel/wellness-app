import crypto from 'crypto'
import { SignJWT } from 'jose'
import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { generateEnrollmentToken, TOKEN_TTL_MS } from '@/lib/auth/enrollment'
import { createSessionCookie } from '@/lib/auth/sessions'
import type { User } from '@/payload-types'
import { cookiePair, restCall } from './helpers/rest'

// Sign-in over Payload's real REST handlers, with SimpleWebAuthn unmocked
// (wellness#144). passkey-auth.int.spec.ts covers what follows a ceremony.

const DAY_MS = 24 * 60 * 60 * 1000

let payload: Payload
let member: User

const signToken = (
  fields: Record<string, unknown>,
  { secret = payload.secret, expiresAt = Date.now() + 60 * DAY_MS } = {},
) =>
  new SignJWT(fields)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuedAt(Math.floor(Date.now() / 1000))
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(new TextEncoder().encode(secret))

const meWith = (token: string) =>
  restCall('GET', 'users/me', { cookie: `payload-token=${token}` })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  member = await payload.create({
    collection: 'users',
    data: { name: 'Sign In', email: 'sign-in-rest@example.com' },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

// The server refuses a ceremony that did not verify the member, so the browser
// has to be told not to offer one.
describe('every ceremony asks the device to verify the member', () => {
  it('when enrolling through a link', async () => {
    const { token, tokenHash } = generateEnrollmentToken()
    await payload.update({
      collection: 'users',
      id: member.id,
      data: {
        enrollment: {
          tokenHash,
          tokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
        },
      },
    })
    const res = await restCall('POST', 'users/passkey/enroll/options', { body: { token } })
    expect(res.body.authenticatorSelection.userVerification).toBe('required')
  })

  it('when adding a passkey', async () => {
    const cookie = cookiePair(await createSessionCookie(payload, member))
    const res = await restCall('POST', 'users/passkey/add/options', { cookie })
    expect(res.body.authenticatorSelection.userVerification).toBe('required')
  })

  it('when signing in', async () => {
    const res = await restCall('POST', 'users/passkey/login/options')
    expect(res.body.userVerification).toBe('required')
  })
})

describe('checking who is signed in', () => {
  let sid: string
  const fields = () => ({ id: member.id, collection: 'users', email: member.email, sid })

  beforeAll(async () => {
    sid = crypto.randomUUID()
    await payload.update({
      collection: 'users',
      id: member.id,
      data: { sessions: [{ id: sid, expiresAt: new Date(Date.now() + 60 * DAY_MS).toISOString() }] },
    })
  })

  it('answers a database failure with an error, not with "signed out"', async () => {
    const token = await signToken(fields())
    expect((await meWith(token)).body.user?.id).toBe(member.id)
    vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    vi.spyOn(payload.db, 'findOne').mockRejectedValue(new Error('database down'))

    expect((await meWith(token)).status).toBe(500)
  })

  it('a sign-out that cannot check the session fails and keeps the cookie', async () => {
    const cookie = `payload-token=${await signToken(fields())}`
    vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    vi.spyOn(payload.db, 'findOne').mockRejectedValue(new Error('database down'))

    const res = await restCall('POST', 'users/logout', { cookie })

    expect(res.status).toBe(500)
    expect(res.headers.getSetCookie()).toEqual([])
  })

  it.each<[string, () => Promise<string>]>([
    ['garbage', async () => 'not-a-jwt'],
    ['expired', () => signToken(fields(), { expiresAt: Date.now() - DAY_MS })],
    ['signed with another secret', () => signToken(fields(), { secret: 'another-secret' })],
    ['for a session that ended', () => signToken({ ...fields(), sid: crypto.randomUUID() })],
    ['for a member who is gone', () => signToken({ ...fields(), id: 2_000_000_000 })],
  ])('reads a token that is %s as signed out, with nothing in the log', async (_, makeToken) => {
    const log = vi.spyOn(payload.logger, 'error')

    const res = await meWith(await makeToken())

    expect(res.status).toBe(200)
    expect(res.body.user).toBeNull()
    expect(log).not.toHaveBeenCalled()
  })
})

// A browser drops a Secure cookie that arrives over http. The other half is
// secure-cookies.int.spec.ts.
it('sets no Secure cookie on an http site', async () => {
  const session = await createSessionCookie(payload, member)
  const options = await restCall('POST', 'users/passkey/login/options')

  expect(session).toMatch(/^payload-token=ey/)
  expect(session).not.toContain('Secure')
  expect(options.headers.getSetCookie()[0]).toMatch(/^wellness-challenge=ey/)
  expect(options.headers.getSetCookie()[0]).not.toContain('Secure')
})
