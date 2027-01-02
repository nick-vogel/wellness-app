import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  type Payload,
  type PayloadRequest,
} from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import { transactionDb } from '@/lib/lockRow'
import type { User } from '@/payload-types'
import { doneOrQueued } from './helpers/overlap'
import { restCall, signedInUser } from './helpers/rest'

// What a member is told when a delete is refused, and when it meets another
// write. Which uses refuse a delete is tested with each collection.

let payload: Payload
let alex: User
let cookie: string

const macros = { calories: 100, protein: 10, carbs: 10, fat: 2, fiber: 1 }
const newFood = (name: string) => payload.create({ collection: 'foods', data: { name, macros } })
const newDinner = (name: string) => payload.create({ collection: 'dinners', data: { name } })
const newCategory = (name: string) =>
  payload.create({ collection: 'exercise-categories', data: { name } })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  ;({ user: alex, cookie } = await signedInUser(payload, {
    name: 'Guard Alex',
    email: 'guard-alex@test.local',
    role: 'member',
  }))
})

/** Deletes over REST while `other` holds an open transaction, which then commits. */
const deleteDuring = async (path: string, other: (req: PayloadRequest) => Promise<unknown>) => {
  const req = await createLocalReq({ user: alex }, payload)
  await initTransaction(req)
  try {
    await other(req)
    const deletion = restCall('DELETE', path, { cookie })
    expect(await doneOrQueued(payload, deletion)).toBe(false)
    await commitTransaction(req)
    const { status, body } = await deletion
    return { status, message: body.errors?.[0]?.message }
  } finally {
    await killTransaction(req)
  }
}

describe('a delete that meets another write', () => {
  // The first delete also holds the table the second one's check reads, so the
  // second has always found the document before the first one commits.
  it.each([
    ['foods', 'meal_day_templates', newFood, 'This food has already been deleted.'],
    ['dinners', 'meal_day_templates', newDinner, 'This dinner has already been deleted.'],
    [
      'exercise-categories',
      'exercises',
      newCategory,
      'This exercise category has already been deleted.',
    ],
  ] as const)('the second of two deletes in %s is told it is gone', async (collection, table, create, message) => {
    const { id } = await create(`Guard Twice ${collection}`)
    const answer = await deleteDuring(`/${collection}/${id}`, async (req) => {
      await payload.delete({ collection, id, req })
      const db = await transactionDb(req, 'test')
      await db.execute(sql`lock table ${sql.identifier(table)} in access exclusive mode`)
    })
    expect(answer).toEqual({ status: 404, message })
  })

  it('a category is refused by name when an exercise is being added to it', async () => {
    const category = await newCategory('Guard Race Category')
    const answer = await deleteDuring(`/exercise-categories/${category.id}`, (req) =>
      payload.create({
        collection: 'exercises',
        data: { name: 'Guard Race Exercise', category: category.id },
        req,
      }),
    )
    expect(answer).toEqual({
      status: 400,
      message:
        'Cannot delete this exercise category: referenced by exercises: "Guard Race Exercise".',
    })
  })

  it('a food is refused by name when a day template is being saved with it', async () => {
    const food = await newFood('Guard Race Food')
    const dinner = await newDinner('Guard Race Dinner')
    const answer = await deleteDuring(`/foods/${food.id}`, (req) =>
      payload.create({
        collection: 'meal-day-templates',
        data: {
          member: alex.id,
          dinner: dinner.id,
          rows: [{ mealSlot: '1', food: food.id, qty: 1 }],
        },
        req,
      }),
    )
    expect(answer).toEqual({
      status: 400,
      message:
        'Cannot delete this food: referenced by day templates: "Guard Alex - Guard Race Dinner - without gate".',
    })
  })
})

// More than Payload's default page of 10, so the count is of all of them.
describe('a refusal with many uses names five and counts the rest', () => {
  const ELEVEN = Array.from({ length: 11 }, (_, i) => `Use ${i + 1}`)

  const refusal = async (path: string) => {
    const { status, body } = await restCall('DELETE', path, { cookie })
    expect(status).toBe(400)
    return body.errors[0].message as string
  }

  it('of a food, in combos and day templates', async () => {
    const food = await newFood('Guard Staple')
    for (const use of ELEVEN) {
      await payload.create({
        collection: 'foods',
        data: { name: `Combo ${use}`, isCombo: true, components: [{ food: food.id, qty: 1 }] },
      })
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: alex.id,
          dinner: (await newDinner(`Dinner ${use}`)).id,
          rows: [{ mealSlot: '1', food: food.id, qty: 1 }],
        },
      })
    }
    const message = await refusal(`/foods/${food.id}`)
    expect(message).toMatch(/combos: ("Combo Use \d+", ){4}"Combo Use \d+" and 6 more;/)
    expect(message).toMatch(/day templates: ("[^"]+ - Dinner Use \d+ - [^"]+"(, )?){5} and 6 more\.$/)
  })

  it('of a dinner', async () => {
    const dinner = await newDinner('Guard Common Dinner')
    for (const use of ELEVEN) {
      const member = await payload.create({
        collection: 'users',
        data: { name: `Member ${use}`, email: `guard-${use.replace(' ', '-')}@test.local` },
      })
      await payload.create({
        collection: 'meal-day-templates',
        data: { member: member.id, dinner: dinner.id },
      })
    }
    const message = await refusal(`/dinners/${dinner.id}`)
    expect(message).toMatch(/day templates: ("Member Use \d+ - [^"]+"(, )?){5} and 6 more\.$/)
  })

  it('of an exercise, and of a workout day template', async () => {
    const exercise = await payload.create({
      collection: 'exercises',
      data: { name: 'Guard Squat', category: (await newCategory('Guard Legs')).id },
    })
    for (const use of ELEVEN) {
      await payload.create({
        collection: 'workout-day-templates',
        data: { name: `Day ${use}`, exercises: [{ exercise: exercise.id }] },
      })
    }
    const day = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Guard Day' },
    })
    for (const use of ELEVEN) {
      await payload.create({
        collection: 'week-programs',
        data: { name: `Week ${use}`, days: [{ day: day.id }], scheme: { sets: 5, reps: '5' } },
      })
    }
    const ofExercise = await refusal(`/exercises/${exercise.id}`)
    expect(ofExercise).toMatch(/day templates: ("Day Use \d+"(, )?){5} and 6 more\.$/)
    const ofDay = await refusal(`/workout-day-templates/${day.id}`)
    expect(ofDay).toMatch(/week programs: ("Week Use \d+"(, )?){5} and 6 more\.$/)
  })
})
