// Writes the invented demo workbooks next to this file, in the same layout as
// a household's own Nutrition.xlsx and Workout Plans.xlsx (the parsers in
// src/seed describe it). Every food, dinner, quantity and target here is made
// up. Run from apps/cms: `pnpm build:demo-data`. The output is committed, so
// run it again only after changing the data below.
import { writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import * as XLSX from 'xlsx'

const here = dirname(fileURLToPath(import.meta.url))

// name: [calories, protein, carbs, fat, fiber] per unit
const FOODS = {
  'Protein oats (48g)': [190, 12, 27, 4, 4],
  'Skim milk (1 cup)': [90, 9, 12, 0, 0],
  Banana: [105, 1, 27, 0, 3],
  'Blueberries (1/2 cup)': [42, 1, 11, 0, 2],
  'Plain Greek yogurt (170g)': [100, 18, 6, 0, 0],
  'Granola (1/4 cup)': [120, 3, 20, 4, 2],
  'Whole wheat toast (1 slice)': [80, 4, 14, 1, 2],
  'Peanut butter (1 tbsp)': [95, 4, 3, 8, 1],
  'Eggs (1 large)': [70, 6, 0, 5, 0],
  Apple: [95, 0, 25, 0, 4],
  'Almonds (28g)': [165, 6, 6, 14, 4],
  'Whey protein (1 scoop)': [120, 24, 3, 1, 0],
  'Chicken breast (112g)': [120, 26, 0, 1, 0],
  'Ground turkey 93% (112g)': [170, 22, 0, 9, 0],
  'Corn tortilla': [50, 1, 10, 1, 1],
  'Shredded cheese (28g)': [110, 7, 1, 9, 0],
  'Salsa (2 tbsp)': [10, 0, 2, 0, 0],
  'Romaine lettuce (2 cups)': [16, 1, 3, 0, 2],
  'Whole wheat bun': [140, 6, 24, 2, 4],
  'Brown rice (1 cup cooked)': [215, 5, 45, 2, 4],
  'Salmon fillet (112g)': [230, 25, 0, 14, 0],
  'Broccoli (1 cup)': [30, 3, 6, 0, 2],
  'Mixed stir fry vegetables (1 cup)': [40, 2, 8, 0, 3],
  'Tofu, firm (100g)': [145, 15, 3, 8, 2],
  'Olive oil (1 tsp)': [40, 0, 0, 5, 0],
  'Dark chocolate (20g)': [110, 1, 9, 8, 2],
  'Craisins (20g)': [65, 0, 17, 0, 1],
}

const ALEX_BREAKFAST_OATS = [
  ['Meal 1', 'Protein oats (48g)', 1],
  [null, 'Skim milk (1 cup)', 1],
  [null, 'Blueberries (1/2 cup)', 1],
]
const ALEX_BREAKFAST_PLAIN = [
  ['Meal 1', 'Eggs (1 large)', 2],
  [null, 'Whole wheat toast (1 slice)', 2],
]
const SAM_BREAKFAST_OATS = [
  ['Meal 1', 'Protein oats (48g)', 1],
  [null, 'Banana', 0.5],
]
const SAM_BREAKFAST_PLAIN = [
  ['Meal 1', 'Plain Greek yogurt (170g)', 1],
  [null, 'Granola (1/4 cup)', 1],
]

const DINNERS = {
  'Chopped chicken': [
    ['Meal 4', 'Chicken breast (112g)', 1.5],
    [null, 'Romaine lettuce (2 cups)', 1],
    [null, 'Olive oil (1 tsp)', 2],
  ],
  Tacos: [
    ['Meal 4', 'Ground turkey 93% (112g)', 1],
    [null, 'Corn tortilla', 3],
    [null, 'Shredded cheese (28g)', 0.5],
    [null, 'Salsa (2 tbsp)', 1],
  ],
  'Turkey burgers': [
    ['Meal 4', 'Ground turkey 93% (112g)', 1],
    [null, 'Whole wheat bun', 1],
    [null, 'Romaine lettuce (2 cups)', 0.5],
  ],
  'Salmon bowl': [
    ['Meal 4', 'Salmon fillet (112g)', 1],
    [null, 'Brown rice (1 cup cooked)', 0.75],
    [null, 'Broccoli (1 cup)', 1],
  ],
  'Tofu stir fry': [
    ['Meal 4', 'Tofu, firm (100g)', 1.5],
    [null, 'Mixed stir fry vegetables (1 cup)', 2],
    [null, 'Brown rice (1 cup cooked)', 0.75],
  ],
}

const ALEX_DAY = [
  ['Meal 2', 'Whey protein (1 scoop)', 1],
  [null, 'Apple', 1],
  ['Meal 3', 'Chicken breast (112g)', 1],
  [null, 'Whole wheat toast (1 slice)', 2],
  ['Meal 5', 'Plain Greek yogurt (170g)', 1],
  [null, 'Craisins (20g)', 1],
  ['Meal 6', 'Almonds (28g)', 1],
]
const SAM_DAY = [
  ['Meal 2', 'Apple', 1],
  [null, 'Peanut butter (1 tbsp)', 1],
  ['Meal 3', 'Eggs (1 large)', 2],
  [null, 'Whole wheat toast (1 slice)', 1],
  ['Meal 5', 'Dark chocolate (20g)', 1],
]

// The rows of one dinner's column group: [slot, food, qty, cal, p, c, f].
// A blank slot carries the one above it, as the household's sheets do.
const groupRows = (rows) =>
  rows.map(([slot, food, qty]) => {
    const macros = FOODS[food]
    if (!macros) throw new Error(`demo data: "${food}" is not in FOODS`)
    return [slot, food, qty, ...macros.slice(0, 4).map((n) => Math.round(n * qty * 10) / 10)]
  })

const templateSheet = (breakfast, day, dinnerNames) => {
  const groups = dinnerNames.map((name) => [
    ['Extra calories', null, null, null, null, null, null],
    [name, 'Food', 'Qty', 'Calories', 'Protein', 'Carbs', 'Fat'],
    ...groupRows([...breakfast, ...day, ...DINNERS[name]]),
  ])
  const height = Math.max(...groups.map((g) => g.length))
  const rows = []
  for (let r = 0; r < height; r++) {
    rows.push(
      groups.flatMap((g) => [...(g[r] ?? [null, null, null, null, null, null, null]), null]),
    )
  }
  return XLSX.utils.aoa_to_sheet(rows)
}

const nutrition = () => {
  const sheet1 = [
    [
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      'Alex: 2100 calories',
      null,
      null,
    ],
    [
      'Food',
      'Qty',
      'Calories Each',
      'Protein Each',
      'Carbs Each',
      'Fat Each',
      'Fiber Each',
      null,
      null,
      null,
      null,
      '120g/190g/55g (protein/carbs/fat)',
      '480, 760, 495',
      '(1750 calories)',
    ],
    ...Object.entries(FOODS).map(([name, macros]) => [name, null, ...macros]),
  ]
  const all = Object.keys(DINNERS)
  const samDinners = all.filter((name) => name !== 'Salmon bowl')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheet1), 'Sheet1')
  XLSX.utils.book_append_sheet(
    book,
    templateSheet(ALEX_BREAKFAST_OATS, ALEX_DAY, all),
    'Alex oatmeal',
  )
  XLSX.utils.book_append_sheet(
    book,
    templateSheet(ALEX_BREAKFAST_PLAIN, ALEX_DAY, all),
    'Alex no oatmeal',
  )
  XLSX.utils.book_append_sheet(book, templateSheet(SAM_BREAKFAST_OATS, SAM_DAY, samDinners), 'Sam')
  XLSX.utils.book_append_sheet(
    book,
    templateSheet(SAM_BREAKFAST_PLAIN, SAM_DAY, samDinners),
    'Sam no oatmeal',
  )
  XLSX.utils.book_append_sheet(
    book,
    templateSheet(SAM_BREAKFAST_PLAIN, SAM_DAY, ['Tacos']),
    'Scratch copy',
  )
  return book
}

const LIBRARY = {
  Legs: [
    'BB Back Squat',
    'Goblet Squat',
    'Walking Lunges',
    'Romanian Deadlift',
    'Deadlift',
    'Leg Press',
    'Step Ups',
  ],
  'Chest / Shoulders / Triceps': [
    'BB Bench',
    'DB Incline Press',
    'Push Up',
    'Overhead Press',
    'Lateral Raise',
    'Tricep Pushdown',
  ],
  'Back / Biceps': [
    'BB Bent Row',
    'DB Single Arm Row',
    'Lat Pull Down',
    'Chin Ups',
    'Face Pulls',
    'DB Curls',
  ],
  Core: ['Plank', 'Dead Bug', 'Hanging Knee Raise', 'Farmer Carry'],
}

// "BB Squat" is the alias in src/seed/workout-names.ts for "BB Back Squat".
const DAYS = {
  'A Legs': ['BB Squat', 'Goblet Squat', 'Walking Lunges', 'Plank'],
  'B Legs': ['Deadlift', 'Romanian Deadlift', 'Step Ups', 'Farmer Carry'],
  'A Push': ['BB Bench', 'Overhead Press', 'Tricep Pushdown', 'Dead Bug'],
  'B Push': ['DB Incline Press', 'Push Up', 'Lateral Raise', 'Plank'],
  'A Pull': ['BB Bent Row', 'Lat Pull Down', 'DB Curls', 'Farmer Carry'],
  'B Pull': ['DB Single Arm Row', 'Chin Ups', 'Face Pulls', 'Hanging Knee Raise'],
}

const PROGRAMS = {
  'A week 5x5': ['A Legs', 'A Push', 'A Pull'],
  'B week 5x5': ['B Legs', 'B Push', 'B Pull'],
  'C week 3x8-12': ['A Legs', 'A Push', 'A Pull'],
  'D week 3x8-12': ['B Legs', 'B Push', 'B Pull'],
}

const workouts = () => {
  const categories = Object.keys(LIBRARY)
  const days = Object.keys(DAYS)
  const height = Math.max(
    ...Object.values(LIBRARY).map((l) => l.length),
    ...Object.values(DAYS).map((d) => d.length),
  )
  const sheet1 = [[...categories, null, ...days]]
  for (let r = 0; r < height; r++) {
    sheet1.push([
      ...categories.map((c) => LIBRARY[c][r] ?? null),
      null,
      ...days.map((d) => DAYS[d][r] ?? null),
    ])
  }
  const sheet2 = []
  for (const [program, programDays] of Object.entries(PROGRAMS)) {
    sheet2.push([program])
    for (const day of programDays) sheet2.push([day, ...DAYS[day]])
    sheet2.push([])
  }
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheet1), 'Sheet1')
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheet2), 'Sheet2')
  return book
}

const write = (book, name) => {
  book.Props = { Title: 'Wellness demo data' }
  writeFileSync(
    join(here, name),
    XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }),
  )
  console.log(`wrote ${name}`)
}

write(nutrition(), 'Nutrition.xlsx')
write(workouts(), 'Workout Plans.xlsx')
