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
import { findUserByEnrollmentToken } from './enrollment'
import { createSessionCookie, destroySession } from './sessions'
import { expectedOrigins, rpID, rpName } from './webauthn'

type Passkey = NonNullable<User['passkeys']>[number]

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
      userVerification: 'preferred',
    },
    excludeCredentials: (user.passkeys ?? []).map((p) => ({
      id: p.credentialId,
      transports: (p.transports ?? undefined) as never,
    })),
  })
}

// Appends the verified credential to the user's passkeys. System-level
// update: during enrollment there is no req.user yet, and the self-service
// add path passes userScoped to run through access control instead.
const appendPasskey = async (
  req: PayloadRequest,
  user: User,
  registrationInfo: NonNullable<
    Awaited<ReturnType<typeof verifyRegistrationResponse>>['registrationInfo']
  >,
  deviceName: string | undefined,
  opts: { userScoped: boolean; clearEnrollment: boolean },
) => {
  const { credential } = registrationInfo
  const passkey: Omit<Passkey, 'id'> = {
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    transports: credential.transports ?? null,
    deviceName: deviceName ?? null,
    createdAt: new Date().toISOString(),
  }
  const data: Record<string, unknown> = {
    passkeys: [...(user.passkeys ?? []), passkey],
  }
  if (opts.clearEnrollment) {
    // Single-use: consume the link on successful registration.
    data.enrollment = { tokenHash: null, tokenExpiresAt: null }
  }
  return req.payload.update({
    collection: 'users',
    id: user.id,
    data,
    ...(opts.userScoped ? { req, overrideAccess: false } : {}),
  })
}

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
    const headers = new Headers()
    headers.append(
      'Set-Cookie',
      challengeCookie(signChallenge(options.challenge, 'register', req.payload.secret)),
    )
    return json(options, 200, headers)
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

    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as RegistrationResponseJSON,
        expectedChallenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
      })
    } catch {
      return json({ error: 'registration verification failed' }, 401)
    }
    if (!verification.verified || !verification.registrationInfo) {
      return json({ error: 'registration verification failed' }, 401)
    }

    await appendPasskey(req, user, verification.registrationInfo, body.deviceName as string | undefined, {
      userScoped: false,
      clearEnrollment: true,
    })

    // Signed in immediately after enrollment.
    const headers = new Headers()
    headers.append('Set-Cookie', await createSessionCookie(req.payload, user))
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
      userVerification: 'preferred',
    })
    const headers = new Headers()
    headers.append(
      'Set-Cookie',
      challengeCookie(signChallenge(options.challenge, 'authenticate', req.payload.secret)),
    )
    return json(options, 200, headers)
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

    await req.payload.update({
      collection: 'users',
      id: user.id,
      data: {
        passkeys: (user.passkeys ?? []).map((p) =>
          p.credentialId === passkey.credentialId
            ? { ...p, counter: verification.authenticationInfo.newCounter }
            : p,
        ),
      },
    })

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
    const headers = new Headers()
    headers.append(
      'Set-Cookie',
      challengeCookie(signChallenge(options.challenge, 'register', req.payload.secret)),
    )
    return json(options, 200, headers)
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

    const user = (await req.payload.findByID({
      collection: 'users',
      id: req.user.id,
      req,
      overrideAccess: false,
    })) as User

    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as RegistrationResponseJSON,
        expectedChallenge,
        expectedOrigin: expectedOrigins,
        expectedRPID: rpID,
      })
    } catch {
      return json({ error: 'registration verification failed' }, 401)
    }
    if (!verification.verified || !verification.registrationInfo) {
      return json({ error: 'registration verification failed' }, 401)
    }

    await appendPasskey(req, user, verification.registrationInfo, body.deviceName as string | undefined, {
      userScoped: true,
      clearEnrollment: false,
    })

    const headers = new Headers()
    headers.append('Set-Cookie', clearChallengeCookie())
    return json({ ok: true }, 200, headers)
  },
}

const logout: Endpoint = {
  path: '/logout',
  method: 'post',
  handler: async (req) => {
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
      if (sid) {
        // User-scoped in spirit: only ever touches the caller's own row.
        const user = (await req.payload.findByID({
          collection: 'users',
          id: req.user.id,
          req,
          overrideAccess: false,
          showHiddenFields: true,
        })) as User
        await destroySession(req.payload, user, sid)
      }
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
