import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Renders a page of the site in jsdom, for a check that is removed again: no CI job runs it, and a
// page's lasting tests are the browser ones. The site has no test runner of its own.
const site = fileURLToPath(new URL('../../../site/', import.meta.url))
const { paths } = JSON.parse(readFileSync(`${site}tsconfig.json`, 'utf8')).compilerOptions

export default defineConfig({
  define: { 'import.meta.env.VITE_CMS_URL': JSON.stringify('http://cms.test') },
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: [
      ...Object.entries<string[]>(paths).map(([name, [path]]) => ({
        find: name.replace('*', ''),
        replacement: site + path.replace('*', ''),
      })),
      // Each app installs its own copy of these. A hook throws when a page meets the other React, and
      // a mock of the cms's passkey library never reaches the site's.
      {
        find: /^(react|react-dom|@tanstack\/react-router|@simplewebauthn\/browser)(\/.*)?$/,
        replacement: `${site}node_modules/$1$2`,
      },
      // Its default build is CommonJS, whose `require('react')` no alias reaches.
      {
        find: '@testing-library/react',
        replacement: fileURLToPath(
          new URL(
            '../../node_modules/@testing-library/react/dist/@testing-library/react.esm.js',
            import.meta.url,
          ),
        ),
      },
    ],
  },
  test: {
    environment: 'jsdom',
    // From Node 25 a `sessionStorage` of Node's own stands in front of the one of jsdom.
    execArgv: ['--no-experimental-webstorage'],
    include: ['*.page.spec.tsx'],
    server: { deps: { inline: [/@testing-library\/react/] } },
  },
})
