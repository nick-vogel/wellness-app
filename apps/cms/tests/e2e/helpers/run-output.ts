import { mkdirSync, readdirSync, rmSync } from 'fs'

// ONE ARTIFACT DIRECTORY PER RUN (#29).
//
// Playwright CLEANS `outputDir` at the start of every run, and every plain
// `pnpm test:e2e` used the same `test-results/`. The consequence is perverse:
// the ordinary act of re-running a failing spec to look at it DELETES the trace
// of the run that failed. It happened here on 2026-09-11, to the full-suite
// trace of the very workout-admin failure this lane is investigating.
//
// The gate scripts solve the same problem one level down, with a directory per
// INVOCATION under `test-results/gates/` (`tests/e2e/gates/lib.ts`). They pass
// `--output`, which overrides the `outputDir` set here, so the two schemes do
// not collide.

/**
 * The variable that carries THIS run's id to the worker processes.
 *
 * Playwright re-imports the config file in each worker, so an id computed per
 * call produced a SECOND directory partway through a run. Observed on
 * 2026-09-11: one run's two failures landed in two directories, minutes apart,
 * with the main process's directory left empty. The parent computes the id once
 * and puts it here; a worker inherits the environment and reuses it.
 */
export const RUN_ID_VAR = 'E2E_RUN_ID'

/** Where a plain run keeps its artifacts. Never the same directory twice. */
export const RUN_OUTPUT_ROOT = 'test-results/runs'

/** How many past runs survive. Ten full-suite runs of traces is a few hundred MB. */
export const RUNS_KEPT = 10

/**
 * This run's directory: the start time, then the pid.
 *
 * The pid is what separates two runs that start in the same millisecond, which
 * is exactly what two lanes running concurrently now do. The timestamp is
 * punctuation-free so the name is one path segment, and it sorts
 * chronologically, which is what makes the pruning below correct.
 */
export const runDirName = (at: Date, pid: number): string =>
  `${RUN_OUTPUT_ROOT}/${resolveRunId({}, at, pid)}`

/**
 * This run's id: the inherited one if a parent process already chose it,
 * otherwise the start time and the pid.
 *
 * Pure, so the worker-inheritance rule is pinned by a unit test rather than by
 * noticing stray directories again.
 */
export const resolveRunId = (
  env: Record<string, string | undefined>,
  at: Date,
  pid: number,
): string => env[RUN_ID_VAR] || `${at.toISOString().replace(/[:.]/g, '-')}-${pid}`

/**
 * The directories to remove, oldest first, so the root keeps only the newest.
 *
 * Pure, so the "which ones" decision is tested without touching the disk. The
 * off-by-one here deletes evidence, so it is not a decision to eyeball.
 */
export const runDirsToDelete = (names: string[], keep: number): string[] => {
  // A limit of zero would delete the directory the current run is about to
  // write into, which turns a tidy-up into the bug it exists to prevent.
  if (keep < 1) throw new Error(`runDirsToDelete: keep must be at least 1, got ${keep}`)
  return [...names].sort().slice(0, Math.max(0, names.length - keep))
}

/**
 * Creates this run's directory and prunes the oldest ones.
 *
 * Called from `playwright.config.ts`, which is evaluated once per Playwright
 * invocation. A gate run pays for it too and then ignores the result, because
 * `--output` overrides it; that is one empty directory per invocation, pruned
 * on the next ten runs.
 */
export const prepareRunOutputDir = (at: Date = new Date(), pid: number = process.pid): string => {
  const runId = resolveRunId(process.env, at, pid)
  // Written back so every worker this process spawns inherits it.
  process.env[RUN_ID_VAR] = runId

  mkdirSync(RUN_OUTPUT_ROOT, { recursive: true })
  const existing = readdirSync(RUN_OUTPUT_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  for (const name of runDirsToDelete(existing, RUNS_KEPT)) {
    rmSync(`${RUN_OUTPUT_ROOT}/${name}`, { recursive: true, force: true })
  }
  return `${RUN_OUTPUT_ROOT}/${runId}`
}
