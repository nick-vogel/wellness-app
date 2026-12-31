import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, expect, vi } from 'vitest'
import type { User } from '@/payload-types'

import { passkeyEndpoints } from '@/lib/auth/endpoints'
import { generateEnrollmentToken, TOKEN_TTL_MS } from '@/lib/auth/enrollment'
import type { UserWithSessions } from '@/lib/auth/sessions'

// Valid signed WebAuthn payloads cannot be hand-fabricated (CBOR
// attestation, COSE keys), so the two SimpleWebAuthn verify functions are
// mocked at the module boundary and everything AROUND them is exercised for
// real: token lookup/expiry/single-use, challenge cookies, session issuance,
// the strategy's cookie -> user resolution. Real ceremony correctness is
// Step 6's Playwright virtual-authenticator e2e.
vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}))

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'

const mocks = {
  generateRegistrationOptions: vi.mocked(generateRegistrationOptions),
  generateAuthenticationOptions: vi.mocked(generateAuthenticationOptions),
  verifyRegistrationResponse: vi.mocked(verifyRegistrationResponse),
  verifyAuthenticationResponse: vi.mocked(verifyAuthenticationResponse),
}

let payload: Payload
let member: User

const endpoint = (path: string) => {
  const found = passkeyEndpoints.find((e) => e.path === path)
  if (!found) throw new Error(`no endpoint ${path}`)
  return found
}

// Hand-built PayloadRequest stand-in: the handlers only touch payload,
// headers, user, and json().
const makeReq = (opts: { body?: unknown; cookie?: string; user?: unknown } = {}) =>
  ({
    payload,
    user: opts.user ?? null,
    headers: new Headers(opts.cookie ? { Cookie: opts.cookie } : {}),
    json: async () => opts.body ?? {},
  }) as never

const setCookie = (res: Response, name: string): string | undefined =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${name}=`))
    ?.split(';')[0]

const issueToken = async (userId: number, expiresInMs = TOKEN_TTL_MS) => {
  const { token, tokenHash } = generateEnrollmentToken()
  await payload.update({
    collection: 'users',
    id: userId,
    data: {
      enrollment: {
        tokenHash,
        tokenExpiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      },
    },
  })
  return token
}

const registrationSuccess = (credentialId: string) =>
  ({
    verified: true,
    registrationInfo: {
      fmt: 'none',
      aaguid: '',
      credential: {
        id: credentialId,
        publicKey: new Uint8Array([1, 2, 3, 4]),
        counter: 0,
        transports: ['internal'],
      },
      credentialType: 'public-key',
      attestationObject: new Uint8Array(),
      userVerified: true,
      credentialDeviceType: 'multiDevice',
      credentialBackedUp: true,
      origin: 'http://localhost:3000',
      rpID: 'localhost',
    },
  }) as never

describe('passkey auth (SimpleWebAuthn mocked at the module boundary)', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
    member = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-passkey-tests@example.com' },
    })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.generateRegistrationOptions.mockResolvedValue({
      challenge: 'reg-challenge',
      rp: { name: 'Wellness', id: 'localhost' },
    } as never)
    mocks.generateAuthenticationOptions.mockResolvedValue({
      challenge: 'auth-challenge',
      rpId: 'localhost',
    } as never)
  })

  const freshUser = async (): Promise<UserWithSessions> =>
    (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as UserWithSessions

  const enrollWith = async (token: string, credentialId = `cred-${Date.now()}`) => {
    mocks.verifyRegistrationResponse.mockResolvedValue(registrationSuccess(credentialId))
    const optionsRes = await endpoint('/passkey/enroll/options').handler(makeReq({ body: { token } }))
    if (optionsRes.status !== 200) return { optionsRes, verifyRes: null }
    const challenge = setCookie(optionsRes, 'wellness-challenge')
    const verifyRes = await endpoint('/passkey/enroll/verify').handler(
      makeReq({ body: { token, response: { id: credentialId } }, cookie: challenge }),
    )
    return { optionsRes, verifyRes }
  }

  it('returns registration options for a valid token and sets the challenge cookie', async () => {
    const token = await issueToken(member.id)
    const res = await endpoint('/passkey/enroll/options').handler(makeReq({ body: { token } }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.challenge).toBe('reg-challenge')
    expect(setCookie(res, 'wellness-challenge')).toBeTruthy()
  })

  it('rejects an expired token', async () => {
    const token = await issueToken(member.id, -1000)
    const res = await endpoint('/passkey/enroll/options').handler(makeReq({ body: { token } }))
    expect(res.status).toBe(401)
  })

  it('rejects when the WebAuthn library reports verification failure', async () => {
    const token = await issueToken(member.id)
    mocks.verifyRegistrationResponse.mockResolvedValue({ verified: false } as never)
    const optionsRes = await endpoint('/passkey/enroll/options').handler(makeReq({ body: { token } }))
    const challenge = setCookie(optionsRes, 'wellness-challenge')
    const res = await endpoint('/passkey/enroll/verify').handler(
      makeReq({ body: { token, response: { id: 'cred-x' } }, cookie: challenge }),
    )
    expect(res.status).toBe(401)
    const after = await freshUser()
    expect((after.passkeys ?? []).some((p) => p.credentialId === 'cred-x')).toBe(false)
  })

  it('consumes the token on successful enrollment: second use is rejected', async () => {
    const token = await issueToken(member.id)
    const { verifyRes } = await enrollWith(token, 'cred-single-use')
    expect(verifyRes?.status).toBe(200)
    expect(setCookie(verifyRes!, 'payload-token')).toBeTruthy()

    const after = await freshUser()
    expect((after.passkeys ?? []).some((p) => p.credentialId === 'cred-single-use')).toBe(true)
    expect(after.enrollment?.tokenHash ?? null).toBeNull()

    const secondUse = await endpoint('/passkey/enroll/options').handler(makeReq({ body: { token } }))
    expect(secondUse.status).toBe(401)
  })

  it('issuing a second link invalidates the first', async () => {
    const first = await issueToken(member.id)
    const second = await issueToken(member.id)
    const firstRes = await endpoint('/passkey/enroll/options').handler(
      makeReq({ body: { token: first } }),
    )
    expect(firstRes.status).toBe(401)
    const secondRes = await endpoint('/passkey/enroll/options').handler(
      makeReq({ body: { token: second } }),
    )
    expect(secondRes.status).toBe(200)
  })

  it('login verify creates a session and the cookie resolves the member (the /me path)', async () => {
    const token = await issueToken(member.id)
    const { verifyRes } = await enrollWith(token, 'cred-login')
    expect(verifyRes?.status).toBe(200)

    const before = ((await freshUser()).sessions ?? []).length

    mocks.verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 7 },
    } as never)
    const optionsRes = await endpoint('/passkey/login/options').handler(makeReq())
    const challenge = setCookie(optionsRes, 'wellness-challenge')
    const loginRes = await endpoint('/passkey/login/verify').handler(
      makeReq({ body: { response: { id: 'cred-login' } }, cookie: challenge }),
    )
    expect(loginRes.status).toBe(200)
    const tokenCookie = setCookie(loginRes, 'payload-token')
    expect(tokenCookie).toBeTruthy()

    const after = await freshUser()
    expect((after.sessions ?? []).length).toBe(before + 1)
    expect(after.passkeys?.find((p) => p.credentialId === 'cred-login')?.counter).toBe(7)

    // payload.auth() is exactly what /api/users/me runs for verification:
    // the strategy resolves the cookie to the member. Origin is required:
    // with csrf configured, cookie-authed requests without one are anonymous
    // (every real caller sends it - browsers on fetch, the site SSR proxy
    // explicitly).
    const authResult = await payload.auth({
      headers: new Headers({ Cookie: tokenCookie!, Origin: 'http://localhost:3000' }),
    })
    expect(authResult.user?.id).toBe(member.id)
    expect(authResult.user?.email).toBe('sam-passkey-tests@example.com')
  })

  it('lost-device recovery: a fresh link for an already-enrolled account registers a new passkey and kills the old link', async () => {
    // The account already has passkeys from earlier tests. Issue a link,
    // leave it outstanding, then issue another (the "found the old link in
    // chat" case must fail), and enroll with the fresh one.
    const staleLink = await issueToken(member.id)
    const freshLink = await issueToken(member.id)

    const before = ((await freshUser()).passkeys ?? []).length
    expect(before).toBeGreaterThan(0)

    const staleRes = await endpoint('/passkey/enroll/options').handler(
      makeReq({ body: { token: staleLink } }),
    )
    expect(staleRes.status).toBe(401)

    const { verifyRes } = await enrollWith(freshLink, 'cred-recovery')
    expect(verifyRes?.status).toBe(200)
    const after = await freshUser()
    expect((after.passkeys ?? []).length).toBe(before + 1)
    expect((after.passkeys ?? []).some((p) => p.credentialId === 'cred-recovery')).toBe(true)
  })

  it('a garbage cookie resolves to no user', async () => {
    const authResult = await payload.auth({
      headers: new Headers({ Cookie: 'payload-token=not-a-jwt' }),
    })
    expect(authResult.user).toBeNull()
  })
})
