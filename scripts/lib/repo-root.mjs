// The checkout this script belongs to, and a way to run in it. A child process
// inherits the working directory, so a script started from another checkout would
// hand its children that checkout's relative paths.

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The root of the checkout this file belongs to. `scripts/lib` is two levels down. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * Make this process, and everything it spawns, run in its own checkout.
 *
 * Call it FIRST, before reading a file, loading `.env`, or spawning anything.
 * Returns the root so a caller that also wants the path does not need a second
 * import.
 */
export function runFromRepoRoot() {
  // UNCONDITIONAL, with no `process.cwd() !== REPO_ROOT` guard in front of it.
  // That guard looks like a free optimisation and is not: `process.cwd()` THROWS
  // `ENOENT (uv_cwd)` when the directory the shell started in has been deleted,
  // which is exactly what happens after a neighbouring worktree is torn down. The
  // chdir itself succeeds from a deleted directory, so the guard could only ever
  // turn a working call into a crash.
  process.chdir(REPO_ROOT)
  return REPO_ROOT
}

/**
 * `process.env` with git's discovery variables removed, for spawning git.
 *
 * `cwd:` is NOT enough to aim a git subprocess. `GIT_DIR` overrides cwd-based
 * discovery entirely, so a git command with the right `cwd` still answers for
 * whatever repository `GIT_DIR` names. Git EXPORTS these to hook subprocesses, so
 * any script run from a hook inherits them without anyone setting them by hand.
 *
 * Pass this as `env` whenever spawning git, so the command is aimed by the
 * directory it runs in and nothing else.
 */
export function envWithoutGitDiscovery(env = process.env) {
  const clean = { ...env }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) {
    delete clean[key]
  }
  return clean
}
