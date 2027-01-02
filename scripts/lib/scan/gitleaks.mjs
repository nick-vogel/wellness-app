// The secret scan: gitleaks over a copy of the public tree, with its built-in
// rules, three of its own for credentials the defaults miss (a database URL's
// password, Tailscale and Docker Hub keys), and nothing that can switch one
// off. The config is written here, the ignore file it reads is an empty
// folder, and its allow comments are ignored. Its default config also
// skips whole paths (lockfiles, .svg, images), so every file is staged under a
// neutral name and findings map back. gitleaks opens neither an .xlsx nor a
// compressed PNG chunk, so the text binary.mjs reads out of each binary file is
// scanned as one more staged file.
import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative } from 'path'

import { binaryTexts, isBinary } from './binary.mjs'

export const writeTree = (dir, tree) => {
  for (const [path, { data }] of tree) {
    const target = join(dir, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
}

const CONFIG = `[extend]
useDefault = true

[[rules]]
id = "postgres-uri-password"
description = "PostgreSQL connection URI with a password"
regex = '''(?i)postgres(?:ql)?(?:\\+\\w+)?://[^/\\s:@]*:([^\\s@]+)@'''
secretGroup = 1
[[rules.allowlists]]
regexTarget = "secret"
regexes = ['''^(?:wellness|x|pw)$''']

[[rules]]
id = "tailscale-key"
description = "Tailscale auth, API or OAuth client key"
regex = '''tskey-[a-z]+-[A-Za-z0-9_-]{16,}'''

[[rules]]
id = "docker-hub-token"
description = "Docker Hub personal or organization access token"
regex = '''dckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}'''
`

/** Failures for every secret gitleaks finds in `tree`. Throws when gitleaks cannot run. */
export const gitleaksScan = (tree, { bin = 'gitleaks', show = (path) => path } = {}) => {
  const work = mkdtempSync(join(tmpdir(), 'wellness-export-gitleaks-'))
  try {
    const stage = join(work, 'stage')
    const empty = join(work, 'empty')
    mkdirSync(stage)
    mkdirSync(empty)
    const failures = []
    const staged = []
    const add = (path, data, inside) => {
      writeFileSync(join(stage, `f${staged.length}.txt`), data)
      staged.push({ path: show(path), inside })
    }
    for (const [path, { data }] of tree) {
      add(path, data, false)
      if (!isBinary(data)) continue
      let texts
      try {
        texts = binaryTexts(path, data)
      } catch (error) {
        failures.push(`${show(path)}: a binary file the secret scan could not read (${show(error.message)})`)
        continue
      }
      if (texts === null) {
        failures.push(`${show(path)}: a binary file in a format the secret scan cannot read`)
        continue
      }
      add(path, texts.join('\n'), true)
    }
    const config = join(work, 'gitleaks.toml')
    writeFileSync(config, CONFIG)
    const report = join(work, 'report.json')
    const run = spawnSync(
      bin,
      [
        'dir',
        stage,
        '--config', config,
        '--gitleaks-ignore-path', empty,
        '--ignore-gitleaks-allow',
        '--report-format', 'json',
        '--report-path', report,
        '--redact',
        '--no-banner',
        '--log-level', 'error',
        '--exit-code', '3',
      ],
      { cwd: empty, encoding: 'utf8' },
    )
    if (run.error) {
      throw new Error(
        `gitleaks could not run (${run.error.message}). Install it (brew install gitleaks); ` +
          `nothing is published without the secret scan.`,
      )
    }
    if (run.status !== 0 && run.status !== 3) {
      throw new Error(`gitleaks failed (exit ${run.status}): ${run.stderr.trim()}`)
    }
    const findings = JSON.parse(readFileSync(report, 'utf8') || '[]')
    if (run.status === 3 && findings.length === 0) {
      throw new Error('gitleaks reported leaks but wrote no findings')
    }
    for (const f of findings) {
      const { path, inside } = staged[Number(relative(stage, f.File).match(/^f(\d+)\.txt/)[1])]
      failures.push(
        inside
          ? `${path}: inside looks like a secret (gitleaks rule ${f.RuleID})`
          : `${path}: line ${f.StartLine} looks like a secret (gitleaks rule ${f.RuleID})`,
      )
    }
    return [...new Set(failures)]
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
