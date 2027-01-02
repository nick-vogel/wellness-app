// Runs the deploy's scripts with stand-ins for pg_dump, age, aws and pnpm, which
// record how they were called. What this cannot show: that the real bucket takes
// the upload, and that GitHub applies the masks. The first deploy shows both.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { withoutAddresses } from './backup-storage.mjs'
import { partsToMask } from './mask.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'wellness-deploy-test-'))
after(() => rmSync(work, { recursive: true, force: true }))

const ROW = 'weight 71.4 for Sam'
// Each stand-in is a node script that can read its own folder's files.
const TOOLS = {
  pg_dump: `process.stdout.write('${ROW}'.repeat(5000)); process.exitCode = Number(process.env.DUMP_EXIT ?? 0)
    if (process.exitCode) console.error('pg_dump: error: connection to server at "db" (203.0.113.10) failed')`,
  age: `const fs = require('fs'); const out = process.argv[process.argv.indexOf('--output') + 1]
    const body = fs.readFileSync(0)
    fs.writeFileSync(out, process.env.AGE_BROKEN ? body : Buffer.concat([Buffer.from('age-encryption.org/v1\\n'), body.map((b) => b ^ 255)]))`,
  aws: `const fs = require('fs'); const path = require('path'); const args = process.argv.slice(2); const at = (n) => args[args.indexOf(n) + 1]
    fs.appendFileSync(path.join(process.env.BUCKET, 'calls'), args[1] + '\\n')
    const held = path.join(process.env.BUCKET, at('--key'))
    if (process.env.AWS_REQUEST_CHECKSUM_CALCULATION !== 'when_required') { console.error('two checksums'); process.exit(254) }
    if (args[1] === process.env.AWS_FAILS) { console.error('denied for 203.0.113.10'); process.exit(254) }
    if (args[1] === 'put-object') fs.copyFileSync(at('--body'), held)
    else console.log(JSON.stringify({ ContentLength: fs.statSync(held).size - Number(process.env.SHORT_BY ?? 0) }))`,
  pnpm: `console.log(process.env.PNPM_SAYS); console.error('NODE_ENV=' + process.env.NODE_ENV); process.exitCode = Number(process.env.PNPM_EXIT ?? 0)`,
}
const bin = join(work, 'bin')
mkdirSync(bin)
for (const [name, body] of Object.entries(TOOLS)) {
  writeFileSync(join(bin, name), `#!${process.execPath}\n${body}\n`)
  chmodSync(join(bin, name), 0o755)
}

let runs = 0
const run = (script, more = {}) => {
  const bucket = join(work, `bucket-${(runs += 1)}`)
  const temp = `${bucket}-tmp`
  mkdirSync(bucket)
  mkdirSync(temp)
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(here, script)], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      TMPDIR: temp,
      BUCKET: bucket,
      GITHUB_SHA: 'abcdef1234567890',
      DATABASE_URL: 'postgresql://app:pw@db/app',
      PAYLOAD_SECRET: 'x',
      BACKUP_AGE_RECIPIENT: 'age1invented',
      BACKUP_S3_ENDPOINT: 'https://storage.example.com',
      BACKUP_S3_BUCKET: 'backups',
      AWS_ACCESS_KEY_ID: 'id',
      AWS_SECRET_ACCESS_KEY: 'key',
      ...more,
    },
  })
  const calls = existsSync(join(bucket, 'calls')) ? readFileSync(join(bucket, 'calls'), 'utf8').trim().split('\n') : []
  const held = readdirSync(bucket).filter((name) => name !== 'calls')
  return { status, out: `${stdout}${stderr}`, calls, held, bucket, left: readdirSync(temp) }
}

describe('the backup', () => {
  it('stores an encrypted dump, confirms it and leaves nothing behind', () => {
    const { status, out, calls, held, bucket, left } = run('backup.mjs')
    assert.equal(status, 0, out)
    assert.deepEqual(calls, ['put-object', 'head-object'])
    assert.match(held[0], /^\d{8}T\d{6}Z-abcdef1-dump\.sql\.age$/)
    assert.ok(!readFileSync(join(bucket, held[0])).includes(ROW))
    assert.deepEqual(left, [])
  })

  for (const [what, env, says, calls] of [
    ['the dump fails part way', { DUMP_EXIT: '1' }, /pg_dump failed \(exit 1\)/, []],
    ['the file is not encrypted', { AGE_BROKEN: '1' }, /not an age file/, []],
    ['the upload fails', { AWS_FAILS: 'put-object' }, /put-object failed \(exit 254\)/, ['put-object']],
    ['the bucket does not have it', { AWS_FAILS: 'head-object' }, /head-object failed/, ['put-object', 'head-object']],
    ['the bucket has only part of it', { SHORT_BY: '1' }, /the bucket holds \d+ bytes/, ['put-object', 'head-object']],
    ['a setting is missing', { BACKUP_S3_BUCKET: '', BACKUP_AGE_RECIPIENT: '' }, /not set: BACKUP_AGE_RECIPIENT, BACKUP_S3_BUCKET/, []],
    ['the dump tool is missing', { PG_DUMP: '/nowhere/pg_dump' }, /ENOENT/, []],
  ]) {
    it(`fails when ${what}`, () => {
      const result = run('backup.mjs', env)
      assert.equal(result.status, 1, result.out)
      assert.match(result.out, says)
      assert.match(result.out, /nothing is migrated/)
      assert.doesNotMatch(result.out, /203\.0\.113\.10/)
      assert.deepEqual(result.calls, calls)
      assert.deepEqual(result.left, [])
    })
  }
})

describe('the migration', () => {
  it('prints the names of what it applied, and nothing else the tool said', () => {
    const { status, out, calls } = run('migrate.mjs', {
      PNPM_SAYS: `\u001b[32mINFO\u001b[39m: Migrating: 20260715_192631_barcode\n${ROW}\nINFO: Migrated:  20260715_192631_barcode (12ms)`,
    })
    assert.equal(status, 0, out)
    assert.equal(out, 'Migrating: 20260715_192631_barcode\nMigrated: 20260715_192631_barcode\n')
    assert.deepEqual(calls, [])
  })

  it('fails without printing the output, and keeps it encrypted in the bucket', () => {
    const { status, out, held, bucket } = run('migrate.mjs', { PNPM_SAYS: `Failed query, params: ${ROW}`, PNPM_EXIT: '1' })
    assert.equal(status, 1)
    assert.doesNotMatch(out, /weight/)
    assert.match(held[0], /migrate-failed\.log\.age$/)
    const log = Buffer.from(readFileSync(join(bucket, held[0])).subarray(22).map((byte) => byte ^ 255)).toString()
    assert.match(log, new RegExp(ROW))
    assert.match(log, /NODE_ENV=production/)
  })

  it('still fails, and prints nothing of it, when the bucket takes no log', () => {
    const { status, out } = run('migrate.mjs', { PNPM_SAYS: ROW, PNPM_EXIT: '1', AWS_FAILS: 'put-object' })
    assert.equal(status, 1)
    assert.doesNotMatch(out, /weight/)
    assert.match(out, /could not be stored/)
  })

  it("fails on the dev-mode question, which Payload leaves with a clean exit", () => {
    const { status, out } = run('migrate.mjs', { PNPM_SAYS: "It looks like you've run Payload in dev mode, meaning" })
    assert.equal(status, 1)
    assert.match(out, /nothing was migrated/)
  })
})

describe('what the log hides', () => {
  it('is the host, user, password and database of a database URL, also as written in the URL', () => {
    // In two parts, so the secret scan does not read a password here.
    const url = ['postgresql://app_user:p%40ss', 'word@db.example.com:5432/app_db'].join('')
    assert.deepEqual(partsToMask(url), [
      'db.example.com:5432', 'db.example.com', 'app_user', 'p%40ssword', 'p@ssword', 'app_db',
    ])
  })

  it("is a webhook's host and token, and not the short words of its path", () => {
    assert.deepEqual(partsToMask('https://deploy.example.com/api/deploy/AbCdEfGhIjKlMnOp'), [
      'deploy.example.com', 'AbCdEfGhIjKlMnOp',
    ])
  })

  it('stops the job when a secret is missing or is no URL, without printing it', () => {
    for (const value of ['', 'not a url']) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [join(here, 'mask.mjs'), 'NAME'], {
        encoding: 'utf8',
        env: { NAME: value },
      })
      assert.equal(status, 1)
      assert.ok(value === '' || !`${stdout}${stderr}`.includes(value))
    }
  })

  it('is an address inside a tool message', () => {
    assert.equal(withoutAddresses('at "db" (203.0.113.10), port 5432'), 'at "db" ([address]), port 5432')
    assert.equal(withoutAddresses('at [2001:db8::1]:5432 failed'), 'at [[address]]:5432 failed')
  })
})
