// The site bundles modules from apps/cms, so a change to one of them has to
// deploy the site too. A filter that misses one leaves prod on the old copy with
// a green run (wellness#145). This follows the site's real imports and holds the
// `site` filter in build-and-deploy.yml to them.
//
// LIMITS: it reads import statements by pattern, not with a TypeScript parser,
// and skips `import type`, which leaves nothing in the bundle. It does not read
// CSS. It matches with Node's glob rather than the action's picomatch; the two
// agree on the plain `*` and `**` patterns this filter uses.

import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, matchesGlob, relative } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { filterPatterns } from './workflow-filter.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const site = join(root, 'apps/site')

const RUNTIME_IMPORT =
  /^\s*import\s+(?!type\s)[^'";]*?from\s*['"]([^'"]+)['"]|^\s*export\s+[*{][^'";]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/gm

const runtimeImports = (file) =>
  [...readFileSync(file, 'utf8').matchAll(RUNTIME_IMPORT)].map((m) => m.slice(1).find(Boolean))

const { paths } = JSON.parse(readFileSync(join(site, 'tsconfig.json'), 'utf8')).compilerOptions

// The file an import names, or undefined for an npm package.
const resolveImport = (specifier, from) => {
  const spec = specifier.replace(/\?.*$/, '')
  let base
  if (spec.startsWith('.')) base = join(dirname(from), spec)
  else if (paths[spec]) base = join(site, paths[spec][0])
  else if (spec.startsWith('@/')) base = join(site, paths['@/*'][0].replace('*', spec.slice(2)))
  else if (spec === '@wellness/types') return undefined
  else {
    assert.ok(!spec.startsWith('@wellness/'), `${relative(root, from)} imports ${spec}, which has no path`)
    return undefined
  }
  const file = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
    .map((end) => base + end)
    .find((path) => existsSync(path) && statSync(path).isFile())
  // Only a cms path has to exist: the walk starts from every file in the site's src.
  assert.ok(file || base.startsWith(site), `${relative(root, from)} imports ${spec}, which is not a file`)
  return file
}

const cmsFilesTheSiteRuns = () => {
  const seen = new Set()
  const queue = ['vite.config.ts', ...globSync('src/**/*.{ts,tsx}', { cwd: site })].map((path) => join(site, path))
  for (const file of queue) {
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.tsx?$/.test(file)) continue
    queue.push(...runtimeImports(file).map((spec) => resolveImport(spec, file)).filter(Boolean))
  }
  return [...seen].map((file) => relative(root, file)).filter((path) => path.startsWith('apps/cms/')).sort()
}

it('every cms file the site runs is in the filter that deploys the site', () => {
  const files = cmsFilesTheSiteRuns()
  // Reached only through weight.ts: without it, the walk above has gone blind.
  assert.ok(files.includes('apps/cms/src/lib/day.ts'), `the walk found only: ${files.join(', ')}`)
  const patterns = filterPatterns('site')
  assert.deepEqual(
    files.filter((file) => !patterns.some((pattern) => matchesGlob(file, pattern))),
    [],
  )
})

it('an import from the shared types package passes, and one from an unknown @wellness package fails', () => {
  const from = join(site, 'src/lib/auth.ts')
  assert.equal(resolveImport('@wellness/types', from), undefined)
  assert.ok(filterPatterns('site').includes('packages/types/**'), 'the site filter covers the shared types package')
  assert.throws(() => resolveImport('@wellness/unknown', from), /@wellness\/unknown, which has no path/)
})
