import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { runOnServer, seededDatabaseName, seedDatabase } from '../e2e/helpers/seed-database'

// How a browser run gets its seeded database, with a stand-in for the seed
// scripts. The real seeds run in `pnpm test:e2e`.

const folder = mkdtempSync(path.join(tmpdir(), 'seed-database-'))
const log = path.join(folder, 'log')
const target = new URL(process.env.DATABASE_URL!)
target.pathname = `/wellness_seed_test_${process.pid}`
const made = new Set<string>()
const before = { PATH: process.env.PATH, SEED_DATA_DIR: process.env.SEED_DATA_DIR }

/** The stand-in writes the seed folder's amount to the database, as the real seeds do. */
const seedWith = (script: string) => {
  writeFileSync(path.join(folder, 'pnpm'), `#!/bin/sh\necho "$1" >> '${log}'\n${script}\n`)
  chmodSync(path.join(folder, 'pnpm'), 0o755)
}
const SEED = `[ "$1" != seed:users ] || node --input-type=module -e "
  import pg from 'pg'
  import { readFileSync } from 'fs'
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  await client.query('CREATE TABLE seeded AS SELECT ' + readFileSync(process.env.SEED_DATA_DIR + '/amount.txt') + ' AS amount')
  await client.end()"`

const seed = async (amount: number) => {
  writeFileSync(path.join(folder, 'data', 'amount.txt'), String(amount))
  made.add(seededDatabaseName())
  await seedDatabase(target.toString())
}
const query = async (statement: string, database = target.pathname) => {
  const client = new pg.Client({ connectionString: new URL(database, target).toString() })
  await client.connect()
  const { rows } = await client.query(statement)
  await client.end()
  return rows
}
/** Databases whose name starts with `prefix`. Another suite can be mid-seed, so a test names its own. */
const databases = async (prefix: string) =>
  query(`SELECT datname FROM pg_database WHERE starts_with(datname, '${prefix}')`, '/postgres')
const seedRuns = () =>
  readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line === 'seed:users').length

beforeAll(() => {
  mkdirSync(path.join(folder, 'data'))
  process.env.PATH = `${folder}:${process.env.PATH}`
  process.env.SEED_DATA_DIR = path.join(folder, 'data')
})
beforeEach(() => {
  writeFileSync(log, '')
  seedWith(SEED)
})
afterEach(async () => {
  await runOnServer(
    target.toString(),
    [...made, target.pathname.slice(1)].map((name) => `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  )
  made.clear()
})
afterAll(() => {
  Object.assign(process.env, before)
  if (before.SEED_DATA_DIR === undefined) delete process.env.SEED_DATA_DIR
  rmSync(folder, { recursive: true })
})

describe('the seeded database of a browser run', () => {
  it('is a fresh copy of the first seed when nothing changed, without what a run added', async () => {
    await seed(1)
    await query('INSERT INTO seeded VALUES (99)')
    await seed(1)
    expect(await query('SELECT amount FROM seeded')).toEqual([{ amount: 1 }])
    expect(seedRuns()).toBe(1)
  })

  it('is seeded again when the seed data changed', async () => {
    await seed(2)
    await seed(3)
    expect(await query('SELECT amount FROM seeded')).toEqual([{ amount: 3 }])
    expect(seedRuns()).toBe(2)
  })

  it('is never a copy of a seed that failed', async () => {
    seedWith(`${SEED}\n[ "$1" != seed:workouts ] || exit 1`)
    await expect(seed(4)).rejects.toThrow()
    seedWith(SEED)
    await seed(4)
    expect(await query('SELECT amount FROM seeded')).toEqual([{ amount: 4 }])
    expect(seedRuns()).toBe(2)
  })
  it('leaves no unfinished database, not one of a failed seed nor one of a killed run', async () => {
    seedWith('exit 1')
    await expect(seed(5)).rejects.toThrow()
    expect(await databases(`${seededDatabaseName()}_unfinished`)).toEqual([])

    const killed = `wellness_seeded_test${process.pid}_unfinished_1`
    await runOnServer(target.toString(), [`CREATE DATABASE "${killed}"`])
    seedWith(SEED)
    await seed(5)
    expect(await databases(killed)).toEqual([])
  })

  // The seeds of a killed run go on without it, and write to the database they were given.
  it('never shares its unfinished database with an earlier try', async () => {
    seedWith(`echo "$DATABASE_URL" >> '${log}'\nexit 1`)
    await expect(seed(6)).rejects.toThrow()
    await expect(seed(6)).rejects.toThrow()
    const given = readFileSync(log, 'utf8').match(/^postgres.*$/gm)!
    expect(given).toHaveLength(2)
    expect(new Set(given).size).toBe(2)
  })
})
