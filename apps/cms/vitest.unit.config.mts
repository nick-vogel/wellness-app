import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'

// Pure unit tests (no Payload init, no database) - kept apart from the int
// config so they run without the wellness_test drop/recreate prescript.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.unit.spec.ts'],
  },
})
