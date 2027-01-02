import { mkdirSync, readdirSync, rmSync } from 'fs'

// ONE ARTIFACT DIRECTORY PER RUN (#29).
//
// Playwright CLEANS `outputDir` at the start of every run, so a shared directory
// would lose the trace of a failed run as soon as the spec is run again.
//
// The gate scripts keep a directory per INVOCATION under `test-results/gates/`
// (`tests/e2e/gates/lib.ts`). They pass `--output`, which overrides the
// `outputDir` set here, so the two schemes do not collide.

/**
 * The variable that carries THIS run's id to the worker processes.
 *
 * Playwright re-imports the config file in each worker, so an id computed per
 * call would give one run two directories. The parent computes the id once and
 * puts it here; a worker inherits the environment and reuses it.
 */
export const RUN_ID_VAR = 'E2E_RUN_ID'

/** Where a plain run keeps its artifacts. Never the same directory twice. */
const RUN_OUTPUT_ROOT = 'test-results/runs'

/** How many past runs survive. Ten full-suite runs of traces is a few hundred MB. */
const RUNS_KEPT = 10

/**
 * This run's id: the inherited one if a parent process already chose it,
 * otherwise the start time and the pid.
 *
 * The pid separates two runs that start in the same millisecond, as two lanes
 * can. The timestamp is punctuation-free so the id is one path segment, and it
 * sorts chronologically, which is what makes the pruning below correct.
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
 * Prunes the oldest runs and returns this run's path. It creates only the root:
 * Playwright creates the run's own directory when it has something to write.
 *
 * `playwright.config.ts` calls it each time it is evaluated, so a gate run
 * prunes too, and then ignores the path, because `--output` overrides it.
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
