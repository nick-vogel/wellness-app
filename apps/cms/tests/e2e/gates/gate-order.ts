import {
  baseName,
  beginGateRun,
  discoverTests,
  exactGrep,
  report,
  resolveFile,
  runPlaywright,
  runProbe,
  specFiles,
  type Item,
} from './lib'

// GATE: no spec poisons another, in the orders most likely to expose it.
//
// WHY THIS GATE CHAINS INVOCATIONS INSTEAD OF PASSING A FILE LIST. Playwright's
// CLI file arguments are FILTERS, not an ordering - verified twice with
// `--list`. `playwright test b.spec.ts a.spec.ts` runs a before b. So the only
// way to express "run A, then B against what A left behind" is two separate
// invocations, the second under E2E_KEEP_DB=1.
//
// WHAT IT DOES AND DOES NOT PROVE. No gate enumerates every ordering.
// Independence is achieved BY CONSTRUCTION, from the four contract rules applied
// to every file; these cases are spot-checks that sample the space. A pass is
// evidence, not the reason.
//
// Three cases:
//   (a) all files in reverse-sorted order, the first fresh and the rest chained
//   (b) each file twice, one fresh and one chained
//   (c) the curated poisoning pairs, and one pair of tests inside scan
// A chain that begins with daily-view gets a `pwa` head (see below).

const filters = process.argv.slice(2)
const files = specFiles()
const scoped = (label: string) => filters.length === 0 || filters.some((n) => label.includes(n))

/**
 * The one deliberately CURATED input in any of the three gates. These pairs
 * encode findings that no glob could discover: which spec poisons which.
 *
 * `meal-builder` is passkey's named partner because its `beforeAll` enrolls
 * Alex unconditionally, which is exactly what passkey's exact-count assertions
 * have to survive.
 */
const CURATED_PAIRS: [string, string][] = [
  ['meal-builder', 'daily-view'],
  ['daily-view', 'template-totals'],
  ['meal-builder', 'passkey'],
  // calorie-mode switches Alex to calories only and restores it in afterAll;
  // daily-view must still find a macros day after it (wellness#50).
  ['calorie-mode', 'daily-view'],
  // calorie-bar mutates Sam's targets, tracking mode and fixtures and restores
  // them in afterAll; daily-view drives both Alex and Sam after it (wellness#51).
  ['calorie-bar', 'daily-view'],
  // quick-entry switches Alex's tracking mode and leaves quick entries on his
  // day unless afterAll restores both (wellness#52).
  ['quick-entry', 'daily-view'],
  // weight enables Alex's tracker and writes readings; daily-view must still
  // see the default header with no Weight link after it (wellness#53).
  ['weight', 'daily-view'],
]

/**
 * Chains whose HEAD is daily-view get a `pwa` invocation prepended.
 *
 * `global-setup` gives a gate no hook between the seed and the first test, and a
 * fresh invocation drops and recreates the database INSIDE the Playwright
 * process - so anything read before it belongs to a database that no longer
 * exists. Running write-free `pwa` as the fresh head means the baseline for the
 * chain is seeded, unmutated state, and both daily-view invocations are chained.
 *
 * Case (a) needs no head, because no spec other than daily-view WRITES Alex's
 * macroTargets (calorie-mode, calorie-bar and protein-guide write Sam's). The
 * specs that run before daily-view there leave the baseline as seeded.
 */
const HEAD_BASE = 'pwa'
const needsHead = (first: string) => first === 'daily-view'

type Chain = { label: string; steps: { file: string; keepDb: boolean }[] }

const chainFor = (label: string, bases: string[]): Chain => {
  const head = needsHead(bases[0]!) ? [resolveFile(files, HEAD_BASE)] : []
  const steps = [
    ...head.map((file) => ({ file, keepDb: false })),
    ...bases.map((base, i) => ({
      file: resolveFile(files, base),
      // With a head, EVERY listed file is chained behind it.
      keepDb: head.length > 0 ? true : i > 0,
    })),
  ]
  return { label, steps }
}

const chains: Chain[] = []

// (a) all files, reverse-sorted.
const reversed = [...files].reverse().map(baseName)
chains.push(chainFor(`(a) reverse order: ${reversed.join(' -> ')}`, reversed))

// (b) each file twice against one database: the idempotency case.
for (const file of files) {
  const base = baseName(file)
  chains.push(chainFor(`(b) ${base} -> ${base}`, [base, base]))
}

// (c) the curated poisoning pairs.
for (const [first, second] of CURATED_PAIRS) {
  chains.push(chainFor(`(c) ${first} -> ${second}`, [first, second]))
}

const selected = chains.filter((c) => scoped(c.label))
const scanPairLabel = '(c) scan test-level: allergens-on-today-row -> allergens-in-picker'
const scanPairSelected = scoped(scanPairLabel)

// A filter that matches nothing is an ERROR, not an empty pass.
if (selected.length === 0 && !scanPairSelected) {
  console.error(`gate-order: no chains matched ${filters.join(', ') || '(no filter)'}`)
  process.exit(1)
}

beginGateRun('gate-order')

const items: Item[] = []

const DAILY_VIEW = 'daily-view'

/*
 * AC 9's BETWEEN-INVOCATIONS half, implemented by the loop below.
 *
 * daily-view mutates Alex's `macroTargets` and restores them in teardown. Its
 * own `afterAll` proves the restore ran; this proves nothing survived the
 * invocation boundary. Both are needed: template-totals derives its
 * expectations from whatever it reads, so it cannot notice a leftover, and no
 * in-spec assertion can see past the process it runs in.
 *
 * The baseline is read AFTER the chain's own fresh invocation, never before it.
 * A fresh invocation drops and recreates the database inside the Playwright
 * process (`globalSetup` in `global-setup.ts`), so anything read earlier belongs to a
 * database that no longer exists. `needsHead` above is what guarantees a chain
 * beginning with daily-view still has a write-free fresh invocation to baseline
 * against.
 */
for (const chain of selected) {
  process.stdout.write(`  running ${chain.label} ... `)
  let ok = true
  let output = ''
  // Every invocation this chain makes, so a failure report can name the exact
  // directory its trace survived in (#29).
  const artifacts: string[] = []
  // Each probe boots Payload, so only chains that run daily-view pay for one.
  const probed = chain.steps.some((s) => baseName(s.file) === DAILY_VIEW)
  let baseline: string | null = null

  for (const [index, step] of chain.steps.entries()) {
    const isDailyView = baseName(step.file) === DAILY_VIEW
    // A chain whose FRESH invocation is daily-view itself would baseline against
    // state daily-view had already mutated, making the comparison a tautology.
    // `needsHead` prevents it; this is the guard that says so out loud rather
    // than letting the gate report a green it never earned.
    if (probed && index === 0 && isDailyView) {
      throw new Error(
        `gate-order: "${chain.label}" has daily-view as its FRESH invocation, so AC 9's baseline ` +
          `would be read after the mutation it is supposed to detect. A pwa head is required.`,
      )
    }

    const res = runPlaywright({ files: [step.file], keepDb: step.keepDb })
    artifacts.push(res.outputDir)
    output += `\n--- ${baseName(step.file)}${step.keepDb ? ' (chained)' : ' (fresh)'} ---\n${res.output}`
    if (!res.ok) {
      ok = false
      // Stop the chain at the first failure: every later link would be running
      // against a database whose state the failure already made meaningless.
      break
    }

    if (!probed) continue

    if (index === 0) {
      baseline = runProbe()
      output += `\n--- macroTargets baseline (after the fresh invocation) ---\n${baseline}\n`
      continue
    }

    if (isDailyView) {
      const after = runProbe()
      output += `\n--- macroTargets after ${baseName(step.file)} ---\n${after}\n`
      if (after !== baseline) {
        ok = false
        // Every line opens with a token `failureDetail` KEEPS, or the report
        // would drop the reason.
        output +=
          `\nError: AC 9 FAILED - Alex's macroTargets did not survive the ${baseName(step.file)} invocation.\n` +
          `Expected (baseline, read after the chain's fresh invocation): ${baseline}\n` +
          `Received (read after ${baseName(step.file)}): ${after}\n` +
          `Error: ${baseName(step.file)} mutates them and must restore them in teardown that runs even on failure.\n`
        break
      }
    }
  }

  console.log(ok ? 'pass' : 'FAIL')
  items.push({ label: chain.label, ok, output, artifacts })
}

// (c) continued: the TEST-LEVEL pair, which no file-level case can express.
//
// AC 7's coupling runs scan test 8 -> test 7. Test 8 creates a second
// allergen-carrying food that test 7's unscoped picker assertion would then
// match, so test 7 must pass when it runs AFTER test 8 against one database.
//
// The two tests are resolved at runtime by a distinctive fragment rather than
// by a hardcoded full title or an index, and it is a hard error if either
// fragment does not select exactly one test - a silently-skipped case would
// report this gate greener than it is.
if (scanPairSelected) {
  const scanTests = discoverTests().filter((t) => baseName(t.file) === 'scan')
  const pick = (fragment: string) => {
    const found = scanTests.filter((t) => t.titlePath.includes(fragment))
    if (found.length !== 1) {
      throw new Error(
        `gate-order: fragment "${fragment}" selected ${found.length} scan tests, expected exactly 1. ` +
          `Titles: ${scanTests.map((t) => t.titlePath).join(' | ')}`,
      )
    }
    return found[0]!
  }
  const poisoner = pick('allergens on the today row')
  const victim = pick('allergens into the picker')

  process.stdout.write(`  running ${scanPairLabel} ... `)
  const first = runPlaywright({
    files: [poisoner.file],
    grep: exactGrep(poisoner.file, poisoner.titlePath),
  })
  let ok = first.ok
  let output = `\n--- ${poisoner.titlePath} (fresh) ---\n${first.output}`
  const artifacts = [first.outputDir]
  if (ok) {
    const second = runPlaywright({
      files: [victim.file],
      grep: exactGrep(victim.file, victim.titlePath),
      keepDb: true,
    })
    ok = second.ok
    output += `\n--- ${victim.titlePath} (chained) ---\n${second.output}`
    artifacts.push(second.outputDir)
  }
  console.log(ok ? 'pass' : 'FAIL')
  items.push({ label: scanPairLabel, ok, output, artifacts })
}

report('gate-order', items)
