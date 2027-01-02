import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'

// Pure unit tests (no Payload init, no database) - kept apart from the int
// config so they run without making a database.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    // These files swap no module and set no environment, so each worker loads
    // what they import once.
    isolate: false,
    include: ['tests/unit/**/*.unit.spec.ts'],
  },
})
