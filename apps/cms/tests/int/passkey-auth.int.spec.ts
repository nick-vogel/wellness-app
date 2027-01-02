import { createHash, generateKeyPairSync, sign } from 'crypto'
import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, expect, vi } from 'vitest'
import type { User } from '@/payload-types'

import { passkeyEndpoints } from '@/lib/auth/endpoints'
import { generateEnrollmentToken, TOKEN_TTL_MS } from '@/lib/auth/enrollment'
import { rpID } from '@/lib/auth/webauthn'
import { callEndpoint } from './helpers/endpoint'
import { SITE_ORIGIN } from './helpers/rest'

// Valid signed registrations cannot be hand-fabricated (CBOR attestation), so
// the two SimpleWebAuthn verify functions are mocked at the module boundary and
// everything AROUND them is exercised for real: token lookup/expiry/single-use,
// challenge cookies, session issuance, the strategy's cookie -> user
// resolution. Real ceremony correctness is tests/e2e/passkey.e2e.spec.ts, with
// Playwright's virtual authenticator.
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

  const freshUser = async (): Promise<User> =>
    (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as User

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

  it('login verify creates a session and the cookie resolves the member (the /me path)', async () => {
    await callEndpoint('/health-sync/token', 'post', member)
    const syncTokenHash = (await freshUser()).syncToken?.tokenHash
    expect(syncTokenHash).toBeTruthy()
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
    expect(after.syncToken?.tokenHash).toBe(syncTokenHash)

    // payload.auth() is exactly what /api/users/me runs for verification:
    // the strategy resolves the cookie to the member. Origin is required:
    // with csrf configured, cookie-authed requests without one are anonymous
    // (every real caller sends it - browsers on fetch, the site SSR proxy
    // explicitly).
    const authResult = await payload.auth({
      headers: new Headers({ Cookie: tokenCookie!, Origin: SITE_ORIGIN }),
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

  const startSignIn = async () =>
    setCookie(await endpoint('/passkey/login/options').handler(makeReq()), 'wellness-challenge')

  const finishSignIn = (
    challenge: string | undefined,
    response: { id: string } = { id: 'cred-login' },
  ) =>
    endpoint('/passkey/login/verify').handler(makeReq({ body: { response }, cookie: challenge }))

  const memberWithPasskey = (passkey: { credentialId: string; publicKey: string; counter: number }) =>
    payload.create({
      collection: 'users',
      data: {
        name: passkey.credentialId,
        email: `${passkey.credentialId}@example.com`,
        passkeys: [passkey],
      },
    })

  const memberOf = async (res: Response) =>
    (
      await payload.auth({
        headers: new Headers({
          Cookie: setCookie(res, 'payload-token')!,
          Origin: SITE_ORIGIN,
        }),
      })
    ).user?.id

  it('devices signing in and out at the same moment do not sign each other out', async () => {
    mocks.verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 8 },
    } as never)
    const leaving = await finishSignIn(await startSignIn())
    const signedIn = await payload.auth({
      headers: new Headers({
        Cookie: setCookie(leaving, 'payload-token')!,
        Origin: SITE_ORIGIN,
      }),
    })
    const challenges = await Promise.all([1, 2, 3, 4].map(startSignIn))

    const [signOut, ...signIns] = await Promise.all([
      endpoint('/logout').handler(makeReq({ user: signedIn.user })),
      ...challenges.map((challenge) => finishSignIn(challenge)),
    ])

    expect(signOut!.status).toBe(200)
    expect(await memberOf(leaving)).toBeUndefined()
    expect(await Promise.all(signIns.map(memberOf))).toEqual(Array(4).fill(member.id))
  })

  it('a passkey added while another device signs in is kept', async () => {
    mocks.verifyRegistrationResponse.mockResolvedValue(registrationSuccess('cred-added-meanwhile'))
    mocks.verifyAuthenticationResponse.mockImplementation(async () => {
      const user = { ...member, collection: 'users' }
      const options = await endpoint('/passkey/add/options').handler(makeReq({ user }))
      const added = await endpoint('/passkey/add/verify').handler(
        makeReq({ user, body: {}, cookie: setCookie(options, 'wellness-challenge') }),
      )
      expect(added.status).toBe(200)
      return { verified: true, authenticationInfo: { newCounter: 9 } } as never
    })

    const res = await finishSignIn(await startSignIn())

    expect(res.status).toBe(200)
    const passkeys = (await freshUser()).passkeys ?? []
    expect(passkeys.map((p) => p.credentialId)).toContain('cred-added-meanwhile')
    expect(passkeys.find((p) => p.credentialId === 'cred-login')?.counter).toBe(9)
  })

  it('refuses a passkey that was removed while it was signing in', async () => {
    const owner = await memberWithPasskey({
      credentialId: 'cred-removed',
      publicKey: 'AQID',
      counter: 0,
    })
    mocks.verifyAuthenticationResponse.mockImplementation(async () => {
      await payload.update({ collection: 'users', id: owner.id, data: { passkeys: [] } })
      return { verified: true, authenticationInfo: { newCounter: 1 } } as never
    })

    const res = await finishSignIn(await startSignIn(), { id: 'cred-removed' })

    expect(res.status).toBe(401)
    expect(setCookie(res, 'payload-token')).toBeUndefined()
    const after = await payload.findByID({ collection: 'users', id: owner.id })
    expect(after.sessions ?? []).toEqual([])
  })

  it('keeps the highest counter when the older of two sign-ins finishes last, and accepts both', async () => {
    const owner = await memberWithPasskey({
      credentialId: 'cred-counting',
      publicKey: 'AQID',
      counter: 5,
    })
    const passkey = { id: 'cred-counting' }
    const [older, newer] = [await startSignIn(), await startSignIn()]
    mocks.verifyAuthenticationResponse
      .mockImplementationOnce(async () => {
        expect((await finishSignIn(newer, passkey)).status).toBe(200)
        return { verified: true, authenticationInfo: { newCounter: 6 } } as never
      })
      .mockResolvedValueOnce({ verified: true, authenticationInfo: { newCounter: 7 } } as never)

    const res = await finishSignIn(older, passkey)

    expect(res.status).toBe(200)
    const after = await payload.findByID({ collection: 'users', id: owner.id })
    expect(after.passkeys?.[0]?.counter).toBe(7)
  })

  // The real check, not the mock: a sign-in, unlike a registration, needs only
  // a key pair and a signature.
  it('a synced passkey that always reports 0 signs in every time', async () => {
    const { verifyAuthenticationResponse: realCheck } = await vi.importActual<
      typeof import('@simplewebauthn/server')
    >('@simplewebauthn/server')
    mocks.verifyAuthenticationResponse.mockImplementation(realCheck)
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const { x, y } = publicKey.export({ format: 'jwk' })
    const coseKey = Buffer.concat([
      Buffer.from('a5010203262001215820', 'hex'),
      Buffer.from(x!, 'base64url'),
      Buffer.from('225820', 'hex'),
      Buffer.from(y!, 'base64url'),
    ])
    const id = Buffer.from('synced').toString('base64url')
    await memberWithPasskey({
      credentialId: id,
      publicKey: coseKey.toString('base64url'),
      counter: 0,
    })
    const userPresentVerifiedAndBackedUp = 0x1d
    const authenticatorData = Buffer.concat([
      createHash('sha256').update(rpID).digest(),
      Buffer.from([userPresentVerifiedAndBackedUp, 0, 0, 0, 0]),
    ])
    const clientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: 'auth-challenge', origin: SITE_ORIGIN }),
    )
    const signed = Buffer.concat([
      authenticatorData,
      createHash('sha256').update(clientData).digest(),
    ])
    const response = {
      id,
      rawId: id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        authenticatorData: authenticatorData.toString('base64url'),
        clientDataJSON: clientData.toString('base64url'),
        signature: sign('sha256', signed, privateKey).toString('base64url'),
      },
    }

    const first = await finishSignIn(await startSignIn(), response)
    const second = await finishSignIn(await startSignIn(), response)

    expect([first.status, second.status]).toEqual([200, 200])
  })

  it('one enrollment link registers one passkey when two devices finish it together', async () => {
    const token = await issueToken(member.id)
    const cookie = setCookie(
      await endpoint('/passkey/enroll/options').handler(makeReq({ body: { token } })),
      'wellness-challenge',
    )
    const before = ((await freshUser()).passkeys ?? []).length
    mocks.verifyRegistrationResponse.mockImplementation(async ({ response }) =>
      registrationSuccess(response.id),
    )

    const results = await Promise.all(
      ['cred-twin-a', 'cred-twin-b'].map((id) =>
        endpoint('/passkey/enroll/verify').handler(
          makeReq({ body: { token, response: { id } }, cookie }),
        ),
      ),
    )

    expect(results.map((res) => res.status).sort()).toEqual([200, 401])
    expect((await freshUser()).passkeys).toHaveLength(before + 1)
  })

  it.each(['beginTransaction', 'find', 'findOne', 'updateOne', 'commitTransaction'] as const)(
    'an enrollment link still works after any %s fails during it',
    async (step) => {
      const db = payload.db as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
      const real = db[step]!
      let failures = 0
      for (let failing = 1; ; failing++) {
        const token = await issueToken(member.id)
        const credentialId = `cred-${step}-${failing}`
        let calls = 0
        db[step] = async (...args) => {
          calls += 1
          if (calls === failing) throw new Error('database failed')
          return real.apply(db, args)
        }
        const attempt = await enrollWith(token, credentialId).catch((error: Error) => error)
        db[step] = real
        if (calls < failing) break

        failures += 1
        expect(attempt).toEqual(new Error('database failed'))
        const { verifyRes } = await enrollWith(token, credentialId)
        expect(verifyRes?.status).toBe(200)
        expect(await memberOf(verifyRes!)).toBe(member.id)
      }
      expect(failures).toBeGreaterThan(0)
    },
  )
})
