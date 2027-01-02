#!/usr/bin/env node
// Applies the pending Payload migrations to production and prints only their
// names. A failed query's error quotes the query and its values, which are the
// household's data, and the log of a public repo is public. So the whole output
// goes, encrypted, beside the backup, and only when the run failed.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'

import { encryptStream, fileName, requireSettings, requireStorage, store } from './backup-storage.mjs'

// What `payload migrate` asks when dev mode has pushed to this database. With
// nobody to answer it exits 0 and migrates nothing.
const DEV_MODE = /run Payload in dev mode/
const STEP = /(Migrating|Migrated): +(\d{8}_\d{6}\w*)/

const main = async () => {
  requireSettings(['DATABASE_URL', 'PAYLOAD_SECRET'])
  requireStorage()
  const { status, signal, stdout, stderr, error } = spawnSync('pnpm', ['payload', 'migrate'], {
    cwd: join(import.meta.dirname, '../../apps/cms'),
    // production turns the adapter's dev push off (payload.config.ts).
    env: { ...process.env, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
  const output = stripVTControlCharacters(`${stdout ?? ''}${stderr ?? ''}`)
  const steps = output.split('\n').map((line) => line.match(STEP)).filter(Boolean)
  for (const [, step, name] of steps) console.log(`${step}: ${name}`)
  const problem =
    (error && `it could not finish (${error.code})`) ||
    (status !== 0 && `it ended with ${signal ?? `exit ${status}`}`) ||
    (DEV_MODE.test(output) && 'dev mode has written to this database, so nothing was migrated')
  if (!problem) {
    if (steps.length === 0) console.log('No migration was pending.')
    return
  }
  const work = mkdtempSync(join(tmpdir(), 'wellness-migrate-'))
  let kept
  try {
    const file = join(work, 'log.age')
    await encryptStream(Readable.from([output]), file)
    const key = fileName('migrate-failed.log')
    store(file, key)
    kept = `Its output is in the backup bucket as ${key}.`
  } catch {
    kept = 'Its output could not be stored.'
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  throw new Error(`The migration failed: ${problem}. ${kept}`)
}

main().catch((error) => {
  console.error(`::error::${error.message.replaceAll('\n', ' ')}`)
  process.exit(1)
})
