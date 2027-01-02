// Where the seeds read their data, and who the household's members are.
//
// The household's own spreadsheets and members file sit in docs/source-data,
// which never leaves the private repo. SEED_DATA_DIR names any other folder,
// such as the invented demo set in seed-demo/. There is no fallback to the demo
// set: the cms image leaves docs/ out, and a seed run in a prod container must
// stop, not quietly add the demo household.
import { existsSync, readFileSync } from 'fs'
import path from 'path'

export type MacroTargets = { calories: number; protein: number; carbs: number; fat: number }

export type SeedMember = {
  name: string
  email: string
  role?: 'admin' | 'member'
  // The member's two day-template sheets in Nutrition.xlsx, with and without
  // the gating food, in either order: the parser decides which is which.
  templateSheets?: [string, string]
  // Absent means the member takes the targets written in Sheet1 L2/N2.
  macroTargets?: MacroTargets
}

export type SeedDataDir = {
  dir: string
  source: 'SEED_DATA_DIR' | 'docs/source-data'
}

// `cwd` is apps/cms: payload run starts there, and import.meta.url is
// unreliable under its swc transform.
export const resolveSeedDataDir = (
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): SeedDataDir => {
  const found: SeedDataDir = env.SEED_DATA_DIR
    ? { dir: path.resolve(cwd, env.SEED_DATA_DIR), source: 'SEED_DATA_DIR' }
    : { dir: path.resolve(cwd, '../../docs/source-data'), source: 'docs/source-data' }
  if (!existsSync(found.dir)) {
    throw new Error(
      `No seed data at ${found.dir}. Set SEED_DATA_DIR=seed-demo for the invented demo ` +
        `household, or point it at a folder of your own.`,
    )
  }
  return found
}

/**
 * The name a folder's import record is kept under (seed-run.ts). Relative to
 * apps/cms, so it is the same in the container and in a checkout.
 */
export const seedSource = ({ dir }: SeedDataDir, cwd: string = process.cwd()): string =>
  path.relative(cwd, dir)

/** SEED_OVERWRITE: import again over what the household has in the app. */
export const seedOverwrites = (
  env: Record<string, string | undefined> = process.env,
): boolean => {
  const value = env.SEED_OVERWRITE ?? ''
  if (['1', 'true'].includes(value)) return true
  if (['', '0', 'false'].includes(value)) return false
  throw new Error(`SEED_OVERWRITE is ${JSON.stringify(value)}; use 1 to import again, or unset it.`)
}

export const OVERWRITE_NOTICE =
  'SEED_OVERWRITE is on: importing everything again. What these files list goes back to their ' +
  'values, over any edit made in the app, and what was deleted or renamed comes back.'

export const describeSeedDataDir = ({ dir, source }: SeedDataDir): string =>
  `${dir} (from ${source})`

const isTargets = (value: unknown): value is MacroTargets =>
  typeof value === 'object' &&
  value !== null &&
  (['calories', 'protein', 'carbs', 'fat'] as const).every((key) => {
    const n = (value as Record<string, unknown>)[key]
    return typeof n === 'number' && Number.isFinite(n) && n >= 0
  })

export const parseMembers = (raw: string, source: string): SeedMember[] => {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error) {
    throw new Error(`${source} is not valid JSON: ${(error as Error).message}`)
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(`${source} must be a non-empty JSON array of members.`)
  }
  const seenEmails = new Set<string>()
  const seenNames = new Set<string>()
  return data.map((entry, i) => {
    const where = `${source} member ${i + 1}`
    if (typeof entry !== 'object' || entry === null) throw new Error(`${where} is not an object.`)
    const { name, email, role, templateSheets, macroTargets } = entry as Record<string, unknown>
    if (typeof name !== 'string' || name.trim() === '') throw new Error(`${where} has no name.`)
    const trimmedName = name.trim()
    if (seenNames.has(trimmedName.toLowerCase())) {
      throw new Error(`${where} repeats the name ${trimmedName}.`)
    }
    seenNames.add(trimmedName.toLowerCase())
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) {
      throw new Error(`${where} (${name}) has no valid email.`)
    }
    // Sign-in and enrollment look members up by the lowercased email.
    const normalized = email.toLowerCase()
    if (seenEmails.has(normalized)) throw new Error(`${where} repeats the email ${email}.`)
    seenEmails.add(normalized)
    if (role !== undefined && role !== 'admin' && role !== 'member') {
      throw new Error(
        `${where} (${name}) has role ${JSON.stringify(role)}; use "admin" or "member".`,
      )
    }
    if (
      templateSheets !== undefined &&
      !(
        Array.isArray(templateSheets) &&
        templateSheets.length === 2 &&
        templateSheets.every((s) => typeof s === 'string' && s.trim() !== '') &&
        templateSheets[0] !== templateSheets[1]
      )
    ) {
      throw new Error(`${where} (${name}) needs templateSheets as two different sheet names.`)
    }
    if (macroTargets !== undefined && !isTargets(macroTargets)) {
      throw new Error(
        `${where} (${name}) has macroTargets that are not four numbers (calories, protein, carbs, fat).`,
      )
    }
    return {
      name: trimmedName,
      email: normalized,
      ...(role ? { role } : {}),
      ...(templateSheets ? { templateSheets: templateSheets as [string, string] } : {}),
      ...(macroTargets ? { macroTargets } : {}),
    }
  })
}

export const loadMembers = ({ dir }: SeedDataDir): { members: SeedMember[]; file: string } => {
  const file = path.join(dir, 'members.json')
  if (!existsSync(file)) {
    throw new Error(
      `No members file at ${file}. Copy seed-demo/members.json, list your household in ` +
        `it, and put it there.`,
    )
  }
  return { members: parseMembers(readFileSync(file, 'utf8'), file), file }
}

/**
 * What SEED_OVERWRITE changes on an account that already exists: its name, and
 * its role when the members file names one. A member with no role keeps
 * the one the account has, so it never demotes an admin.
 */
export const memberChanges = (
  current: { name?: string | null; role?: string | null },
  member: SeedMember,
): Partial<Pick<SeedMember, 'name' | 'role'>> => ({
  ...(current.name !== member.name ? { name: member.name } : {}),
  ...(member.role && current.role !== member.role ? { role: member.role } : {}),
})
