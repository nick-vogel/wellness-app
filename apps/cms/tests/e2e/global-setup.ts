import { execSync } from 'child_process'
import pg from 'pg'

import { E2E_DATABASE_URL, splitDatabaseUrl } from './helpers/urls'

// Fresh e2e database per run: drop/recreate (same superuser as the compose
// file), then seed the two member accounts through the real seed script.
//
// The database is whatever E2E_DATABASE_URL names, so two lanes do not drop
// each other's mid-run (#29). It defaults to wellness_e2e.
//
// E2E_KEEP_DB=1 skips ALL of that and reuses whatever the previous invocation
// left behind. It exists for the gate scripts in `tests/e2e/gates/`, which have
// to CHAIN invocations to test ordering at all: Playwright's CLI file arguments
// filter, they do not order, so the only way to run file A then file B is two
// separate runs against one database.
//
// It is opt-in and off by default, so an ordinary `pnpm test:e2e` is unchanged.
export default async function globalSetup() {
  const { adminUrl, database } = splitDatabaseUrl(E2E_DATABASE_URL, process.env.DATABASE_URL)

  if (process.env.E2E_KEEP_DB === '1') {
    console.log(`E2E_KEEP_DB=1: reusing the existing ${database} (no drop, no create, no seed)`)
    return
  }

  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  // Identifier, not a value, so it cannot be parameterised. `splitDatabaseUrl`
  // is what keeps this from being handed anything but a database name.
  await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
  await client.query(`CREATE DATABASE "${database}"`)
  await client.end()

  // Playwright runs from the config directory (apps/cms); ESM test files
  // have no __dirname.
  for (const script of ['seed:users', 'seed:nutrition', 'seed:workouts']) {
    execSync(`pnpm ${script}`, {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, NODE_OPTIONS: '--no-deprecation' },
      stdio: 'inherit',
    })
  }
}
