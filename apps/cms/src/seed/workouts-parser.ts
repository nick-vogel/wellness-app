// Parser for docs/source-data/Workout Plans.xlsx (ground truth, verified
// 2026-07-09):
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
  const sheet1: Row[] = XLSX.utils.sheet_to_json<Row>(workbook.Sheets['Sheet1'], {
    header: 1,
    defval: null,
  })
  const sheet2: Row[] = XLSX.utils.sheet_to_json<Row>(workbook.Sheets['Sheet2'], {
    header: 1,
    defval: null,
  })

  // --- Sheet1: library columns ---
  const header = sheet1[0] ?? []
  const categories: ParsedCategory[] = LIBRARY_COLUMNS.flatMap((col) => {
    const name = text(header[col])
    if (!name) return []
    const exercises = sheet1
      .slice(1)
      .map((row) => text(row[col]))
      .filter((cell): cell is string => cell !== null)
      .map(normalizeWorkoutName)
    return [{ name: normalizeWorkoutName(name), exercises }]
  })

  // --- Sheet1: day template columns ---
  const dayTemplates: ParsedDayTemplate[] = []
  for (let col = TEMPLATE_COLUMNS_START; col < header.length; col++) {
    const name = text(header[col])
    if (!name) continue
    const exercises = sheet1
      .slice(1)
      .map((row) => text(row[col]))
      .filter((cell): cell is string => cell !== null)
      .map(canonicalExerciseName)
    dayTemplates.push({ name: normalizeWorkoutName(name), exercises })
  }

  // --- Sheet2: program blocks ---
  const programs: ParsedProgram[] = []
  let current: ParsedProgram | null = null
  for (const row of sheet2) {
    const first = text(row[0])
    if (!first) {
      current = null
      continue
    }
    const headerMatch = normalizeWorkoutName(first).match(PROGRAM_HEADER)
    if (headerMatch && row.slice(1).every((cell) => text(cell) === null)) {
      current = {
        name: headerMatch[1],
        scheme: { sets: Number(headerMatch[2]), reps: headerMatch[3] },
        days: [],
      }
      programs.push(current)
      continue
    }
    if (!current) {
      throw new Error(
        `Workout Plans.xlsx Sheet2: day row "${first}" appears before any program header ` +
          `(headers look like "A week 5x5"); the sheet layout changed - update the parser ` +
          `or seed schemes by hand per the plan's risk fallback.`,
      )
    }
    current.days.push({
      templateName: normalizeWorkoutName(first),
      exercises: row
        .slice(1)
        .map((cell) => text(cell))
        .filter((cell): cell is string => cell !== null)
        .map(canonicalExerciseName),
    })
  }

  return { categories, dayTemplates, programs }
}
