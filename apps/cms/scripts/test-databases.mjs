import { availableParallelism } from 'node:os'

import pg from 'pg'

/** How many integration test files run at once, each worker on a database of its own. */
export const TEST_WORKERS = Math.min(4, availableParallelism())

/**
 * `run` is the pid of the run's main process, so runs in two worktrees keep
 * apart. `worker` is Vitest's VITEST_POOL_ID, which runs from 1 to TEST_WORKERS.
 */
export const testDatabaseName = (run, worker) => `wellness_test_${run}_${worker}`

const isRunning = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** The databases in `names` that a killed run left behind. */
export const abandonedDatabases = (names, running = isRunning) =>
  names.filter((name) => {
    const run = /^wellness_test_(\d+)_\d+$/.exec(name)?.[1]
    return run !== undefined && !running(Number(run))
  })

/**
 * Vitest's global setup: makes this run's databases, and returns what drops them.
 * Connects as the compose file's own superuser (../../docker-compose.yml), via
 * the maintenance `postgres` database, never the app DATABASE_URL.
 */
export default async function setup() {
  // Vitest calls this for the root config and again for each project.
  if (process.env.TEST_RUN === String(process.pid)) return
  // The workers inherit it, and vitest.setup.ts names their databases with it.
  process.env.TEST_RUN = String(process.pid)

  const names = Array.from({ length: TEST_WORKERS }, (_, i) => testDatabaseName(process.pid, i + 1))
  const onServer = async (work) => {
    const client = new pg.Client({
      connectionString: 'postgresql://wellness:wellness@localhost:5433/postgres',
    })
    await client.connect()
    try {
      await work(client)
    } finally {
      await client.end()
    }
  }
  const drop = async (client, databases) => {
    for (const name of databases) await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  }

  await onServer(async (client) => {
    const { rows } = await client.query('SELECT datname FROM pg_database')
    await drop(client, [...abandonedDatabases(rows.map((row) => row.datname)), ...names])
    for (const name of names) await client.query(`CREATE DATABASE ${name}`)
  })
  return () => onServer((client) => drop(client, names))
}

/**
 * Whether an integration test file needs modules of its own. The other files
 * share one load of Payload per worker, so a file that swaps a module, or sets
 * the environment before its imports read it, would change the files after it.
 */
export const needsOwnModules = (source) =>
  /\bvi\.(mock|doMock|hoisted|resetModules|stubEnv|stubGlobal)\(/.test(source)
