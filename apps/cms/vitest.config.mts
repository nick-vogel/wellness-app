import { globSync, readFileSync } from 'node:fs'

import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'

import { needsOwnModules, TEST_WORKERS } from './scripts/test-databases.mjs'

const files = globSync('tests/int/**/*.int.spec.ts', { cwd: import.meta.dirname })
const ownModules = files.filter((file) =>
  needsOwnModules(readFileSync(new URL(file, import.meta.url), 'utf8')),
)

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    // node, not jsdom: these are server-side integration tests, and jsdom's
    // TextEncoder yields a cross-realm Uint8Array that jose's jwtSign rejects.
    environment: 'node',
    globalSetup: ['./scripts/test-databases.mjs'],
    setupFiles: ['./vitest.setup.ts'],
    // getPayload cold-init (schema push on a fresh database) can exceed
    // vitest's 10s default; give the beforeAll headroom.
    hookTimeout: 90_000,
    testTimeout: 30_000,
    // Each worker has a database of its own (vitest.setup.ts), so its files
    // never race another worker's schema push.
    maxWorkers: TEST_WORKERS,
    projects: [
      {
        extends: true,
        // One load of Payload per worker. Loading it again for each file was
        // almost half of the suite's time.
        test: {
          name: 'int',
          isolate: false,
          include: ['tests/int/**/*.int.spec.ts'],
          exclude: ownModules,
        },
      },
      { extends: true, test: { name: 'int-own-modules', include: ownModules } },
    ],
  },
})
