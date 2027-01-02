import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

import { importMembers } from '@/seed/import-members'
import { importNutrition } from '@/seed/import-nutrition'
import { importCardio, importWorkouts } from '@/seed/import-workouts'
import { parseNutritionWorkbook } from '@/seed/nutrition-parser'
import type { SeedMember } from '@/seed/seed-data'
import { startSeedRun } from '@/seed/seed-run'
import { parseWorkoutWorkbook } from '@/seed/workouts-parser'

// verify:nutrition and verify:workouts on a household that shares no names with
// the demo one (wellness#129). The real scripts run, imported here: a child
// process each took 18 s of Payload startup in CI. Not covered: the `payload run`
// command in package.json that starts them.

const DINNERS = ['Tacos', 'Beef tacos', 'Fish tacos', 'Tofu tacos', 'Bean tacos', 'Egg tacos']
const members: SeedMember[] = [
  {
    name: 'Verify Pat',
    email: 'verify-pat@example.com',
    templateSheets: ['Pat oats', 'Pat no oats'],
    macroTargets: { calories: 2000, protein: 150, carbs: 200, fat: 60 },
  },
]

const dir = mkdtempSync(path.join(tmpdir(), 'seed-verify-'))
const writeWorkbook = (name: string, sheets: Record<string, unknown[][]>) => {
  const wb = XLSX.utils.book_new()
  for (const [sheet, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet)
  }
  const file = path.join(dir, name)
  writeFileSync(file, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  return file
}
// One 8-column group per dinner, each with one food.
const daySheet = (food: string) => [
  [],
  DINNERS.flatMap((dinner) => [dinner, ...Array(7).fill(null)]),
  DINNERS.flatMap(() => ['Meal 1', food, 1, ...Array(5).fill(null)]),
]

// One gating food per household: this file seeds its own, and the other spec
// files on this database expect none.
let payload: Payload
const clearGatingFlag = () =>
  payload.update({
    collection: 'foods',
    where: { isGatingFood: { equals: true } },
    data: { isGatingFood: false },
  })
afterAll(clearGatingFlag)

beforeAll(async () => {
  writeFileSync(path.join(dir, 'members.json'), JSON.stringify(members))
  const nutrition = writeWorkbook('Nutrition.xlsx', {
    Sheet1: [
      [],
      ['Food', 'Qty', 'Cal', 'P', 'C', 'F', 'Fiber'],
      ['Verify protein oats', 1, 200, 20, 20, 5, 4],
      ['Verify eggs', 1, 70, 6, 0, 5, 0],
    ],
    'Pat oats': daySheet('Verify protein oats'),
    'Pat no oats': daySheet('Verify eggs'),
  })
  const workouts = writeWorkbook('Workout Plans.xlsx', {
    Sheet1: [
      ['Verify Legs', null, null, null, null, 'Verify Day'],
      ['Verify Squat', null, null, null, null, 'Verify Squat'],
    ],
    Sheet2: [['Verify week 3x10'], ['Verify Day', 'Verify Squat']],
  })

  payload = await getPayload({ config: await config })
  await clearGatingFlag()
  const run = await startSeedRun(payload, 'verify', false)
  await importMembers(run, members)
  await importNutrition(run, parseNutritionWorkbook(nutrition, members), members, 'members.json')
  await importWorkouts(run, parseWorkoutWorkbook(workouts))
  await importCardio(run)
})

/** What the script prints, and the code it exits with. */
const verify = async (script: () => Promise<unknown>) => {
  const lines: string[] = []
  const exited = new Error('the script exited')
  let code: unknown
  const print = (...args: unknown[]) => void lines.push(args.join(' '))
  const spies = [
    vi.spyOn(console, 'log').mockImplementation(print),
    vi.spyOn(console, 'error').mockImplementation(print),
    vi.spyOn(process, 'exit').mockImplementation((status) => {
      code = status
      throw exited
    }),
  ]
  const before = process.env.SEED_DATA_DIR
  process.env.SEED_DATA_DIR = dir
  try {
    await script()
  } catch (error) {
    if (error !== exited) throw error
  } finally {
    if (before === undefined) delete process.env.SEED_DATA_DIR
    else process.env.SEED_DATA_DIR = before
    for (const spy of spies) spy.mockRestore()
  }
  return { code, output: lines.join('\n') }
}

describe('the verify scripts on a household with its own names', () => {
  it('verify:nutrition finds a dinner among six with the same word in the name', async () => {
    const { code, output } = await verify(() => import('@/seed/verify-nutrition'))
    expect(code, output).toBe(0)
    expect(output).toContain('resolved days checked: 12, diff-clean: 12')
  })

  it('verify:workouts passes whatever the programs are called', async () => {
    const { code, output } = await verify(() => import('@/seed/verify-workouts'))
    expect(code, output).toBe(0)
    expect(output).toMatch(/verify-workouts: (\d+)\/\1 checks clean/)
  })
})
