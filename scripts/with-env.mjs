#!/usr/bin/env node
// `node ../../scripts/with-env.mjs <app> <profile> [args]`, from an app's
// package.json: run one of that app's fixed commands with the local env, from
// the secrets repo when it is there and from the app's `.env` when it is not.
// The scripts that run through it, and the ones that stay bare, are listed in
// AGENTS.md under "Environment variables". `scripts/lib/with-env.mjs` says where
// the values come from, in which order, and why it runs fixed commands only
// (eng-pipeline#55).
//
// TWO STEPS. The outer step holds no decrypted value: it lays the app's `.env`
// over the shell and spawns the inner step, inside `sops exec-env` when the
// secrets repo holds this project's `local.env`. The inner step drops any other
// app's names (with one app, none), checks the app's names, then runs the profile's command in the
// app's folder. Neither step prints a value.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

import { APPS, appDir, foreignNames, readExpected } from './lib/local-env.mjs'
import { runFromRepoRoot } from './lib/repo-root.mjs'
import { runChild } from './lib/run-child.mjs'
import {
  childEnv,
  localEnvSource,
  missingNames,
  outerSpawn,
  profileArgv,
  shadowedNames,
  withoutNames,
} from './lib/with-env.mjs'

const root = runFromRepoRoot()
const SELF = fileURLToPath(import.meta.url)
const argv = process.argv.slice(2)
const inner = argv[0] === '--inner'
const [app = '', profile = '', ...args] = inner ? argv.slice(1) : argv

let command
let appRoot
try {
  appRoot = appDir({ root, app })
  command = profileArgv({ app, appRoot, execPath: process.execPath, profile, args, env: process.env })
} catch (error) {
  console.error(`with-env: ${error.message}`)
  process.exit(2)
}

const example = join(APPS[app], '.env.example')
const dotenvPath = join(appRoot, '.env')
const readDotenv = () => (existsSync(dotenvPath) ? parseEnv(readFileSync(dotenvPath, 'utf8')) : null)

const run = (childCommand, childArgs, env) => {
  const hint =
    childCommand === 'sops' ? 'Is it installed? With no secrets repo, a .env from .env.example is enough.' : ''
  runChild({ command: childCommand, args: childArgs, cwd: appRoot, env, name: 'with-env', hint })
}

if (inner) {
  // THE INNER STEP: every value has arrived. Names only from here on.
  const expected = readExpected(root)
  const foreign = foreignNames({ expected, app })
  const env = withoutNames({ env: process.env, drop: foreign })
  const missing = missingNames({ expected: expected[app], env })
  if (missing.length > 0) {
    console.error(`with-env: FAIL: these names from ${example} have no value (an empty value is fine):`)
    for (const name of missing) console.error(`  ${name}`)
    console.error(
      `  Add them to the secrets repo file (sops edit, from its root), or to ${join(APPS[app], '.env')} with no secrets repo.`,
    )
    process.exit(1)
  }
  const shadowed = shadowedNames({ dotenv: readDotenv(), env, ignore: foreign })
  if (shadowed.length > 0) console.error(`with-env: the secrets repo file wins over .env for ${shadowed.join(', ')}`)
  run(command[0], command.slice(1), env)
} else {
  // THE OUTER STEP: no decrypted value here.
  const source = localEnvSource({ root, env: process.env, home: homedir() })
  const envFile = source.exists ? source.file : null
  const dotenv = readDotenv()
  if (envFile === null) {
    console.error(
      `with-env: no ${source.file}, so the values come from ${dotenv ? join(APPS[app], '.env') : 'the shell alone'}.`,
    )
  }
  const layered = childEnv({ env: process.env, dotenv, sopsFile: envFile !== null })
  if (layered.dropped.length > 0) {
    console.error(`with-env: left out of .env, because they are per-lane: ${layered.dropped.join(', ')}`)
  }
  const plan = outerSpawn({ envFile, execPath: process.execPath, self: SELF, app, profile, args })
  run(plan.command, plan.args, layered.env)
}
