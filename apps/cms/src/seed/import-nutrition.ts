// Writes a parsed Nutrition.xlsx to the database, by the rule in seed-run.ts:
// items keyed by food name, dinner name and (member, dinner, gate). Ignores
// the sheets' denormalized macro copies and row-1 delta rows (computed live by
// lib/macros). System-level Local API on purpose: the seed is operator work,
// not a user-scoped request.
import type { Where } from 'payload'

import { findMember } from './import-members'
import { findByName } from './lookup'
import { dinnerKey, type ParsedWorkbook } from './nutrition-parser'
import type { MacroTargets, SeedMember } from './seed-data'
import { everRecorded, SeedItems, startSeedRun, type SeedRun } from './seed-run'

/**
 * Each member's targets: their own from members.json, or the one set written
 * in Sheet1 L2/N2 for the one member without. `carbs` is a NET-carb figure
 * app-wide (see comparisonBasis in endpoints/daily.ts).
 */
export const resolveTargets = (
  parsed: ParsedWorkbook,
  members: SeedMember[],
  membersFile: string,
): Map<string, MacroTargets> => {
  const fromSheet = members.filter((member) => !member.macroTargets)
  if (fromSheet.length > 1) {
    throw new Error(
      `Sheet1 L2/N2 holds one set of targets, but ${fromSheet.map((m) => m.name).join(', ')} ` +
        `have none in ${membersFile}. Give all but one of them macroTargets. Refusing to guess.`,
    )
  }
  if (fromSheet.length === 1 && !parsed.sheetTargets) {
    throw new Error(
      `${fromSheet[0].name} has no macroTargets in ${membersFile}, and Sheet1 L2/N2 is empty.`,
    )
  }
  return new Map(
    members.map((member) => [member.email, member.macroTargets ?? parsed.sheetTargets!]),
  )
}

const checkFoodNames = (parsed: ParsedWorkbook): void => {
  const listed = new Set(parsed.foods.map((food) => food.name))
  for (const sheet of parsed.sheets) {
    for (const dinner of sheet.dinners) {
      const unknown = dinner.rows.find((row) => !listed.has(row.food))
      if (unknown) {
        throw new Error(
          `${sheet.sheetName} / ${dinner.name}: food "${unknown.food}" not in Sheet1.`,
        )
      }
    }
  }
}

const importFoods = async (run: SeedRun, parsed: ParsedWorkbook): Promise<SeedItems> => {
  const { payload } = run
  const macrosByName = new Map(parsed.foods.map(({ name, ...macros }) => [name, macros]))
  const foods = new SeedItems(run, 'foods', {
    find: async (name) => (await findByName(payload, 'foods', name))?.id,
    create: async (name) => {
      const macros = macrosByName.get(name)!
      return (await payload.create({ collection: 'foods', data: { name, macros } })).id
    },
    overwrite: async (name, id) => {
      const macros = macrosByName.get(name)!
      const stored = await payload.findByID({ collection: 'foods', id, depth: 0 })
      const same =
        !stored.isCombo &&
        (Object.keys(macros) as (keyof typeof macros)[]).every(
          (key) => (stored.macros?.[key] ?? 0) === macros[key],
        )
      if (same) return false
      const data = stored.isCombo ? { isCombo: false, components: [], macros } : { macros }
      await payload.update({ collection: 'foods', id, data })
      return true
    },
  })
  for (const name of macrosByName.keys()) await foods.import(name)
  return foods
}

/**
 * Flags the food the daily question asks about, once per food: after that the
 * household may have moved the flag or switched the question off. The record is
 * shared by every folder, so a second one listing the same oats doesn't switch
 * the question back on.
 */
const importGatingFlag = async (
  run: SeedRun,
  gatingFood: string | null,
  foods: SeedItems,
  sheetMemberIds: number[],
): Promise<string[]> => {
  const { payload } = run
  if (gatingFood === null) return ['gating flag: no member has template sheets, nothing to flag']
  const flags = await startSeedRun(payload, 'gating flag', run.overwrite)
  const { docs: flagged } = await payload.find({
    collection: 'foods',
    where: { isGatingFood: { equals: true } },
    pagination: false,
    depth: 0,
  })
  const current = flagged.length > 0 ? `on "${flagged[0].name}"` : 'off'
  const id = foods.id(gatingFood)
  if (id === undefined || (flags.has('gating-flag', String(id)) && !run.overwrite)) {
    return [`gating flag: left ${current}`]
  }

  const record = async () => {
    flags.remember('gating-flag', String(id), id)
    await flags.save()
  }
  if (flagged.some((food) => food.id === id)) {
    await record()
    return [`gating flag: ${current}`]
  }
  if (flagged.length > 0 && !run.overwrite) {
    await record()
    return [
      `gating flag: left ${current}`,
      `  NOTE: these sheets are written for "${gatingFood}". Move the flag in the admin if the`,
      `  daily question should ask about that food.`,
    ]
  }
  // A member with a with-oatmeal template has met the question, whatever their
  // oats were called then. In a database from before the record, the household
  // may have switched the question off and cleared those templates, so there
  // any template counts.
  const beforeTheRecord =
    !(await everRecorded(payload, 'foods')) && !(await everRecorded(payload, 'gating-flag'))
  const askedBefore: Where = beforeTheRecord ? {} : { withGate: { equals: true } }
  if (!run.overwrite && sheetMemberIds.length > 0) {
    const { totalDocs: alreadySeeded } = await payload.count({
      collection: 'meal-day-templates',
      where: { member: { in: sheetMemberIds }, ...askedBefore },
    })
    if (alreadySeeded > 0) {
      await record()
      return [`gating flag: left ${current}`]
    }
  }
  for (const food of flagged) {
    await payload.update({ collection: 'foods', id: food.id, data: { isGatingFood: false } })
  }
  await payload.update({ collection: 'foods', id, data: { isGatingFood: true } })
  await record()
  return [`gating flag: set on "${gatingFood}"`]
}

const importTargets = async (
  run: SeedRun,
  members: SeedMember[],
  targets: Map<string, MacroTargets>,
): Promise<{ memberIds: Map<string, number>; lines: string[] }> => {
  const memberIds = new Map<string, number>()
  const lines = ['macro targets:']
  for (const { name, email } of members) {
    const account = await findMember(run, email)
    if (!account) throw new Error(`Member ${email} not found. Run seed:users first.`)
    memberIds.set(name, account.id)

    const hasTargets = Object.values(account.macroTargets ?? {}).some((value) => value != null)
    const keep = !run.overwrite && (hasTargets || run.has('macro-targets', email))
    run.remember('macro-targets', email, account.id)
    if (keep) {
      lines.push(`  ${name}: left as they are`)
      continue
    }
    const macroTargets = targets.get(email)!
    await run.payload.update({ collection: 'users', id: account.id, data: { macroTargets } })
    lines.push(`  ${name}: set to ${JSON.stringify(macroTargets)}`)
  }
  return { memberIds, lines }
}

const importDinners = async (run: SeedRun, parsed: ParsedWorkbook): Promise<SeedItems> => {
  const { payload } = run
  const nameByKey = new Map<string, string>()
  for (const { name } of parsed.sheets.flatMap((sheet) => sheet.dinners)) {
    if (!nameByKey.has(dinnerKey(name))) nameByKey.set(dinnerKey(name), name)
  }
  const existing = await payload.find({ collection: 'dinners', pagination: false, depth: 0 })
  const idByKey = new Map(existing.docs.map((doc) => [dinnerKey(doc.name), doc.id]))
  const dinners = new SeedItems(run, 'dinners', {
    find: async (key) => idByKey.get(key),
    create: async (key) =>
      (await payload.create({ collection: 'dinners', data: { name: nameByKey.get(key)! } })).id,
  })
  for (const key of nameByKey.keys()) await dinners.import(key)
  return dinners
}

const importDayTemplates = async (
  run: SeedRun,
  parsed: ParsedWorkbook,
  members: SeedMember[],
  memberIds: Map<string, number>,
  foods: SeedItems,
  dinners: SeedItems,
): Promise<string[]> => {
  const { payload } = run
  const emailByName = new Map(members.map((member) => [member.name, member.email]))
  const days = new Map(
    parsed.sheets.flatMap((sheet) =>
      sheet.dinners.map((dinner) => [
        `${emailByName.get(sheet.member)} / ${dinnerKey(dinner.name)} / ` +
          `${sheet.withGate ? 'with' : 'without'} oatmeal`,
        { ...dinner, member: memberIds.get(sheet.member)!, withGate: sheet.withGate },
      ]),
    ),
  )
  const rowsFor = async (key: string) => {
    const rows = []
    for (const { mealSlot, food, qty } of days.get(key)!.rows) {
      rows.push({ mealSlot, food: await foods.need(food), qty })
    }
    return rows
  }
  const templates = new SeedItems(run, 'meal-day-templates', {
    find: async (key) => {
      const { name, member, withGate } = days.get(key)!
      const dinner = dinners.id(dinnerKey(name))
      if (dinner === undefined) return undefined
      const found = await payload.find({
        collection: 'meal-day-templates',
        where: {
          and: [
            { member: { equals: member } },
            { dinner: { equals: dinner } },
            { withGate: { equals: withGate } },
          ],
        },
        limit: 1,
        depth: 0,
      })
      return found.docs[0]?.id
    },
    create: async (key) => {
      const { name, member, withGate } = days.get(key)!
      const dinner = await dinners.need(dinnerKey(name))
      const rows = await rowsFor(key)
      const created = await payload.create({
        collection: 'meal-day-templates',
        data: { member, dinner, withGate, rows },
      })
      return created.id
    },
    overwrite: async (key, id) => {
      await payload.update({
        collection: 'meal-day-templates',
        id,
        data: { rows: await rowsFor(key) },
      })
      return true
    },
  })
  for (const key of days.keys()) await templates.import(key)
  return templates.summary('day templates')
}

export const importNutrition = async (
  run: SeedRun,
  parsed: ParsedWorkbook,
  members: SeedMember[],
  membersFile: string,
): Promise<string[]> => {
  // Everything the files can get wrong is checked before the first write.
  const targets = resolveTargets(parsed, members, membersFile)
  checkFoodNames(parsed)

  const { memberIds, lines: targetLines } = await importTargets(run, members, targets)
  const foods = await importFoods(run, parsed)
  // Before the templates: a template's title names the flagged food.
  const sheetMemberIds = [...new Set(parsed.sheets.map((sheet) => memberIds.get(sheet.member)!))]
  const flagLines = await importGatingFlag(run, parsed.gatingFood, foods, sheetMemberIds)
  const dinners = await importDinners(run, parsed)
  const templateLines = await importDayTemplates(run, parsed, members, memberIds, foods, dinners)
  await run.save()
  return [
    ...foods.summary('foods'),
    ...flagLines,
    ...dinners.summary('dinners'),
    ...templateLines,
    ...targetLines,
  ]
}
