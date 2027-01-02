// Drizzle push gate, extracted so its off-behavior is unit-testable (the
// config's module scope is not). Push may only run when BOTH hold: not a
// production process, and the database is on this machine. Any `payload run`
// (seed, enroll, script) against prod WITHOUT NODE_ENV=production would
// dev-push on init and write a `dev` marker into payload_migrations, after
// which `payload migrate` hangs every CI deploy on an interactive prompt (it
// happened on 2026-07-11). NODE_ENV depends on remembering an env var - the
// host check does not. It lists the hosts that are safe and not the one that
// isn't, so there is no production address to write here and no setting to
// forget. It can't tell a tunnel: a remote database forwarded to localhost
// reads as local.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']

const isLocal = (databaseUrl: string | undefined): boolean => {
  // With no URL, pg takes the host from PGHOST, which nothing here has read.
  if (!databaseUrl) return false
  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    return false
  }
  // pg connects to `?host=` in place of the host before the path.
  return LOCAL_HOSTS.includes(url.hostname.toLowerCase()) && !url.searchParams.has('host')
}

export const allowDrizzlePush = (
  nodeEnv: string | undefined,
  databaseUrl: string | undefined,
): boolean => nodeEnv !== 'production' && isLocal(databaseUrl)
