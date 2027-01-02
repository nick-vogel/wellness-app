// `pnpm test:e2e:full`: the whole browser suite, as several Playwright runs at
// once. Each run keeps its one worker, because its specs share the two seeded
// accounts, and has its own database, ports and site cache (wellness#188). All
// serve one build of the cms: a `next dev` in each part compiled every page again
// and used over a third of the run's CPU time (wellness#213).
//
// Loaded with tsx (the profile's NODE_OPTIONS), for the imports from tests/e2e.
import { spawn } from 'node:child_process'
import { globSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { runOnServer, seedDatabase } from '../tests/e2e/helpers/seed-database.ts'
import { E2E_DATABASE_URL, splitDatabaseUrl } from '../tests/e2e/helpers/urls.ts'
import { partCount, planParts, SPEC_FILES } from './e2e-plan.mjs'

const specs = globSync(SPEC_FILES, { cwd: 'tests/e2e' }).map((name) => {
  const file = `tests/e2e/${name}`
  return { file, size: statSync(file).size }
})
let parts
try {
  parts = planParts(specs, partCount(process.argv.slice(2), specs.length))
} catch (error) {
  console.error(error.message)
  process.exit(2)
}

/** Free ports, all held open until the last is found, so none comes up twice. */
const freePorts = async (count) => {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise((done, fail) => {
          const server = createServer().once('error', fail)
          server.listen(0, () => done(server))
        }),
    ),
  )
  const ports = servers.map((server) => server.address().port)
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))))
  return ports
}

const { database } = splitDatabaseUrl(E2E_DATABASE_URL, process.env.DATABASE_URL)
// Postgres cuts a name at 63 characters, which would give every part one database.
const databaseOf = (part) => `${database.slice(0, 40)}_${process.pid}_${part}`
const databaseUrlOf = (part) => {
  const url = new URL(E2E_DATABASE_URL)
  url.pathname = `/${databaseOf(part)}`
  return url.toString()
}
const drop = (part) => `DROP DATABASE IF EXISTS "${databaseOf(part)}" WITH (FORCE)`
/** Seeds the first part's database and copies it to the others: the seeds take far longer than a copy. */
const seedParts = async () => {
  await seedDatabase(databaseUrlOf(1))
  const copies = parts.slice(1).map((_, index) => index + 2)
  await runOnServer(
    E2E_DATABASE_URL,
    copies.flatMap((part) => [drop(part), `CREATE DATABASE "${databaseOf(part)}" TEMPLATE "${databaseOf(1)}"`]),
  )
}

// `next build` writes next-env.d.ts, naming its own build folder.
const NEXT_ENV = 'next-env.d.ts'
const nextEnv = globSync(NEXT_ENV).length > 0 ? readFileSync(NEXT_ENV) : null

// Folders are named <pid>-<what>, so two runs in one checkout keep apart.
const BUILDS = ['.next-e2e', '../site/node_modules/.e2e']
const CMS_BUILD = `${process.pid}-cms`
const isRunning = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
/** Removes this run's build folders, and those a killed run left. */
const clearBuilds = () => {
  for (const root of BUILDS) {
    for (const name of globSync('*', { cwd: root })) {
      const pid = Number.parseInt(name)
      if (pid === process.pid || !isRunning(pid)) rmSync(`${root}/${name}`, { recursive: true, force: true })
    }
  }
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const plainText = (line) => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')

const children = new Set()
const buildCms = () => {
  mkdirSync('.next-e2e', { recursive: true })
  // `next build` writes its build folder's types into its tsconfig, so it gets
  // one of its own and the tracked file stays as it is.
  writeFileSync(`.next-e2e/${CMS_BUILD}.tsconfig.json`, '{ "extends": "../tsconfig.json" }\n')
  const child = spawn('next', ['build'], {
    env: { ...process.env, E2E_CMS_BUILD: CMS_BUILD, NODE_OPTIONS: '--no-deprecation' },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  children.add(child)
  return new Promise((done, fail) => {
    child.on('error', fail)
    child.on('close', (code) => {
      children.delete(child)
      if (code === 0) done()
      else fail(new Error('the build of the cms failed'))
    })
  })
}
const runPart = (files, index, ports) => {
  const part = String(index + 1)
  const [site, cms] = [ports[index * 2], ports[index * 2 + 1]]
  const env = {
    ...process.env,
    E2E_PART: `${process.pid}-${part}`,
    E2E_CMS_BUILD: CMS_BUILD,
    E2E_DATABASE_URL: databaseUrlOf(part),
    // Seeded already, by seedParts.
    E2E_KEEP_DB: '1',
    SITE_PORT: String(site),
    CMS_PORT: String(cms),
    PUBLIC_SITE_URL: `http://localhost:${site}`,
    PUBLIC_CMS_URL: `http://localhost:${cms}`,
  }
  // Each part keeps its own traces.
  delete env.E2E_RUN_ID
  // Playwright reads a file argument as a pattern on the full path.
  const filters = files.map((file) => `${escapeRegex(resolve(file))}$`)
  const started = Date.now()
  const child = spawn('playwright', ['test', '--config=playwright.config.ts', ...filters], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    // In a process group of its own, so a signal to ours reaches it only below.
    detached: true,
  })
  children.add(child)
  const failed = new Set()
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      console.log(`[${part}] ${line}`)
      const test = /^\s*✘\s+\d+ (.*?)(?: \([\d.]+m?s?\))?$/.exec(plainText(line))
      if (test) failed.add(test[1])
    })
  }
  return new Promise((done) => {
    const end = (passed) => {
      children.delete(child)
      done({ part, files, failed: [...failed], passed, seconds: Math.round((Date.now() - started) / 1000) })
    }
    child.on('error', (error) => {
      console.error(`[${part}] could not start playwright: ${error.message}`)
      end(false)
    })
    child.on('close', (code) => end(code === 0))
  })
}

// Playwright stops its dev servers on SIGINT only, so that is what each part gets.
let stopped = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopped = true
    for (const child of children) child.kill('SIGINT')
  })
}

clearBuilds()
parts.forEach((files, index) => {
  console.log(`[${index + 1}] ${files.map((file) => file.split('/').pop()).join(', ')}`)
})

let results = []
try {
  const prepared = await Promise.allSettled([buildCms(), seedParts()])
  const failure = prepared.find(({ status }) => status === 'rejected')
  if (failure) throw failure.reason
  // A signal during the seeds is handled only once they end.
  if (!stopped) {
    const ports = await freePorts(parts.length * 2)
    results = await Promise.all(parts.map((files, index) => runPart(files, index, ports)))
  }
} catch (error) {
  stopped = true
  console.error(`Could not prepare the run: ${error.message}`)
}

clearBuilds()
if (nextEnv) writeFileSync(NEXT_ENV, nextEnv)
else rmSync(NEXT_ENV, { force: true })
await runOnServer(E2E_DATABASE_URL, parts.map((_, index) => drop(index + 1)))

console.log('')
for (const { part, passed, seconds, failed } of results) {
  console.log(`part ${part}: ${passed ? 'passed' : 'FAILED'} in ${seconds} s`)
  for (const test of failed) console.log(`  ✘ ${test}`)
}
const ok = !stopped && results.every(({ passed }) => passed)
console.log(ok ? `All ${specs.length} spec files passed.` : 'The browser suite did not pass.')
process.exit(ok ? 0 : 1)
