// THE ONE PLACE THE E2E SUITE LEARNS ITS PORTS AND ITS DATABASE (#29).
//
// These three values used to be literals: 3000 and 3001 in `playwright.config.ts`
// and in 54 places across the specs, and `wellness_e2e` in the connection string.
// Nothing read an environment variable, so only ONE checkout on this machine
// could run `pnpm test:e2e` at a time. A second run shared the ports and the
// database with the first, which is itself one of the flakiness mechanisms #29
// investigates, and a stray dev server on 3001 failed every chain of a gate run.
//
// Each worktree now sets SITE_PORT, CMS_PORT and E2E_DATABASE_URL in its own
// `.lane-env` and runs the suite concurrently with any other lane. The defaults
// are the historical values, so a checkout that sets nothing behaves as before.

/** A port from the environment, or its default. Pure, so it has a unit test. */
export const resolvePort = (
  name: string,
  raw: string | undefined,
  fallback: number,
): number => {
  if (raw === undefined || raw.trim() === '') return fallback
  const port = Number(raw)
  // A typo must not silently fall back to the shared default: that is exactly
  // the collision this module exists to remove, and it would come back as a
  // flaky run rather than as an error.
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name}="${raw}" is not a port number between 1 and 65535.`)
  }
  return port
}

export const resolvePorts = (
  env: Record<string, string | undefined>,
): { sitePort: number; cmsPort: number } => {
  const sitePort = resolvePort('SITE_PORT', env.SITE_PORT, 3000)
  const cmsPort = resolvePort('CMS_PORT', env.CMS_PORT, 3001)
  // Two servers on one port is a deadlock dressed up as a timeout, and the
  // message Playwright gives for it names neither variable.
  if (sitePort === cmsPort) {
    throw new Error(`SITE_PORT and CMS_PORT are both ${sitePort}; the two servers need two ports.`)
  }
  return { sitePort, cmsPort }
}

export const { sitePort: SITE_PORT, cmsPort: CMS_PORT } = resolvePorts(process.env)

/** The site origin. Specs prefer a RELATIVE path, which `baseURL` resolves against this. */
export const SITE_URL = `http://localhost:${SITE_PORT}`

/** The cms origin. Every cross-origin fetch in a spec builds on this. */
export const CMS_URL = `http://localhost:${CMS_PORT}`

/**
 * The e2e database, overridable so two lanes do not drop each other's.
 *
 * `global-setup` DROPs and CREATEs this database on every fresh invocation, so
 * two checkouts sharing it destroy each other's state mid-run.
 */
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL || 'postgresql://wellness:wellness@localhost:5433/wellness_e2e'

/** The server and database a connection string names, ignoring credentials and options. */
const databaseIdentity = (url: URL): string =>
  `${url.hostname}:${url.port || '5432'}/${url.pathname.replace(/^\//, '')}`

/**
 * The database NAME and the server it lives on, split out of the connection
 * string so `global-setup` can connect to `postgres` to drop and recreate it.
 *
 * `devUrl` is the dev `DATABASE_URL`. The url must not name that database: the
 * env wrapper drops a stray `E2E_DATABASE_URL` from `.env`, but
 * `playwright.config.ts` loads `.env` again, so a stray line naming the dev
 * database would otherwise reach the DROP (eng-pipeline#55).
 *
 * Pure, so a malformed override fails in a unit test rather than at the DROP.
 */
export const splitDatabaseUrl = (
  url: string,
  devUrl?: string,
): { adminUrl: string; database: string } => {
  const parsed = new URL(url)
  const database = parsed.pathname.replace(/^\//, '')
  if (!database) {
    throw new Error(`E2E_DATABASE_URL="${url}" names no database.`)
  }
  // Dropping the maintenance database itself would take the whole server down
  // with it, and the error it raises names nothing useful.
  if (database === 'postgres') {
    throw new Error(`E2E_DATABASE_URL must not point at the "postgres" maintenance database.`)
  }
  if (devUrl && databaseIdentity(parsed) === databaseIdentity(new URL(devUrl))) {
    throw new Error(
      `E2E_DATABASE_URL names the dev database "${database}" that DATABASE_URL names. ` +
        'global-setup drops it, so it is refused. Check .env and the shell for a stray E2E_DATABASE_URL.',
    )
  }
  parsed.pathname = '/postgres'
  return { adminUrl: parsed.toString(), database }
}
