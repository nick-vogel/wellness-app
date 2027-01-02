// Reads one path filter out of build-and-deploy.yml, for the tests that hold a
// filter to the files it has to cover. Not a YAML parser: a line it does not
// know fails the test.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const workflow = new URL('../../.github/workflows/build-and-deploy.yml', import.meta.url)

export const filterPatterns = (name) => {
  const lines = readFileSync(workflow, 'utf8').split('\n')
  const read = (name) => {
    const start = lines.findIndex((line) => new RegExp(`^ {12}${name}:( &\\w+)?$`).test(line))
    assert.notEqual(start, -1, `the ${name} filter is where this test expects it`)
    const patterns = []
    for (const line of lines.slice(start + 1)) {
      if (/^\s*(#.*)?$/.test(line)) continue
      if (!line.startsWith('              ')) break
      const [, alias, pattern] = line.match(/^ {14}- (?:\*(\w+)|'([^'!][^']*)')$/) ?? []
      assert.ok(alias || pattern, `a filter line this test does not know: ${line}`)
      patterns.push(...(alias ? read(alias) : [pattern]))
    }
    return patterns
  }
  return read(name)
}
