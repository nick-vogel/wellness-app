import { baseName, beginGateRun, report, runPlaywright, specFiles, type Item } from './lib'

// GATE: every spec file passes ALONE, in a fresh invocation.
//
// One invocation per file (8 today), each with its own global-setup, so nothing
// a sibling spec created is available. This is the coarsest of the three gates
// and the one a developer reaches for after fixing a single spec.
//
// Optional filter arguments scope it to a subset:
//   pnpm exec tsx tests/e2e/gates/gate-each-file.ts daily-view scan

const filters = process.argv.slice(2)
const files = specFiles(filters)

if (files.length === 0) {
  console.error(`gate-each-file: no spec files matched ${filters.join(', ') || '(no filter)'}`)
  process.exit(1)
}

beginGateRun('gate-each-file')

console.log(`gate-each-file: ${files.length} files, one fresh invocation each`)

const items: Item[] = []
for (const file of files) {
  process.stdout.write(`  running ${baseName(file)} ... `)
  const { ok, output, outputDir } = runPlaywright({ files: [file] })
  console.log(ok ? 'pass' : 'FAIL')
  items.push({ label: `${baseName(file)} alone`, ok, output, artifacts: [outputDir] })
}

report('gate-each-file', items)
