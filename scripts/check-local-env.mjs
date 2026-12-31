#!/usr/bin/env node
// `pnpm env:check`, from the repo root: does the local env deliver what each app
// expects? eng-pipeline#55. whole-christianity's `scripts/check-local-env.mjs` is
// its twin, and Riverbed's is the original.
//
// It audits what each app's `pnpm dev` would start from: this project's
// `local.env` in the secrets repo (`~/.config/sops/envs/wellness/local.env`,
// see `scripts/lib/with-env.mjs`) over the app's `.env`, or the app's `.env` alone
// when there is no secrets repo. It asks three things, and prints names only,
// never a value:
//
//   1. Every name `apps/cms/.env.example` sets arrives, less the per-lane ones.
//   2. No per-lane name arrives from the source. A lane's e2e database, its two
//      ports and the two origins come from its own shell (`.lane-env`); one in
//      the file would beat that shell in every lane.
//   3. No value arrives wrapped in quotes, which SOPS keeps as part of the value.
//   4. The SOPS file holds no name that no `.env.example` sets.
//
// Riverbed also checks that the lane derives its own database. A wellness lane
// shares the dev database, and its e2e database is a shell value the wrapper
// passes through untouched, so question 2 is the check that matters here.
//
// HOW IT KNOWS A NAME CAME FROM THE SOURCE. It runs itself once per app, inside
// `sops exec-env` (or with the app's `.env` laid over), from an environment with
// every expected and per-lane name removed. Whatever of those the child sees, the
// source put there, and any name the child holds that it did not start with came
// from the SOPS file. The child prints a JSON verdict, names only, and this
// process formats it.
//
// The decrypt is a `sops exec-env` this script spawns. An agent runs
// `pnpm env:check`; it never types `sops`.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

import {
  APPS,
  allExpected,
  appDir,
  auditLocalEnv,
  formatAudit,
  formatStray,
  interpretChild,
  readExpected,
  scrubbedEnv,
  strayNames,
} from './lib/local-env.mjs'
import { runFromRepoRoot } from './lib/repo-root.mjs'
import { shellQuote } from './lib/shell-quote.mjs'
import { childEnv, localEnvSource } from './lib/with-env.mjs'

const root = runFromRepoRoot()
const SELF = fileURLToPath(import.meta.url)
const expected = readExpected(root)
const everyName = allExpected(expected)

const reportAt = process.argv.indexOf('--report')
if (reportAt !== -1) {
  // THE CHILD, inside `sops exec-env`. stdout carries the verdict and nothing else.
  const app = process.argv[reportAt + 1]
  const audit = auditLocalEnv({ expected: expected[app], env: process.env })
  process.stdout.write(JSON.stringify({ audit, names: Object.keys(process.env) }))
  process.exit(0)
}

const { file, exists } = localEnvSource({ root, env: process.env, home: homedir() })
let ok = true
let stray = null

for (const app of Object.keys(APPS)) {
  // The child starts the way the app's `pnpm dev` does: the app's `.env` over the
  // scrubbed shell, and the SOPS file on top.
  const dotenvPath = join(appDir({ root, app }), '.env')
  const dotenv = existsSync(dotenvPath) ? parseEnv(readFileSync(dotenvPath, 'utf8')) : null
  const { env: childStart } = childEnv({ env: scrubbedEnv({ env: process.env, expected: everyName }), dotenv, sopsFile: exists })
  const reportArgv = [process.execPath, SELF, '--report', app]
  const spawnOptions = { cwd: root, env: childStart, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
  const dotenvLabel = join(APPS[app], '.env')

  let source
  let run
  if (exists) {
    source = dotenv ? `${file} over ${dotenvLabel}` : file
    run = spawnSync('sops', ['exec-env', file, reportArgv.map(shellQuote).join(' ')], spawnOptions)
  } else if (dotenv) {
    source = dotenvLabel
    run = spawnSync(reportArgv[0], reportArgv.slice(1), spawnOptions)
  } else {
    console.error(`FAIL: there is no ${file} and no ${dotenvLabel} in ${root}.`)
    ok = false
    continue
  }

  const { verdict, failure } = interpretChild(run)
  if (failure) {
    console.error(failure)
    ok = false
    continue
  }
  console.log(formatAudit(verdict.audit, source, join(APPS[app], '.env.example')))
  if (!verdict.audit.ok) ok = false
  // The stray names are a fact about the SOPS file, the same for every app, so
  // the first run answers it.
  if (exists && stray === null) {
    stray = strayNames({ childNames: verdict.names, startNames: Object.keys(childStart), expected: everyName })
  }
}

const strayReport = stray === null ? null : formatStray(stray, file)
if (strayReport) {
  console.log(strayReport)
  ok = false
}
process.exit(ok ? 0 : 1)
