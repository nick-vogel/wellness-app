import { seedDatabase } from './helpers/seed-database'
import { E2E_DATABASE_URL, splitDatabaseUrl } from './helpers/urls'

// Fresh e2e database per run: drop/recreate (same superuser as the compose
// file), then seed it through the real seed scripts.
//
// The database is whatever E2E_DATABASE_URL names, so two lanes do not drop
// each other's mid-run (#29). It defaults to wellness_e2e.
//
// E2E_KEEP_DB=1 skips ALL of that and reuses whatever the previous invocation
// left behind. The gate scripts in `tests/e2e/gates/` need it to CHAIN
// invocations: Playwright's CLI file arguments filter, they do not order, so the
// only way to run file A then file B is two separate runs against one database.
// `scripts/e2e-parts.mjs` sets it too, because it seeds once for all its parts.
//
// It is opt-in and off by default, so an ordinary `pnpm test:e2e` is unchanged.
export default async function globalSetup() {
  if (process.env.E2E_KEEP_DB === '1') {
    const { database } = splitDatabaseUrl(E2E_DATABASE_URL, process.env.DATABASE_URL)
    console.log(`E2E_KEEP_DB=1: reusing the existing ${database} (no drop, no create, no seed)`)
    return
  }

  await seedDatabase(E2E_DATABASE_URL)
}
