import type { PoolClient } from 'pg'
import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { User } from '@/payload-types'

import { createSessionCookie } from '@/lib/auth/sessions'
import { doneOrQueued } from './helpers/overlap'
import { cookiePair, restCall } from './helpers/rest'

// Two writes to one weight reading at once. They queue on the reading, whichever
// route each came by.

let payload: Payload
let member: User
let cookie: string

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  member = await payload.create({
    collection: 'users',
    data: { name: 'Weight Lock', email: 'weight-row-lock@example.com' },
  })
  cookie = cookiePair(await createSessionCookie(payload, member))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await payload.delete({ collection: 'weight-readings', where: { member: { equals: member.id } } })
})

const addReading = () =>
  payload.create({
    collection: 'weight-readings',
    data: { member: member.id, recordedAt: '2026-12-20T12:00:00.000Z', weightKg: 80, source: 'manual' },
  })

const openInAdmin = (id: number) =>
  payload.create({
    collection: 'payload-locked-documents',
    data: {
      document: { relationTo: 'weight-readings', value: id },
      user: { relationTo: 'users', value: member.id },
    },
  })

/** Holds the first write right after Payload removes the reading's open-edit document. */
const pauseFirstAfterOpenEdit = () => {
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  let arrive = () => {}
  const arrived = new Promise<void>((resolve) => (arrive = resolve))
  const real = payload.db.deleteMany.bind(payload.db)
  let calls = 0
  vi.spyOn(payload.db, 'deleteMany').mockImplementation(async (args) => {
    const first = args.collection === 'payload-locked-documents' && ++calls === 1
    await real(args)
    if (first) {
      arrive()
      await released
    }
  })
  return { arrived, release }
}

it.each([
  ['a delete', 'DELETE', 'weight/readings', undefined, 404],
  ['an /admin save', 'PATCH', 'weight-readings', { weightKg: 79 }, 200],
] as const)('an edit does not deadlock with %s of a reading that is open in /admin', async (_name, method, path, body, edited) => {
  const { id } = await addReading()
  await openInAdmin(id)
  const pause = pauseFirstAfterOpenEdit()
  const first = restCall(method, `${path}/${id}`, { cookie, body })
  await pause.arrived
  const edit = restCall('PATCH', `weight/readings/${id}`, { cookie, body: { weightLbs: 171 } })
  const waited = !(await doneOrQueued(payload, edit))
  pause.release()
  expect({ waited, first: (await first).status, edit: (await edit).status }).toEqual({
    waited: true,
    first: 200,
    edit: edited,
  })
})

it('an edit over the plain REST route that waits behind a delete is not a server fault', async () => {
  const { id } = await addReading()
  const other = await (payload.db as unknown as { pool: { connect: () => Promise<PoolClient> } }).pool.connect()
  try {
    await other.query('begin')
    await other.query('delete from weight_readings where id = $1', [id])
    const edit = restCall('PATCH', `weight-readings/${id}`, { cookie, body: { weightKg: 81 } })
    expect(await doneOrQueued(payload, edit)).toBe(false)
    await other.query('commit')
    expect((await edit).status).toBe(403)
  } finally {
    await other.query('rollback')
    other.release()
  }
})
