import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { gateArgv } from './gate-launch.mjs'

// `pnpm gate <gate> [args]`, run in an app, runs one gate of that app with the
// local env, and the gate's own flags (`--fast`, `--list`) survive. It runs gates
// and nothing else.

const root = mkdtempSync(join(tmpdir(), 'gate-launch-'))
mkdirSync(join(root, 'scripts'))
writeFileSync(join(root, 'scripts', 'gate-poll.mjs'), '')
const NODE = '/opt/node/bin/node'

describe('gateArgv', () => {
  it('runs the named gate under this node, with its arguments', () => {
    assert.deepEqual(gateArgv({ root, execPath: NODE, argv: ['gate-poll', '--fast', 'two words'] }), [
      NODE,
      join(root, 'scripts', 'gate-poll.mjs'),
      '--fast',
      'two words',
    ])
  })

  it('accepts the file name with its extension', () => {
    assert.deepEqual(gateArgv({ root, execPath: NODE, argv: ['gate-poll.mjs'] }), [
      NODE,
      join(root, 'scripts', 'gate-poll.mjs'),
    ])
  })

  // The gate runs inside the wrapper's inner step, which holds every value. A
  // child that is not a gate, such as `env`, would print them all, so anything
  // else is refused.
  it('refuses a command that is not a gate', () => {
    assert.throws(() => gateArgv({ root, execPath: NODE, argv: ['env'] }), /not a gate/)
    assert.throws(() => gateArgv({ root, execPath: NODE, argv: ['node'] }), /not a gate/)
  })

  it('refuses a path, so it cannot reach outside scripts/', () => {
    assert.throws(() => gateArgv({ root, execPath: NODE, argv: ['../gate-poll'] }), /not a gate/)
    assert.throws(() => gateArgv({ root, execPath: NODE, argv: ['scripts/gate-poll'] }), /not a gate/)
  })

  it('refuses a gate that does not exist, and names it', () => {
    assert.throws(() => gateArgv({ root, execPath: NODE, argv: ['gate-nope'] }), /gate-nope/)
  })

  it('refuses an empty argument list', () => {
    assert.throws(() => gateArgv({ root, execPath: NODE, argv: [] }), /Usage/)
  })
})
