// A PR builds the cms image only when the `cms-image` filter in
// build-and-deploy.yml matches, so a path the Dockerfile copies and the filter
// misses can break the deploy with every PR check green (wellness#151).
//
// LIMITS: it reads COPY and ADD lines by pattern. It does not read a
// `RUN --mount=type=bind`, which the Dockerfile does not use.

import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { join, matchesGlob, normalize } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { filterPatterns } from './workflow-filter.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dockerfile = 'apps/cms/Dockerfile'

const copiedFromTheRepo = () =>
  readFileSync(join(root, dockerfile), 'utf8')
    .split('\n')
    .filter((line) => /^\s*(COPY|ADD)\s/i.test(line) && !/\s--from=/.test(line))
    .flatMap((line) => {
      assert.doesNotMatch(line, /[[*?$\\]|<</, `a COPY line this test does not know: ${line}`)
      return line.trim().split(/\s+/).slice(1, -1).filter((word) => !word.startsWith('--'))
    })
    .map((source) => normalize(source).replace(/\/$/, ''))

it('every path the cms image copies is in the filter that builds it on a PR', () => {
  const sources = copiedFromTheRepo()
  assert.ok(sources.includes('apps/cms'), `the Dockerfile copies only: ${sources.join(', ')}`)
  const patterns = filterPatterns('cms-image')
  // Node's glob skips dotfiles under a `*` and the action's does not, so a
  // dotfile in a folder is matched without its dot.
  const covered = (file) => patterns.some((pattern) => matchesGlob(file.replaceAll('/.', '/'), pattern))
  // A folder counts as covered only when a file deep inside it matches.
  const files = sources.map((path) => (statSync(join(root, path)).isDirectory() ? `${path}/any/file` : path))
  assert.deepEqual([dockerfile, '.dockerignore', ...files].filter((file) => !covered(file)), [])
})
