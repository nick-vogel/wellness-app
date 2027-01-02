import { execFileSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { readdirSync, readFileSync } from 'fs'
import path from 'path'
import pg from 'pg'

import { resolveSeedDataDir, seedSource } from '../../../src/seed/seed-data'
import { splitDatabaseUrl } from './urls'

/** Opens the server `url` names, from its maintenance database, for `work`. */
const withServer = async (url: string, work: (client: pg.Client) => Promise<void>) => {
  const { adminUrl } = splitDatabaseUrl(url, process.env.DATABASE_URL)
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    await work(client)
  } finally {
    await client.end()
  }
}

/** Runs each statement on the server `url` names. */
export const runOnServer = (url: string, statements: string[]) =>
  withServer(url, async (client) => {
    for (const statement of statements) await client.query(statement)
  })

const SEEDED = 'wellness_seeded_'
/** Each is about 10 MB. More than one, so worktrees on different code keep theirs. */
const SEEDED_KEPT = 8
const UNFINISHED = '_unfinished_'

/** Drops what failed and killed seeds left. Only for the holder of the lock: nobody else is mid-seed. */
const dropUnfinished = async (client: pg.Client) => {
  const { rows } = await client.query<{ datname: string }>(
    'SELECT datname FROM pg_database WHERE starts_with(datname, $1) AND strpos(datname, $2) > 0',
    [SEEDED, UNFINISHED],
  )
  for (const { datname } of rows) await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`)
}

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()

/**
 * The name of the database that holds this code's seed data. It changes with
 * everything the seeds read: the whole cms source, so that no import is missed,
 * the installed packages, and the seed folder with the path the seeds record.
 */
export const seededDatabaseName = (): string => {
  const dataDir = resolveSeedDataDir()
  const hash = createHash('sha256').update(seedSource(dataDir))
  for (const file of ['package.json', 'pnpm-lock.yaml', ...filesIn('src'), ...filesIn(dataDir.dir)]) {
    const content = readFileSync(file)
    hash.update(`\0${path.relative('.', file)}\0${content.length}\0`).update(content)
  }
  return `${SEEDED}${hash.digest('hex').slice(0, 16)}`
}

/** Drops the database `url` names, and makes it again with the household's seed data. */
export const seedDatabase = async (url: string) => {
  // An identifier cannot be a query parameter. `splitDatabaseUrl` is what keeps
  // the DROP from being handed anything but a test database's name.
  const { database } = splitDatabaseUrl(url, process.env.DATABASE_URL)
  const seeded = seededDatabaseName()
  // The seeds of a killed run go on without it, so no two tries share a name.
  const unfinished = `${seeded}${UNFINISHED}${randomBytes(4).toString('hex')}`

  await withServer(url, async (client) => {
    // One run at a time seeds or copies. The lock ends with the connection, so a
    // killed run never holds it.
    await client.query(`SELECT pg_advisory_lock(hashtext('${SEEDED}'))`)
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [seeded])
    try {
      if (rowCount) {
        console.log(`copying ${seeded}, which an earlier run seeded from the same code and data`)
      } else {
        await client.query(`CREATE DATABASE "${unfinished}"`)
        const seedUrl = new URL(url)
        seedUrl.pathname = `/${unfinished}`
        // The real seed scripts. Both callers run from apps/cms.
        for (const script of ['seed:users', 'seed:nutrition', 'seed:workouts']) {
          execFileSync('pnpm', [script], {
            env: { ...process.env, DATABASE_URL: seedUrl.toString(), NODE_OPTIONS: '--no-deprecation' },
            stdio: 'inherit',
          })
        }
        // Only a whole seed gets the name that a run copies.
        await client.query(`ALTER DATABASE "${unfinished}" RENAME TO "${seeded}"`)
      }
    } finally {
      await dropUnfinished(client)
    }
    await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
    await client.query(`CREATE DATABASE "${database}" TEMPLATE "${seeded}"`)

    // Object ids grow, so the highest are the newest.
    const { rows } = await client.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE starts_with(datname, $1) AND datname <> $2 ORDER BY oid DESC OFFSET $3',
      [SEEDED, seeded, SEEDED_KEPT - 1],
    )
    for (const { datname } of rows) await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`)
  })
}
