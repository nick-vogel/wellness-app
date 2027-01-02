import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  APPS,
  PER_LANE_NAMES,
  appDir,
  auditLocalEnv,
  exampleNames,
  expectedNames,
  foreignNames,
  formatAudit,
  formatStray,
  interpretChild,
  readExpected,
  scrubbedEnv,
  strayNames,
} from './local-env.mjs'

// eng-pipeline#55. `pnpm env:check` decrypts this project's `local.env` from the
// secrets repo (or lays `apps/cms/.env` over) into a child, once per app, and
// reports which names arrived. These tests pin the pure half: which names each
// app expects, which ones the file must never hold, and that the report carries
// names and never a value. The decrypting half needs the `dev` key, so it runs on
// Alex's Mac and never in CI.

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const EXPECTED = readExpected(REPO_ROOT)

describe('exampleNames', () => {
  it('reads every name set on its own line', () => {
    assert.deepEqual(exampleNames('A=1\nB=\nC=x=y\n'), ['A', 'B', 'C'])
  })

  // `# SITE_URL=` documents an optional name, and nobody reaches it by forgetting a file.
  it('skips a commented name', () => {
    assert.deepEqual(exampleNames('# A=1\n#B=\n  # C=x\nD=1\n'), ['D'])
  })

  it('skips blank lines and prose', () => {
    assert.deepEqual(exampleNames('\n# ---- Database ----\nnot a line\nA=1\n'), ['A'])
  })
})

describe('appDir', () => {
  it('names the CMS folder under the repo root', () => {
    assert.equal(appDir({ root: '/repo', app: 'cms' }), '/repo/apps/cms')
  })

  // The site reads no value the secrets repo holds, so its scripts stay bare and
  // it is not an app of the wrapper.
  it('refuses a folder that is not an app of the wrapper', () => {
    assert.throws(() => appDir({ root: '/repo', app: 'site' }), /not an app/)
    assert.throws(() => appDir({ root: '/repo', app: '../cms' }), /not an app/)
  })
})

describe('the real apps/cms/.env.example', () => {
  // Anti-vacuity: the real file has to yield the names the CMS reads, or every
  // check below passes against an empty list. These are the names
  // `wellness/local.env` was made with (the secrets repo at fafab18).
  it('names everything the CMS reads from the local env', () => {
    assert.deepEqual([...EXPECTED.cms].sort(), ['DATABASE_URL', 'PAYLOAD_SECRET'])
  })

  // The scaffold's example named a MongoDB URL. A clone that copied it got a
  // Postgres adapter pointed at Mongo, so the example names the compose database.
  it('points a clone at the compose Postgres on 5433', () => {
    const text = readFileSync(join(REPO_ROOT, APPS.cms, '.env.example'), 'utf8')
    assert.match(text, /^DATABASE_URL=postgresql:\/\/wellness:wellness@localhost:5433\/wellness$/m)
  })

  // The per-lane names are documented there, commented, so a clone that copies
  // the file never sets one.
  it('sets no per-lane name', () => {
    const text = readFileSync(join(REPO_ROOT, APPS.cms, '.env.example'), 'utf8')
    assert.deepEqual(exampleNames(text).filter((name) => PER_LANE_NAMES.includes(name)), [])
  })
})

describe('foreignNames', () => {
  // With a second app, each app gets only its own names from the one file.
  it('names what the other app reads and this one does not', () => {
    const expected = { cms: ['DATABASE_URL', 'SHARED'], site: ['PAYLOAD_URL', 'SHARED'] }
    assert.deepEqual(foreignNames({ expected, app: 'cms' }), ['PAYLOAD_URL'])
    assert.deepEqual(foreignNames({ expected, app: 'site' }), ['DATABASE_URL'])
  })

})

describe('expectedNames', () => {
  // A lane gets its own e2e database and ports from its shell (`.lane-env`), and
  // the two origins are built from the ports. The dev database is shared, so
  // `DATABASE_URL` is not one of them.
  it('names the e2e database, the two ports and the two origins as per-lane', () => {
    assert.deepEqual(
      [...PER_LANE_NAMES].sort(),
      ['CMS_PORT', 'E2E_DATABASE_URL', 'PUBLIC_CMS_URL', 'PUBLIC_SITE_URL', 'SITE_PORT'],
    )
    assert.ok(!PER_LANE_NAMES.includes('DATABASE_URL'))
  })

  it('leaves a per-lane name out of what the local env must deliver', () => {
    assert.deepEqual(expectedNames('DATABASE_URL=x\nCMS_PORT=3101\nPAYLOAD_SECRET=\n'), [
      'DATABASE_URL',
      'PAYLOAD_SECRET',
    ])
  })
})

describe('auditLocalEnv', () => {
  const expected = ['A', 'B']

  // An empty value still counts: a name set to nothing is a choice, not a gap.
  it('passes when every expected name arrived, an empty one too', () => {
    const audit = auditLocalEnv({ expected, env: { A: '1', B: '' } })
    assert.deepEqual(audit, { ok: true, expectedCount: 2, missing: [], laneNames: [], quoted: [] })
  })

  it('fails on a missing name, and names it', () => {
    const audit = auditLocalEnv({ expected, env: { A: '1' } })
    assert.equal(audit.ok, false)
    assert.deepEqual(audit.missing, ['B'])
  })

  // A per-lane name in the file would beat every lane's shell, so the audit fails on it.
  it('fails on a per-lane name that arrived from the file, and names it', () => {
    const audit = auditLocalEnv({ expected, env: { A: '1', B: '2', E2E_DATABASE_URL: 'postgres://x/y' } })
    assert.equal(audit.ok, false)
    assert.deepEqual(audit.laneNames, ['E2E_DATABASE_URL'])
  })

  // The dev database is shared by every lane, so the file may hold it.
  it('does not call the shared dev database URL a lane name', () => {
    const audit = auditLocalEnv({ expected, env: { A: '1', B: '2', DATABASE_URL: 'postgres://x/y' } })
    assert.equal(audit.ok, true)
    assert.deepEqual(audit.laneNames, [])
  })

  // SOPS gives quotes no special handling, so `PAYLOAD_SECRET="abc"` arrives with
  // the quotes as part of the value. dotenv used to strip them, so a file made from
  // an old `.env` can change a value without anyone seeing it.
  it('fails on a value wrapped in quotes, and names it', () => {
    const audit = auditLocalEnv({ expected, env: { A: '"1"', B: "'2'" } })
    assert.equal(audit.ok, false)
    assert.deepEqual(audit.quoted, ['A', 'B'])
  })

  it('does not call a value with one inner quote a quoted value', () => {
    assert.deepEqual(auditLocalEnv({ expected, env: { A: 'Whole <"x">', B: '"' } }).quoted, [])
  })
})

describe('strayNames', () => {
  const startNames = ['PATH', 'HOME']
  const expected = ['DATABASE_URL']

  // SOPS keeps an old `; DATABASE_URL=` line from an app's `.env` as a name of
  // its own. `sh` passes such a name through, and nothing reads it.
  it('names what the child holds that it did not start with and no app expects', () => {
    const childNames = ['PATH', 'HOME', 'DATABASE_URL', '; DATABASE_URL', 'OLD_NAME']
    assert.deepEqual(strayNames({ childNames, startNames, expected }), ['; DATABASE_URL', 'OLD_NAME'])
  })

  // `/bin/sh -c` runs the `sops exec-env` string and adds its own names.
  it("ignores the shell's own names", () => {
    const childNames = ['PATH', 'HOME', 'PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING', 'DATABASE_URL']
    assert.deepEqual(strayNames({ childNames, startNames, expected }), [])
  })
})

describe('formatAudit', () => {
  const SECRET = 'do-not-print-this-value'

  it('prints names and never a value', () => {
    const audit = auditLocalEnv({
      expected: ['QUOTED_NAME', 'MISSING_NAME', 'PLAIN_NAME'],
      env: { QUOTED_NAME: `"${SECRET}"`, PLAIN_NAME: SECRET },
    })
    const text = formatAudit(audit)
    assert.ok(text.includes('QUOTED_NAME'))
    assert.ok(text.includes('MISSING_NAME'))
    assert.ok(!text.includes(SECRET))
  })

  it("says PASS only on a passing audit, and names the app's example", () => {
    const pass = auditLocalEnv({ expected: ['A'], env: { A: '1' } })
    assert.match(
      formatAudit(pass, 'wellness/local.env', 'apps/cms/.env.example'),
      /^PASS: wellness\/local.env delivers all 1 names from apps\/cms\/\.env\.example$/m,
    )
    const fail = auditLocalEnv({ expected: ['A'], env: {} })
    assert.doesNotMatch(formatAudit(fail), /^PASS/m)
  })
})

describe('formatStray', () => {
  it('is null with no stray name', () => {
    assert.equal(formatStray([], 'f'), null)
  })

  // A stray name can hold spaces or a `;`, so each one is quoted.
  it('fails and quotes each stray name', () => {
    const text = formatStray(['; DATABASE_URL'], 'wellness/local.env')
    assert.match(text, /^FAIL: wellness\/local.env holds names that no app's .env.example sets:/)
    assert.ok(text.includes('"; DATABASE_URL"'))
  })
})

describe('scrubbedEnv', () => {
  // The decrypting child starts from this, so any expected name it reports can
  // only have come from the file. Without the scrub, a PAYLOAD_SECRET exported in
  // the shell would hide a file that lacks one.
  it('removes every expected name', () => {
    const env = scrubbedEnv({
      env: { PATH: '/bin', HOME: '/h', PAYLOAD_SECRET: 'x', DATABASE_URL: 'y' },
      expected: ['PAYLOAD_SECRET', 'DATABASE_URL'],
    })
    assert.deepEqual(env, { PATH: '/bin', HOME: '/h' })
  })

  // A lane's own CMS_PORT in the shell must not hide a file that holds one.
  it('removes every per-lane name too', () => {
    const env = scrubbedEnv({ env: { PATH: '/bin', CMS_PORT: '3101', E2E_DATABASE_URL: 'z' }, expected: [] })
    assert.deepEqual(env, { PATH: '/bin' })
  })

  // The `dev` key lives in the SOPS default key file, so the child needs HOME to
  // find it. Anything that names a key is kept for the same reason.
  it('keeps what SOPS needs to find a key', () => {
    const env = scrubbedEnv({
      env: { HOME: '/h', SOPS_AGE_KEY_FILE: '/k', XDG_CONFIG_HOME: '/c' },
      expected: [],
    })
    assert.deepEqual(env, { HOME: '/h', SOPS_AGE_KEY_FILE: '/k', XDG_CONFIG_HOME: '/c' })
  })
})

describe('the scripts that need values run through the env wrapper', () => {
  const scriptsOf = (app) => JSON.parse(readFileSync(join(REPO_ROOT, 'apps', app, 'package.json'), 'utf8')).scripts
  const wrapper = (profile) => `node ../../scripts/with-env.mjs cms ${profile}`
  const wrapped = (app, name) => scriptsOf(app)[name]?.includes('scripts/with-env.mjs') ?? false

  for (const [name, profile] of [
    ['dev', 'dev'],
    ['test:e2e', 'test:e2e'],
    ['test:e2e:full', 'test:e2e:full'],
    ['build:local', 'build'],
    ['start:local', 'start'],
    ['generate:importmap', 'generate:importmap'],
    ['migrate:create', 'migrate:create'],
    ['gate', 'gate'],
  ]) {
    it(`runs \`pnpm ${name}\` in apps/cms through the ${profile} profile`, () => {
      assert.equal(scriptsOf('cms')[name], wrapper(profile))
    })
  }

  it('runs `pnpm devsafe` through the dev profile after it clears .next', () => {
    assert.equal(scriptsOf('cms').devsafe, `rm -rf .next && ${wrapper('dev')}`)
  })

  it('runs `pnpm generate:types` through its profile, then copies the types to the package', () => {
    assert.equal(
      scriptsOf('cms')['generate:types'],
      `${wrapper('generate:types')} && cp src/payload-types.ts ../../packages/types/payload-types.d.ts`,
    )
  })

  // CI holds no age key and runs `lint`, `typecheck`, `test:unit` and `test:int`
  // bare; `test:int` takes its database and secret from `test.env`. Its migrate
  // check and the prod migrate job run `pnpm payload migrate` with the job env. The Docker
  // image runs `pnpm build` and `pnpm start` with the build-time values and the
  // Dokploy env, and ships no wrapper. The operator scripts run against prod with
  // a prod DATABASE_URL in the shell, which the SOPS file would replace. So those
  // stay bare. The contrast with `dev` is what makes this a rule, not a snapshot.
  it('wraps `pnpm dev` and leaves the CI, image and operator scripts of the CMS bare', () => {
    const bare = [
      'build',
      'start',
      'payload',
      'lint',
      'typecheck',
      'test:unit',
      'test:int',
      'seed:users',
      'enroll',
      'seed:nutrition',
      'backfill:grams',
      'verify:nutrition',
      'seed:workouts',
      'verify:workouts',
    ]
    assert.deepEqual(
      ['dev', ...bare].map((n) => wrapped('cms', n)),
      [true, ...bare.map(() => false)],
    )
  })

  // Only the wrapper decrypts. An outside clone and CI have no secrets repo.
  it('calls sops from no script of either app', () => {
    for (const app of ['cms', 'site']) {
      assert.deepEqual(
        Object.entries(scriptsOf(app)).filter(([, line]) => /\bsops\b|secrets\//.test(line)),
        [],
      )
    }
  })

  // The site reads no value the secrets repo holds.
  it('leaves every site script bare', () => {
    assert.deepEqual(
      Object.keys(scriptsOf('site')).filter((n) => wrapped('site', n)),
      [],
    )
  })
})

// THE E2E SERVER MUST NOT RUN THROUGH THE WRAPPER. Playwright points the CMS
// server at the e2e database through its env. A wrapped server would take the
// SOPS file's dev DATABASE_URL, which `sops exec-env` sets after the inherited
// env, and the suite would serve and mutate the dev database.
describe('the e2e CMS server', () => {
  const config = readFileSync(join(REPO_ROOT, 'apps', 'cms', 'playwright.config.ts'), 'utf8')
  const commands = [...config.matchAll(/^\s*command:\s*(.+?),?$/gm)].map((m) => m[1])

  it('finds the two webServer commands at all', () => {
    assert.equal(commands.length, 2)
  })

  it('runs the bare next start or next dev on the lane port', () => {
    assert.equal(
      commands[0],
      "`cross-env NODE_OPTIONS=--no-deprecation next ${process.env.E2E_CMS_BUILD ? 'start' : 'dev'} -p ${CMS_PORT}`",
    )
  })

  it('runs no webServer through a wrapped CMS script', () => {
    for (const command of commands) {
      assert.doesNotMatch(command, /with-env|pnpm (run )?(dev|start:local)/)
    }
  })
})

describe('interpretChild', () => {
  const SECRET = 'do-not-print-this-value'

  it('reads the verdict the child printed', () => {
    assert.deepEqual(interpretChild({ status: 0, stdout: '{"audit":{"ok":true}}' }), {
      verdict: { audit: { ok: true } },
    })
  })

  // sops missing from PATH: the cause surfaces as the spawn error's own code.
  it('names the spawn error when sops cannot run', () => {
    const run = { error: Object.assign(new Error('spawn sops ENOENT'), { code: 'ENOENT' }), status: null }
    assert.match(interpretChild(run).failure, /could not run sops \(ENOENT\)/)
  })

  // No key, or a file sops cannot decrypt: sops has said why on stderr already,
  // and the exit status is carried through so it is not reported as a pass.
  it('carries the sops exit status when the decrypt fails', () => {
    assert.match(interpretChild({ status: 128, stdout: '' }).failure, /exited 128/)
  })

  it('never echoes a child that printed something other than its verdict', () => {
    const result = interpretChild({ status: 0, stdout: `PAYLOAD_SECRET=${SECRET}` })
    assert.match(result.failure, /other than its verdict/)
    assert.ok(!JSON.stringify(result).includes(SECRET))
  })
})
