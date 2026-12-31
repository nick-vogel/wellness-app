// Pure parser for Nutrition.xlsx (seed-data.ts says which folder). Shared by
// the seed import (nutrition.ts) and the AC 8 spot-check (verify-nutrition.ts).
//
// Verified layout (2026-07-08, against the household's workbook):
// - Sheet1: food database. Row indexes >= 2, col A = name, cols C-G =
//   calories/protein/carbs/fat/fiber per unit. Col B (qty) unused. Header
//   notes: L1 = a free-text target note (read, never used), L2 + N2 = one
//   member's targets in two cells.
// - Template sheets, two per member, named in members.json: one 8-column
//   group per dinner starting at col 0 (7 data cols + 1 blank separator).
//   Row 0 = computed delta vs targets (its formula sums the WHOLE column).
//   Row 1 = dinner name + column labels. Data rows from row 2: [slot label,
//   food, qty, 4 denormalized macro cols we ignore]. Slot labels "Meal 1"..
//   "Meal 6"; trailing rows sometimes omit the label but ARE counted by the
//   sheet's own delta formula, so the label carries forward. Blank qty counts
//   as 0 in the sheet's math and imports as 0.
// - Any sheet no member names (a stale scratch copy) is skipped.
import { readFileSync } from 'fs'

import * as XLSX from 'xlsx'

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
  targetNoteRaw: string
  sheets: ParsedTemplateSheet[]
  // Sheets no member names, such as a stale scratch copy.
  skippedSheets: string[]
  warnings: string[]
}

export type TemplateSheetOwner = Pick<SeedMember, 'name' | 'templateSheets'>

// The empirical gate rule (seed-mapping answer 2, 2026-07-08): within a
// member's sheet pair, the sheet whose dinners contain the oatmeal food is the
// with-oatmeal variant.
const GATE_PROBE_FOOD = /protein oats/i

type Cell = string | number | null

const cellString = (value: Cell): string => (value == null ? '' : String(value).trim())

const numberOr = (value: Cell, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const parseSheet1 = (
  rows: Cell[][],
  warnings: string[],
): Pick<ParsedWorkbook, 'foods' | 'sheetTargets' | 'targetNoteRaw'> => {
  const foods: ParsedFood[] = []
  const seen = new Set<string>()
  for (let r = 2; r < rows.length; r++) {
    const name = cellString(rows[r]?.[0] ?? null)
    if (!name) continue
    if (seen.has(name)) {
      warnings.push(`Sheet1 row ${r + 1}: duplicate food name "${name}" skipped`)
      continue
    }
    seen.add(name)
    const macroCells = [rows[r]?.[2], rows[r]?.[3], rows[r]?.[4], rows[r]?.[5], rows[r]?.[6]]
    macroCells.forEach((cell, i) => {
      if (cell == null) {
        const label = ['calories', 'protein', 'carbs', 'fat', 'fiber'][i]
        warnings.push(`Sheet1 "${name}": blank ${label} imported as 0`)
      }
    })
    foods.push({
      name,
      calories: numberOr(macroCells[0] ?? null, 0),
      protein: numberOr(macroCells[1] ?? null, 0),
      carbs: numberOr(macroCells[2] ?? null, 0),
      fat: numberOr(macroCells[3] ?? null, 0),
      fiber: numberOr(macroCells[4] ?? null, 0),
    })
  }

  // The sheet's targets live in two differently shaped cells: L2 macros, N2
  // calories (Decision 5: per-cell defensive parsing, never one regex).
  const l2 = cellString(rows[1]?.[11] ?? null)
  const n2 = cellString(rows[1]?.[13] ?? null)
  const targetNoteRaw = cellString(rows[0]?.[11] ?? null)
  if (!l2 && !n2) return { foods, sheetTargets: null, targetNoteRaw }
  const macroMatch = l2.match(/(\d+)\s*g\s*\/\s*(\d+)\s*g\s*\/\s*(\d+)\s*g/)
  const calorieMatch = n2.match(/(\d+)\s*calories/)
  if (!macroMatch || !calorieMatch) {
    throw new Error(
      `Could not parse the Sheet1 targets: L2=${JSON.stringify(l2)} N2=${JSON.stringify(n2)}. Refusing to guess.`,
    )
  }
  return {
    foods,
    sheetTargets: {
      protein: Number(macroMatch[1]),
      carbs: Number(macroMatch[2]),
      fat: Number(macroMatch[3]),
      calories: Number(calorieMatch[1]),
    },
    targetNoteRaw,
  }
}

const parseTemplateSheet = (
  sheetName: string,
  member: string,
  rows: Cell[][],
  warnings: string[],
): Omit<ParsedTemplateSheet, 'withGate'> => {
  const header = rows[1] ?? []
  const dinners: ParsedDinner[] = []
  for (let col = 0; col < header.length; col += 8) {
    const dinnerName = cellString(header[col] ?? null)
    if (!dinnerName) continue
    const dinner: ParsedDinner = { name: dinnerName, rows: [] }
    let currentSlot: ParsedRow['mealSlot'] | null = null
    for (let r = 2; r < rows.length; r++) {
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
      const qtyCell = rows[r]?.[col + 2] ?? null
      const blankQty = qtyCell == null || cellString(qtyCell) === ''
      if (!blankQty && typeof qtyCell !== 'number') {
        // A text qty (stray space, "1/2") would otherwise import as 0
        // without appearing in the blank-qty enumeration.
        warnings.push(
          `${sheetName} / ${dinnerName} row ${r + 1}: non-numeric qty ${JSON.stringify(qtyCell)} for "${food}" imported as 0`,
        )
      }
      dinner.rows.push({
        mealSlot: currentSlot,
        food,
        qty: blankQty ? 0 : numberOr(qtyCell, 0),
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

const sheetContainsGateFood = (sheet: Omit<ParsedTemplateSheet, 'withGate'>): boolean =>
  sheet.dinners.some((dinner) => dinner.rows.some((row) => GATE_PROBE_FOOD.test(row.food)))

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
  const { foods, sheetTargets, targetNoteRaw } = parseSheet1(sheet1Rows, warnings)

  // Resolve the gate empirically per member pair; require exactly one
  // with-oatmeal sheet per member or refuse.
  const sheets: ParsedTemplateSheet[] = []
  for (const member of members) {
    if (!member.templateSheets) continue
    const pair = member.templateSheets.map((name) => {
      const sheet = workbook.Sheets[name]
      if (!sheet) throw new Error(`Template sheet "${name}" (${member.name}) not found in workbook`)
      const rows = XLSX.utils.sheet_to_json<Cell[]>(sheet, { header: 1, defval: null })
      return parseTemplateSheet(name, member.name, rows, warnings)
    })
    const withOats = pair.filter(sheetContainsGateFood)
    if (withOats.length !== 1) {
      throw new Error(
        `Gate mapping for ${member.name} is not decidable: ${withOats.length} of 2 sheets contain the oatmeal probe. Refusing to guess.`,
      )
    }
    for (const sheet of pair) {
      sheets.push({ ...sheet, withGate: sheet === withOats[0] })
    }
  }

  const named = new Set(['Sheet1', ...members.flatMap((member) => member.templateSheets ?? [])])
  const skippedSheets = workbook.SheetNames.filter((name) => !named.has(name))

  return { foods, sheetTargets, targetNoteRaw, sheets, skippedSheets, warnings }
}
