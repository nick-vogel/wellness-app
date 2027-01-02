// This repo is public and deploys production, so a pull request's code must
// never run beside a deploy secret. And a fork holds none of the secrets: its
// first push to main once ran the migrate job anyway and failed (wellness#121).
// These tests read the real workflow files and check the guard by its structure.
//
// LIMITS: this reads the YAML text; it does not run GitHub Actions. It proves
// that DEPLOY_ENABLED and the main branch are each an `&&` term of every
// top-level `||` branch of a secret job's `if`, which is what makes them decide
// the job alone, and that the test job's `if` ORs in DEPLOY_ENABLED's absence.
// It can't see the `production` environment's branch rule, or whether a secret
// is stored in that environment or in the whole repo: both are settings.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const workflows = join(dirname(fileURLToPath(import.meta.url)), '../../.github/workflows')

const ON_MAIN = "github.ref == 'refs/heads/main'"
const DEPLOY_ON = "vars.DEPLOY_ENABLED == 'true'"
const DEPLOY_OFF = "vars.DEPLOY_ENABLED != 'true'"

// Splits the `jobs:` map into job blocks by indentation, and reads each job's
// `if` with its continuation lines, folded (`>-`) or plain. The workflow uses
// two-space indentation. A line it cannot place fails the read, because a line
// it skipped could be a job it never checks.
const readJobs = (text) => {
  const lines = text.split('\n')
  const start = lines.indexOf('jobs:')
  assert.notEqual(start, -1, 'the workflow has a jobs: map')
  const jobs = new Map()
  let current
  for (const line of lines.slice(start + 1)) {
    const key = line.match(/^ {2}([\w-]+):\s*(?:#.*)?$/)
    if (key) {
      current = { name: key[1], body: [] }
      jobs.set(current.name, current)
    } else if (current && (line.startsWith('    ') || line.trim() === '' || /^\s*#/.test(line))) {
      current.body.push(line)
    } else if (current && /^\S/.test(line)) {
      break
    } else if (line.trim() !== '' && !/^\s*#/.test(line)) {
      assert.fail(`a line under jobs: that this reader does not know: ${line}`)
    }
  }
  for (const job of jobs.values()) {
    const at = job.body.findIndex((line) => /^ {4}if:/.test(line))
    if (at === -1) continue
    const inline = job.body[at].replace(/^ {4}if:\s*/, '')
    const parts = inline === '>-' || inline === '>' ? [] : [inline]
    for (const line of job.body.slice(at + 1)) {
      if (line.trim() === '') continue
      if (!/^ {5}/.test(line)) break
      parts.push(line.trim())
    }
    job.if = parts.join(' ')
  }
  return jobs
}

// An `if` with a `${{ }}` that is not the whole of it is a string with an
// interpolation in it, and GitHub runs the job on any non-empty string. So the
// expression is the body of one outer `${{ }}` or none, with balanced
// parentheses and quotes, or null.
const unwrapExpression = (expression) => {
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim()
  if (!body || body.includes('${{') || body.includes('}}')) return null
  let depth = 0
  let quoted = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === "'") quoted = !quoted
    if (quoted) continue
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (depth < 0) return null
  }
  return quoted || depth !== 0 ? null : body
}

// The terms of an expression joined by `op` outside any parentheses or quotes.
const topLevelTerms = (body, op) => {
  const terms = []
  let depth = 0
  let quoted = false
  let from = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === "'") quoted = !quoted
    if (quoted) continue
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (depth === 0 && body.startsWith(op, i)) {
      terms.push(body.slice(from, i).trim())
      from = i + op.length
      i += op.length - 1
    }
  }
  terms.push(body.slice(from).trim())
  return terms
}

const workflow = readFileSync(join(workflows, 'build-and-deploy.yml'), 'utf8')

const secretJobsOf = (jobs) =>
  [...jobs.values()].filter((job) =>
    job.body.some((line) => !line.trim().startsWith('#') && /\bsecrets\b/.test(line)),
  )

// `&&` binds tighter than `||`, so the guard decides the job only when it is an
// `&&` term of every top-level `||` branch.
const guardsDeploy = (expression) => {
  const body = unwrapExpression(expression)
  if (!body) return false
  return topLevelTerms(body, '||').every((branch) => {
    const terms = topLevelTerms(branch, '&&')
    return terms.includes(DEPLOY_ON) && terms.includes(ON_MAIN)
  })
}

const unguardedSecretJobs = (text) =>
  secretJobsOf(readJobs(text))
    .filter((job) => !job.if || !guardsDeploy(job.if))
    .map((job) => job.name)

const MIGRATE_IF = [
  '    if: >-',
  "      ${{ !cancelled() && !failure() && vars.DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main' &&",
  "      (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}",
].join('\n')

const withMigrateIf = (lines) => {
  assert.ok(workflow.includes(MIGRATE_IF), "migrate's if is where these tests expect it")
  return workflow.replace(MIGRATE_IF, lines.join('\n'))
}

const withJobs = (lines) => `${workflow.trimEnd()}\n${lines.join('\n')}\n`

describe('the deploy guard in build-and-deploy.yml', () => {
  // Without this, a parser that found no job would leave the check below empty
  // and the suite green.
  it('the jobs that read a secret are migrate, build-cms and build-site', () => {
    assert.deepEqual(secretJobsOf(readJobs(workflow)).map((job) => job.name).sort(), [
      'build-cms',
      'build-site',
      'migrate',
    ])
  })

  it('every job that reads a secret runs only on main, when DEPLOY_ENABLED is true', () => {
    assert.deepEqual(unguardedSecretJobs(workflow), [])
  })

  it('a secret job that could run on another branch is caught', () => {
    const mutated = withMigrateIf([
      '    if: >-',
      "      ${{ !cancelled() && !failure() && vars.DEPLOY_ENABLED == 'true' &&",
      "      (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}",
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['migrate'])
  })

  it('every job that reads a secret takes it from the production environment', () => {
    for (const job of secretJobsOf(readJobs(workflow))) {
      assert.ok(job.body.includes('    environment: production'), job.name)
    }
  })

  // A job's own env reaches every step, the install scripts of each package included.
  it('no job hands a secret to all of its steps', () => {
    for (const job of secretJobsOf(readJobs(workflow))) {
      const steps = job.body.indexOf('    steps:')
      assert.deepEqual(job.body.slice(0, steps).filter((line) => /\bsecrets\b/.test(line.replace(/#.*/, ''))), [], job.name)
    }
  })

  it('an unparenthesized || leaves the guard on one branch only, and is caught', () => {
    const mutated = withMigrateIf([
      '    if: >-',
      "      ${{ !cancelled() && !failure() && vars.DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main' &&",
      "      github.event_name == 'push' || github.event_name == 'workflow_dispatch' }}",
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['migrate'])
  })

  it('an if written as a plain scalar over two lines is read whole, and is caught', () => {
    const mutated = withMigrateIf([
      "    if: ${{ !cancelled() && !failure() && vars.DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main' &&",
      "      github.event_name == 'push' || github.event_name == 'workflow_dispatch' }}",
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['migrate'])
  })

  it('an if that wraps only part of itself in ${{ }} is caught', () => {
    const mutated = withMigrateIf([
      "    if: ${{ !cancelled() && !failure() }} && vars.DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main' &&",
      "      (github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['migrate'])
  })

  it('a job whose key carries a comment is read as its own job, and is caught', () => {
    const mutated = withJobs([
      '  notify-deploy: # post-deploy webhook',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: curl "${{ secrets.NOTIFY_WEBHOOK }}"',
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['notify-deploy'])
  })

  it('a blank line inside a folded if does not hide the branch after it', () => {
    const mutated = withMigrateIf([
      '    if: >-',
      "      !cancelled() && !failure() && vars.DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main' &&",
      "      github.event_name == 'push'",
      '',
      "      || github.event_name == 'workflow_dispatch'",
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['migrate'])
  })

  it('a job that reads secrets by bracket or inherits them is a secret job', () => {
    const mutated = withJobs([
      '  notify-bracket:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      "      - run: curl \"${{ secrets['NOTIFY_WEBHOOK'] }}\"",
      '  reusable-deploy:',
      '    uses: ./.github/workflows/deploy.yml',
      '    secrets: inherit',
    ])
    assert.deepEqual(unguardedSecretJobs(mutated), ['notify-bracket', 'reusable-deploy'])
  })

  it('a line under jobs that the reader does not know fails the read', () => {
    const mutated = withJobs(['  "quoted-job":', '    runs-on: ubuntu-latest'])
    assert.throws(() => readJobs(mutated), /quoted-job/)
  })

  it('the test job runs on every event in a repo without DEPLOY_ENABLED', () => {
    const test = readJobs(workflow).get('test')
    assert.ok(test?.if, 'the test job has an if')
    const body = unwrapExpression(test.if)
    assert.ok(body, `the test job's if must be one expression: ${test.if}`)
    assert.ok(
      topLevelTerms(body, '||').includes(DEPLOY_OFF),
      `the test job's if must OR in ${DEPLOY_OFF}: ${test.if}`,
    )
  })
})

describe('every workflow of this public repo', () => {
  const files = readdirSync(workflows).map((name) => [name, readFileSync(join(workflows, name), 'utf8')])
  const code = (text) => text.replace(/(^|\s)#.*/g, '$1')

  // Both run with the repo's secrets, and can be made to run a fork's code.
  it('has no trigger that gives a fork the secrets', () => {
    for (const [name, text] of files) assert.doesNotMatch(code(text), /pull_request_target|workflow_run/, name)
  })

  it('uploads no artifact, which anyone could download', () => {
    for (const [name, text] of files) {
      assert.doesNotMatch(code(text), /upload-artifact/, name)
      const builds = code(text).match(/uses: docker\/build-push-action/g) ?? []
      const off = code(text).match(/DOCKER_BUILD_RECORD_UPLOAD: 'false'/g) ?? []
      assert.equal(off.length, builds.length, `${name}: each image build turns its record upload off`)
    }
  })
})
