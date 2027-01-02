import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { generateExpiredPayloadCookie, parseCookies, type Endpoint, type PayloadRequest } from 'payload'

import type { User } from '@/payload-types'
import {
  CHALLENGE_COOKIE,
  challengeCookie,
  clearChallengeCookie,
  signChallenge,
  verifyChallenge,
  type ChallengePurpose,
} from './challenge'
import { changeMember } from './changeMember'
import { findUserByEnrollmentToken, hashEnrollmentToken } from './enrollment'
import {
  createSessionCookie,
  destroySession,
  prepareSession,
  removeExpiredSessions,
} from './sessions'
import { assertSessionChecked } from './strategy'
import { expectedOrigins, rpID, rpName } from './webauthn'

type Passkey = NonNullable<User['passkeys']>[number]
type RegistrationInfo = NonNullable<
  Awaited<ReturnType<typeof verifyRegistrationResponse>>['registrationInfo']
>

const json = (data: unknown, status = 200, headers?: Headers) =>
  Response.json(data, { status, headers })

const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    return ((await req.json?.()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

const readChallenge = (req: PayloadRequest, purpose: ChallengePurpose): string | null => {
  const cookies = parseCookies(req.headers)
  return verifyChallenge(cookies.get(CHALLENGE_COOKIE), purpose, req.payload.secret)
}

const registrationOptionsFor = async (user: User) => {
  return generateRegistrationOptions({
    rpName,
    rpID,
    userName: user.email,
    // Discoverable credential so sign-in never asks for an email. userID is
    // deliberately omitted (auto-generated): every lookup keys off
    // credentialId, never userHandle.
    authenticatorSelection: {
      residentKey: 'required',
      // What the verify calls demand by default.
      userVerification: 'required',
    },
    excludeCredentials: (user.passkeys ?? []).map((p) => ({
      id: p.credentialId,
      transports: (p.transports ?? undefined) as never,
    })),
  })
}

const optionsResponse = (
  req: PayloadRequest,
  options: { challenge: string },
  purpose: ChallengePurpose,
): Response =>
  json(
    options,
    200,
    new Headers({
      'Set-Cookie': challengeCookie(signChallenge(options.challenge, purpose, req.payload.secret)),
    }),
  )

const verifyRegistration = async (
  body: Record<string, unknown>,
  expectedChallenge: string,
): Promise<RegistrationInfo | null> => {
  try {
    const verification = await verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpID,
    })
    return verification.verified ? verification.registrationInfo : null
  } catch {
    return null
  }
}

const passkeyFrom = (
  { credential }: RegistrationInfo,
  deviceName: unknown,
): Omit<Passkey, 'id'> => ({
  credentialId: credential.id,
  publicKey: Buffer.from(credential.publicKey).toString('base64url'),
  counter: credential.counter,
  transports: credential.transports ?? null,
  deviceName: (deviceName as string | undefined) ?? null,
  createdAt: new Date().toISOString(),
})

const enrollOptions: Endpoint = {
  path: '/passkey/enroll/options',
  method: 'post',
  handler: async (req) => {
    const body = await readBody(req)
    const token = typeof body.token === 'string' ? body.token : ''
    if (!token) return json({ error: 'missing token' }, 400)

    const user = await findUserByEnrollmentToken(req.payload, token)
    if (!user) return json({ error: 'invalid or expired enrollment link' }, 401)

    const options = await registrationOptionsFor(user)
    return optionsResponse(req, options, 'register')
  },
}

const enrollVerify: Endpoint = {
  path: '/passkey/enroll/verify',
  method: 'post',
  handler: async (req) => {
    const body = await readBody(req)
    const token = typeof body.token === 'string' ? body.token : ''
    if (!token) return json({ error: 'missing token' }, 400)

    const user = await findUserByEnrollmentToken(req.payload, token)
    if (!user) return json({ error: 'invalid or expired enrollment link' }, 401)

    const expectedChallenge = readChallenge(req, 'register')
    if (!expectedChallenge) return json({ error: 'missing or expired challenge' }, 400)

    const registered = await verifyRegistration(body, expectedChallenge)
    if (!registered) return json({ error: 'registration verification failed' }, 401)

    // System-level: there is no req.user yet, the link is the authorization. A
    // second device may have used the link since the lookup above. The link, the
    // passkey and the session change in one write, so a failure leaves the link
    // working.
    const passkey = passkeyFrom(registered, body.deviceName)
    const { session, cookie } = await prepareSession(req.payload, user)
    const enrolled = await changeMember(req, user.id, (current) =>
      current.enrollment?.tokenHash === hashEnrollmentToken(token)
        ? {
            passkeys: [...(current.passkeys ?? []), passkey],
            sessions: [...removeExpiredSessions(current.sessions ?? []), session],
            enrollment: { tokenHash: null, tokenExpiresAt: null },
          }
        : null,
    )
    if (!enrolled) return json({ error: 'invalid or expired enrollment link' }, 401)

    // Signed in immediately after enrollment.
    const headers = new Headers()
    headers.append('Set-Cookie', cookie)
    headers.append('Set-Cookie', clearChallengeCookie())
    return json({ ok: true }, 200, headers)
  },
}

const loginOptions: Endpoint = {
  path: '/passkey/login/options',
  method: 'post',
  handler: async (req) => {
    // No allowCredentials: discoverable credentials identify the member.
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
    })
    return optionsResponse(req, options, 'authenticate')
  },
}

const loginVerify: Endpoint = {
  path: '/passkey/login/verify',
  method: 'post',
  handler: async (req) => {
    const body = await readBody(req)
    const response = body.response as AuthenticationResponseJSON | undefined
    if (!response?.id) return json({ error: 'missing credential' }, 400)

    const expectedChallenge = readChallenge(req, 'authenticate')
    if (!expectedChallenge) return json({ error: 'missing or expired challenge' }, 400)

    // System-level lookup: possession of the credential IS the authorization;
    // no req.user exists before sign-in completes.
    const result = await req.payload.find({
      collection: 'users',
      limit: 1,
      pagination: false,
      showHiddenFields: true,
      where: { 'passkeys.credentialId': { equals: response.id } },
    })
    const user = result.docs[0] as User | undefined
    const passkey = user?.passkeys?.find((p) => p.credentialId === response.id)
    if (!user || !passkey) return json({ error: 'unknown credential' }, 401)

    let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
          counter: passkey.counter,
          transports: (passkey.transports ?? undefined) as never,
        },
      })
    } catch {
      return json({ error: 'authentication verification failed' }, 401)
    }
    if (!verification.verified) return json({ error: 'authentication verification failed' }, 401)

    // The passkey may have been removed since the lookup above. Two sign-ins can
    // finish out of order, so the counter only goes up.
    const { newCounter } = verification.authenticationInfo
    const signedIn = await changeMember(req, user.id, (current) => {
      const passkeys = current.passkeys ?? []
      if (!passkeys.some((p) => p.credentialId === passkey.credentialId)) return null
      return {
        passkeys: passkeys.map((p) =>
          p.credentialId === passkey.credentialId
            ? { ...p, counter: Math.max(p.counter, newCounter) }
            : p,
        ),
      }
    })
    if (!signedIn) return json({ error: 'unknown credential' }, 401)

    const headers = new Headers()
    headers.append('Set-Cookie', await createSessionCookie(req.payload, user))
    headers.append('Set-Cookie', clearChallengeCookie())
    return json({ ok: true }, 200, headers)
  },
}

const addOptions: Endpoint = {
  path: '/passkey/add/options',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return json({ error: 'not signed in' }, 401)
    // User-scoped read of the member's own row (req + overrideAccess: false).
    const user = (await req.payload.findByID({
      collection: 'users',
      id: req.user.id,
      req,
      overrideAccess: false,
    })) as User
    const options = await registrationOptionsFor(user)
    return optionsResponse(req, options, 'register')
  },
}

const addVerify: Endpoint = {
  path: '/passkey/add/verify',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return json({ error: 'not signed in' }, 401)
    const body = await readBody(req)

    const expectedChallenge = readChallenge(req, 'register')
    if (!expectedChallenge) return json({ error: 'missing or expired challenge' }, 400)

    const registered = await verifyRegistration(body, expectedChallenge)
    if (!registered) return json({ error: 'registration verification failed' }, 401)

    const passkey = passkeyFrom(registered, body.deviceName)
    await changeMember(
      req,
      req.user.id,
      (current) => ({ passkeys: [...(current.passkeys ?? []), passkey] }),
      { overrideAccess: false },
    )

    const headers = new Headers()
    headers.append('Set-Cookie', clearChallengeCookie())
    return json({ ok: true }, 200, headers)
  },
}

const logout: Endpoint = {
  path: '/logout',
  method: 'post',
  handler: async (req) => {
    await assertSessionChecked(req)
    const headers = new Headers()
    const authConfig = req.payload.collections.users.config.auth
    headers.append(
      'Set-Cookie',
      generateExpiredPayloadCookie({
        collectionAuthConfig: authConfig,
        cookiePrefix: req.payload.config.cookiePrefix,
      }),
    )
    if (req.user) {
      const sid = (req.user as { _sid?: string })._sid
      if (sid) await destroySession(req, req.user.id, sid)
    }
    return json({ ok: true }, 200, headers)
  },
}

export const passkeyEndpoints: Endpoint[] = [
  enrollOptions,
  enrollVerify,
  loginOptions,
  loginVerify,
  addOptions,
  addVerify,
  logout,
]
