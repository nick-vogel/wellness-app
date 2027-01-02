import type { PoolClient } from 'pg'
import { createLocalReq, getPayload, initTransaction, killTransaction, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import type { User } from '@/payload-types'
import { changeMember } from '@/lib/auth/changeMember'
import { createSessionCookie } from '@/lib/auth/sessions'
import { doneOrQueued } from './helpers/overlap'
import { cookiePair, graphqlCall, restCall, signedInUser } from './helpers/rest'

type DbRead = (args: { collection?: string; req?: { transactionID?: unknown } }) => Promise<unknown>

let payload: Payload
let adminCookie: string

const newMember = (name: string) =>
  payload.create({
    collection: 'users',
    data: { name, email: `${name}-row-lock@example.com`, role: 'member' },
  })

const storedMember = (id: number) =>
  payload.findByID({ collection: 'users', id, depth: 0, showHiddenFields: true })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  ;({ cookie: adminCookie } = await signedInUser(payload, {
    name: 'Admin',
    email: 'admin-row-lock@example.com',
    role: 'admin',
  }))
})

describe('changeMember inside a transaction its caller opened', () => {
  it('leaves the commit or rollback to the caller', async () => {
    const member = await newMember('caller-owns')
    const req = await createLocalReq({}, payload)
    await initTransaction(req)

    await changeMember(req, member.id, () => ({ name: 'changed' }))
    await killTransaction(req)

    expect((await storedMember(member.id)).name).toBe('caller-owns')
  })

  it('leaves the transaction open for the caller when the change fails', async () => {
    const member = await newMember('caller-recovers')
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    const transactionID = await req.transactionID

    const failed = changeMember(req, member.id, () => {
      throw new Error('refused')
    })

    await expect(failed).rejects.toThrow('refused')
    expect(req.transactionID).toBe(transactionID)
    await killTransaction(req)
  })
})

// Runs `other` between a write's own read of the member and its save: the
// reads before it, such as the session check, are outside a transaction.
const afterItsRead = async (write: () => Promise<unknown>, other: () => Promise<unknown>) => {
  const db = payload.db as unknown as Record<'find' | 'findOne', DbRead>
  const original = { find: db.find, findOne: db.findOne }
  let overlapping: Promise<unknown> | undefined
  const readThenOverlap =
    (method: 'find' | 'findOne'): DbRead =>
    async (args) => {
      const result = await original[method].call(db, args)
      if (!overlapping && args.collection === 'users' && args.req?.transactionID) {
        overlapping = other()
        await doneOrQueued(payload, overlapping)
      }
      return result
    }
  db.find = readThenOverlap('find')
  db.findOne = readThenOverlap('findOne')
  try {
    await write()
  } finally {
    Object.assign(db, original)
  }
  expect(overlapping).toBeDefined()
  await overlapping
}

type Save = (member: User, cookie: string) => Promise<unknown>

const saves: Array<[string, Save]> = [
  [
    'a settings save',
    async (member, cookie) => {
      const res = await restCall('PATCH', `users/${member.id}`, {
        cookie,
        body: { weightTrackerEnabled: true },
      })
      expect(res.status).toBe(200)
    },
  ],
  [
    'an admin bulk edit',
    async (member) => {
      const res = await restCall('PATCH', `users?where[id][equals]=${member.id}`, {
        cookie: adminCookie,
        body: { weightTrackerEnabled: true },
      })
      expect(res.status).toBe(200)
    },
  ],
  [
    'a GraphQL updateUser',
    async (member, cookie) => {
      const res = await graphqlCall(
        `mutation { updateUser(id: ${member.id}, data: { weightTrackerEnabled: true }) { id } }`,
        { cookie },
      )
      expect(res.body?.errors).toBeUndefined()
    },
  ],
  [
    'a script that calls payload.update',
    (member) =>
      payload.update({
        collection: 'users',
        id: member.id,
        data: { weightTrackerEnabled: true },
      }),
  ],
]

describe.each(saves)('%s that another device overlaps', (name, save) => {
  const memberFor = async (event: string) => {
    const member = await newMember(`${name}-${event}`.replaceAll(/\W+/g, '-'))
    return { member, cookie: cookiePair(await createSessionCookie(payload, member)) }
  }
  const signedInAs = async (cookie: string) =>
    (await restCall('GET', 'users/me', { cookie })).body.user?.id

  it('keeps a sign-in', async () => {
    const { member, cookie } = await memberFor('sign-in')
    let secondCookie = ''

    await afterItsRead(
      () => save(member, cookie),
      async () => {
        secondCookie = cookiePair(await createSessionCookie(payload, member))
      },
    )

    expect(await signedInAs(secondCookie)).toBe(member.id)
    expect((await storedMember(member.id)).weightTrackerEnabled).toBe(true)
  })

  it('keeps a sign-out', async () => {
    const { member, cookie } = await memberFor('sign-out')
    const leaving = cookiePair(await createSessionCookie(payload, member))

    await afterItsRead(
      () => save(member, cookie),
      async () => {
        const res = await restCall('POST', 'users/logout', { cookie: leaving })
        expect(res.status).toBe(200)
      },
    )

    expect(await signedInAs(leaving)).toBeUndefined()
    expect(await signedInAs(cookie)).toBe(member.id)
  })

  it('keeps an added passkey', async () => {
    const { member, cookie } = await memberFor('passkey')
    const credentialId = `added-during-${member.id}`

    await afterItsRead(
      () => save(member, cookie),
      async () =>
        changeMember(await createLocalReq({}, payload), member.id, (current) => ({
          passkeys: [...(current.passkeys ?? []), { credentialId, publicKey: 'AQID', counter: 0 }],
        })),
    )

    const { passkeys } = await storedMember(member.id)
    expect(passkeys?.map((p) => p.credentialId)).toEqual([credentialId])
  })
})

it.each([
  ['abc', 400],
  ['99999999999', 403],
])('a member updating the impossible id %s still gets a %i', async (id, status) => {
  const member = await newMember(`impossible-id-${status}`)
  const cookie = cookiePair(await createSessionCookie(payload, member))

  const res = await restCall('PATCH', `users/${id}`, { cookie, body: { name: 'x' } })

  expect(res.status).toBe(status)
})

// Taking over an open edit in the admin writes the lock document, then the
// reference to its user. A save or sign-in deletes that same document.
it.each<[string, Save]>([
  saves[0]!,
  ['a sign-in', (member) => createSessionCookie(payload, member)],
])('%s does not deadlock with the member taking over an open edit', async (name, save) => {
  const member = await newMember(`take-over-${name}`.replaceAll(/\W+/g, '-'))
  const cookie = cookiePair(await createSessionCookie(payload, member))
  const self = { relationTo: 'users' as const, value: member.id }
  const { id } = await payload.create({
    collection: 'payload-locked-documents',
    data: { document: self, user: self },
  })
  const takeOver = await (
    payload.db as unknown as { pool: { connect: () => Promise<PoolClient> } }
  ).pool.connect()
  try {
    await takeOver.query('begin')
    await takeOver.query('update payload_locked_documents set updated_at = now() where id = $1', [id])
    const saving = save(member, cookie)
    expect(await doneOrQueued(payload, saving)).toBe(false)

    const reference = takeOver.query(
      `insert into payload_locked_documents_rels (parent_id, path, users_id) values ($1, 'user', $2)`,
      [id, member.id],
    )

    await expect(reference.then(() => takeOver.query('commit'))).resolves.toBeDefined()
    await saving
  } finally {
    await takeOver.query('rollback')
    takeOver.release()
  }
})
