// Fails on purpose: the pull request that holds it proves that main refuses a red check.
import assert from 'node:assert/strict'
import { it } from 'node:test'

it('fails on purpose', () => assert.fail('on purpose'))
