// Integration tests run against a wellness_test_<run>_<worker> database, never the dev
// database: test.env must win over .env, so load it with override.
// (A bare `import 'dotenv/config'` loads .env and silently ignores test.env.)
import { config } from 'dotenv'

import { testDatabaseName } from './scripts/test-databases.mjs'

config({ path: 'test.env', override: true })

const url = new URL(process.env.DATABASE_URL!)
url.pathname = `/${testDatabaseName(process.env.TEST_RUN, process.env.VITEST_POOL_ID)}`
process.env.DATABASE_URL = url.toString()
