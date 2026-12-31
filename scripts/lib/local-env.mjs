// The local environment, and what it must and must never hold (eng-pipeline#55).
// whole-christianity's `scripts/lib/local-env.mjs` is its twin, and Riverbed's
// is the original, so a fix belongs in all three.
//
// The values come from this project's `local.env` in the private secrets repo,
// encrypted with SOPS to the `dev` key and the recovery key, or from
// `apps/cms/.env` in a clone with no secrets repo. `scripts/with-env.mjs`
// delivers them to each `pnpm` script. The standard is `~/.claude/docs/secrets.md`.
//
// ONE APP READS THE FILE. `wellness/local.env` holds the names
// `apps/cms/.env.example` sets, and the CMS is the only app the wrapper runs.
// The site reads no secret: `PAYLOAD_URL`, `PUBLIC_SITE_URL`, `CMS_PORT` and
// `SITE_PORT` all fall back to the localhost defaults in its code, and nothing
// it reads is a value the secrets repo holds, so its scripts stay bare. The
// app map stays, so a site name that one day needs a value adds `site` to
// `APPS` and an `apps/site/.env.example`, and the wrapper drops the CMS's names
// from the site (`foreignNames`), the way whole-christianity does.
//
// PER-LANE NAMES are the names that differ per worktree, which the file must
// never hold. A wellness lane shares the dev database `wellness` with every
// other checkout, so `DATABASE_URL` is an ordinary name in the file. What a lane
// gets of its own is its e2e database and its two ports, set in the shell from
// the lane's `.lane-env` (`apps/cms/tests/e2e/helpers/urls.ts`), and the two
// origins built from those ports. A value for any of them in the file would win
// over the lane's shell (see below) and aim every lane's e2e run at one database
// and one pair of ports, so `pnpm env:check` fails the file if it holds one.
//
// `sops exec-env` puts the decrypted values AFTER the inherited environment, so a
// name in the file wins over the same name in `.env` or the shell. That is why
// the e2e suite's CMS server runs the bare `next dev` and not the wrapped
// `pnpm dev`: the suite points that server at the e2e database through the
// shell, and a wrapped server would take the file's dev `DATABASE_URL` instead.
//
// This module is the pure half of `pnpm env:check` (scripts/check-local-env.mjs)
// and of the wrapper's name check. It decides and formats; it never decrypts and
// never prints a value.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The names that differ per worktree, and so never go in the local env file. */
export const PER_LANE_NAMES = Object.freeze([
  'E2E_DATABASE_URL',
  'CMS_PORT',
  'SITE_PORT',
  'PUBLIC_CMS_URL',
  'PUBLIC_SITE_URL',
])

/** Each app the wrapper runs, by the short name its scripts pass, and its folder under the repo root. */
export const APPS = Object.freeze({ cms: join('apps', 'cms') })

/** The folder of one app. Throws on a name that is not an app. */
export function appDir({ root, app }) {
  if (!Object.hasOwn(APPS, app)) {
    throw new Error(`${JSON.stringify(app)} is not an app. Use one of: ${Object.keys(APPS).join(', ')}.`)
  }
  return join(root, APPS[app])
}

const NAME_LINE = /^([A-Za-z_][A-Za-z0-9_]*)=/

/** Every name `.env.example` sets on a line of its own. A commented name is skipped. */
export function exampleNames(text) {
  const names = []
  for (const line of text.split(/\r?\n/)) {
    const match = NAME_LINE.exec(line)
    if (match && !names.includes(match[1])) names.push(match[1])
  }
  return names
}

/** The names the local env must deliver: `.env.example`'s, less the per-lane ones. */
export function expectedNames(exampleText) {
  return exampleNames(exampleText).filter((name) => !PER_LANE_NAMES.includes(name))
}

/** Every app's expected names, from its own `.env.example`: `{ cms: [...] }`. */
export function readExpected(root) {
  return Object.fromEntries(
    Object.keys(APPS).map((app) => [
      app,
      expectedNames(readFileSync(join(appDir({ root, app }), '.env.example'), 'utf8')),
    ]),
  )
}

/** The names any app expects, each once. */
export function allExpected(expected) {
  return [...new Set(Object.values(expected).flat())]
}

/** The names another app expects and `app` does not. The wrapper drops them before it runs `app`. */
export function foreignNames({ expected, app }) {
  const own = new Set(expected[app])
  return allExpected(expected).filter((name) => !own.has(name))
}

/**
 * The environment the decrypting child starts from: the caller's, with every
 * expected and per-lane name removed.
 *
 * Any of those names the child then sees can only have come from the file. That
 * is what makes the audit a statement about the FILE and not about the shell it
 * was run from.
 */
export function scrubbedEnv({ env = process.env, expected }) {
  const drop = new Set([...expected, ...PER_LANE_NAMES])
  return Object.fromEntries(Object.entries(env).filter(([name]) => !drop.has(name)))
}

function isQuoted(value) {
  if (value.length < 2) return false
  const first = value[0]
  return (first === '"' || first === "'") && value.at(-1) === first
}

/**
 * The verdict on what arrived from the file.
 *
 * `missing`: expected names that did not arrive. An empty value counts as
 * present: a name set to nothing is a choice the file made, not a gap in it.
 * `laneNames`: per-lane names that did arrive, which the file must never hold.
 * `quoted`: expected names whose whole value is wrapped in matching quotes. SOPS
 * gives quotes no special handling and dotenv stripped them, so a file made from
 * an old `.env` can change a value with nobody seeing it.
 */
export function auditLocalEnv({ expected, env }) {
  const missing = expected.filter((name) => env[name] === undefined)
  const laneNames = PER_LANE_NAMES.filter((name) => env[name] !== undefined)
  const quoted = expected.filter((name) => typeof env[name] === 'string' && isQuoted(env[name]))
  return {
    ok: missing.length === 0 && laneNames.length === 0 && quoted.length === 0,
    expectedCount: expected.length,
    missing,
    laneNames,
    quoted,
  }
}

/** What `/bin/sh -c`, which runs the `sops exec-env` command string, and macOS add to every child. */
const SHELL_NAMES = Object.freeze(['PWD', 'OLDPWD', 'SHLVL', '_', '__CF_USER_TEXT_ENCODING'])

/**
 * The names the file holds that no app expects: the decrypting child's names,
 * less the ones it started with, the shell's own, and every expected name.
 *
 * Names only. A stray name is drift in the file, such as an old line kept by
 * mistake (whole-christianity's `; DATABASE_URL=` once was): the name may hold a value nobody reads.
 */
export function strayNames({ childNames, startNames, expected }) {
  const known = new Set([...startNames, ...SHELL_NAMES, ...expected, ...PER_LANE_NAMES])
  return childNames.filter((name) => !known.has(name)).sort()
}

/**
 * The report for one app, as text. Names only: no value ever reaches this
 * function's output. `example` names the `.env.example` the names came from.
 */
export function formatAudit(audit, source = 'the local env', example = '.env.example') {
  const lines = []
  if (audit.ok) {
    if (PER_LANE_NAMES.length === 0) {
      lines.push(`PASS: ${source} delivers all ${audit.expectedCount} names from ${example}.`)
    } else {
      lines.push(`PASS: ${source} delivers all ${audit.expectedCount} names from ${example}`)
      lines.push('      except the per-lane ones, and holds no per-lane name.')
    }
    return lines.join('\n')
  }
  lines.push(`FAIL: ${source} is not the local environment ${example} expects.`)
  if (audit.missing.length) {
    lines.push(`  Missing, named in ${example} (an empty value is fine):`)
    for (const name of audit.missing) lines.push(`    ${name}`)
  }
  if (audit.laneNames.length) {
    lines.push('  Per-lane, and must not be in the file (each one beats the derived value in every lane):')
    for (const name of audit.laneNames) lines.push(`    ${name}`)
  }
  if (audit.quoted.length) {
    lines.push('  Wrapped in quotes, which SOPS keeps as part of the value:')
    for (const name of audit.quoted) lines.push(`    ${name}`)
  }
  lines.push('  Fix it in your own terminal: sops edit <project>/local.env from the secrets repo root, or edit .env.')
  return lines.join('\n')
}

/** The stray-name report, as text, or null when there is none. Names only. */
export function formatStray(stray, source) {
  if (stray.length === 0) return null
  const lines = [`FAIL: ${source} holds names that no app's .env.example sets:`]
  for (const name of stray) lines.push(`    ${JSON.stringify(name)}`)
  lines.push('  Remove each one in your own terminal: sops edit <project>/local.env from the secrets repo root.')
  return lines.join('\n')
}

/**
 * What the decrypting child's run means, from `spawnSync`'s result.
 *
 * `{ verdict }` when the child printed one. Otherwise `{ failure }`, a line that
 * carries the cause (the spawn error's code, or sops's exit status, whose own
 * message is already on stderr). The child's stdout is never echoed: it ran with
 * the decrypted values, so a child that printed something unexpected may have
 * printed one of them.
 */
export function interpretChild(run) {
  if (run.error) {
    return { failure: `FAIL: could not run sops (${run.error.code ?? run.error.message}). Is it installed?` }
  }
  if (run.status !== 0) {
    return { failure: `FAIL: sops exec-env exited ${run.status}. Its own message is above.` }
  }
  try {
    return { verdict: JSON.parse(run.stdout) }
  } catch {
    return { failure: 'FAIL: the decrypting child printed something other than its verdict.' }
  }
}
