import { describe, it, expect } from 'vitest'

import {
  GATE_OUTPUT_ROOT,
  PROBE_MARKER,
  baseName,
  canonicalJson,
  collectTests,
  failureDetail,
  escapeRegex,
  exactGrep,
  parseProbeOutput,
  playwrightEnv,
  resolveFile,
  instrumentError,
  invocationOutputDir,
  parseLsofPids,
  portPreflightError,
  selectedNothing,
  skippedEverything,
  type ListedSuite,
} from '../e2e/gates/lib'

// Guards the pure parts of the gate harness (`tests/e2e/gates/lib.ts`).
//
// WHY THIS FILE EXISTS. `collectTests` has a known failure mode that is SILENT:
// a walk that reads only `suites[].specs[]` returns one test fewer than the
// suite contains, because a `test.describe` block becomes a CHILD suite. The
// gate hardcodes no expected count (deliberately, so the phase 3 rename needs no
// edit), so an undercount would not fail anything - gate-each-test would simply
// check one test fewer and exit 0. Flattening the recursion is exactly the kind
// of "obvious simplification" a later refactor makes. These tests are what stops
// it.

/** Mirrors the real reporter output shape, including one nested describe block. */
const REPORTER_FIXTURE: ListedSuite[] = [
  {
    title: 'passkey.e2e.spec.ts',
    file: 'passkey.e2e.spec.ts',
    specs: [{ title: 'unauthenticated visit redirects to /login' }, { title: 'enroll via link' }],
  },
  {
    title: 'z-meal-builder.e2e.spec.ts',
    file: 'z-meal-builder.e2e.spec.ts',
    specs: [{ title: 'meal builder: desktop-only guard' }],
    suites: [
      {
        title: 'signed-out route',
        file: 'z-meal-builder.e2e.spec.ts',
        specs: [{ title: 'meal builder: the route renders signed in and redirects signed out' }],
      },
    ],
  },
]

describe('collectTests: the reporter walk', () => {
  it('finds tests nested inside a describe block, not only top-level ones', () => {
    const found = collectTests(REPORTER_FIXTURE)
    // 2 + 1 top-level + 1 nested. A flat walk would return 3 and look fine.
    expect(found).toHaveLength(4)
    expect(found.map((t) => t.title)).toContain(
      'meal builder: the route renders signed in and redirects signed out',
    )
  })

  it('prefixes a nested test with its describe title, which is what -g must match', () => {
    const nested = collectTests(REPORTER_FIXTURE).find((t) =>
      t.title.startsWith('meal builder: the route'),
    )
    expect(nested?.titlePath).toBe(
      'signed-out route meal builder: the route renders signed in and redirects signed out',
    )
  })

  it('leaves an un-nested test’s titlePath equal to its title', () => {
    const plain = collectTests(REPORTER_FIXTURE).find((t) => t.title === 'enroll via link')
    expect(plain?.titlePath).toBe('enroll via link')
  })

  it('resolves every test to a path under the spec directory', () => {
    for (const test of collectTests(REPORTER_FIXTURE)) {
      expect(test.file.startsWith('tests/e2e/')).toBe(true)
      expect(test.file).not.toContain('tests/e2e/tests/e2e/')
    }
  })

  it('attributes a nested test to its own file, not to a sibling', () => {
    const nested = collectTests(REPORTER_FIXTURE).find((t) => t.titlePath.startsWith('signed-out'))
    expect(nested?.file).toBe('tests/e2e/z-meal-builder.e2e.spec.ts')
  })

  it('THROWS on a top-level suite with no file rather than emitting a broken path', () => {
    // Defaulting to an empty path would produce selectors pointing nowhere, and
    // the gate would report a green it never earned.
    expect(() => collectTests([{ title: 'orphan', specs: [{ title: 'x' }] }])).toThrow(
      /no file in --list output/,
    )
  })

  it('returns nothing for an empty suite list rather than inventing a test', () => {
    expect(collectTests([])).toEqual([])
  })
})

describe('exactGrep: selecting one test and only one', () => {
  // CRITICAL: `-g` is NOT matched against the bare title. Playwright matches it
  // against `test._grepTitleWithTags()`, which joins the root title, the PROJECT
  // name, the FILE name, any describe titles and the test title with spaces.
  // These tests build that string, because an earlier version of them asserted
  // against the bare title, passed, and certified a pattern that selected ZERO
  // tests in the real runner.
  const matched = (file: string, titlePath: string) =>
    `chromium ${file.split('/').pop()} ${titlePath}`

  const FILE = 'tests/e2e/passkey.e2e.spec.ts'

  it('selects the test against the string Playwright really matches', () => {
    const pattern = new RegExp(exactGrep(FILE, 'adds food'))
    expect(pattern.test(matched(FILE, 'adds food'))).toBe(true)
  })

  it('does NOT anchor the front, because the matched string starts with the project name', () => {
    // The regression this replaces: `^adds food$` can never match
    // "chromium passkey.e2e.spec.ts adds food", so every -g invocation returned
    // "No tests found" and the gate reported a false FAIL on all 30 tests.
    const pattern = exactGrep(FILE, 'adds food')
    expect(pattern.startsWith('^')).toBe(false)
    expect(new RegExp(pattern).test(matched(FILE, 'adds food'))).toBe(true)
  })

  it('rejects a LONGER title that merely starts with this one', () => {
    const pattern = new RegExp(exactGrep(FILE, 'adds food'))
    expect(pattern.test(matched(FILE, 'adds food twice'))).toBe(false)
  })

  it('rejects a title in a DIFFERENT file, so a shared title cannot run twice', () => {
    const pattern = new RegExp(exactGrep(FILE, 'adds food'))
    expect(pattern.test(matched('tests/e2e/z-scan.e2e.spec.ts', 'adds food'))).toBe(false)
  })

  it('selects a NESTED test, whose titlePath carries its describe title', () => {
    const file = 'tests/e2e/z-meal-builder.e2e.spec.ts'
    const titlePath = 'signed-out route meal builder: the route renders signed in'
    expect(new RegExp(exactGrep(file, titlePath)).test(matched(file, titlePath))).toBe(true)
  })

  it('escapes regex metacharacters in a real title', () => {
    const title = 'v2: AC 20 - a scan sends no image anywhere (and the wasm is same-origin)'
    const pattern = new RegExp(exactGrep(FILE, title))
    expect(pattern.test(matched(FILE, title))).toBe(true)
    expect(pattern.test(matched(FILE, 'v2: AC 20 - a scan sends no image anywhere XandX'))).toBe(
      false,
    )
  })

  it('escapes the dots in the FILE name, so any file cannot stand in for it', () => {
    const pattern = new RegExp(exactGrep(FILE, 'adds food'))
    expect(pattern.test('chromium passkeyXe2eXspecXts adds food')).toBe(false)
  })

  it('escapes a title containing a slash and a dot', () => {
    const title = 'unauthenticated visit redirects to /login v1.2'
    expect(new RegExp(exactGrep(FILE, title)).test(matched(FILE, title))).toBe(true)
    expect(
      new RegExp(exactGrep(FILE, title)).test(
        matched(FILE, 'unauthenticated visit redirects to /login v1X2'),
      ),
    ).toBe(false)
  })

  it('escapeRegex on its own leaves the pattern UNANCHORED, which is why exactGrep exists', () => {
    expect(new RegExp(escapeRegex('adds food')).test(matched(FILE, 'adds food twice'))).toBe(true)
  })
})

describe('selectedNothing: a zero-selection is an instrument error, not a failure', () => {
  it('detects Playwright reporting no tests found', () => {
    expect(selectedNothing('Error: No tests found.\nTotal: 0 tests in 0 files')).toBe(true)
  })

  it('detects a zero total on its own', () => {
    expect(selectedNothing('Listing tests:\nTotal: 0 tests in 0 files')).toBe(true)
  })

  it('does NOT fire on a real run that found and failed tests', () => {
    // The discrimination that matters: a genuine spec failure must still be
    // reported as a failure, never laundered into an instrument error.
    expect(selectedNothing('Running 1 test using 1 worker\n  1 failed\nTotal: 1 test')).toBe(false)
  })

  it('does NOT fire on a passing run', () => {
    expect(selectedNothing('Running 30 tests using 1 worker\n  30 passed (2.4m)')).toBe(false)
  })
})

describe('instrumentError: a parked test is not a passing test', () => {
  it('flags a run where the selected test was SKIPPED', () => {
    // `test.skip` is still FOUND by -g, so Playwright exits 0 with "1 skipped".
    // Without this the gate prints PASS for a test that never executed.
    expect(instrumentError('Running 1 test using 1 worker\n  1 skipped')).toMatch(/SKIPPED/)
  })

  it('flags a fixme the same way', () => {
    expect(instrumentError('Running 2 tests using 1 worker\n  2 skipped')).toMatch(/SKIPPED/)
  })

  it('does NOT flag a run where something skipped but something also PASSED', () => {
    // Only "nothing ran at all" is an instrument error. A partial skip inside a
    // real run is the suite's business, not the gate's.
    expect(instrumentError('  1 skipped\n  29 passed (2.4m)')).toBeNull()
  })

  it('does NOT flag a genuine FAILURE, which must stay a failure', () => {
    // The discrimination that matters most: laundering a real failure into an
    // instrument error would hide exactly what the gate exists to find.
    expect(instrumentError('  1 skipped\n  1 failed')).toBeNull()
    expect(instrumentError('Running 1 test using 1 worker\n  1 failed')).toBeNull()
  })

  it('flags a zero-selection through the same door', () => {
    expect(instrumentError('Error: No tests found.\nTotal: 0 tests')).toMatch(/NO tests/)
  })

  it('returns null for an ordinary passing run', () => {
    expect(instrumentError('Running 30 tests using 1 worker\n  30 passed (2.4m)')).toBeNull()
  })

  it('does not mistake a zero count for a skip', () => {
    // The fixture carries NO passed/failed line on purpose. With `1 passed`
    // present, the suppressor clause makes this pass whether the count pattern
    // is `[1-9]\d*` or a sloppy `\d+`, so the test proved nothing. Alone,
    // `0 skipped` discriminates: it must not read as "everything was skipped".
    expect(skippedEverything('  0 skipped')).toBe(false)
  })
})

describe('playwrightEnv: E2E_KEEP_DB cannot leak in from the shell', () => {
  it('CLEARS an inherited E2E_KEEP_DB=1 on an invocation the gate calls fresh', () => {
    // The defect: this project documents `E2E_KEEP_DB=1 pnpm test:e2e ...` as
    // the manual chaining recipe. A developer who exports it, then runs a gate,
    // would have every "fresh" invocation run against leftover state - so a
    // spec that fails alone on a clean seed could pass, which is the exact
    // false verdict these gates exist to prevent.
    const env = playwrightEnv(false, { E2E_KEEP_DB: '1', PATH: '/usr/bin' })
    expect(env.E2E_KEEP_DB).toBe('')
    // global-setup tests `=== '1'`, so an empty string reseeds.
    expect(env.E2E_KEEP_DB === '1').toBe(false)
  })

  it('sets E2E_KEEP_DB=1 on a chained invocation', () => {
    expect(playwrightEnv(true, { PATH: '/usr/bin' }).E2E_KEEP_DB).toBe('1')
  })

  it('sets it even when the shell had it unset, so the value is never ambiguous', () => {
    expect(playwrightEnv(false, { PATH: '/usr/bin' }).E2E_KEEP_DB).toBe('')
  })

  it('always pins NODE_OPTIONS, which the spec files need to import at all', () => {
    // Reproduces package.json's test:e2e, because AC 18 forbids adding a script.
    const env = playwrightEnv(false, { NODE_OPTIONS: '--something-else' })
    expect(env.NODE_OPTIONS).toBe('--no-deprecation --import=tsx/esm')
  })

  it('passes the rest of the environment through untouched', () => {
    expect(playwrightEnv(false, { PATH: '/usr/bin', HOME: '/home/x' }).HOME).toBe('/home/x')
  })
})

describe('baseName and resolveFile: surviving the phase 3 rename', () => {
  it('strips the directory, the suffix and the z- prefix', () => {
    expect(baseName('tests/e2e/z-daily-view.e2e.spec.ts')).toBe('daily-view')
    expect(baseName('tests/e2e/passkey.e2e.spec.ts')).toBe('passkey')
  })

  it('resolves a base name before the rename', () => {
    const files = ['tests/e2e/z-daily-view.e2e.spec.ts', 'tests/e2e/passkey.e2e.spec.ts']
    expect(resolveFile(files, 'daily-view')).toBe('tests/e2e/z-daily-view.e2e.spec.ts')
  })

  it('resolves the SAME base name after the rename, which is the point', () => {
    const files = ['tests/e2e/daily-view.e2e.spec.ts', 'tests/e2e/passkey.e2e.spec.ts']
    expect(resolveFile(files, 'daily-view')).toBe('tests/e2e/daily-view.e2e.spec.ts')
  })

  it('THROWS on a base name that matches nothing, so a curated pair cannot go quietly missing', () => {
    expect(() => resolveFile(['tests/e2e/passkey.e2e.spec.ts'], 'daily-view')).toThrow(
      /no spec file matches base name/,
    )
  })
})

describe('the macroTargets probe: reading a value out of a noisy Payload boot (AC 9)', () => {
  const NOISE = [
    '[10:04:12] INFO (payload): Starting Payload...',
    'Pulling schema from database...',
    '[10:04:19] INFO (payload): Payload Admin URL: http://localhost:3000/admin',
  ]

  it('finds the marked line among the boot output', () => {
    const output = [...NOISE, `${PROBE_MARKER}{"calories":2200,"carbs":180}`, 'done'].join('\n')
    expect(parseProbeOutput(output)).toBe('{"calories":2200,"carbs":180}')
  })

  it('THROWS when the marker is absent, rather than returning an empty snapshot', () => {
    // The failure this guards: an empty string compares equal to the next empty
    // string, so a probe that silently returned "" would make every AC 9
    // comparison pass while checking nothing at all.
    expect(() => parseProbeOutput(NOISE.join('\n'))).toThrow(/printed no "PROBE_MACRO_TARGETS "/)
  })

  it('reports a null macroTargets as the literal null, which is a real value to compare', () => {
    expect(parseProbeOutput(`${PROBE_MARKER}null`)).toBe('null')
  })

  it('compares by VALUE, so a reordered payload is not reported as a leak', () => {
    expect(canonicalJson('{"carbs":180,"calories":2200}')).toBe(
      canonicalJson('{"calories":2200,"carbs":180}'),
    )
  })

  it('still reports a REAL change as different', () => {
    expect(canonicalJson('{"calories":2200}')).not.toBe(canonicalJson('{"calories":2345}'))
  })

  it('canonicalizes nested objects and leaves arrays in their own order', () => {
    expect(canonicalJson('{"b":{"z":1,"a":2},"a":[3,1,2]}')).toBe('{"a":[3,1,2],"b":{"a":2,"z":1}}')
  })
})

describe('failureDetail: the gate has to be able to say why IT failed', () => {
  // THE REGRESSION. The AC 9 probe mismatch is raised by the gate itself, not by
  // Playwright, and every invocation in the chain had passed. The first version
  // of that message used none of the tokens this filter keeps, so the report
  // printed a column of green ticks, said FAIL, and gave no reason at all.
  const CHAIN_OUTPUT = [
    '[WebServer] - ready in 1.2s',
    '  ✓  1 [chromium] › tests/e2e/z-pwa.e2e.spec.ts:1:30 › the icons are served (225ms)',
    '  2 passed (12.8s)',
    '[WebServer] GET / 200',
    "Error: AC 9 FAILED - Alex's macroTargets did not survive the daily-view invocation.",
    'Expected (baseline, read after the chain\'s fresh invocation): {"calories":2023}',
    'Received (read after daily-view): null',
    'Error: z-daily-view mutates them and must restore them in teardown.',
  ].join('\n')

  it('keeps every line of the AC 9 mismatch message', () => {
    const detail = failureDetail(CHAIN_OUTPUT)
    expect(detail).toContain('AC 9 FAILED')
    expect(detail).toContain('{"calories":2023}')
    expect(detail).toContain('Received (read after daily-view): null')
  })

  it('still drops the dev servers\' own noise', () => {
    expect(failureDetail(CHAIN_OUTPUT)).not.toContain('[WebServer]')
  })

  it('keeps a real Playwright assertion failure too', () => {
    const output = ['  1) z-scan.e2e.spec.ts:64:1 › scan a barcode', '    Expected: 1', '    Received: 0'].join('\n')
    expect(failureDetail(output)).toContain('Received: 0')
  })
})

describe('invocationOutputDir: a gate run must not wipe its own evidence', () => {
  // THE REGRESSION THIS ENCODES (#29). Playwright CLEANS `outputDir` at the
  // start of every invocation, and a gate run is 74 invocations against one
  // default `test-results/`. So the trace `workout-admin.e2e.spec.ts` asks for
  // with `trace: 'retain-on-failure'` is deleted by the NEXT chain before
  // anyone reads it: on 2026-08-12 a gate log named a trace path that no longer
  // existed on disk. Every invocation therefore gets its OWN directory.
  const inv = (files: string[], grep?: string) => ({ files, grep })
  const FILE = 'tests/e2e/z-daily-view.e2e.spec.ts'

  it('gives two invocations of the SAME file two different directories', () => {
    expect(invocationOutputDir(1, inv([FILE]))).not.toBe(invocationOutputDir(2, inv([FILE])))
  })

  it('puts every directory under the gate output root', () => {
    expect(invocationOutputDir(1, inv([FILE]))).toContain(GATE_OUTPUT_ROOT)
  })

  it('names the spec so a directory can be found by eye', () => {
    expect(invocationOutputDir(7, inv([FILE]))).toContain('daily-view')
  })

  it('sorts by name in the order the invocations ran', () => {
    const dirs = [invocationOutputDir(2, inv([FILE])), invocationOutputDir(10, inv([FILE]))]
    expect([...dirs].sort()).toEqual(dirs)
  })

  it('never emits a path separator or a space from a -g title path', () => {
    const dir = invocationOutputDir(3, inv([FILE], 'z-scan.e2e.spec.ts adds a food/drink$'))
    expect(dir.split('/').slice(2).join('/')).not.toMatch(/[/\s]/)
  })

  it('marks a -g invocation apart from the whole-file one at the same position', () => {
    expect(invocationOutputDir(3, inv([FILE], 'something'))).not.toBe(
      invocationOutputDir(3, inv([FILE])),
    )
  })
})

describe('portPreflightError: fourteen chains failing is one stray dev server', () => {
  // A gate run with a dev server already on 3000 or 3001 fails EVERY chain with
  // "already used", because both webServers set `reuseExistingServer: false`.
  // That reads as catastrophic and is not. The gate says it once, up front.
  it('is silent when both ports are free', () => {
    expect(portPreflightError([])).toBeNull()
  })

  it('names the one busy port', () => {
    expect(portPreflightError([3001])).toContain('3001')
  })

  it('names both busy ports in a single message', () => {
    const message = portPreflightError([3000, 3001])
    expect(message).toContain('3000')
    expect(message).toContain('3001')
  })
})

describe('parseLsofPids: reading the port preflight probe', () => {
  it('reports nothing listening when lsof printed nothing', () => {
    expect(parseLsofPids('')).toEqual([])
  })

  it('reports nothing listening when lsof printed only blank lines', () => {
    expect(parseLsofPids('\n  \n')).toEqual([])
  })

  it('reads one pid per line', () => {
    expect(parseLsofPids('4821\n4822\n')).toEqual(['4821', '4822'])
  })

  // lsof writes its warnings to stderr, but a defensive parse keeps a stray
  // non-numeric line from being counted as a live listener and failing the gate
  // before it starts.
  it('ignores a line that is not a pid', () => {
    expect(parseLsofPids('lsof: WARNING: something\n4821\n')).toEqual(['4821'])
  })
})
