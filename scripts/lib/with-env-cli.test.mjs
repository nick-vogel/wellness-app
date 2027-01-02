import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { allExpected, readExpected } from './local-env.mjs'

// eng-pipeline#55. The paths of `node scripts/with-env.mjs` where it refuses or
// cannot start, run for real. None of them reaches a profile's command, and none
// decrypts anything: each one stops before `sops` runs, or finds no `sops`.

const REPO_ROOT = join(import.meta.dirname, '..', '..')
const WRAPPER = join(REPO_ROOT, 'scripts', 'with-env.mjs')
const EVERY_NAME = allExpected(readExpected(REPO_ROOT))

/** A PATH that holds this node and nothing else, so `sops` cannot be found. */
function nodeOnlyPath() {
  const dir = mkdtempSync(join(tmpdir(), 'with-env-path-'))
  symlinkSync(process.execPath, join(dir, 'node'))
  return dir
}

/** The shell's environment with every name `apps/cms/.env.example` sets taken out. */
function shellWithoutExpected(extra) {
  const env = { ...process.env, ...extra }
  for (const name of EVERY_NAME) delete env[name]
  return env
}

const CHECK = join(REPO_ROOT, 'scripts', 'check-local-env.mjs')
const cmsDotenv = existsSync(join(REPO_ROOT, 'apps', 'cms', '.env'))

const wrapper = (args, env) =>
  spawnSync(process.execPath, [WRAPPER, ...args], { cwd: join(REPO_ROOT, 'apps', 'cms'), env, encoding: 'utf8' })

describe('with-env, where it stops', () => {
  it('refuses an unknown profile with exit 2, before it looks for any value', () => {
    const run = wrapper(['cms', 'env'], process.env)
    assert.equal(run.status, 2)
    assert.match(run.stderr, /"env" is not a profile of cms/)
  })

  it('refuses an unknown app with exit 2', () => {
    const run = wrapper(['legacy', 'dev'], process.env)
    assert.equal(run.status, 2)
    assert.match(run.stderr, /"legacy" is not an app/)
  })

  // An outside clone that has not made its `.env` yet: no secrets repo, no
  // `.env`, and nothing in the shell. The inner step's name check is the backstop.
  it(
    'fails with exit 1 and names the missing names when there is no source at all',
    { skip: existsSync(join(REPO_ROOT, 'apps', 'cms', '.env')) && 'apps/cms/.env exists in this checkout' },
    () => {
      const run = wrapper(
        ['cms', 'test:e2e'],
        shellWithoutExpected({ SOPS_ENV_DIR: mkdtempSync(join(tmpdir(), 'no-envs-')) }),
      )
      assert.equal(run.status, 1)
      assert.match(run.stderr, /no .*wellness\/local\.env, so the values come from the shell alone/)
      assert.match(run.stderr, /FAIL: these names from apps\/cms\/\.env\.example have no value/)
      assert.ok(run.stderr.includes('  PAYLOAD_SECRET'))
      assert.ok(run.stderr.includes('  DATABASE_URL'))
      // A per-lane name is the lane's shell's to set, never a missing name.
      assert.ok(!run.stderr.includes('  CMS_PORT'))
    },
  )

  // The secrets repo holds the file, but this machine has no `sops`.
  it('fails with exit 1 and a hint when the secrets repo has the file and sops is missing', () => {
    const envs = mkdtempSync(join(tmpdir(), 'envs-'))
    mkdirSync(join(envs, 'wellness'))
    writeFileSync(join(envs, 'wellness', 'local.env'), '')
    const run = wrapper(['cms', 'test:e2e'], { ...process.env, SOPS_ENV_DIR: envs, PATH: nodeOnlyPath() })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /with-env: could not run sops \(ENOENT\)\. Is it installed\?/)
  })
})

// `pnpm env:check` with neither source: no secrets repo and no `apps/cms/.env`.
// It says so and fails, before any `sops` would run. It starts in another folder,
// as a script called by its absolute path does, and still has to read this checkout.
describe('env:check, where it stops', () => {
  it(
    'reads this checkout from another folder, and fails with exit 1 when there is no SOPS file and no .env',
    { skip: cmsDotenv && 'apps/cms/.env exists in this checkout' },
    () => {
      const run = spawnSync(process.execPath, [CHECK], {
        cwd: mkdtempSync(join(tmpdir(), 'elsewhere-')),
        env: shellWithoutExpected({ SOPS_ENV_DIR: mkdtempSync(join(tmpdir(), 'no-envs-')), PATH: nodeOnlyPath() }),
        encoding: 'utf8',
      })
      assert.equal(run.status, 1)
      assert.match(run.stderr, /FAIL: there is no .*wellness\/local\.env and no apps\/cms\/\.env/)
    },
  )
})
