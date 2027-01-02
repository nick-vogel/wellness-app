import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { User } from '@/payload-types'
import { restCall, signedInUser } from './helpers/rest'

// wellness#56 sync token management: POST /api/health-sync/token creates or
// rotates, DELETE revokes. Only the token's SHA-256 is stored, the plaintext
// leaves the server once, and no client can write the syncToken fields.

let payload: Payload
let alex: User
let sam: User
let alexCookie: string
let samCookie: string

const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Buffer.from(digest).toString('hex')
}

// The whole stored row, hidden fields included, as an operator would read it.
const storedRow = async (id: number) =>
  (await payload.findByID({
    collection: 'users',
    id,
    depth: 0,
    showHiddenFields: true,
  })) as User

const createToken = async (cookie: string) => restCall('POST', 'health-sync/token', { cookie })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  ;({ user: alex, cookie: alexCookie } = await signedInUser(payload, {
    name: 'Token Alex',
    email: 'sync-token-alex@example.com',
    role: 'admin',
  }))
  ;({ user: sam, cookie: samCookie } = await signedInUser(payload, {
    name: 'Token Sam',
    email: 'sync-token-sam@example.com',
    role: 'member',
  }))
})

describe('POST /api/health-sync/token', () => {
  it('returns a wsync_ token once, uncached, and stores only its SHA-256 on the caller’s row', async () => {
    const res = await createToken(samCookie)

    expect(res.status).toBe(201)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const token = res.body.token as string
    expect(token).toMatch(/^wsync_[A-Za-z0-9_-]{43}$/)

    const row = await storedRow(sam.id)
    expect(row.syncToken?.tokenHash).toBe(await sha256Hex(token))
    expect(row.syncToken?.createdAt).toBe(res.body.createdAt)
    expect(JSON.stringify(row)).not.toContain(token.slice('wsync_'.length))
  })

  it('names the member the token belongs to, by id and name alone', async () => {
    const forSam = await createToken(samCookie)
    const forAlex = await createToken(alexCookie)

    expect(forSam.body.member).toEqual({ id: sam.id, name: 'Token Sam' })
    expect(forAlex.body.member).toEqual({ id: alex.id, name: 'Token Alex' })
  })

  it('rotates: a second create replaces the stored hash with the new token’s', async () => {
    const first = await createToken(samCookie)
    const second = await createToken(samCookie)

    expect(second.status).toBe(201)
    expect(second.body.token).not.toBe(first.body.token)
    const row = await storedRow(sam.id)
    expect(row.syncToken?.tokenHash).toBe(await sha256Hex(second.body.token))
  })

  it('refuses a signed-out request with 401 and writes nothing', async () => {
    const before = (await storedRow(sam.id)).syncToken
    const res = await restCall('POST', 'health-sync/token')
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'Sign in first.' })
    expect((await storedRow(sam.id)).syncToken).toEqual(before)
  })
})

describe('DELETE /api/health-sync/token', () => {
  it('refuses a token that has synced, clears the hash and createdAt, and keeps lastSyncedAt', async () => {
    const created = await createToken(samCookie)
    const sync = () =>
      restCall('POST', 'health-sync/ingest', {
        bearer: created.body.token as string,
        origin: null,
        body: {},
      })
    const synced = await sync()
    expect(synced.status).toBe(200)
    const lastSyncedAt = synced.body.syncedAt as string

    const res = await restCall('DELETE', 'health-sync/token', { cookie: samCookie })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ revoked: true })
    expect((await sync()).status).toBe(401)
    const row = await storedRow(sam.id)
    expect(row.syncToken?.tokenHash ?? null).toBeNull()
    expect(row.syncToken?.createdAt ?? null).toBeNull()
    expect(row.syncToken?.lastSyncedAt).toBe(lastSyncedAt)
  })

  it('refuses a signed-out request with 401 and leaves the token in place', async () => {
    const created = await createToken(samCookie)
    const res = await restCall('DELETE', 'health-sync/token')
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'Sign in first.' })
    expect((await storedRow(sam.id)).syncToken?.tokenHash).toBe(
      await sha256Hex(created.body.token),
    )
  })
})

describe('syncToken fields on the users collection', () => {
  it('never returns tokenHash from /api/users/me or REST GET /api/users/:id', async () => {
    const created = await createToken(samCookie)

    const me = await restCall('GET', 'users/me', { cookie: samCookie })
    expect(me.status).toBe(200)
    expect(me.body.user.syncToken.createdAt).toBe(created.body.createdAt)
    expect(me.body.user.syncToken).not.toHaveProperty('tokenHash')

    const byIdOwn = await restCall('GET', `users/${sam.id}`, { cookie: samCookie })
    const byIdAdmin = await restCall('GET', `users/${sam.id}`, { cookie: alexCookie })
    for (const res of [byIdOwn, byIdAdmin]) {
      expect(res.status).toBe(200)
      expect(res.body.syncToken).not.toHaveProperty('tokenHash')
      expect(JSON.stringify(res.body)).not.toContain(await sha256Hex(created.body.token))
    }
  })

  // The query is the iPhone app's (WebBridge.swift). A missing lastSyncedAt
  // reads there as a lost database, and every reconnect would start over.
  it('gives the iPhone app’s own /me query the id, the name and the exact last sync alone', async () => {
    const query = 'users/me?depth=0&select[name]=true&select[syncToken][lastSyncedAt]=true'
    const created = await createToken(samCookie)
    const synced = await restCall('POST', 'health-sync/ingest', {
      bearer: created.body.token as string,
      origin: null,
      body: {},
    })

    const signedIn = await restCall('GET', query, { cookie: samCookie })
    const signedOut = await restCall('GET', query)

    expect(signedIn.body.user).toMatchObject({ id: sam.id, name: 'Token Sam' })
    expect(signedIn.body.user.syncToken).toEqual({ lastSyncedAt: synced.body.syncedAt })
    expect(signedIn.body.user).not.toHaveProperty('email')
    expect([signedOut.status, signedOut.body.user]).toEqual([200, null])
  })

  it('ignores a syncToken body on PATCH /api/users/:id, from the owner and from the admin role', async () => {
    await createToken(samCookie)
    const before = (await storedRow(sam.id)).syncToken
    const planted = {
      syncToken: {
        tokenHash: await sha256Hex(`wsync_${'B'.repeat(43)}`),
        createdAt: '2026-01-01T00:00:00.000Z',
        lastSyncedAt: '2026-01-01T00:00:00.000Z',
      },
    }

    const own = await restCall('PATCH', `users/${sam.id}`, { cookie: samCookie, body: planted })
    const admin = await restCall('PATCH', `users/${sam.id}`, { cookie: alexCookie, body: planted })

    expect(own.status).toBe(200)
    expect(admin.status).toBe(200)
    expect((await storedRow(sam.id)).syncToken).toEqual(before)
  })

  it('keeps the token when the member turns on the weight tracker', async () => {
    const created = await createToken(samCookie)

    const saved = await restCall('PATCH', `users/${sam.id}`, {
      cookie: samCookie,
      body: { weightTrackerEnabled: true },
    })

    expect(saved.status).toBe(200)
    const row = await storedRow(sam.id)
    expect(row.weightTrackerEnabled).toBe(true)
    expect(row.syncToken?.tokenHash).toBe(await sha256Hex(created.body.token))
  })
})
