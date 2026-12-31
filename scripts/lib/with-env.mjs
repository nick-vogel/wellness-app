// The pieces of `node scripts/with-env.mjs <app> <profile> [args]`, separated
// from the spawn so they can be tested without decrypting anything
// (eng-pipeline#55). whole-christianity's `scripts/lib/with-env.mjs` is its twin,
// and Riverbed's is the original, so a fix belongs in all three.
//
// WHERE THE VALUES COME FROM. This repo's encrypted env files live in the private
// secrets repo, cloned at `~/.config/sops/envs` (`SOPS_ENV_DIR` overrides it), in
// a folder named after the `name` in the ROOT package.json: `wellness/local.env`.
// The name, not the worktree folder, so every lane worktree reads the same file.
//
// THE ORDER, highest first: that SOPS file, then the app's `.env`, then the
// shell. The wrapper lays `apps/<app>/.env` over the shell itself, then runs its
// inner step inside `sops exec-env`, which sets the decrypted values after the
// inherited ones. So a stray `.env` never wins over the SOPS file. With the SOPS
// file in use, the per-lane names (`local-env.mjs`) are dropped from `.env`: the
// file never holds them, so in `.env` they can only be stray, and the lane's own
// values come from its shell. An outside clone has no secrets repo and runs from
// `apps/cms/.env` copied from its `.env.example`, every name of it, with no SOPS
// installed.
//
// THE INNER STEP drops the other apps' names (`foreignNames` in
// `local-env.mjs`; with one app there are none), checks that every name the
// app's `.env.example` sets has arrived, less the per-lane ones, and names each
// missing one without its value. Then it runs the profile's fixed command in the
// app's folder.
//
// IT RUNS FIXED COMMANDS ONLY. The inner step holds every decrypted value, so it
// runs one command per profile, with the arguments pnpm appends, and a gate is a
// `scripts/gate-*.mjs` file or nothing. A command of the caller's choosing, such
// as `env`, would print them all.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { gateArgv } from './gate-launch.mjs'
import { APPS, PER_LANE_NAMES } from './local-env.mjs'
import { shellQuote } from './shell-quote.mjs'

const PACKAGE_NAME = /^[a-z0-9][a-z0-9._-]*$/

/** The secrets repo checkout: `SOPS_ENV_DIR`, or `~/.config/sops/envs`. */
export function secretsDir({ env = process.env, home }) {
  return env.SOPS_ENV_DIR || join(home, '.config', 'sops', 'envs')
}

/** This project's local file in the secrets repo. Throws on a package name that is not a bare folder name. */
export function localEnvFile({ dir, pkgName }) {
  if (!PACKAGE_NAME.test(pkgName ?? '')) {
    throw new Error(`the package name ${JSON.stringify(pkgName)} is not a bare folder name in the secrets repo.`)
  }
  return join(dir, pkgName, 'local.env')
}

/**
 * This checkout's local file in the secrets repo, named from the `name` in the
 * root package.json: `{ file, exists }`.
 */
export function localEnvSource({ root, env = process.env, home }) {
  const pkgName = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name
  const file = localEnvFile({ dir: secretsDir({ env, home }), pkgName })
  return { file, exists: existsSync(file) }
}

/**
 * The environment the inner step starts from, before SOPS: `.env` over the
 * shell. With the SOPS file in use (`sopsFile`), the per-lane names are left out
 * of `.env` and returned in `dropped`, so a stray one never beats the derived
 * per-worktree value. A per-lane name typed in the shell still gets through.
 */
export function childEnv({ env, dotenv, sopsFile }) {
  const layer = { ...(dotenv ?? {}) }
  const dropped = []
  if (sopsFile) {
    for (const name of PER_LANE_NAMES) {
      if (Object.hasOwn(layer, name)) {
        dropped.push(name)
        delete layer[name]
      }
    }
  }
  return { env: { ...env, ...layer }, dropped }
}

/** `env` without the names in `drop`: what the app's command runs with. */
export function withoutNames({ env, drop }) {
  const remove = new Set(drop)
  return Object.fromEntries(Object.entries(env).filter(([name]) => !remove.has(name)))
}

const NO_DEPRECATION = ['cross-env', 'NODE_OPTIONS=--no-deprecation']
const WITH_TSX = ['cross-env', 'NODE_OPTIONS=--no-deprecation --import=tsx/esm']

/**
 * Each app's profiles, each a fixed command as an argument list, with pnpm's
 * appended arguments last. Commands go by name, as the `pnpm` scripts always ran
 * them: pnpm puts the app's `node_modules/.bin` on the PATH of every script it
 * runs, and the command runs in the app's folder.
 *
 * `dev` takes its port from `CMS_PORT`, a per-lane name the lane's shell sets,
 * and falls back to 3001 when it is unset or empty, as `${CMS_PORT:-3001}` did.
 *
 * `build` and `start` are reached by `pnpm build:local` and `pnpm start:local`.
 * The bare `pnpm build` and `pnpm start` stay unwrapped: CI and the Docker image
 * run them with the build-time values and the Dokploy env, and no image ships the
 * wrapper. `migrate:create` writes a migration from the schema, which loads the
 * config and needs the local values; the open-ended `pnpm payload` stays bare,
 * because CI runs `pnpm payload migrate` with its own job env. These stay bare as
 * well, because they need no local value: `test:unit`; `test:int` and its
 * `pretest:int` reset, which take their database and secret from `test.env`
 * (`vitest.setup.ts` loads it with `override`) and run in CI as they are;
 * `lint` and `typecheck`. The `payload run`
 * operator scripts (`enroll`, the seeds, `backfill:grams`, the verifies) stay
 * bare too, because Alex runs some of them against prod with a prod
 * `DATABASE_URL` in the shell, which the SOPS file would replace with the local
 * one. They move to the wrapper in wellness#45.
 */
export const PROFILES = Object.freeze({
  cms: Object.freeze({
    dev: ({ env, args }) => [...NO_DEPRECATION, 'next', 'dev', '-p', env.CMS_PORT || '3001', ...args],
    'test:e2e': ({ args }) => [...WITH_TSX, 'playwright', 'test', '--config=playwright.config.ts', ...args],
    build: ({ args }) => ['cross-env', 'NODE_OPTIONS=--no-deprecation --max-old-space-size=8000', 'next', 'build', ...args],
    start: ({ args }) => [...NO_DEPRECATION, 'next', 'start', ...args],
    'generate:importmap': ({ args }) => [...NO_DEPRECATION, 'payload', 'generate:importmap', ...args],
    'migrate:create': ({ args }) => [...NO_DEPRECATION, 'payload', 'migrate:create', ...args],
    'generate:types': ({ args }) => [...NO_DEPRECATION, 'payload', 'generate:types', ...args],
    gate: ({ appRoot, execPath, args }) => gateArgv({ root: appRoot, execPath, argv: args }),
  }),
})

/** The argument list a profile runs. Throws on an unknown app, an unknown profile, or a gate that is not one. */
export function profileArgv({ app, appRoot, execPath, profile, args, env = {} }) {
  if (!Object.hasOwn(APPS, app)) {
    throw new Error(`${JSON.stringify(app)} is not an app. Use one of: ${Object.keys(APPS).join(', ')}.`)
  }
  const profiles = PROFILES[app]
  if (!Object.hasOwn(profiles, profile)) {
    throw new Error(
      `${JSON.stringify(profile)} is not a profile of ${app}. Use one of: ${Object.keys(profiles).join(', ')}.`,
    )
  }
  return profiles[profile]({ appRoot, execPath, args, env })
}

/**
 * What the outer step spawns: the inner step inside `sops exec-env` when the
 * secrets repo holds `envFile`, or the inner step directly when `envFile` is null.
 */
export function outerSpawn({ envFile, execPath, self, app, profile, args }) {
  const inner = [self, '--inner', app, profile, ...args]
  if (envFile === null) return { command: execPath, args: inner }
  return { command: 'sops', args: ['exec-env', envFile, [execPath, ...inner].map(shellQuote).join(' ')] }
}

/** The expected names the environment lacks. An empty value counts as present. */
export function missingNames({ expected, env }) {
  return expected.filter((name) => env[name] === undefined)
}

/**
 * The `.env` names whose value the environment no longer holds, because the SOPS
 * file set them. `ignore` names the ones the inner step dropped on purpose (the
 * other app's), which are gone for that reason and not shadowed.
 */
export function shadowedNames({ dotenv, env, ignore = [] }) {
  if (!dotenv) return []
  // The per-lane names never come from the SOPS file; the outer step left them out.
  const skip = new Set([...PER_LANE_NAMES, ...ignore])
  return Object.keys(dotenv).filter((name) => !skip.has(name) && env[name] !== dotenv[name])
}
