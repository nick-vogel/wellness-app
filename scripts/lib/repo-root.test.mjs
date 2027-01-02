import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'

import { REPO_ROOT } from './repo-root.mjs'

describe('repo-root', () => {
  it('resolves the checkout containing scripts/', () => {
    assert.equal(resolve(import.meta.dirname, '..'), join(REPO_ROOT, 'scripts'))
  })
})
