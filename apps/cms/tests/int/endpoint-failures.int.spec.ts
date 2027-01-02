import type { PoolClient } from 'pg'
import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Food, User } from '@/payload-types'

import { createSessionCookie } from '@/lib/auth/sessions'
import { todayInHousehold } from '@/lib/day'
import { doneOrQueued } from './helpers/overlap'
import { cookiePair, restCall } from './helpers/rest'

// A failure on the server is logged and answered as one (wellness#170), never as
// a bad request or a missing row. Calls go through Payload's real REST handler,
// so an error an endpoint throws is answered the way a phone sees it. The
// database failure itself is simulated: one Local API call rejects.

const RAW = 'Connection terminated unexpectedly'
const SAVED_AT = '2026-12-20T12:00:00.000Z'

let payload: Payload
let member: User
let cookie: string

type Operation = 'create' | 'delete' | 'find' | 'findByID' | 'update'

const breakDatabase = (operation: Operation, collection: string) => {
  const real = payload[operation].bind(payload) as (args: { collection: string }) => unknown
  vi.spyOn(payload, operation).mockImplementation(((args: { collection: string }) =>
    args.collection === collection ? Promise.reject(new Error(RAW)) : real(args)) as never)
}

const watchLog = () => vi.spyOn(payload.logger, 'error').mockImplementation(() => undefined)

const loggedError = expect.objectContaining({ err: expect.objectContaining({ message: RAW }) })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  member = await payload.create({
    collection: 'users',
    data: { name: 'Failure Member', email: 'failures@example.com' },
  })
  cookie = cookiePair(await createSessionCookie(payload, member))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('weight', () => {
  const addReading = () =>
    payload.create({
      collection: 'weight-readings',
      data: { member: member.id, recordedAt: SAVED_AT, weightKg: 80, source: 'manual' },
    })

  afterEach(async () => {
    await payload.delete({
      collection: 'weight-readings',
      where: { member: { equals: member.id } },
    })
  })

  it('a save the database refuses is a logged 500 in words the member can read', async () => {
    const log = watchLog()
    breakDatabase('create', 'weight-readings')
    const res = await restCall('POST', 'weight/readings', { cookie, body: { weightLbs: 170 } })
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Could not save your weight. Try again.' })
    expect(log).toHaveBeenCalledWith(loggedError)
  })

  it('an edit the database refuses is a logged 500 in words the member can read', async () => {
    const { id } = await addReading()
    const log = watchLog()
    breakDatabase('update', 'weight-readings')
    const res = await restCall('PATCH', `weight/readings/${id}`, {
      cookie,
      body: { weightLbs: 171 },
    })
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Could not update the reading. Try again.' })
    expect(log).toHaveBeenCalledWith(loggedError)
  })

  it.each(['PATCH', 'DELETE'] as const)(
    '%s: a reading that cannot be looked up is a logged 500, not "not found"',
    async (method) => {
      const { id } = await addReading()
      const log = watchLog()
      breakDatabase('findByID', 'weight-readings')
      const res = await restCall(method, `weight/readings/${id}`, {
        cookie,
        body: { weightLbs: 171 },
      })
      expect(res.status).toBe(500)
      expect(JSON.stringify(res.body)).not.toContain(RAW)
      expect(log).toHaveBeenCalledWith(loggedError)
    },
  )

  it('a delete the database refuses is a logged 500 in words the member can read', async () => {
    const { id } = await addReading()
    const log = watchLog()
    breakDatabase('delete', 'weight-readings')
    const res = await restCall('DELETE', `weight/readings/${id}`, { cookie })
    vi.restoreAllMocks() // The teardown deletes too.
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Could not delete the reading. Try again.' })
    expect(log).toHaveBeenCalledWith(loggedError)
  })

  it('a reading deleted between the read and the delete is "not found"', async () => {
    const { id } = await addReading()
    const remove = payload.delete.bind(payload) as (args: unknown) => Promise<unknown>
    vi.spyOn(payload, 'delete').mockImplementationOnce((async (args: unknown) => {
      await remove({ collection: 'weight-readings', id })
      return remove(args)
    }) as never)
    const res = await restCall('DELETE', `weight/readings/${id}`, { cookie })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Weight reading not found.' })
  })

  it('an edit that waits behind a delete of the same reading is "not found"', async () => {
    const { id } = await addReading()
    const db = (payload.db as unknown as { pool: { connect: () => Promise<PoolClient> } }).pool
    const other = await db.connect()
    let edit: ReturnType<typeof restCall>
    try {
      await other.query('begin')
      await other.query('delete from weight_readings where id = $1', [id])
      edit = restCall('PATCH', `weight/readings/${id}`, { cookie, body: { weightLbs: 171 } })
      expect(await doneOrQueued(payload, edit)).toBe(false)
      await other.query('commit')
    } finally {
      other.release()
    }
    const res = await edit
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Weight reading not found.' })
  })

  it.each(['POST', 'PATCH'] as const)(
    '%s: a save that answers "try again" stored nothing',
    async (method) => {
      const { id } = await addReading()
      const log = watchLog()
      vi.spyOn(payload, 'findGlobal').mockRejectedValue(new Error(RAW))
      const res = await restCall(
        method,
        method === 'POST' ? 'weight/readings' : `weight/readings/${id}`,
        { cookie, body: { weightLbs: 222 } },
      )
      expect(res.status).toBe(500)
      expect(log).toHaveBeenCalledWith(loggedError)
      const { docs } = await payload.find({
        collection: 'weight-readings',
        where: { member: { equals: member.id } },
      })
      expect(docs.map((doc) => doc.weightKg)).toEqual([80])
    },
  )

  it.each(['0000-06-01T00:00:00Z', '-000100-01-01T00:00:00Z'])(
    'the date %s, which the database cannot hold, is a bad request',
    async (recordedAt) => {
      const { id } = await addReading()
      const answers = [
        await restCall('POST', 'weight/readings', { cookie, body: { weightLbs: 170, recordedAt } }),
        await restCall('PATCH', `weight/readings/${id}`, { cookie, body: { recordedAt } }),
      ]
      for (const res of answers) {
        expect(res.status).toBe(400)
        expect(res.body).toEqual({ error: 'Check the date and time. The year must be 1900 or later.' })
      }
    },
  )

  it('an id too large for the database is still "not found"', async () => {
    const res = await restCall('PATCH', 'weight/readings/99999999999', {
      cookie,
      body: { weightLbs: 171 },
    })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Weight reading not found.' })
  })
})

describe('the scan lookup', () => {
  const BARCODE = '4000000000170'

  const scan = async (answer: () => Promise<Response>) => {
    const log = watchLog()
    vi.spyOn(globalThis, 'fetch').mockImplementation(answer)
    const res = await restCall('POST', 'scan', { cookie, body: { barcode: BARCODE } })
    const { totalDocs } = await payload.count({
      collection: 'scans',
      where: { barcode: { equals: BARCODE } },
    })
    return { log, res, rows: totalDocs }
  }

  const unreachable = {
    error: 'We could not reach the food database, so we did not get an answer.',
    reason: 'error',
  }

  it('an error answer is logged with its HTTP status, and the member gets the same 502', async () => {
    const { log, res, rows } = await scan(async () => new Response('down', { status: 503 }))
    expect({ status: res.status, body: res.body, rows }).toEqual({
      status: 502,
      body: unreachable,
      rows: 0,
    })
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }))
  })

  it('a lookup that throws is logged with its error, and the member gets the same 502', async () => {
    const { log, res, rows } = await scan(() => Promise.reject(new Error(RAW)))
    expect({ status: res.status, body: res.body, rows }).toEqual({
      status: 502,
      body: unreachable,
      rows: 0,
    })
    expect(log).toHaveBeenCalledWith(loggedError)
  })
})

describe('a food that cannot be looked up', () => {
  it.each([
    ['GET', 'combos/1', undefined],
    ['POST', 'daily/add', { mealSlot: '1', foodId: 1 }],
  ] as const)('%s %s is a logged 500, not "No such food."', async (method, path, body) => {
    const log = watchLog()
    breakDatabase('findByID', 'foods')
    const res = await restCall(method, path, { cookie, body })
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain(RAW)
    expect(log).toHaveBeenCalledWith(loggedError)
  })
})

describe('the daily writes', () => {
  let oats: Food
  let rice: Food

  const addFood = (name: string) =>
    payload.create({
      collection: 'foods',
      data: { name, macros: { calories: 100, protein: 1, carbs: 1, fat: 1, fiber: 1 } },
    })

  const row = { mealSlot: '1', qty: 1 } as const
  const ownRow = async (data: { food: number } | { quickCalories: number; checked: true }) => {
    const date = todayInHousehold('America/New_York')
    const { id } = await payload.create({
      collection: 'check-offs',
      data: { ...row, member: member.id, date, ...data },
    })
    return id
  }

  const edits = [
    ['daily/swap', (rowId: number) => ({ rowId, foodId: rice.id }), 'Could not swap the item.'],
    [
      'daily/amount',
      (rowId: number) => ({ rowId, amount: 2, unit: 'servings' }),
      'Could not change the amount.',
    ],
    [
      'daily/quick-edit',
      (rowId: number) => ({ rowId, calories: 250 }),
      'Could not change the quick entry.',
    ],
  ] as const

  const rowFor = (path: string) =>
    ownRow(path === 'daily/quick-edit' ? { quickCalories: 200, checked: true } : { food: oats.id })

  beforeAll(async () => {
    oats = await addFood('Failure Oats')
    rice = await addFood('Failure Rice')
  })

  afterEach(async () => {
    await payload.delete({ collection: 'check-offs', where: { member: { equals: member.id } } })
  })

  it.each(edits)(
    '%s: a write the database refuses is a logged 500 in words the member can read',
    async (path, body, text) => {
      const rowId = await rowFor(path)
      const log = watchLog()
      breakDatabase('update', 'check-offs')
      const res = await restCall('POST', path, { cookie, body: body(rowId) })
      expect(res.status).toBe(500)
      expect(res.body).toEqual({ error: `${text} Try again.` })
      expect(log).toHaveBeenCalledWith(loggedError)
    },
  )

  it.each(edits)(
    '%s: a row that cannot be looked up is a logged 500, not "No such row."',
    async (path, body) => {
      const rowId = await rowFor(path)
      const log = watchLog()
      breakDatabase('findByID', 'check-offs')
      const res = await restCall('POST', path, { cookie, body: body(rowId) })
      expect(res.status).toBe(500)
      expect(JSON.stringify(res.body)).not.toContain(RAW)
      expect(log).toHaveBeenCalledWith(loggedError)
    },
  )

  it('combos/:id: a day row that cannot be looked up is a logged 500, not the shared combo', async () => {
    const bowl = await payload.create({
      collection: 'foods',
      data: { name: 'Failure Bowl', isCombo: true, components: [{ food: oats.id, qty: 1 }] },
    })
    const rowId = await ownRow({ food: bowl.id })
    const log = watchLog()
    breakDatabase('findByID', 'check-offs')
    const res = await restCall('GET', `combos/${bowl.id}?rowId=${rowId}`, { cookie })
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain(RAW)
    expect(log).toHaveBeenCalledWith(loggedError)
  })

  it.each(edits)(
    '%s: a row removed between the read and the write is "No such row."',
    async (path, body) => {
      const rowId = await rowFor(path)
      const update = payload.update.bind(payload)
      vi.spyOn(payload, 'update').mockImplementationOnce((async (args: never) => {
        await payload.delete({ collection: 'check-offs', id: rowId })
        return update(args)
      }) as never)
      const res = await restCall('POST', path, { cookie, body: body(rowId) })
      expect(res.status).toBe(404)
      expect(res.body).toEqual({ error: 'No such row.' })
    },
  )

  it('daily/add: a failure inside its transaction is a logged 500 in words the member can read', async () => {
    const log = watchLog()
    breakDatabase('find', 'member-days')
    const res = await restCall('POST', 'daily/add', {
      cookie,
      body: { mealSlot: '1', foodId: oats.id, amount: 1, unit: 'servings' },
    })
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Could not add the item. Try again.' })
    expect(log).toHaveBeenCalledWith(loggedError)
  })

  it('daily/quick: a write the database refuses is a logged 500 in words the member can read', async () => {
    const log = watchLog()
    breakDatabase('create', 'check-offs')
    const res = await restCall('POST', 'daily/quick', {
      cookie,
      body: { mealSlot: '1', calories: 200 },
    })
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Could not add the quick entry. Try again.' })
    expect(log).toHaveBeenCalledWith(loggedError)
  })
})
