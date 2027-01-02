import { globSync } from 'fs'
import { describe, expect, it } from 'vitest'

import { partCount, planParts, SPEC_FILES } from '../../scripts/e2e-plan.mjs'

describe('planParts', () => {
  const files = [5, 40, 10, 30, 20, 15].map((size) => ({ file: `${size}.e2e.spec.ts`, size }))

  it('puts every file in exactly one part', () => {
    expect(planParts(files, 4).flat().sort()).toEqual(files.map(({ file }) => file).sort())
  })

  it('evens out the sizes', () => {
    const totals = planParts(files, 3).map((part) =>
      part.reduce((sum, file) => sum + Number.parseInt(file), 0),
    )
    expect(totals).toEqual([40, 40, 40])
  })
})

it('a spec in a folder or without the e2e suffix is found, and a helper is not', () => {
  const found = globSync(SPEC_FILES, { cwd: 'tests/e2e' })
  expect(found).toContain('weight.e2e.spec.ts')
  expect(found.filter((name) => !name.endsWith('.spec.ts'))).toEqual([])
  expect(globSync(SPEC_FILES, { cwd: 'tests' })).toContain('e2e/weight.e2e.spec.ts')
  expect(globSync(SPEC_FILES, { cwd: 'tests/unit' })).toContain('e2e-plan.unit.spec.ts')
})

describe('partCount', () => {
  it('is four unless asked, and never more than the files', () => {
    expect([partCount([], 20), partCount(['--parts=2'], 20), partCount([], 3)]).toEqual([4, 2, 3])
  })

  it.each([['--parts=0'], ['--parts=x'], ['weight']])('refuses %s', (arg) => {
    expect(() => partCount([arg], 20)).toThrow('Usage')
  })
})
