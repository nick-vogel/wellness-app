#!/usr/bin/env node
// The rollback point of a deploy: dumps the production database, encrypts it,
// stores it, and reads it back. Any failure exits non-zero, and the migration
// is the next step of the same job, so it runs only after a confirmed backup.
// The plain dump goes from pg_dump straight to age and is never on the disk.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { encryptStream, fileName, requireSettings, requireStorage, store, withoutAddresses } from './backup-storage.mjs'

const main = async () => {
  requireSettings(['DATABASE_URL'])
  requireStorage()
  const work = mkdtempSync(join(tmpdir(), 'wellness-backup-'))
  try {
    const file = join(work, 'dump.age')
    const dump = spawn(process.env.PG_DUMP || 'pg_dump', ['--dbname', process.env.DATABASE_URL], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let said = ''
    dump.stderr.setEncoding('utf8').on('data', (text) => (said += text))
    const closed = once(dump, 'close')
    await Promise.all([encryptStream(dump.stdout, file), closed])
    const [code] = await closed
    if (code !== 0) throw new Error(`pg_dump failed (exit ${code}): ${withoutAddresses(said.trim())}`)
    const key = fileName('dump.sql')
    const size = store(file, key)
    console.log(`Stored and confirmed ${key} (${size} bytes, encrypted).`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(`::error::No confirmed backup, so nothing is migrated: ${error.message.replaceAll('\n', ' ')}`)
  process.exit(1)
})
