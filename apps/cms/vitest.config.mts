import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    // node, not jsdom: these are server-side integration tests, and jsdom's
    // TextEncoder yields a cross-realm Uint8Array that jose's jwtSign rejects.
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    include: ['tests/int/**/*.int.spec.ts'],
    // getPayload cold-init (schema push on a fresh wellness_test) can exceed
    // vitest's 10s default; give the beforeAll headroom.
    hookTimeout: 90_000,
    testTimeout: 30_000,
    // One file at a time: parallel files each cold-init Payload and race the
    // schema push into the just-recreated wellness_test (pg_type collisions).
    fileParallelism: false,
  },
})
