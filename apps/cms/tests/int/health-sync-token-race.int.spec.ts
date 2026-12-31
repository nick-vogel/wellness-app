import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { User } from '@/payload-types'
import { createSessionCookie } from '@/lib/auth/sessions'
import { cookiePair, graphqlCall, restCall, type CallResult } from './helpers/rest'

// wellness#54 pre-PR review 7 finding 1: the token endpoints own the sync
// token's hash and createdAt, the ingest owns lastSyncedAt, and neither may
// overwrite the other's columns when the two requests overlap.

let payload: Payload
let member: User
let memberCookie: string
let adminCookie: string

type DbMethod = 'find' | 'updateOne'
type DbArgs = { collection?: string; where?: unknown; data?: unknown }

// Runs `interleave` to completion inside the first adapter call that `match`
// accepts, before (updateOne) or after (find) the real call, then finishes
// `run`. When no adapter call matches, `interleave` runs after `run`.
const interleaved = async <T>(
  method: DbMethod,
  match: (args: DbArgs) => boolean,
  run: () => Promise<T>,
  interleave: () => Promise<CallResult>,
): Promise<{ runRes: T; otherRes: CallResult }> => {
  const db = payload.db as unknown as Record<DbMethod, (args: DbArgs) => Promise<unknown>>
  const original = db[method]
  let other: Promise<CallResult> | null = null
  db[method] = async (args: DbArgs) => {
    if (other || !match(args)) return original.call(db, args)
    other = interleave()
    if (method === 'find') {
      const result = await original.call(db, args)
      await other
      return result
    }
    await other
    return original.call(db, args)
  }
  try {
    const runRes = await run()
    return { runRes, otherRes: await (other ?? interleave()) }
  } finally {
    db[method] = original
  }
}

const syncTokenData = (args: DbArgs) =>
  args.collection === 'users'
    ? ((args.data as { syncToken?: Record<string, unknown> } | undefined)?.syncToken ?? null)
    : null

const ingestsLastSyncedAt = (args: DbArgs) => {
  const syncToken = syncTokenData(args)
  return Boolean(syncToken?.lastSyncedAt && syncToken.tokenHash)
}

const writesTokenHash = (args: DbArgs) => Boolean(syncTokenData(args)?.tokenHash)

const looksUpSyncToken = (args: DbArgs) =>
  args.collection === 'users' && JSON.stringify(args.where ?? {}).includes('syncToken.tokenHash')

const issue = async () => {
  const res = await restCall('POST', 'health-sync/token', { cookie: memberCookie })
  expect(res.status).toBe(201)
  return res.body.token as string
}

const ingest = (token: string) =>
  restCall('POST', 'health-sync/ingest', { bearer: token, origin: null, body: {} })

const revoke = () => restCall('DELETE', 'health-sync/token', { cookie: memberCookie })
const rotate = () => restCall('POST', 'health-sync/token', { cookie: memberCookie })

const lastSyncedAt = async () =>
  (
    (await payload.findByID({
      collection: 'users',
      id: member.id,
      depth: 0,
      showHiddenFields: true,
    })) as User
  ).syncToken?.lastSyncedAt ?? null

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  member = await payload.create({
    collection: 'users',
    data: { name: 'Race Member', email: 'sync-token-race@example.com', role: 'member' },
  })
  memberCookie = cookiePair(await createSessionCookie(payload, member))
  const admin = await payload.create({
    collection: 'users',
    data: { name: 'Race Admin', email: 'sync-token-race-admin@example.com', role: 'admin' },
  })
  adminCookie = cookiePair(await createSessionCookie(payload, admin))
})

describe('a token change landing inside the ingest’s lastSyncedAt write', () => {
  it('leaves a revoked token revoked', async () => {
    const token = await issue()

    const { otherRes } = await interleaved('updateOne', ingestsLastSyncedAt, () => ingest(token), revoke)

    expect(otherRes.status).toBe(200)
    expect((await ingest(token)).status).toBe(401)
  })

  it('keeps the rotated token and refuses the one it replaced', async () => {
    const oldToken = await issue()

    const { otherRes } = await interleaved('updateOne', ingestsLastSyncedAt, () => ingest(oldToken), rotate)

    expect(otherRes.status).toBe(201)
    expect((await ingest(oldToken)).status).toBe(401)
    expect((await ingest(otherRes.body.token as string)).status).toBe(200)
  })
})

describe('a token change landing after the ingest found its member', () => {
  it('leaves a revoked token revoked and lastSyncedAt where the revoke left it', async () => {
    const token = await issue()
    const before = await lastSyncedAt()

    const { runRes } = await interleaved('find', looksUpSyncToken, () => ingest(token), revoke)

    expect(runRes.status).toBe(200)
    expect(await lastSyncedAt()).toBe(before)
    expect((await ingest(token)).status).toBe(401)
  })

  it('keeps the rotated token and does not stamp lastSyncedAt for the one it replaced', async () => {
    const oldToken = await issue()
    const before = await lastSyncedAt()

    const { runRes, otherRes } = await interleaved(
      'find',
      looksUpSyncToken,
      () => ingest(oldToken),
      rotate,
    )

    expect(runRes.status).toBe(200)
    expect(await lastSyncedAt()).toBe(before)
    expect((await ingest(oldToken)).status).toBe(401)
    expect((await ingest(otherRes.body.token as string)).status).toBe(200)
  })
})

describe('an ingest landing inside a rotate’s token write', () => {
  it('keeps the lastSyncedAt of the ingest that succeeded', async () => {
    const oldToken = await issue()
    const before = await lastSyncedAt()

    const { runRes, otherRes: ingestRes } = await interleaved(
      'updateOne',
      writesTokenHash,
      rotate,
      () => ingest(oldToken),
    )

    expect(runRes.status).toBe(201)
    expect(await lastSyncedAt()).toBe(
      ingestRes.status === 200 ? (ingestRes.body.syncedAt as string) : before,
    )
  })
})

const savesUsersRow = (args: DbArgs) => args.collection === 'users'

const expectOk = (res: CallResult) => {
  expect(res.status).toBe(200)
  expect(res.body?.errors ?? []).toEqual([])
}

const rename = () => `Race Member ${Math.random()}`

const userWriters: Array<[string, () => Promise<void>]> = [
  [
    'a settings save',
    async () =>
      expectOk(
        await restCall('PATCH', `users/${member.id}`, {
          cookie: memberCookie,
          body: { name: rename() },
        }),
      ),
  ],
  [
    'a sign-in',
    async () => {
      const fresh = await payload.findByID({
        collection: 'users',
        id: member.id,
        depth: 0,
        showHiddenFields: true,
      })
      await createSessionCookie(payload, fresh)
    },
  ],
  [
    'an admin bulk edit',
    async () =>
      expectOk(
        await restCall('PATCH', `users?where[id][equals]=${member.id}`, {
          cookie: adminCookie,
          body: { name: rename() },
        }),
      ),
  ],
  [
    'a GraphQL updateUser',
    async () =>
      expectOk(
        await graphqlCall(
          `mutation { updateUser(id: ${member.id}, data: { name: "${rename()}" }) { id } }`,
          { cookie: memberCookie },
        ),
      ),
  ],
]

describe('a sync token change landing inside another write to the member’s row', () => {
  it.each(userWriters)('%s leaves a revoked token revoked', async (_, write) => {
    const token = await issue()

    const { otherRes } = await interleaved('updateOne', savesUsersRow, write, revoke)

    expect(otherRes.status).toBe(200)
    expect((await ingest(token)).status).toBe(401)
  })

  it.each(userWriters)('%s keeps the rotated token and refuses the one it replaced', async (_, write) => {
    const oldToken = await issue()

    const { otherRes } = await interleaved('updateOne', savesUsersRow, write, rotate)

    expect(otherRes.status).toBe(201)
    expect((await ingest(oldToken)).status).toBe(401)
    expect((await ingest(otherRes.body.token as string)).status).toBe(200)
  })

  it.each(userWriters)('%s keeps the lastSyncedAt an ingest stamped', async (_, write) => {
    const token = await issue()

    const { otherRes } = await interleaved('updateOne', savesUsersRow, write, () => ingest(token))

    expect(otherRes.status).toBe(200)
    expect(await lastSyncedAt()).toBe(otherRes.body.syncedAt)
  })
})
