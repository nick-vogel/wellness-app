// Parser for Workout Plans.xlsx (seed-data.ts says which folder). The layout:
//   Sheet1 cols 0-3 = exercise library, one column per category (header =
//   category name, cells = exercises); cols 5-10 = the six day templates
//   (header = template name, cells = ordered exercise references).
//   Sheet2 = four program blocks: a header row "NAME SxR" (e.g. "A week
//   5x5", "C week 3x8-12"), then one row per day (template name + a
//   redundant copy of its exercises), ending at a blank row. C/D weeks
//   reuse A/B's day templates verbatim; the scheme lives on the program.
// All names come back canonicalized via workout-names.ts.
import { readFileSync } from 'fs'

import * as XLSX from 'xlsx'

import { rejectFormulaError } from './formula-errors'
import { rejectRepeats } from './repeated-names'
import { canonicalExerciseName, normalizeWorkoutName } from './workout-names'

export type ParsedCategory = { name: string; exercises: string[] }
export type ParsedDayTemplate = { name: string; exercises: string[] }
export type ParsedProgram = {
  name: string
  scheme: { sets: number; reps: string }
  days: { templateName: string; exercises: string[] }[]
}
export type ParsedWorkoutWorkbook = {
  categories: ParsedCategory[]
  dayTemplates: ParsedDayTemplate[]
  programs: ParsedProgram[]
}

const LIBRARY_COLUMNS = [0, 1, 2, 3]
const TEMPLATE_COLUMNS_START = 5
const PROGRAM_HEADER = /^(.+\s(\d+)x([\d-]+))$/

type Cell = string | number | null
type Row = Cell[]

const text = (cell: Cell): string | null => {
  if (typeof cell === 'string' && cell.trim() !== '') return cell
  // Fail loud on numeric cells (an exercise named "21" would otherwise
  // silently vanish from a template), matching the seed's posture.
  if (typeof cell === 'number') {
    throw new Error(
      `Workout Plans.xlsx: unexpected numeric cell ${cell}; every name must be text.`,
    )
  }
  return null
}

export const parseWorkoutWorkbook = (workbookPath: string): ParsedWorkoutWorkbook => {
  // XLSX.read over a buffer, not XLSX.readFile: the ESM build ships without
  // fs wired in (same workaround as nutrition-parser).
  const workbook = XLSX.read(readFileSync(workbookPath), { type: 'buffer' })
  const open = (sheetName: string, holds: string) => {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) {
      throw new Error(
        `Workout Plans.xlsx: ${sheetName} (${holds}) not found; the workbook has ` +
          `${workbook.SheetNames.map((name) => `"${name}"`).join(', ')}.`,
      )
    }
    const rows = XLSX.utils.sheet_to_json<Row>(sheet, { header: 1, defval: null })
    const textAt = (r: number, c: number): string | null => {
      rejectFormulaError(sheet, `Workout Plans.xlsx ${sheetName}`, r, c)
      return text(rows[r]?.[c] ?? null)
    }
    return { rows, textAt }
  }
  const sheet1 = open('Sheet1', 'the exercise library and day templates')
  const sheet2 = open('Sheet2', 'the week programs')

  const width = (sheet1.rows[0] ?? []).length
  const exercisesIn = (col: number): { raw: string; r: number }[] =>
    sheet1.rows.flatMap((_, r) => {
      const raw = r === 0 ? null : sheet1.textAt(r, col)
      return raw === null ? [] : [{ raw, r }]
    })
  const rejectRepeat = {
    exercise: rejectRepeats('Workout Plans.xlsx Sheet1', 'exercise'),
    template: rejectRepeats('Workout Plans.xlsx Sheet1', 'day template'),
    program: rejectRepeats('Workout Plans.xlsx Sheet2', 'program'),
  }
  const categories: ParsedCategory[] = LIBRARY_COLUMNS.flatMap((col) => {
    const name = sheet1.textAt(0, col)
    if (!name) return []
    const exercises = exercisesIn(col).map(({ raw, r }) => {
      const exercise = normalizeWorkoutName(raw)
      rejectRepeat.exercise(exercise, r, col)
      return exercise
    })
    return [{ name: normalizeWorkoutName(name), exercises }]
  })

  const dayTemplates: ParsedDayTemplate[] = []
  for (let col = TEMPLATE_COLUMNS_START; col < width; col++) {
    const name = sheet1.textAt(0, col)
    if (!name) continue
    const template = normalizeWorkoutName(name)
    rejectRepeat.template(template, 0, col)
    const exercises = exercisesIn(col).map(({ raw }) => canonicalExerciseName(raw))
    dayTemplates.push({ name: template, exercises })
  }

  const programs: ParsedProgram[] = []
  let current: ParsedProgram | null = null
  for (const [r, row] of sheet2.rows.entries()) {
    const first = sheet2.textAt(r, 0)
    if (!first) {
      current = null
      continue
    }
    const headerMatch = normalizeWorkoutName(first).match(PROGRAM_HEADER)
    if (headerMatch && row.slice(1).every((_, i) => sheet2.textAt(r, i + 1) === null)) {
      rejectRepeat.program(headerMatch[1], r, 0)
      const sets = Number(headerMatch[2])
      if (sets === 0) {
        throw new Error(
          `Workout Plans.xlsx Sheet2 A${r + 1}: "${first}" has 0 sets. A program needs at least 1.`,
        )
      }
      current = {
        name: headerMatch[1],
        scheme: { sets, reps: headerMatch[3] },
        days: [],
      }
      programs.push(current)
      continue
    }
    if (!current) {
      throw new Error(
        `Workout Plans.xlsx Sheet2: day row "${first}" appears before any program header ` +
          `(headers look like "A week 5x5"); the sheet layout changed, so update ` +
          `the parser.`,
      )
    }
    current.days.push({
      templateName: normalizeWorkoutName(first),
      exercises: row
        .slice(1)
        .map((_, i) => sheet2.textAt(r, i + 1))
        .filter((cell): cell is string => cell !== null)
        .map(canonicalExerciseName),
    })
  }

  return { categories, dayTemplates, programs }
}
