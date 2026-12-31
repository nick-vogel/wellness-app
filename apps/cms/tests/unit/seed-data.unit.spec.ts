import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'

import { parseNutritionWorkbook } from '@/seed/nutrition-parser'
import { memberChanges, parseMembers, resolveSeedDataDir } from '@/seed/seed-data'
import { parseWorkoutWorkbook } from '@/seed/workouts-parser'

const DEMO = path.resolve(__dirname, '../../seed-demo')
const demoMembers = () =>
  parseMembers(readFileSync(path.join(DEMO, 'members.json'), 'utf8'), 'members.json')

const member = (overrides: Record<string, unknown> = {}) => ({
  name: 'Alex',
  email: 'alex@example.com',
  ...overrides,
})
const parse = (members: unknown) => parseMembers(JSON.stringify(members), 'members.json')

describe('the members file', () => {
  it('stores each email lowercased, the form sign-in looks it up by', () => {
    expect(parse([member({ email: 'Alex@Example.COM' })])[0].email).toBe('alex@example.com')
  })

  it('refuses two members with the same email in different case', () => {
    expect(() => parse([member(), member({ name: 'Sam', email: 'ALEX@example.com' })])).toThrow(
      /repeats the email/,
    )
  })

  it('refuses two members with the same name, whatever the case or spacing', () => {
    expect(() => parse([member(), member({ name: ' alex ', email: 'alex2@example.com' })])).toThrow(
      /repeats the name alex/,
    )
  })

  it('refuses a member with no name or no valid email', () => {
    expect(() => parse([member({ name: ' ' })])).toThrow(/has no name/)
    expect(() => parse([member({ email: 'alex' })])).toThrow(/no valid email/)
  })

  it('refuses a role other than admin or member', () => {
    expect(() => parse([member({ role: 'owner' })])).toThrow(/role "owner"/)
  })

  it('refuses template sheets that are not two different names', () => {
    expect(() => parse([member({ templateSheets: ['Alex'] })])).toThrow(/templateSheets/)
    expect(() => parse([member({ templateSheets: ['Alex', 'Alex'] })])).toThrow(/templateSheets/)
  })

  it('refuses macro targets missing a number', () => {
    expect(() =>
      parse([member({ macroTargets: { calories: 2000, protein: 150, carbs: 200 } })]),
    ).toThrow(/macroTargets/)
  })

  it('refuses an empty list', () => {
    expect(() => parse([])).toThrow(/non-empty/)
  })
})

describe('the seed data folder', () => {
  const appDir = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'seed-data-'))
    const cms = path.join(root, 'apps/cms')
    mkdirSync(path.join(cms, 'seed-demo'), { recursive: true })
    return { root, cms }
  }

  it('is the household folder, docs/source-data, when it exists', () => {
    const { root, cms } = appDir()
    mkdirSync(path.join(root, 'docs/source-data'), { recursive: true })
    expect(resolveSeedDataDir({}, cms)).toEqual({
      dir: path.join(root, 'docs/source-data'),
      source: 'docs/source-data',
    })
  })

  it('refuses to guess when there is no household folder and no SEED_DATA_DIR', () => {
    const { cms } = appDir()
    expect(() => resolveSeedDataDir({}, cms)).toThrow(/SEED_DATA_DIR=seed-demo/)
  })

  it('is SEED_DATA_DIR when it is set, even beside a household folder', () => {
    const { root, cms } = appDir()
    mkdirSync(path.join(root, 'docs/source-data'), { recursive: true })
    expect(resolveSeedDataDir({ SEED_DATA_DIR: 'seed-demo' }, cms)).toEqual({
      dir: path.join(cms, 'seed-demo'),
      source: 'SEED_DATA_DIR',
    })
  })
})

describe('a seed:users rerun on an existing account', () => {
  it('applies a changed name and an explicit role', () => {
    expect(
      memberChanges({ name: 'Al', role: 'member' }, member({ name: 'Alex', role: 'admin' })),
    ).toEqual({ name: 'Alex', role: 'admin' })
  })

  it('leaves the role alone when the members file names none', () => {
    expect(memberChanges({ name: 'Alex', role: 'admin' }, member())).toEqual({})
  })

  it('changes nothing when the account already matches', () => {
    expect(memberChanges({ name: 'Alex', role: 'admin' }, member({ role: 'admin' }))).toEqual({})
  })
})

describe("a household's own nutrition workbook", () => {
  const OATS = ['Meal 1', 'Protein oats (48g)', 1, 190, 12, 27, 4]
  const EGGS = ['Meal 1', 'Eggs (1 large)', 2, 140, 12, 0, 10]
  const sheet = (breakfast: unknown[]) =>
    XLSX.utils.aoa_to_sheet([
      ['Extra'],
      ['Pasta night', 'Food', 'Qty', 'Calories', 'Protein', 'Carbs', 'Fat'],
      breakfast,
      ['Meal 4', 'Chicken pasta', 1, 400, 35, 45, 8],
    ])
  const parseWith = (first: unknown[], second: unknown[]) => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Food', 'Qty', 'Cal', 'P', 'C', 'F', 'Fiber'],
        ['Protein oats (48g)', 1, 190, 12, 27, 4, 4],
        ['Chicken pasta', 1, 400, 35, 45, 8, 3],
        ['Eggs (1 large)', 1, 70, 6, 0, 5, 0],
      ]),
      'Sheet1',
    )
    XLSX.utils.book_append_sheet(wb, sheet(first), 'Pat oats')
    XLSX.utils.book_append_sheet(wb, sheet(second), 'Pat no oats')
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'nutrition-')), 'Nutrition.xlsx')
    writeFileSync(file, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
    return parseNutritionWorkbook(file, [{ name: 'Pat', templateSheets: ['Pat oats', 'Pat no oats'] }])
  }

  it('finds the oatmeal sheet by its food, whatever the dinners are called', () => {
    expect(parseWith(OATS, EGGS).sheets.map((s) => [s.sheetName, s.withGate])).toEqual([
      ['Pat oats', true],
      ['Pat no oats', false],
    ])
  })

  it('refuses to guess when both sheets hold the oatmeal food', () => {
    expect(() => parseWith(OATS, OATS)).toThrow(/2 of 2 sheets contain the oatmeal probe/)
  })
})

describe('the demo data', () => {
  it('makes one member an admin, since a fresh database has none', () => {
    expect(
      demoMembers()
        .filter((m) => m.role === 'admin')
        .map((m) => m.name),
    ).toEqual(['Alex'])
  })

  it('maps each demo member to one sheet with the gating food and one without', () => {
    const parsed = parseNutritionWorkbook(path.join(DEMO, 'Nutrition.xlsx'), demoMembers())
    expect(
      parsed.sheets.map(({ sheetName, member, withGate }) => ({ sheetName, member, withGate })),
    ).toEqual([
      { sheetName: 'Alex oatmeal', member: 'Alex', withGate: true },
      { sheetName: 'Alex no oatmeal', member: 'Alex', withGate: false },
      { sheetName: 'Sam', member: 'Sam', withGate: true },
      { sheetName: 'Sam no oatmeal', member: 'Sam', withGate: false },
    ])
    expect(parsed.skippedSheets).toEqual(['Scratch copy'])
  })

  it('gives the member with no targets of their own the Sheet1 targets', () => {
    const parsed = parseNutritionWorkbook(path.join(DEMO, 'Nutrition.xlsx'), demoMembers())
    expect(parsed.sheetTargets).toEqual({ calories: 1750, protein: 120, carbs: 190, fat: 55 })
    expect(
      demoMembers()
        .filter((m) => !m.macroTargets)
        .map((m) => m.name),
    ).toEqual(['Sam'])
  })

  it('names only foods that Sheet1 lists, so seed:nutrition imports every row', () => {
    const parsed = parseNutritionWorkbook(path.join(DEMO, 'Nutrition.xlsx'), demoMembers())
    const foods = new Set(parsed.foods.map((food) => food.name))
    const unknown = parsed.sheets
      .flatMap((sheet) => sheet.dinners.flatMap((dinner) => dinner.rows.map((row) => row.food)))
      .filter((name) => !foods.has(name))
    expect(unknown).toEqual([])
    expect(foods.has('Protein oats (48g)')).toBe(true)
    expect(parsed.warnings).toEqual([])
  })

  it('names only library exercises, so seed:workouts and verify:workouts pass on it', () => {
    const parsed = parseWorkoutWorkbook(path.join(DEMO, 'Workout Plans.xlsx'))
    const library = new Set(parsed.categories.flatMap((category) => category.exercises))
    const referenced = [
      ...parsed.dayTemplates.flatMap((day) => day.exercises),
      ...parsed.programs.flatMap((program) => program.days.flatMap((day) => day.exercises)),
    ]
    expect(referenced.filter((name) => !library.has(name))).toEqual([])

    const days = (name: string) =>
      parsed.programs.find((program) => program.name === name)?.days.map((d) => d.templateName)
    expect(days('A week 5x5')).toContain('A Legs')
    expect(days('C week 3x8-12')).toContain('A Legs')
  })

  it('holds what the e2e suite reads from the seed, so it passes on the demo data', () => {
    const workouts = parseWorkoutWorkbook(path.join(DEMO, 'Workout Plans.xlsx'))
    const aLegs = workouts.dayTemplates.find((day) => day.name === 'A Legs')?.exercises ?? []
    expect(aLegs).toEqual(expect.arrayContaining(['BB Back Squat', 'Goblet Squat']))
    expect(aLegs.some((name) => /Lunges/.test(name))).toBe(true)

    const nutrition = parseNutritionWorkbook(path.join(DEMO, 'Nutrition.xlsx'), demoMembers())
    const alexTacos = nutrition.sheets
      .filter((sheet) => sheet.member === 'Alex')
      .map((sheet) => sheet.dinners.find((dinner) => dinner.name === 'Tacos'))
    expect(alexTacos).toHaveLength(2)
    for (const dinner of alexTacos) {
      expect(dinner?.rows.map((row) => row.food)).toContain('Craisins (20g)')
    }
  })
})
