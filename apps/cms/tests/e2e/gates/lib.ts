import { spawnSync } from 'child_process'
import { mkdirSync, readdirSync, rmSync } from 'fs'

import { CMS_PORT, E2E_DATABASE_URL, SITE_PORT } from '../helpers/urls'

// Shared plumbing for the three independence gates. Run them from `apps/cms`:
//
//   pnpm exec tsx tests/e2e/gates/gate-each-file.ts [filter...]
//   pnpm exec tsx tests/e2e/gates/gate-each-test.ts [filter...]
//   pnpm exec tsx tests/e2e/gates/gate-order.ts     [filter...]
//
// These are PROJECT gates for the order-independence work, not a per-PR
// requirement: together they are 74 Playwright invocations, each booting the
// cms and the site before a single test runs. `pnpm test:e2e` remains the
// standing pre-PR gate.
//
// Each gate calls `beginGateRun` before its first invocation. That runs the PORT
// PREFLIGHT (a stray dev server on 3000 or 3001 would fail every chain with
// "already used") and clears `test-results/gates/`, where each invocation gets
// its OWN artifact directory so a later chain cannot delete an earlier chain's
// trace. The failure report names the directory for every failed item.

export const SPEC_DIR = 'tests/e2e'
const SPEC_SUFFIX = '.e2e.spec.ts'

/**
 * `test:e2e` in package.json sets these, and the gates have to reproduce them
 * because AC 18 forbids adding a script there. Without the tsx loader the spec
 * files do not import.
 */
const PLAYWRIGHT_NODE_OPTIONS = '--no-deprecation --import=tsx/esm'

/** Every spec file, discovered at runtime. No filename and no count is hardcoded. */
export const specFiles = (filters: string[] = []): string[] => {
  const all = readdirSync(SPEC_DIR)
    .filter((f) => f.endsWith(SPEC_SUFFIX))
    .sort()
    .map((f) => `${SPEC_DIR}/${f}`)
  if (filters.length === 0) return all
  return all.filter((f) => filters.some((needle) => f.includes(needle)))
}

/** `daily-view` from `tests/e2e/z-daily-view.e2e.spec.ts`. */
export const baseName = (file: string): string =>
  file.split('/').pop()!.replace(SPEC_SUFFIX, '').replace(/^z-/, '')

/**
 * Resolves a base name against the discovered files, tolerating the `z-` prefix
 * in either direction. This is what lets the curated pairs below survive the
 * rename in phase 3 without being rewritten.
 */
export const resolveFile = (files: string[], base: string): string => {
  const found = files.find((f) => baseName(f) === base)
  if (!found) {
    throw new Error(`gate: no spec file matches base name "${base}" (looked in ${files.join(', ')})`)
  }
  return found
}

/** `-g` takes a REGEX, so an exact title has to be escaped to select exactly itself. */
export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A `-g` pattern that selects ONE exact test and nothing else.
 *
 * **`-g` is NOT matched against the bare title.** Playwright matches it against
 * `test._grepTitleWithTags()`, which joins the root title, the PROJECT name, the
 * FILE name, any describe titles, and the test title with spaces - so the string
 * actually tested looks like `chromium passkey.e2e.spec.ts <titlePath>`.
 *
 * That has bitten this file once already, in both directions:
 *
 * - Escaping alone leaves the pattern unanchored, so a title selects any
 *   SUPERSET of itself: `adds food` would also match `adds food twice`, and the
 *   "alone" invocation would quietly run two tests.
 * - Anchoring the front with `^` selects NOTHING, because the string never
 *   starts with the title. A previous version of this function did exactly that,
 *   and every `-g` invocation returned "No tests found" - a false FAIL on all 30
 *   tests. Verified against the installed Playwright, not reasoned about.
 *
 * So the pattern pins the FILE NAME on the left and the end of the string on the
 * right. Both directions are closed, and neither depends on the project name.
 */
export const exactGrep = (file: string, titlePath: string): string => {
  const fileName = file.split('/').pop()!
  return `${escapeRegex(fileName)} ${escapeRegex(titlePath)}$`
}

/**
 * True when Playwright selected no tests at all.
 *
 * A zero-selection is an INSTRUMENT ERROR, not a test failure, and the two must
 * never be reported the same way. A broken selector makes every item fail, which
 * reads exactly like the specs being broken - and that is the untruth these
 * gates exist to avoid. This is the general guard for the class of bug the
 * anchoring mistake above belongs to.
 */
export const selectedNothing = (output: string): boolean =>
  /No tests found/i.test(output) || /Total:\s*0 tests/i.test(output)

/**
 * True when the selected tests were all SKIPPED, so nothing actually ran.
 *
 * `test.skip` and `test.fixme` are still FOUND by `-g`, so Playwright reports
 * "1 skipped" and exits 0. Without this, the gate prints PASS for a test that
 * never executed - the same "silently skipped case" class as a selector that
 * matches nothing, just arriving through the other door.
 *
 * No skip exists in the suite today. This is here for phases 2 and 3, where the
 * temptation to park a stubborn spec behind `test.skip` is real, and where a
 * criterion reads "this gate, filtered to X, passes".
 */
export const skippedEverything = (output: string): boolean =>
  /\b[1-9]\d* skipped/.test(output) && !/\b[1-9]\d* (passed|failed)/.test(output)

/**
 * Why a run cannot be trusted as a verdict on the code, or null if it can.
 *
 * An instrument error is NOT a test failure and must never be reported as one:
 * a broken selector or a parked test reads exactly like broken specs, which is
 * the untruth these gates exist to avoid.
 */
export const instrumentError = (output: string): string | null => {
  if (selectedNothing(output)) return 'the selector matched NO tests'
  if (skippedEverything(output)) return 'every selected test was SKIPPED, so nothing ran'
  return null
}

export type Invocation = {
  files: string[]
  /** Reuses the previous invocation's database instead of reseeding. */
  keepDb?: boolean
  grep?: string
}

// --- evidence: one output directory per invocation (#29) -------------------

/**
 * Where a gate run keeps its artifacts, under the default `test-results/` so
 * the repo's existing ignore rules already cover it.
 */
export const GATE_OUTPUT_ROOT = 'test-results/gates'

/** Everything that is not a letter or a digit, collapsed, so the result is one path segment. */
const slug = (raw: string): string =>
  raw
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

/**
 * The `--output` directory for ONE invocation.
 *
 * **Playwright CLEANS `outputDir` at the start of every run**, and a full
 * gate-order run is 74 runs sharing the default `test-results/`. So a trace
 * retained by chain 3 is deleted by chain 4 before anyone opens it. That is
 * exactly what happened on 2026-08-12: the log named a trace path that no
 * longer existed on disk, and the failure could not be diagnosed at all.
 *
 * The sequence number is what makes it unique, including for the two
 * invocations of the same file that case (b) runs. It is zero padded so a
 * directory listing reads in the order the invocations ran.
 */
export const invocationOutputDir = (seq: number, { files, grep }: Invocation): string => {
  const name = slug(files.map(baseName).join('-'))
  return `${GATE_OUTPUT_ROOT}/${String(seq).padStart(3, '0')}-${name}${grep ? '-g' : ''}`
}

// --- the port preflight (#29) ---------------------------------------------

/** The two ports this checkout's webServers use, defaults or lane overrides (#29). */
export const E2E_PORTS = [SITE_PORT, CMS_PORT]

/** The pids `lsof -t` printed, if any. Pure, so the preflight has a test. */
export const parseLsofPids = (stdout: string): string[] =>
  stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line))

/**
 * Why this gate run cannot start, or null when the ports are free.
 *
 * A stray dev server on 3000 or 3001 fails ALL fourteen chains with "already
 * used", because both webServers set `reuseExistingServer: false`. Fourteen
 * failures read as the suite collapsing, and it is one process. The gate says
 * it once, before it spends an hour proving it fourteen times.
 */
export const portPreflightError = (busy: number[]): string | null => {
  if (busy.length === 0) return null
  const subject =
    busy.length === 1 ? `port ${busy[0]} is` : `ports ${busy.join(' and ')} are`
  return (
    `gate: ${subject} already in use.\n` +
    `  Playwright starts its OWN cms and site dev servers with reuseExistingServer: false, so\n` +
    `  every chain in this run would fail with "already used". That is one stray process, not a\n` +
    `  broken suite. Stop it and run the gate again:\n` +
    busy.map((port) => `    lsof -nP -iTCP:${port} -sTCP:LISTEN`).join('\n')
  )
}

/** The ports currently listening, or null when lsof cannot answer. */
export const busyPorts = (ports: number[] = E2E_PORTS): number[] | null => {
  const busy: number[] = []
  for (const port of ports) {
    const res = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
    })
    // lsof exits 1 when nothing matches, which is the common case and not an
    // error. Only a missing binary is a no-verdict.
    if (res.error) return null
    if (parseLsofPids(res.stdout ?? '').length > 0) busy.push(port)
  }
  return busy
}

/**
 * Runs the port preflight and clears the previous run's artifacts.
 *
 * Every gate calls this AFTER its own filter guard, so a filter typo still
 * reports as a filter typo rather than as a port problem.
 */
export const beginGateRun = (gate: string): void => {
  const busy = busyPorts()
  if (busy === null) {
    console.warn(
      `${gate}: lsof is not available, so the port preflight was SKIPPED. ` +
        `A dev server on 3000 or 3001 will fail every chain with "already used".`,
    )
  } else {
    const problem = portPreflightError(busy)
    if (problem) {
      console.error(problem)
      process.exit(1)
    }
  }

  // Cleared ONCE per gate run, never per invocation. Leaving the previous run's
  // artifacts in place would make a stale trace look like this run's evidence.
  rmSync(GATE_OUTPUT_ROOT, { recursive: true, force: true })
  mkdirSync(GATE_OUTPUT_ROOT, { recursive: true })
  console.log(`${gate}: artifacts for this run go to ${GATE_OUTPUT_ROOT}/`)
}

export type RunResult = { ok: boolean; output: string; outputDir: string }

let invocationCount = 0
export const invocationsRun = () => invocationCount

/**
 * The environment for one Playwright invocation.
 *
 * Exported and pure so the E2E_KEEP_DB plumbing has a regression test that does
 * not need a browser (`tests/unit/gate-discovery.unit.spec.ts`).
 *
 * **`E2E_KEEP_DB` is set in BOTH directions, never conditionally.** The base
 * environment is inherited from the caller's shell, and this project documents
 * `E2E_KEEP_DB=1 pnpm test:e2e ...` as the manual chaining recipe - so a
 * developer who `export`ed it would otherwise have every invocation this gate
 * calls "fresh" silently run against leftover state. A spec that fails alone on
 * a clean seed, which is exactly what these gates exist to detect, would then
 * pass. `global-setup` tests `=== '1'`, so `''` reseeds.
 */
export const playwrightEnv = (
  keepDb: boolean,
  base: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv =>
  ({
    ...base,
    NODE_OPTIONS: PLAYWRIGHT_NODE_OPTIONS,
    E2E_KEEP_DB: keepDb ? '1' : '',
    // Cast: this repo augments NodeJS.ProcessEnv to require NODE_ENV, which a
    // test fixture has no business supplying just to describe two variables.
  }) as unknown as NodeJS.ProcessEnv

export const runPlaywright = ({ files, keepDb, grep }: Invocation): RunResult => {
  invocationCount += 1
  const outputDir = invocationOutputDir(invocationCount, { files, keepDb, grep })
  // Per invocation, so a later chain cannot delete an earlier chain's trace.
  const args = ['exec', 'playwright', 'test', ...files, '--output', outputDir]
  if (grep) args.push('-g', grep)

  const res = spawnSync('pnpm', args, {
    encoding: 'utf8',
    env: playwrightEnv(Boolean(keepDb)),
  })

  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`

  // A run that selected nothing, or ran nothing, is the INSTRUMENT being broken
  // rather than the spec. Reporting either as a plain failure would blame the
  // code under test, and reporting a skip as a pass would certify a criterion
  // that never executed. Both stop the gate loudly instead.
  // UNCONDITIONAL, not just for `-g` runs. A whole spec file can be parked
  // behind `test.skip` too, and gate-each-file plus every gate-order chain step
  // run without a selector - so scoping this to `grep` left those gates printing
  // PASS for a file that executed nothing. There is no false-positive path:
  // Playwright omits zero counts from its summary, and "No tests found" on a
  // no-selector run is already a failure that merely gets a truer label here.
  const broken = instrumentError(output)
  if (broken) {
    throw new Error(
      `gate: ${broken}, so this is an instrument error, not a verdict on the code.\n` +
        `  files: ${files.join(', ')}\n  -g: ${grep}\n` +
        `Fix that before trusting any result from this gate.`,
    )
  }

  return { ok: res.status === 0, output, outputDir }
}

/** Every test in the suite, discovered at runtime from the JSON reporter. */
export type DiscoveredTest = { file: string; title: string; titlePath: string }

/** The shape of Playwright's `--reporter=json` list output, narrowed to what is read here. */
export type ListedSpec = { title: string; file?: string }
export type ListedSuite = {
  title?: string
  file?: string
  specs?: ListedSpec[]
  suites?: ListedSuite[]
}

/**
 * The walk over the reporter's suite tree. Exported and PURE so it can be unit
 * tested without spawning Playwright (`tests/unit/gate-discovery.unit.spec.ts`).
 *
 * MUST RECURSE. A `test.describe` block becomes a CHILD suite, and a walk that
 * only reads `suites[].specs[]` silently returns 29 of the 30 tests today - it
 * drops the one inside z-meal-builder's `signed-out route` block. That failure
 * is invisible: the gate would simply check one test fewer and still exit 0.
 * The unit test is what stops the "obvious simplification" from reintroducing it.
 */
export const collectTests = (suites: ListedSuite[]): DiscoveredTest[] => {
  const out: DiscoveredTest[] = []

  const walk = (suite: ListedSuite, file: string, titles: string[]) => {
    const here = suite.file ?? file
    for (const spec of suite.specs ?? []) {
      out.push({
        // Reporter paths are relative to `testDir`, verified against the real
        // output: both a top-level suite and a nested one report a bare
        // `<name>.e2e.spec.ts`.
        file: `${SPEC_DIR}/${spec.file ?? here}`,
        title: spec.title,
        // Playwright's `-g` matches the full title path, describe titles included.
        titlePath: [...titles, spec.title].join(' '),
      })
    }
    for (const child of suite.suites ?? []) {
      walk(child, here, child.title ? [...titles, child.title] : titles)
    }
  }

  for (const suite of suites) {
    // Fail loudly rather than defaulting to an empty path: a top-level suite
    // with no file would silently produce selectors pointing nowhere, and the
    // gate would report a green it never earned.
    if (!suite.file) {
      throw new Error(`gate: a top-level suite has no file in --list output: ${suite.title ?? '?'}`)
    }
    walk(suite, suite.file, [])
  }
  return out
}

export const discoverTests = (): DiscoveredTest[] => {
  const res = spawnSync('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: PLAYWRIGHT_NODE_OPTIONS },
    maxBuffer: 32 * 1024 * 1024,
  })
  if (res.status !== 0) {
    throw new Error(`gate: playwright --list failed:\n${res.stdout ?? ''}${res.stderr ?? ''}`)
  }

  // The JSON reporter emits a `config` preamble that is not part of the JSON on
  // some setups, so parse from the first brace of the object we want.
  const parsed = JSON.parse(res.stdout.slice(res.stdout.indexOf('{'))) as { suites?: ListedSuite[] }
  return collectTests(parsed.suites ?? [])
}

// --- the read-only macroTargets probe (spec AC 9) --------------------------

/** The line marker `probe-macro-targets.ts` prints its JSON behind. */
export const PROBE_MARKER = 'PROBE_MACRO_TARGETS '

const PROBE_SCRIPT = `${SPEC_DIR}/gates/probe-macro-targets.ts`

/**
 * A Payload boot never finishes in under a few seconds and should never take
 * this long. The cap is what turns caveat 1 in the probe's header (drizzle push
 * can PROMPT) from a hung gate run into a loud failure.
 */
const PROBE_TIMEOUT_MS = 120_000

/**
 * Pulls the probe's JSON out of a Payload boot's stdout, which carries plenty of
 * other lines around it.
 *
 * PURE, so `tests/unit/gate-discovery.unit.spec.ts` can prove it without booting
 * Payload. A probe that returned an empty snapshot on a parse miss would make
 * every comparison below trivially equal, which is the exact shape of a gate
 * that passes while checking nothing.
 */
export const parseProbeOutput = (output: string): string => {
  const line = output.split('\n').find((l) => l.includes(PROBE_MARKER))
  if (!line) {
    throw new Error(
      `gate: the macroTargets probe printed no "${PROBE_MARKER}" line, so there is nothing to ` +
        `compare. This is an instrument error, not a verdict on the code.\n${output.slice(-2000)}`,
    )
  }
  return line.slice(line.indexOf(PROBE_MARKER) + PROBE_MARKER.length).trim()
}

/**
 * Re-serializes JSON with object keys sorted, so two snapshots are compared by
 * VALUE rather than by whatever key order each read happened to produce. Without
 * it a reordered payload would report a macroTargets leak that never happened.
 */
export const canonicalJson = (raw: string): string => {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort)
    if (value && typeof value === 'object') {
      const source = value as Record<string, unknown>
      return Object.fromEntries(
        Object.keys(source)
          .sort()
          .map((key) => [key, sort(source[key])]),
      )
    }
    return value
  }
  return JSON.stringify(sort(JSON.parse(raw)))
}

/**
 * Reads Alex's `macroTargets` out of `wellness_e2e`, BETWEEN Playwright
 * invocations. Never call it while one is running: the probe boots Payload
 * against the same database a live invocation is dropping and recreating.
 */
export const runProbe = (): string => {
  const res = spawnSync(
    'pnpm',
    ['exec', 'payload', 'run', PROBE_SCRIPT, '--use-swc'],
    {
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      env: {
        ...process.env,
        DATABASE_URL: E2E_DATABASE_URL,
        NODE_OPTIONS: '--no-deprecation',
      } as unknown as NodeJS.ProcessEnv,
    },
  )
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`
  if (res.status !== 0) {
    throw new Error(
      `gate: the macroTargets probe exited ${res.status ?? `on signal ${res.signal}`}. ` +
        `This is an instrument error, not a verdict on the code.\n${output.slice(-2000)}`,
    )
  }
  return canonicalJson(parseProbeOutput(output))
}

// --- reporting ------------------------------------------------------------

export type Item = {
  label: string
  ok: boolean
  output: string
  /** The `--output` directories this item's invocations wrote to (#29). */
  artifacts?: string[]
}

/**
 * Pulls the actual failure out of a Playwright run's output.
 *
 * A plain tail does NOT work here, and the first version of this gate shipped
 * that mistake: both dev servers log through Playwright's `[WebServer]` prefix,
 * and a failing run can end with a pg connection object dumped over ~40 lines,
 * so the tail showed server noise and never the assertion. Those lines are
 * dropped first, and the lines that name a failure are preferred over whatever
 * happens to be last.
 *
 * **A failure this gate raises ITSELF has to survive the same filter**, and the
 * AC 9 probe mismatch did not on its first run: every Playwright invocation in
 * the chain passed, the gate correctly reported FAIL, and the report showed only
 * green ticks with no reason anywhere. A gate that cannot say why it failed is
 * barely better than one that does not fail. Any message written into an item's
 * output therefore has to open its lines with a token this filter keeps, and
 * `tests/unit/gate-discovery.unit.spec.ts` pins that for the AC 9 message.
 */
export const failureDetail = (output: string): string => {
  const lines = output
    .split('\n')
    .filter((l) => l.trim() && !l.includes('[WebServer]'))

  const interesting = lines.filter((l) =>
    /^\s*(\d+\)|✘|×|✓|Error|TimeoutError|Expected|Received|- expect|at )|passed|failed|Timed out|strict mode violation/.test(
      l,
    ),
  )
  const chosen = interesting.length > 0 ? interesting : lines
  return chosen.slice(0, 25).join('\n')
}

export const report = (gate: string, items: Item[]): never => {
  // Zero items is a FAILURE, never a pass. A filter that matches nothing would
  // otherwise print "0/0 passed" and exit 0, and the phase 2 and 3 criteria are
  // written as "this gate filtered to X" - so one typo, or a base name that
  // stops matching after the phase 3 rename, would certify an acceptance
  // criterion that was never tested. Defence in depth: each gate also guards its
  // own filter, and this catches any path that gets here empty regardless.
  if (items.length === 0) {
    console.error(
      `\n${gate}: NO ITEMS MATCHED. A gate that checks nothing is a failure, not a pass.`,
    )
    process.exit(1)
  }

  const failed = items.filter((i) => !i.ok)

  console.log(`\n${'='.repeat(72)}\n${gate}: ${items.length - failed.length}/${items.length} passed, ${invocationsRun()} playwright invocations\n${'='.repeat(72)}`)

  for (const item of items) {
    console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.label}`)
  }

  if (failed.length > 0) {
    console.log(`\n--- failure detail (${failed.length}) ---`)
    for (const item of failed) {
      console.log(`\n### ${item.label}`)
      // Printed OUTSIDE failureDetail on purpose: that filter keeps only lines
      // that look like a Playwright failure, and would drop a bare path.
      if (item.artifacts?.length) {
        console.log(`artifacts: ${item.artifacts.join(' ')}`)
      }
      console.log(failureDetail(item.output))
    }
  }

  console.log(`\n${gate}: ${failed.length === 0 ? 'PASS' : `FAIL (${failed.length})`}`)
  process.exit(failed.length === 0 ? 0 : 1)
}
