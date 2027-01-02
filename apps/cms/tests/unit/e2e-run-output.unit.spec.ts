import { describe, it, expect } from 'vitest'

import { RUN_ID_VAR, resolveRunId, runDirsToDelete } from '../e2e/helpers/run-output'

// Playwright cleans `outputDir` at the start of every run, so a shared directory
// loses the trace of the run that failed.

describe('resolveRunId: two runs never share a directory', () => {
  const AT = new Date('2026-09-11T18:40:12.345Z')

  it('gives two runs in the same millisecond two directories, by pid', () => {
    expect(resolveRunId({}, AT, 1234)).not.toBe(resolveRunId({}, AT, 1235))
  })

  it('gives two runs from one process two directories, by time', () => {
    expect(resolveRunId({}, AT, 1234)).not.toBe(resolveRunId({}, new Date('2026-09-11T18:40:13.000Z'), 1234))
  })

  // A directory listing has to read in run order, which is what makes the
  // newest-first pruning below correct.
  it('sorts by name in chronological order', () => {
    const earlier = resolveRunId({}, AT, 1234)
    const later = resolveRunId({}, new Date('2026-09-11T19:00:00.000Z'), 1234)
    expect([earlier, later].sort()).toEqual([earlier, later])
  })

  it('contains no character that needs escaping in a path', () => {
    expect(resolveRunId({}, AT, 1234)).toMatch(/^[A-Za-z0-9._-]+$/)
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
  // Playwright re-imports the config in each worker, so an id computed per call
  // would give one run two directories.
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
