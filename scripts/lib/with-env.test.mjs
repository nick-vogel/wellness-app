import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  childEnv,
  localEnvFile,
  localEnvSource,
  missingNames,
  outerSpawn,
  profileArgv,
  secretsDir,
  shadowedNames,
  withoutNames,
} from './with-env.mjs'

// eng-pipeline#55. This repo's local env lives in the private secrets repo,
// cloned at `~/.config/sops/envs`, as `wellness/local.env`, and the CMS reads
// it. `node scripts/with-env.mjs cms <profile>` finds it from the `name` in the
// root package.json, lays the file over `apps/cms/.env` over the shell, checks
// the names `apps/cms/.env.example` sets, and runs one fixed command per profile
// in the app's folder. These tests
// cover the half that decrypts nothing.

const HOME = '/Users/someone'
const NODE = '/opt/node/bin/node'
const REPO_ROOT = join(import.meta.dirname, '..', '..')

/** A throwaway app folder holding one gate, `scripts/gate-poll.mjs`. */
function appFolder() {
  const root = mkdtempSync(join(tmpdir(), 'with-env-'))
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'gate-poll.mjs'), '')
  return root
}

describe('secretsDir', () => {
  it('is ~/.config/sops/envs by default', () => {
    assert.equal(secretsDir({ env: {}, home: HOME }), join(HOME, '.config', 'sops', 'envs'))
  })

  it('is SOPS_ENV_DIR when it is set', () => {
    assert.equal(secretsDir({ env: { SOPS_ENV_DIR: '/srv/envs' }, home: HOME }), '/srv/envs')
  })

  it('ignores an empty SOPS_ENV_DIR', () => {
    assert.equal(secretsDir({ env: { SOPS_ENV_DIR: '' }, home: HOME }), join(HOME, '.config', 'sops', 'envs'))
  })
})

describe('localEnvFile', () => {
  // The package name, not the folder, so every lane worktree
  // (wellness-eng-pipeline-55) reads the same file.
  it('names the project folder from package.json, not from the worktree', () => {
    assert.equal(
      localEnvFile({ dir: '/srv/envs', pkgName: 'wellness' }),
      '/srv/envs/wellness/local.env',
    )
  })

  // An app's own name is scoped (`@wellness/cms`), so it can never name the folder.
  it('refuses a package name that is not a bare folder name', () => {
    for (const bad of ['', '../wellness', '@wellness/cms', 'Wellness App']) {
      assert.throws(() => localEnvFile({ dir: '/srv/envs', pkgName: bad }), /package name/)
    }
  })
})

describe('childEnv', () => {
  // The SOPS file is laid on top by `sops exec-env` itself, which sets the
  // decrypted values after the inherited ones. So the wrapper builds only the
  // two lower layers: `.env` over the shell.
  it('lays .env over the shell', () => {
    assert.deepEqual(
      childEnv({ env: { A: 'shell', B: 'shell' }, dotenv: { B: 'dotenv', C: 'dotenv' }, sopsFile: false }),
      { env: { A: 'shell', B: 'dotenv', C: 'dotenv' }, dropped: [] },
    )
  })

  it('is the shell alone when there is no .env', () => {
    assert.deepEqual(childEnv({ env: { A: 'shell' }, dotenv: null, sopsFile: true }), {
      env: { A: 'shell' },
      dropped: [],
    })
  })

  // With the SOPS file in use, a per-lane name in `.env` can only be stray: the
  // lane's own value is in its shell. The shared dev database URL stays.
  it('drops the per-lane names from .env when the SOPS file is in use, and names them', () => {
    const dotenv = { DATABASE_URL: 'postgres://x/wellness', CMS_PORT: '3001', E2E_DATABASE_URL: 'stray', A: '1' }
    assert.deepEqual(childEnv({ env: { PATH: '/bin', CMS_PORT: '3101' }, dotenv, sopsFile: true }), {
      env: { PATH: '/bin', CMS_PORT: '3101', DATABASE_URL: 'postgres://x/wellness', A: '1' },
      dropped: ['E2E_DATABASE_URL', 'CMS_PORT'],
    })
  })

  // An outside clone has one checkout and no secrets repo, and its `.env` is its
  // only source, so every name in it counts.
  it('keeps every .env name when there is no SOPS file', () => {
    assert.deepEqual(childEnv({ env: {}, dotenv: { DATABASE_URL: 'mine', CMS_PORT: '3001' }, sopsFile: false }).env, {
      DATABASE_URL: 'mine',
      CMS_PORT: '3001',
    })
  })
})

describe('withoutNames', () => {
  // With a second app, that app never holds the CMS's database URL.
  it("removes the other app's names and keeps the rest", () => {
    assert.deepEqual(
      withoutNames({ env: { PATH: '/bin', DATABASE_URL: 'x', SHARED: 'm' }, drop: ['DATABASE_URL'] }),
      { PATH: '/bin', SHARED: 'm' },
    )
  })
})

describe('localEnvSource', () => {
  /** A checkout whose package.json names `wellness`, and a secrets repo that may hold its file. */
  function setup({ withFile }) {
    const root = mkdtempSync(join(tmpdir(), 'with-env-root-'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'wellness' }))
    const dir = mkdtempSync(join(tmpdir(), 'with-env-envs-'))
    if (withFile) {
      mkdirSync(join(dir, 'wellness'))
      writeFileSync(join(dir, 'wellness', 'local.env'), '')
    }
    return { root, env: { SOPS_ENV_DIR: dir }, dir }
  }

  it("names the project's file in the secrets repo when it exists", () => {
    const { root, env, dir } = setup({ withFile: true })
    assert.deepEqual(localEnvSource({ root, env, home: HOME }), {
      file: join(dir, 'wellness', 'local.env'),
      exists: true,
    })
  })

  it('says the file is absent when the secrets repo does not hold it', () => {
    const { root, env, dir } = setup({ withFile: false })
    assert.deepEqual(localEnvSource({ root, env, home: HOME }), {
      file: join(dir, 'wellness', 'local.env'),
      exists: false,
    })
  })

  // The root package.json names the file, not `@wellness/cms`.
  it("reads the root package.json's name in the real checkout", () => {
    assert.match(localEnvSource({ root: REPO_ROOT, env: {}, home: HOME }).file, /\/wellness\/local\.env$/)
  })
})

describe('outerSpawn', () => {
  const base = {
    execPath: NODE,
    self: '/repo/scripts/with-env.mjs',
    app: 'cms',
    profile: 'test:e2e',
    args: ['tests/e2e/a.e2e.spec.ts'],
  }

  // `sops exec-env` takes one file and one command string for `/bin/sh -c`. The
  // wrapper builds the string itself, so an argument pnpm appends survives.
  it('runs the inner step inside sops exec-env when the secrets repo has the file', () => {
    assert.deepEqual(outerSpawn({ ...base, envFile: '/srv/envs/wellness/local.env' }), {
      command: 'sops',
      args: [
        'exec-env',
        '/srv/envs/wellness/local.env',
        `'${NODE}' '/repo/scripts/with-env.mjs' '--inner' 'cms' 'test:e2e' 'tests/e2e/a.e2e.spec.ts'`,
      ],
    })
  })

  // An outside clone has no secrets repo and no SOPS, and runs from `.env`.
  it('runs the inner step directly, with no sops, when there is no file', () => {
    assert.deepEqual(outerSpawn({ ...base, envFile: null }), {
      command: NODE,
      args: ['/repo/scripts/with-env.mjs', '--inner', 'cms', 'test:e2e', 'tests/e2e/a.e2e.spec.ts'],
    })
  })

  it('quotes an argument so a quote inside it cannot end the shell string', () => {
    const { args } = outerSpawn({ ...base, envFile: '/f', args: ["a'; env; '"] })
    assert.match(args[2], /'a'\\''; env; '\\'''$/)
  })
})

describe('profileArgv', () => {
  const appRoot = appFolder()
  const argvOf = (app, profile, args = ['--flag'], env = {}) =>
    profileArgv({ app, appRoot, execPath: NODE, profile, args, env })

  // The commands this repo's scripts ran before the wrapper, unchanged. By name,
  // as the `pnpm` scripts always ran them: pnpm puts the app's
  // `node_modules/.bin` on the PATH of every script it runs.
  const NEXT = ['cross-env', 'NODE_OPTIONS=--no-deprecation']
  for (const [profile, command] of [
    ['dev', [...NEXT, 'next', 'dev', '-p', '3001']],
    [
      'test:e2e',
      ['cross-env', 'NODE_OPTIONS=--no-deprecation --import=tsx/esm', 'playwright', 'test', '--config=playwright.config.ts'],
    ],
    ['build', ['cross-env', 'NODE_OPTIONS=--no-deprecation --max-old-space-size=8000', 'next', 'build']],
    ['start', [...NEXT, 'next', 'start']],
    ['generate:importmap', [...NEXT, 'payload', 'generate:importmap']],
    ['migrate:create', [...NEXT, 'payload', 'migrate:create']],
    ['generate:types', [...NEXT, 'payload', 'generate:types']],
  ]) {
    it(`runs \`${command.join(' ')}\` for cms ${profile}, with the arguments pnpm appends`, () => {
      assert.deepEqual(argvOf('cms', profile), [...command, '--flag'])
    })
  }

  // `${CMS_PORT:-3001}` before the wrapper: a lane sets its own port in its shell.
  it("serves dev on the lane's CMS_PORT, and on 3001 when it is unset or empty", () => {
    assert.deepEqual(argvOf('cms', 'dev', [], { CMS_PORT: '3101' }).slice(-2), ['-p', '3101'])
    assert.deepEqual(argvOf('cms', 'dev', [], { CMS_PORT: '' }).slice(-2), ['-p', '3001'])
    assert.deepEqual(argvOf('cms', 'dev', []).slice(-2), ['-p', '3001'])
  })

  it("runs a gate in the app's scripts/ by its bare name, with its own flags", () => {
    assert.deepEqual(argvOf('cms', 'gate', ['gate-poll', '--fast']), [
      NODE,
      join(appRoot, 'scripts', 'gate-poll.mjs'),
      '--fast',
    ])
  })

  // The child holds every decrypted value, so a gate is a `scripts/gate-*.mjs`
  // file or nothing, as in eng-pipeline#51.
  it('refuses a gate that is not a scripts/gate-*.mjs file', () => {
    assert.throws(() => argvOf('cms', 'gate', ['env']), /not a gate/)
  })

  // The wrapper runs a fixed command per profile. A command of the caller's
  // choosing, such as `env`, would print every decrypted value.
  it('refuses a profile it does not know', () => {
    assert.throws(() => argvOf('cms', 'env', []), /not a profile of cms/)
  })

  // `test:int` takes its values from `test.env` and runs bare, in CI too. The
  // operator scripts run bare against prod. Neither is a profile.
  it('has no profile for test:int or the operator scripts', () => {
    for (const profile of ['test:int', 'test:unit', 'enroll', 'seed:users', 'migrate', 'payload']) {
      assert.throws(() => argvOf('cms', profile, []), /not a profile of cms/)
    }
  })

  it('refuses an app it does not know, the site included', () => {
    assert.throws(() => argvOf('legacy', 'dev', []), /not an app/)
    assert.throws(() => argvOf('site', 'dev', []), /not an app/)
  })
})

describe('missingNames', () => {
  it('lists the expected names the environment lacks', () => {
    assert.deepEqual(missingNames({ expected: ['A', 'B', 'C'], env: { A: '1', C: '' } }), ['B'])
  })

  // An empty value is a value: a name set to nothing is a choice, not a gap.
  it('counts an empty value as present', () => {
    assert.deepEqual(missingNames({ expected: ['PAYLOAD_SECRET'], env: { PAYLOAD_SECRET: '' } }), [])
  })
})

describe('shadowedNames', () => {
  // A stray `.env` in Alex's checkout never wins over the SOPS file, and the
  // wrapper says so by name when the two disagree.
  it('names each .env value the environment no longer holds', () => {
    assert.deepEqual(shadowedNames({ dotenv: { A: 'old', B: 'same' }, env: { A: 'new', B: 'same' } }), ['A'])
  })

  it('is empty with no .env', () => {
    assert.deepEqual(shadowedNames({ dotenv: null, env: { A: '1' } }), [])
  })

  // The shared dev database URL is an ordinary name: a stray one in `.env` is
  // shadowed and named like any other.
  it('names a shadowed database URL like any other', () => {
    assert.deepEqual(
      shadowedNames({ dotenv: { DATABASE_URL: 'stray', A: 'same' }, env: { DATABASE_URL: 'sops', A: 'same' } }),
      ['DATABASE_URL'],
    )
  })

  // The outer step left the per-lane names out of `.env` on purpose, and named
  // them there. They are not shadowed by the SOPS file.
  it('skips a per-lane name', () => {
    assert.deepEqual(shadowedNames({ dotenv: { CMS_PORT: '3001', A: 'old' }, env: { CMS_PORT: '3101', A: 'new' } }), [
      'A',
    ])
  })

  // The inner step drops the other app's names on purpose. Gone for that
  // reason, they are not shadowed, and the wrapper does not say they are.
  it('skips a name the inner step dropped on purpose', () => {
    assert.deepEqual(shadowedNames({ dotenv: { SITE_URL: 'x', A: 'old' }, env: { A: 'new' }, ignore: ['SITE_URL'] }), [
      'A',
    ])
  })
})

// Which script runs which profile is pinned in `local-env.test.mjs`.
describe('the app package.json files', () => {
  const scriptsOf = (app) => JSON.parse(readFileSync(join(REPO_ROOT, 'apps', app, 'package.json'), 'utf8')).scripts

  for (const app of ['cms', 'site']) {
    // The encrypted files live in the secrets repo, so a script that names
    // `sops` or `secrets/` would fail in every checkout.
    it(`runs no ${app} script through sops directly`, () => {
      assert.deepEqual(
        Object.entries(scriptsOf(app)).filter(([, line]) => /\bsops\b|secrets\//.test(line)),
        [],
      )
    })
  }
})
