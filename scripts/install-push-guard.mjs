#!/usr/bin/env node
// `pnpm guard:install`: writes this clone's pre-push hook, which every worktree
// of the clone shares. It runs scripts/check-private.mjs on what a push sends.
// Git runs no hook from a fresh clone, so a maintainer does this once per clone.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { envWithoutGitDiscovery } from './lib/repo-root.mjs'

const MARK = '# Written by `pnpm guard:install`.'
// A branch with no check in it is refused: a push that nothing read must not pass.
const HOOK = `#!/bin/sh
${MARK} It refuses a push that holds a private word.
check="$(git rev-parse --show-toplevel)/scripts/check-private.mjs"
if [ ! -f "$check" ]; then
  echo "pre-push: refused, because this branch has no scripts/check-private.mjs. Bring main into it first." >&2
  exit 1
fi
exec node "$check" --pre-push "$1"
`

const hooks = resolve(
  execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8', env: envWithoutGitDiscovery() }).trim(),
)
const file = join(hooks, 'pre-push')
if (existsSync(file) && !readFileSync(file, 'utf8').includes(MARK)) {
  console.error(`guard:install: ${file} is another hook. Move it away first, or run the check from it.`)
  process.exit(1)
}
mkdirSync(hooks, { recursive: true })
writeFileSync(file, HOOK)
chmodSync(file, 0o755)
console.log(`guard:install: wrote ${file}`)
