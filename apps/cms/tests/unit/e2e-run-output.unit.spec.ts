import { describe, it, expect } from 'vitest'

import { RUN_ID_VAR, RUN_OUTPUT_ROOT, resolveRunId, runDirName, runDirsToDelete } from '../e2e/helpers/run-output'

// Guards the pure parts of the per-run artifact directory (#29).
//
// WHY THIS FILE EXISTS. Playwright CLEANS `outputDir` at the start of every run,
// and every plain `pnpm test:e2e` used the same `test-results/`. So the ordinary
// act of re-running a failing spec to look at it DELETES the trace of the run
// that failed. That is not hypothetical: it happened here on 2026-09-11, to the
// full-suite trace of the workout-admin failure this lane is investigating.

describe('runDirName: two runs never share a directory', () => {
  const AT = new Date('2026-09-11T18:40:12.345Z')

  it('puts the directory under the run output root', () => {
    expect(runDirName(AT, 1234)).toContain(RUN_OUTPUT_ROOT)
  })

  it('gives two runs in the same millisecond two directories, by pid', () => {
    expect(runDirName(AT, 1234)).not.toBe(runDirName(AT, 1235))
  })

  it('gives two runs from one process two directories, by time', () => {
    expect(runDirName(AT, 1234)).not.toBe(runDirName(new Date('2026-09-11T18:40:13.000Z'), 1234))
  })

  // A directory listing has to read in run order, which is what makes the
  // newest-first pruning below correct.
  it('sorts by name in chronological order', () => {
    const earlier = runDirName(AT, 1234)
    const later = runDirName(new Date('2026-09-11T19:00:00.000Z'), 1234)
    expect([earlier, later].sort()).toEqual([earlier, later])
  })

  it('contains no character that needs escaping in a path', () => {
    expect(runDirName(AT, 1234).split('/').pop()).toMatch(/^[A-Za-z0-9._-]+$/)
  })
})

describe('runDirsToDelete: the artifacts must not grow without limit', () => {
  const NAMES = ['2026-09-11T18-00-00-000Z-1', '2026-09-11T19-00-00-000Z-2', '2026-09-11T20-00-00-000Z-3']

  it('deletes nothing when the count is within the limit', () => {
    expect(runDirsToDelete(NAMES, 3)).toEqual([])
  })

  it('keeps the NEWEST directories and deletes the oldest', () => {
    expect(runDirsToDelete(NAMES, 2)).toEqual(['2026-09-11T18-00-00-000Z-1'])
  })

  it('keeps the newest one when the limit is one', () => {
    expect(runDirsToDelete(NAMES, 1)).toEqual([
      '2026-09-11T18-00-00-000Z-1',
      '2026-09-11T19-00-00-000Z-2',
    ])
  })

  // The pruning runs BEFORE the current run's own directory exists, and an
  // empty root is the normal first-run state, not an error.
  it('deletes nothing when the root is empty', () => {
    expect(runDirsToDelete([], 10)).toEqual([])
  })

  // A limit of zero would delete the run that is about to write into the root.
  it('refuses a limit below one', () => {
    expect(() => runDirsToDelete(NAMES, 0)).toThrow('at least 1')
  })
})

describe('resolveRunId: one RUN is one directory, workers included', () => {
  // THE DEFECT THIS ENCODES. Playwright re-imports the config file in each
  // WORKER process, so a per-call timestamp and pid produced a SECOND directory
  // partway through a run. Observed on 2026-09-11: run 3's two failures landed
  // in two different run directories, minutes apart, with the main process's
  // directory left empty. The id is computed once in the parent and inherited.
  const AT = new Date('2026-09-11T18:40:12.345Z')

  it('computes an id when the environment carries none', () => {
    expect(resolveRunId({}, AT, 1234)).toBe('2026-09-11T18-40-12-345Z-1234')
  })

  it('reuses the id the parent process put in the environment', () => {
    const inherited = { [RUN_ID_VAR]: '2026-09-11T18-40-12-345Z-1234' }
    expect(resolveRunId(inherited, new Date('2026-09-11T18-45-00.000Z'), 9999)).toBe(
      '2026-09-11T18-40-12-345Z-1234',
    )
  })

  it('ignores an empty inherited id rather than making an unnamed directory', () => {
    expect(resolveRunId({ [RUN_ID_VAR]: '' }, AT, 1234)).toBe('2026-09-11T18-40-12-345Z-1234')
  })
})
