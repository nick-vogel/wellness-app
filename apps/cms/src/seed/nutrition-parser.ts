// Pure parser for Nutrition.xlsx (seed-data.ts says which folder). Shared by
// the seed import (nutrition.ts) and the check after it (verify-nutrition.ts).
//
// The layout:
// - Sheet1: food database. Row indexes >= 2, col A = name, cols C-G =
//   calories/protein/carbs/fat/fiber per unit, as numbers (a blank one is 0).
//   Col B (qty) unused. Header notes: L1 = a free-text target note, ignored.
//   L2 + N2 = one member's targets in two cells, such as "120g/190g/55g"
//   (protein/net carbs/fat) and "(1,750 calories)".
// - Template sheets, two per member, named in members.json: one 8-column
//   group per dinner starting at col 0 (7 data cols + 1 blank separator).
//   Row 0 = computed delta vs targets (its formula sums the WHOLE column).
//   Row 1 = dinner name + column labels. Data rows from row 2: [slot label,
//   food, qty, 4 denormalized macro cols we ignore]. Slot labels "Meal 1"..
//   "Meal 6"; trailing rows sometimes omit the label but ARE counted by the
//   sheet's own delta formula, so the label carries forward. Blank qty counts
//   as 0 in the sheet's math and imports as 0. One sheet of a member's pair
//   lists the gating food, whose name must contain "protein oats"; the other
//   doesn't.
// - Any sheet no member names (a stale scratch copy) is skipped.
import { readFileSync } from 'fs'

import * as XLSX from 'xlsx'

import { rejectFormulaError } from './formula-errors'
import { rejectRepeats } from './repeated-names'
import type { MacroTargets, SeedMember } from './seed-data'

export type ParsedFood = {
  name: string
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
}

export type ParsedRow = {
  mealSlot: '1' | '2' | '3' | '4' | '5' | '6'
  food: string
  qty: number
  blankQty: boolean
  carriedSlot: boolean
}

export type ParsedDinner = {
  name: string
  rows: ParsedRow[]
}

export type ParsedTemplateSheet = {
  sheetName: string
  // The member's name, as members.json writes it.
  member: string
  withGate: boolean
  dinners: ParsedDinner[]
}

export type ParsedWorkbook = {
  foods: ParsedFood[]
  // Null when L2 and N2 are both empty: every member then needs explicit
  // targets in members.json.
  sheetTargets: MacroTargets | null
  sheets: ParsedTemplateSheet[]
  // The food the daily question asks about, as the with-oatmeal sheets name
  // it. Null when no member has template sheets.
  gatingFood: string | null
  // Sheets no member names, such as a stale scratch copy.
  skippedSheets: string[]
  warnings: string[]
}

export type TemplateSheetOwner = Pick<SeedMember, 'name' | 'templateSheets'>

// Within a member's sheet pair, the sheet whose dinners contain the oatmeal food
// is the with-oatmeal variant.
const GATE_PROBE_FOOD = /protein oats/i

type Cell = string | number | null

const cellString = (value: Cell): string => (value == null ? '' : String(value).trim())

const numberOr = (value: Cell, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

/**
 * Names are matched case-insensitively, so one sheet's "Turkey Burgers" and
 * another's "Turkey burgers" are one dinner.
 */
export const dinnerKey = (name: string) => name.toLowerCase()

const MACRO_COLUMNS = [
  ['C', 'calories'],
  ['D', 'protein'],
  ['E', 'carbs'],
  ['F', 'fat'],
  ['G', 'fiber'],
] as const

// A whole number, never the tail of a longer one: "1,750" and "120.5" read in
// full, and "1 750", "1.750" and "1,75" don't match at all. A target cell may
// hold a note, but no other digit, so a range doesn't match however it is written.
const NUMBER = String.raw`(?<![\d.,\-\u2013]\s*)(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`
const TARGET_MACROS = new RegExp(
  String.raw`^\D*${NUMBER}\s*g\s*/\s*${NUMBER}\s*g\s*/\s*${NUMBER}\s*g\D*$`,
)
const TARGET_CALORIES = new RegExp(String.raw`^\D*${NUMBER}\s*calories\D*$`)
const toNumber = (matched: string): number => Number(matched.replaceAll(',', ''))

const parseSheet1 = (
  sheet: XLSX.WorkSheet,
  rows: Cell[][],
  warnings: string[],
): Pick<ParsedWorkbook, 'foods' | 'sheetTargets'> => {
  const foods: ParsedFood[] = []
  const seen = new Set<string>()
  for (let r = 2; r < rows.length; r++) {
    rejectFormulaError(sheet, 'Sheet1', r, 0)
    const name = cellString(rows[r]?.[0] ?? null)
    if (!name) continue
    if (seen.has(name)) {
      warnings.push(`Sheet1 row ${r + 1}: duplicate food name "${name}" skipped`)
      continue
    }
    seen.add(name)
    const macro = (i: number): number => {
      const [column, label] = MACRO_COLUMNS[i]
      rejectFormulaError(sheet, 'Sheet1', r, i + 2)
      const cell = rows[r]?.[i + 2] ?? null
      if (cellString(cell) === '') {
        warnings.push(`Sheet1 "${name}": blank ${label} imported as 0`)
        return 0
      }
      if (typeof cell !== 'number') {
        throw new Error(
          `Sheet1 ${column}${r + 1}: "${name}" ${label} is not a number: ${JSON.stringify(cell)}. ` +
            `Format the cell as a number.`,
        )
      }
      if (cell < 0) {
        throw new Error(
          `Sheet1 ${column}${r + 1}: "${name}" ${label} is negative: ${cell}. Use 0 or more.`,
        )
      }
      return cell
    }
    foods.push({
      name,
      calories: macro(0),
      protein: macro(1),
      carbs: macro(2),
      fat: macro(3),
      fiber: macro(4),
    })
  }

  // The sheet's targets live in two differently shaped cells: L2 macros, N2
  // calories.
  rejectFormulaError(sheet, 'Sheet1', 1, 11)
  rejectFormulaError(sheet, 'Sheet1', 1, 13)
  const l2 = cellString(rows[1]?.[11] ?? null)
  const n2 = cellString(rows[1]?.[13] ?? null)
  if (!l2 && !n2) return { foods, sheetTargets: null }
  const macroMatch = l2.match(TARGET_MACROS)
  const calorieMatch = n2.match(TARGET_CALORIES)
  if (!macroMatch || !calorieMatch) {
    throw new Error(
      `Could not parse the Sheet1 targets: L2=${JSON.stringify(l2)} N2=${JSON.stringify(n2)}. ` +
        `Write them like "120g/190g/55g" and "(1750 calories)", with no other number in either cell.`,
    )
  }
  return {
    foods,
    sheetTargets: {
      protein: toNumber(macroMatch[1]),
      carbs: toNumber(macroMatch[2]),
      fat: toNumber(macroMatch[3]),
      calories: toNumber(calorieMatch[1]),
    },
  }
}

const parseTemplateSheet = (
  sheet: XLSX.WorkSheet,
  sheetName: string,
  member: string,
  rows: Cell[][],
  warnings: string[],
): Omit<ParsedTemplateSheet, 'withGate'> => {
  const header = rows[1] ?? []
  const dinners: ParsedDinner[] = []
  const rejectRepeat = rejectRepeats(sheetName, 'dinner')
  for (let col = 0; col < header.length; col += 8) {
    rejectFormulaError(sheet, sheetName, 1, col)
    const dinnerName = cellString(header[col] ?? null)
    if (!dinnerName) continue
    rejectRepeat(dinnerName, 1, col, dinnerKey(dinnerName))
    const dinner: ParsedDinner = { name: dinnerName, rows: [] }
    let currentSlot: ParsedRow['mealSlot'] | null = null
    for (let r = 2; r < rows.length; r++) {
      rejectFormulaError(sheet, sheetName, r, col)
      rejectFormulaError(sheet, sheetName, r, col + 1)
      const slotCell = cellString(rows[r]?.[col] ?? null)
      const food = cellString(rows[r]?.[col + 1] ?? null)
      if (slotCell) {
        const match = slotCell.match(/^Meal ([1-6])$/)
        if (match) {
          currentSlot = match[1] as ParsedRow['mealSlot']
        } else {
          warnings.push(
            `${sheetName} / ${dinnerName} row ${r + 1}: unrecognized slot label "${slotCell}" skipped`,
          )
          currentSlot = null
          continue
        }
      }
      if (!food) continue
      if (!currentSlot) {
        warnings.push(
          `${sheetName} / ${dinnerName} row ${r + 1}: food "${food}" has no meal slot above it, skipped`,
        )
        continue
      }
      rejectFormulaError(sheet, sheetName, r, col + 2)
      const qtyCell = rows[r]?.[col + 2] ?? null
      const blankQty = qtyCell == null || cellString(qtyCell) === ''
      if (!blankQty && typeof qtyCell !== 'number') {
        // A text qty (stray space, "1/2") would otherwise import as 0
        // without appearing in the blank-qty enumeration.
        warnings.push(
          `${sheetName} / ${dinnerName} row ${r + 1}: non-numeric qty ${JSON.stringify(qtyCell)} for "${food}" imported as 0`,
        )
      }
      const qty = blankQty ? 0 : numberOr(qtyCell, 0)
      if (qty < 0) {
        throw new Error(
          `${sheetName} ${XLSX.utils.encode_cell({ r, c: col + 2 })}: the quantity of ` +
            `"${food}" is negative: ${qty}. Use 0 or more.`,
        )
      }
      dinner.rows.push({
        mealSlot: currentSlot,
        food,
        qty,
        blankQty,
        // The slot cell was empty on this row; the label carried forward
        // (counted by the sheet's own delta formula, so it is a real row).
        carriedSlot: !slotCell,
      })
    }
    dinners.push(dinner)
  }
  return { sheetName, member, dinners }
}

const gateFoods = (sheet: Omit<ParsedTemplateSheet, 'withGate'>): string[] =>
  sheet.dinners.flatMap((dinner) =>
    dinner.rows.map((row) => row.food).filter((food) => GATE_PROBE_FOOD.test(food)),
  )

export const parseNutritionWorkbook = (
  filePath: string,
  members: TemplateSheetOwner[],
): ParsedWorkbook => {
  // XLSX.read over a buffer, not XLSX.readFile: the ESM build ships without
  // fs wired (readFile needs set_fs), and payload run loads the ESM build.
  const workbook = XLSX.read(readFileSync(filePath), { type: 'buffer' })
  const warnings: string[] = []

  const sheet1 = workbook.Sheets['Sheet1']
  if (!sheet1) throw new Error('Sheet1 (food database) not found in workbook')
  const sheet1Rows = XLSX.utils.sheet_to_json<Cell[]>(sheet1, { header: 1, defval: null })
  const { foods, sheetTargets } = parseSheet1(sheet1, sheet1Rows, warnings)

  // Resolve the gate empirically per member pair; require exactly one
  // with-oatmeal sheet per member or refuse.
  const sheets: ParsedTemplateSheet[] = []
  const gatingFoods = new Set<string>()
  for (const member of members) {
    if (!member.templateSheets) continue
    const pair = member.templateSheets.map((name) => {
      const sheet = workbook.Sheets[name]
      if (!sheet) throw new Error(`Template sheet "${name}" (${member.name}) not found in workbook`)
      const rows = XLSX.utils.sheet_to_json<Cell[]>(sheet, { header: 1, defval: null })
      return parseTemplateSheet(sheet, name, member.name, rows, warnings)
    })
    const withOats = pair.filter((sheet) => gateFoods(sheet).length > 0)
    if (withOats.length !== 1) {
      throw new Error(
        `Can't tell which of ${member.name}'s sheets is the oatmeal one: ${withOats.length} of 2 sheets ` +
          `list a food whose name contains "protein oats". Exactly one must.`,
      )
    }
    gateFoods(withOats[0]).forEach((food) => gatingFoods.add(food))
    for (const sheet of pair) {
      sheets.push({ ...sheet, withGate: sheet === withOats[0] })
    }
  }

  if (gatingFoods.size > 1) {
    throw new Error(
      `The daily question asks about one food, but the oatmeal sheets list ` +
        `${[...gatingFoods].map((food) => `"${food}"`).join(' and ')}. Use one of them throughout.`,
    )
  }

  const named = new Set(['Sheet1', ...members.flatMap((member) => member.templateSheets ?? [])])
  const skippedSheets = workbook.SheetNames.filter((name) => !named.has(name))

  return {
    foods,
    sheetTargets,
    sheets,
    gatingFood: [...gatingFoods][0] ?? null,
    skippedSheets,
    warnings,
  }
}
