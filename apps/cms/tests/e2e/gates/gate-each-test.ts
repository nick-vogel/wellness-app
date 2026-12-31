import {
  baseName,
  beginGateRun,
  discoverTests,
  exactGrep,
  report,
  runPlaywright,
  type Item,
} from './lib'

// GATE: every INDIVIDUAL test passes alone, selected by `-g`, in a fresh
// invocation (30 today).
//
// This is the granularity the whole project promises: "rerun just this one
// test" has to be a true verdict, not a fake failure. A file-level gate cannot
// see a test that depends on an earlier test in its OWN file.
//
// Neither the list nor the count is hardcoded - both come from
// `playwright test --list --reporter=json` at runtime - so the phase 3 rename
// and any future test are absorbed with no edit here.
//
// Optional filter arguments scope it to a subset:
//   pnpm exec tsx tests/e2e/gates/gate-each-test.ts daily-view

const filters = process.argv.slice(2)
const all = discoverTests()
const tests = filters.length === 0 ? all : all.filter((t) => filters.some((n) => t.file.includes(n)))

if (tests.length === 0) {
  console.error(`gate-each-test: no tests matched ${filters.join(', ') || '(no filter)'}`)
  process.exit(1)
}

beginGateRun('gate-each-test')

console.log(
  `gate-each-test: ${tests.length} tests across ${new Set(tests.map((t) => t.file)).size} files, one fresh invocation each`,
)

const items: Item[] = []
for (const test of tests) {
  const label = `${baseName(test.file)} -g "${test.titlePath}"`
  process.stdout.write(`  running ${label} ... `)
  // `-g` is a REGEX, so the exact title is escaped AND anchored to select
  // exactly itself and never a title that merely contains it. Paired with its
  // file, or a title shared across files would run twice.
  const { ok, output, outputDir } = runPlaywright({
    files: [test.file],
    grep: exactGrep(test.file, test.titlePath),
  })
  console.log(ok ? 'pass' : 'FAIL')
  items.push({ label, ok, output, artifacts: [outputDir] })
}

report('gate-each-test', items)
