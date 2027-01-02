import { spawn, spawnSync } from 'child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { runOnServer, seededDatabaseName } from '../e2e/helpers/seed-database'
import { E2E_DATABASE_URL } from '../e2e/helpers/urls'

// `pnpm test:e2e:full` with stand-ins for Playwright, the seed scripts and Next:
// what the command answers for what they do. It does not cover the real browser
// run. It is here, and not with the unit tests, because the command makes
// databases and drops them at the end.
const bin = mkdtempSync(path.join(tmpdir(), 'e2e-parts-'))
// The stand-in seeds get a seed folder of their own. With the real one, a later
// browser run would copy the database they made.
vi.stubEnv('SEED_DATA_DIR', mkdtempSync(path.join(tmpdir(), 'e2e-parts-seed-')))
const dropSeeded = () =>
  runOnServer(E2E_DATABASE_URL, [`DROP DATABASE IF EXISTS "${seededDatabaseName()}" WITH (FORCE)`])
// So that each test runs the seeds.
beforeEach(dropSeeded)
afterAll(async () => {
  await dropSeeded()
  rmSync(process.env.SEED_DATA_DIR!, { recursive: true })
  rmSync(bin, { recursive: true })
})

const ARGS = ['--import=tsx/esm', 'scripts/e2e-parts.mjs', '--parts=2']
const query = (statement: string) => `node --input-type=module -e "
  import pg from 'pg'
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  const { rows } = await client.query('${statement}')
  console.log('rows', JSON.stringify(rows))
  await client.end()"`
const SEED = `echo "ran $1"; [ "$1" != seed:users ] || ${query('CREATE TABLE seeded AS SELECT 7 AS amount')}`
const standIn = (playwright: string, { pnpm = SEED, next = 'echo ran next $1' } = {}) => {
  for (const [name, script] of Object.entries({ playwright, pnpm, next })) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`)
    chmodSync(path.join(bin, name), 0o755)
  }
  const { E2E_DATABASE_URL: _, ...env } = process.env
  return { ...env, PATH: `${bin}:${process.env.PATH}` }
}
const run = (playwright: string, others?: { pnpm?: string; next?: string }) => {
  const { status, stdout } = spawnSync(process.execPath, ARGS, { encoding: 'utf8', env: standIn(playwright, others) })
  return { status, stdout }
}

describe('the browser suite in parts', () => {
  it('passes when every part passes', () => {
    expect(run('exit 0')).toMatchObject({ status: 0, stdout: expect.stringContaining('part 2: passed') })
  })

  it('seeds once, and every part finds the seeded data', () => {
    const { stdout } = run(`export DATABASE_URL="$E2E_DATABASE_URL"; ${query('SELECT amount FROM seeded')}`)
    expect(stdout.match(/ran seed:users/g)).toHaveLength(1)
    expect(stdout).toContain('[1] rows [{"amount":7}]')
    expect(stdout).toContain('[2] rows [{"amount":7}]')
  })

  it('builds the cms once, and every part is told to serve that build', () => {
    const { stdout } = run('echo serves "$E2E_CMS_BUILD"')
    expect(stdout.match(/ran next build/g)).toHaveLength(1)
    const served = [...stdout.matchAll(/serves (.+)/g)].map(([, build]) => build)
    expect(served).toHaveLength(2)
    expect(new Set(served).size).toBe(1)
  })

  it.each([
    ['a seed', { pnpm: 'exit 1' }],
    ['the build of the cms', { next: 'exit 1' }],
  ])('fails and runs no test when %s fails', (_, others) => {
    const { status, stdout } = run('echo tests ran', others)
    expect(status).toBe(1)
    expect(stdout).not.toContain('tests ran')
  })

  it('fails and names the test when one part fails', () => {
    const { status, stdout } = run(`case "$E2E_PART" in *-2)
      echo '  ✘   3 [chromium] › tests/e2e/weight.e2e.spec.ts:9:1 › the chart draws (1.2s)'; exit 1;; esac`)
    expect(status).toBe(1)
    const summary = stdout.slice(stdout.indexOf('part 1:'))
    expect(summary).toMatch(/part 1: passed[\s\S]*part 2: FAILED/)
    expect(summary).toContain('✘ [chromium] › tests/e2e/weight.e2e.spec.ts:9:1 › the chart draws')
  })

  it('fails when a part dies before it runs a test', () => {
    expect(run('kill -9 $$').status).toBe(1)
  })
  // A tool that times out sends SIGTERM to the whole process group. Playwright
  // stops its dev servers on SIGINT only.
  it('lets each part stop its servers when the command is terminated', async () => {
    const env = standIn(`trap 'echo servers stopped; exit 130' INT
      echo ready; while :; do sleep 0.1; done`)
    const child = spawn(process.execPath, ARGS, { env, detached: true, stdio: ['ignore', 'pipe', 'inherit'] })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      const before = output
      output += text
      const ready = (log: string) => (log.match(/ready/g) ?? []).length === 2
      if (ready(output) && !ready(before)) process.kill(-child.pid!, 'SIGTERM')
    })
    const status = await new Promise((done) => child.on('close', done))
    expect(status).toBe(1)
    expect(output).toContain('[1] servers stopped')
    expect(output).toContain('[2] servers stopped')
  })
})
