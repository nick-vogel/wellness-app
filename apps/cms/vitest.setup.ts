// Integration tests run against the isolated wellness_test database, never
// the dev database: test.env must win over .env, so load it with override.
// (A bare `import 'dotenv/config'` loads .env and silently ignores test.env.)
import { config } from 'dotenv'

config({ path: 'test.env', override: true })
