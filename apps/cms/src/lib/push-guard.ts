// Drizzle push gate, extracted so its off-behavior is unit-testable (the
// config's module scope is not). Push may only run when BOTH hold: not a
// production process, and the database is not the shared prod Postgres on
// the VPS (Tailscale IP). Any `payload run` (seed, enroll, script) against
// prod WITHOUT NODE_ENV=production dev-pushes on init and writes a `dev`
// marker into payload_migrations, after which `payload migrate` hangs every
// CI deploy on an interactive prompt (2026-07-11 incident; become-u
// 2026-07-06). NODE_ENV depends on remembering an env var - the host check
// does not. If the VPS tailnet IP ever changes or PROD_DATABASE_URL moves to
// a MagicDNS hostname, update PROD_DB_HOSTS and its unit test together.
const PROD_DB_HOSTS = ['203.0.113.10', 'prod-db']

export const allowDrizzlePush = (
  nodeEnv: string | undefined,
  databaseUrl: string | undefined,
): boolean =>
  nodeEnv !== 'production' &&
  !PROD_DB_HOSTS.some((host) => (databaseUrl ?? '').includes(host))
