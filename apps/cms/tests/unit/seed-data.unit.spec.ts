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

const writeWorkbook = (wb: XLSX.WorkBook, name: string) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'workbook-')), name)
  writeFileSync(file, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  return file
}

// A copy of a demo workbook with some cells replaced.
const demoWith = (name: string, sheetName: string, cells: Record<string, XLSX.CellObject>) => {
  const wb = XLSX.read(readFileSync(path.join(DEMO, name)), { type: 'buffer' })
  Object.assign(wb.Sheets[sheetName], cells)
  return writeWorkbook(wb, name)
}
const nutritionWith = (sheetName: string, cells: Record<string, XLSX.CellObject>) =>
  parseNutritionWorkbook(demoWith('Nutrition.xlsx', sheetName, cells), demoMembers())
const workoutsWith = (sheetName: string, cells: Record<string, XLSX.CellObject>) =>
  parseWorkoutWorkbook(demoWith('Workout Plans.xlsx', sheetName, cells))

describe("a household's own nutrition workbook", () => {
  const OATS = ['Meal 1', 'Protein oats (48g)', 1, 190, 12, 27, 4]
  const EGGS = ['Meal 1', 'Eggs (1 large)', 2, 140, 12, 0, 10]
  const sheet = (...breakfasts: unknown[][]) =>
    XLSX.utils.aoa_to_sheet([
      ['Extra'],
      ['Pasta night', 'Food', 'Qty', 'Calories', 'Protein', 'Carbs', 'Fat'],
      ...breakfasts,
      ['Meal 4', 'Chicken pasta', 1, 400, 35, 45, 8],
    ])
  type Extras = { l2?: string; n2?: string; oatCalories?: unknown }
  const parseWith = (
    first: unknown[] | unknown[][],
    second: unknown[],
    { l2, n2, oatCalories = 190 }: Extras = {},
    members: Parameters<typeof parseNutritionWorkbook>[1] = [
      { name: 'Pat', templateSheets: ['Pat oats', 'Pat no oats'] },
    ],
  ) => {
    const blanks = (n: number) => Array(n).fill(null)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Extra'],
        ['Food', 'Qty', 'Cal', 'P', 'C', 'F', 'Fiber', ...blanks(4), l2 ?? null, null, n2 ?? null],
        ['Protein oats (48g)', 1, oatCalories, 12, 27, 4, 4],
        ['Chicken pasta', 1, 400, 35, 45, 8, 3],
        ['Eggs (1 large)', 1, 70, 6, 0, 5, 0],
      ]),
      'Sheet1',
    )
    XLSX.utils.book_append_sheet(
      wb,
      sheet(...(Array.isArray(first[0]) ? (first as unknown[][]) : [first])),
      'Pat oats',
    )
    XLSX.utils.book_append_sheet(wb, sheet(second), 'Pat no oats')
    return parseNutritionWorkbook(writeWorkbook(wb, 'Nutrition.xlsx'), members)
  }

  it('finds the oatmeal sheet by its food, whatever the dinners are called', () => {
    expect(parseWith(OATS, EGGS).sheets.map((s) => [s.sheetName, s.withGate])).toEqual([
      ['Pat oats', true],
      ['Pat no oats', false],
    ])
  })

  it('refuses to guess when both sheets hold the oatmeal food', () => {
    expect(() => parseWith(OATS, OATS)).toThrow(/2 of 2 sheets/)
  })

  it('names the oat food it looks for when neither sheet holds one', () => {
    expect(() => parseWith(EGGS, EGGS)).toThrow(/0 of 2 sheets.*"protein oats"/)
  })

  it('takes the gating food from the oatmeal sheet, whatever its exact name', () => {
    const oats = ['Meal 1', 'Vanilla protein oats', 1, 200, 20, 20, 5]
    expect(parseWith(oats, EGGS).gatingFood).toBe('Vanilla protein oats')
  })

  it('has no gating food when no member has template sheets', () => {
    expect(parseWith(OATS, EGGS, {}, [{ name: 'Pat' }]).gatingFood).toBeNull()
  })

  it('refuses to pick between two oat foods for the one gating flag', () => {
    const both = [OATS, ['Meal 2', 'Protein oats (60g)', 1, 240, 15, 34, 5]]
    expect(() => parseWith(both, EGGS)).toThrow(/Protein oats \(48g\).*Protein oats \(60g\)/)
  })

  it('reads every food under the Sheet1 header, each macro from its own column', () => {
    expect(parseWith(OATS, EGGS).foods).toEqual([
      { name: 'Protein oats (48g)', calories: 190, protein: 12, carbs: 27, fat: 4, fiber: 4 },
      { name: 'Chicken pasta', calories: 400, protein: 35, carbs: 45, fat: 8, fiber: 3 },
      { name: 'Eggs (1 large)', calories: 70, protein: 6, carbs: 0, fat: 5, fiber: 0 },
    ])
  })

  const pastaNight = (...breakfasts: unknown[][]) => {
    const { sheets, warnings } = parseWith(breakfasts, EGGS)
    const rows = sheets[0].dinners[0].rows.map(({ mealSlot, food, qty }) => [mealSlot, food, qty])
    return { rows, warnings }
  }
  const CHICKEN = ['4', 'Chicken pasta', 1]

  it('puts each dinner row in the meal its label names, a row with no label in the one above', () => {
    const eggs = [null, 'Eggs (1 large)', 2]
    expect(pastaNight(OATS, eggs, ['Meal 2', 'Chicken pasta', 0.5])).toEqual({
      rows: [
        ['1', 'Protein oats (48g)', 1],
        ['1', 'Eggs (1 large)', 2],
        ['2', 'Chicken pasta', 0.5],
        CHICKEN,
      ],
      warnings: [],
    })
  })

  it('imports a blank quantity as 0, and marks the row', () => {
    const blank = ['Meal 2', 'Eggs (1 large)', null]
    expect(parseWith([OATS, blank], EGGS).sheets[0].dinners[0].rows).toMatchObject([
      { qty: 1, blankQty: false },
      { qty: 0, blankQty: true },
      { qty: 1, blankQty: false },
    ])
  })

  it('imports a quantity typed as text as 0, with a warning that names the row', () => {
    const { rows, warnings } = pastaNight(OATS, ['Meal 2', 'Eggs (1 large)', '1/2'])
    expect(rows[1]).toEqual(['2', 'Eggs (1 large)', 0])
    expect(warnings).toEqual([expect.stringMatching(/Pasta night row 4: non-numeric qty "1\/2"/)])
  })

  it('skips the rows under a label it does not know, rather than adding them to the meal above', () => {
    const { rows, warnings } = pastaNight(
      OATS,
      ['Snack', 'Eggs (1 large)', 1],
      [null, 'Eggs (1 large)', 1],
    )
    expect(rows).toEqual([['1', 'Protein oats (48g)', 1], CHICKEN])
    expect(warnings).toEqual([
      expect.stringMatching(/row 4: unrecognized slot label "Snack"/),
      expect.stringMatching(/row 5: food "Eggs \(1 large\)" has no meal slot above it/),
    ])
  })

  it('reads targets with thousands separators and decimals whole', () => {
    const { sheetTargets } = parseWith(OATS, EGGS, {
      l2: '120.5g/1,190g/55g',
      n2: '(1,750.5 calories)',
    })
    expect(sheetTargets).toEqual({ calories: 1750.5, protein: 120.5, carbs: 1190, fat: 55 })
  })

  it.each([
    ['120g/190g/55g', '(1 750 calories)'],
    ['120g/190g/55g', '(1.750 calories)'],
    ['120g/190g/55g', '(1,75 calories)'],
    ['120g/190g/55g', '(1700-1750 calories)'],
    ['120,5g/190g/55g', '(1750 calories)'],
    ['110-120g/190g/55g', '(1750 calories)'],
    ['120g/190g/55g', '(1700\u20141750 calories)'],
    ['120g/190g/55g', '(1700/1750 calories)'],
    ['120g/190g/55g', '(1700 to 1750 calories)'],
    ['120g/190g/55g', '(1700 calories to 1750 calories)'],
    ['110\u2014120g/190g/55g', '(1750 calories)'],
    ['110/120g/190g/55g', '(1750 calories)'],
    ['110 to 120g/190g/55g', '(1750 calories)'],
    ['120g/190g/55g to 60g', '(1750 calories)'],
  ])('refuses the targets %s %s rather than reading part of them', (l2, n2) => {
    expect(() => parseWith(OATS, EGGS, { l2, n2 })).toThrow(/Could not parse the Sheet1 targets/)
  })

  it('says a second number is why it refuses a target with one in its note', () => {
    const n2 = '(1750 calories, 7322 kJ)'
    expect(() => parseWith(OATS, EGGS, { n2 })).toThrow(/7322 kJ.*no other number in either cell/)
  })

  it('refuses a macro typed as text, naming the food and the cell', () => {
    expect(() => parseWith(OATS, EGGS, { oatCalories: '190' })).toThrow(
      /C3.*"Protein oats \(48g\)" calories.*"190"/,
    )
  })

  it.each([
    ['a macro', 'Sheet1', 'D3', /Sheet1 D3: "Protein oats \(48g\)" protein is negative: -2/],
    ['a quantity', 'Alex oatmeal', 'C3', /Alex oatmeal C3: .*"Protein oats \(48g\)" is negative: -2/],
  ])('refuses %s below zero, naming the food and the cell', (_, sheetName, cell, message) => {
    expect(() => nutritionWith(sheetName, { [cell]: { t: 'n', v: -2 } })).toThrow(message)
  })

  it('refuses a dinner listed twice on one sheet, whatever the case', () => {
    expect(() => nutritionWith('Alex oatmeal', { I2: { t: 's', v: 'chopped CHICKEN' } })).toThrow(
      'Alex oatmeal I2: the dinner "chopped CHICKEN" is already in A2',
    )
  })

  describe('with a cell that holds a formula error', () => {
    const DIV_0: XLSX.CellObject = { t: 'e', v: 0x07, f: '1/0' }
    const parseBroken = (sheetName: string, ...cells: string[]) =>
      nutritionWith(sheetName, Object.fromEntries(cells.map((cell) => [cell, DIV_0])))

    it.each([
      ['a food name', 'Sheet1', 'A3'],
      ['a macro', 'Sheet1', 'C3'],
      ['the macro targets', 'Sheet1', 'L2'],
      ['the calorie target', 'Sheet1', 'N2'],
      ['a dinner name', 'Alex oatmeal', 'A2'],
      ['a slot label', 'Alex oatmeal', 'A3'],
      ['a template food', 'Alex oatmeal', 'B3'],
      ['a quantity', 'Alex oatmeal', 'C3'],
    ])('refuses it in %s, naming the sheet and the cell', (_, sheetName, cell) => {
      expect(() => parseBroken(sheetName, cell)).toThrow(
        `${sheetName} ${cell}: formula error #DIV/0!`,
      )
    })

    it.each([
      ['Sheet1', ['B3', 'H3', 'L1']],
      ['Alex oatmeal', ['A1', 'D3', 'G3']],
      ['Scratch copy', ['A2', 'B3', 'C3']],
    ])('ignores it in the cells of %s that no import reads', (sheetName, cells) => {
      const { foods, sheets, warnings } = parseNutritionWorkbook(
        path.join(DEMO, 'Nutrition.xlsx'),
        demoMembers(),
      )
      expect(parseBroken(sheetName, ...cells)).toMatchObject({ foods, sheets, warnings })
    })
  })
})

describe("a household's own workout workbook", () => {
  it.each([
    ['Sheet1', ['Exercises', 'Sheet2']],
    ['Sheet2', ['Sheet1', 'Programs']],
  ])('is refused without %s, rather than importing nothing', (missing, names) => {
    const wb = XLSX.utils.book_new()
    for (const name of names) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Legs'], ['Squat']]), name)
    }
    // Sheet2 on its own terms: a program header, so only the missing sheet can fail.
    wb.Sheets['Sheet2'] &&= XLSX.utils.aoa_to_sheet([['Legs week 5x5']])
    expect(() => parseWorkoutWorkbook(writeWorkbook(wb, 'Workout Plans.xlsx'))).toThrow(
      new RegExp(`${missing} .*not found`),
    )
  })

  it('refuses a program of zero sets, naming the cell', () => {
    expect(() => workoutsWith('Sheet2', { A1: { t: 's', v: 'A week 0x5' } })).toThrow(
      'Sheet2 A1: "A week 0x5" has 0 sets',
    )
  })

  it.each([
    ['an exercise under two categories', 'Sheet1', 'D3', 'BB  Back Squat', 'A2'],
    ['two day templates with one name', 'Sheet1', 'G1', 'A Legs', 'F1'],
    ['two programs with one name', 'Sheet2', 'A6', 'A week 5x5', 'A1'],
  ])('refuses %s, naming both cells', (_, sheetName, cell, v, first) => {
    expect(() => workoutsWith(sheetName, { [cell]: { t: 's', v } })).toThrow(
      new RegExp(`${sheetName} ${cell}: .*"${v.replace('  ', ' ')}" is already in ${first}`),
    )
  })

  describe('with a cell that holds a formula error', () => {
    const REF: XLSX.CellObject = { t: 'e', v: 0x17 }
    const parseBroken = (sheetName: string, cell: string) => workoutsWith(sheetName, { [cell]: REF })

    it.each([
      ['a category name', 'Sheet1', 'A1'],
      ['a library exercise', 'Sheet1', 'A3'],
      ['a day template name', 'Sheet1', 'F1'],
      ['a day template exercise', 'Sheet1', 'F3'],
      ['a program header', 'Sheet2', 'A1'],
      ['a program day', 'Sheet2', 'B2'],
    ])('refuses it in %s, naming the sheet and the cell', (_, sheetName, cell) => {
      expect(() => parseBroken(sheetName, cell)).toThrow(`${sheetName} ${cell}: formula error #REF!`)
    })

    it('ignores it in the blank column between the library and the day templates', () => {
      expect(parseBroken('Sheet1', 'E3')).toEqual(
        parseWorkoutWorkbook(path.join(DEMO, 'Workout Plans.xlsx')),
      )
    })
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
