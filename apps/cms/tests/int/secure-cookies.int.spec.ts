import crypto from 'crypto'
import { SignJWT } from 'jose'
import { getPayload, type Payload } from 'payload'

import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { User } from '@/payload-types'

// The config reads the public URL once, when it loads.
vi.hoisted(() => {
  process.env.PUBLIC_SITE_URL = 'https://health.example'
  process.env.PUBLIC_CMS_URL = 'https://health.example'
})

import config from '@/payload.config'
import { createSessionCookie } from '@/lib/auth/sessions'
import { cookiePair, restCall } from './helpers/rest'

// sign-in.int.spec.ts holds the other half: no Secure on http. What a browser
// does when a Secure cookie replaces a plain one is outside this suite.

let payload: Payload
let member: User

const attributes = (setCookie: string) => setCookie.split('; ').slice(1)

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  member = await payload.create({
    collection: 'users',
    data: { name: 'Secure', email: 'secure-cookies@example.com' },
  })
})

describe('on an https site', () => {
  it('the session cookie is Secure when it is set and when sign-out clears it', async () => {
    const cookie = await createSessionCookie(payload, member)
    expect(attributes(cookie)).toContain('Secure=true')

    const res = await restCall('POST', 'users/logout', { cookie: cookiePair(cookie) })
    expect(attributes(res.headers.getSetCookie()[0]!)).toContain('Secure=true')
  })

  it('the challenge cookie is Secure', async () => {
    const res = await restCall('POST', 'users/passkey/login/options')
    expect(attributes(res.headers.getSetCookie()[0]!)).toContain('Secure')
  })

  it('a member who signed in before cookies were Secure is still signed in', async () => {
    const sid = crypto.randomUUID()
    const issued = Date.now() - 20 * 24 * 60 * 60 * 1000
    const expires = issued + 5_184_000 * 1000
    await payload.update({
      collection: 'users',
      id: member.id,
      data: {
        sessions: [
          {
            id: sid,
            createdAt: new Date(issued).toISOString(),
            expiresAt: new Date(expires).toISOString(),
          },
        ],
      },
    })
    // Written out, not made by the code under test: the token the cms issued
    // before wellness#144.
    const token = await new SignJWT({ id: member.id, collection: 'users', email: member.email, sid })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuedAt(Math.floor(issued / 1000))
      .setExpirationTime(Math.floor(expires / 1000))
      .sign(new TextEncoder().encode(payload.secret))

    const res = await restCall('GET', 'users/me', { cookie: `payload-token=${token}` })

    expect(res.body.user?.id).toBe(member.id)
  })
})
