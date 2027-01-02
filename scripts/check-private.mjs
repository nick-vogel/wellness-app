#!/usr/bin/env node
// Refuses private words, secrets and real addresses before they reach the
// public repo. A push publishes at once, so a check in CI is too late for a
// name: this one runs in the clone's pre-push hook, which
// `pnpm guard:install` writes.
//
//   pnpm check:private                  every tracked file
//   pnpm check:private --range A..B     what the commits in A..B add: files, paths, messages and authors
//   pnpm check:private --stdin          text on stdin, such as the title and body of a pull request or an issue
//   ... --pre-push <remote>             what a push sends, as git hands it to the hook
//
// THE WORD LIST lives outside the repo, at PRIVATE_TERMS_FILE or
// ~/.config/wellness-app/private-terms.txt, because it names what it guards. A
// failure gives the line of the list, never the word. One entry a line:
//
//   word:robin                a name, as a whole word, also inside an identifier (robinTargets)
//   household.test            any other line is text, found anywhere, in any letter case
//   allow:the-handle          text that may stand although it holds an entry, such as the repo owner's handle
//   allow-author:the name     a commit author's name that may stand
//   # a comment
//
// With no list, a contributor's clone and CI still get the checks that need
// none: secrets, addresses and files that never ship. The hook refuses a push
// with no list, because there the list is the point.
//
// It is a net for mistakes, not proof against someone hiding a word on purpose.
// It reads PNG, ICO and XLSX files, refuses any other binary, and does not see
// the words in a picture.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { envWithoutGitDiscovery } from './lib/repo-root.mjs'
import { binaryTexts, isBinary } from './lib/scan/binary.mjs'
import { gitleaksScan } from './lib/scan/gitleaks.mjs'
import { forbiddenNameFailures, scanTree } from './lib/scan/scan-tree.mjs'
import { compileDenylist, scanText } from './lib/scan/text-scan.mjs'

const refuse = (problem) => {
  console.error(`check:private: ${problem}`)
  process.exit(2)
}

const git = (args, options = {}) =>
  execFileSync('git', args, { maxBuffer: 1 << 30, env: envWithoutGitDiscovery(), ...options })
const gitText = (args, options) => git(args, options).toString('utf8')
const fields = (text) => text.split('\0').filter(Boolean)

const readList = (file) => {
  const list = { deny: [], allow: [], authors: new Set() }
  if (!existsSync(file)) return list
  for (const [index, raw] of readFileSync(file, 'utf8').split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const [, kind, value] = line.match(/^(word|allow|allow-author):(.*)$/) ?? [null, 'text', line]
    const term = value.trim()
    if (term === '') refuse(`line ${index + 1} of the word list has nothing after "${kind}:"`)
    if (kind === 'allow') list.allow.push(term)
    else if (kind === 'allow-author') list.authors.add(term.toLowerCase())
    else list.deny.push({ [kind]: term, label: `line ${index + 1} of the word list` })
  }
  return list
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// An IPv4 address that could be a real machine's: none of RFC 5737's
// documentation ranges, loopback, 0.0.0.0 and the reserved 240.0.0.0/4.
const ADDRESS = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w]|\.\d)/g
const holdsAddress = (text) =>
  [...text.matchAll(ADDRESS)].some((match) => {
    const [a, b, c, d] = match.slice(1).map(Number)
    if ([a, b, c, d].some((part) => part > 255)) return false
    const documentation =
      (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
    return !documentation && a !== 127 && a < 240 && a + b + c + d !== 0
  })

const NOREPLY = /^(?:[^@\s]+@users\.noreply\.github\.com|noreply@github\.com)$/i

/** The check, over one word list. Each method adds what it finds to `failures`. */
const makeCheck = (list) => {
  const failures = new Set()
  // [where, data][], for one run of gitleaks over everything.
  const forSecrets = []
  const denylist = compileDenylist(list.deny)
  const allowed = list.allow.length > 0 ? new RegExp(list.allow.map(escapeRegExp).join('|'), 'gi') : null
  const withoutAllowed = (text) => (allowed ? text.replace(allowed, (found) => ' '.repeat(found.length)) : text)
  const holdsWord = (text) => scanText(withoutAllowed(text), denylist).length > 0
  // A name that holds a word, or an address, is not printed.
  const show = (name) => (holdsWord(name) || holdsAddress(name) ? '(a name that holds a private word)' : name)

  const text = (where, content) => {
    for (const hit of scanText(withoutAllowed(content), denylist)) {
      failures.add(`${where}: line ${hit.line} holds the ${hit.kind} on ${hit.entry} (${hit.how})`)
    }
    if (holdsAddress(content)) failures.add(`${where}: holds an IP address outside the documentation ranges`)
    forSecrets.push([where, Buffer.from(content)])
  }

  const name = (where, path) => {
    if (holdsWord(path)) failures.add(`${where}: the name holds a private word`)
    if (holdsAddress(path)) failures.add(`${where}: the name holds an IP address`)
  }

  const fileName = (where, path) => {
    name(where, path)
    for (const failure of forbiddenNameFailures(path, show)) failures.add(failure)
  }

  /** `files` is [path, data][]. Each goes in under its own key, since one path can have several versions. */
  const contents = (files) => {
    for (const [path, data] of files) {
      for (const failure of scanTree(new Map([[path, { data }]]), denylist, show, withoutAllowed)) failures.add(failure)
      let texts = []
      try {
        // An image's bytes spell addresses by chance.
        if (!isBinary(data)) texts = [data.toString('utf8')]
        else if (/\.xlsx$/i.test(path)) texts = binaryTexts(path, data)
      } catch {
        // scanTree has named the file as unreadable.
      }
      // So do the package versions in a lockfile.
      if (!/(^|\/)pnpm-lock\.yaml$/.test(path) && texts.some(holdsAddress)) {
        failures.add(`${show(path)}: holds an IP address outside the documentation ranges`)
      }
    }
    forSecrets.push(...files)
  }

  /** The secret scan of every text and file given so far, so it comes last. */
  const secrets = () => {
    // gitleaks takes one tree, so a path's second version goes under another one.
    let left = forSecrets
    while (left.length > 0) {
      const tree = new Map()
      const again = []
      for (const [path, data] of left) {
        if (tree.has(path)) again.push([path, data])
        else tree.set(path, { data })
      }
      for (const failure of gitleaksScan(tree, { show })) failures.add(failure)
      left = again
    }
  }

  const person = (where, who, email) => {
    if (!list.authors.has(who.toLowerCase())) text(`${where}'s name`, who)
    if (!NOREPLY.test(email)) failures.add(`${where}'s address is not a GitHub noreply address`)
    text(`${where}'s address`, email)
  }

  return { failures, text, name, fileName, contents, person, secrets }
}

const readBlobs = (entries) => {
  if (entries.length === 0) return []
  const out = git(['cat-file', '--batch'], { input: entries.map(([sha]) => sha).join('\n') + '\n' })
  let at = 0
  return entries.map(([sha, path]) => {
    const end = out.indexOf(10, at)
    const [, type, size] = out.toString('latin1', at, end).split(' ')
    if (type !== 'blob') throw new Error(`git gave no blob for ${sha}`)
    const data = out.subarray(end + 1, end + 1 + Number(size))
    at = end + 1 + Number(size) + 1
    return [path, data]
  })
}

/** Everything the commits that `revs` selects bring: the objects a push of them would send. */
const checkCommits = (check, revs) => {
  const commits = gitText(['rev-list', ...revs]).split('\n').filter(Boolean)
  for (const sha of commits) {
    const where = `commit ${sha.slice(0, 7)}`
    const [author, authorEmail, committer, committerEmail, message] = gitText([
      'show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', sha,
    ]).split('\0')
    check.person(`${where}'s author`, author, authorEmail)
    check.person(`${where}'s committer`, committer, committerEmail)
    check.text(`${where}'s message`, message)
  }
  if (commits.length === 0) return 0
  // A blob is listed under one of its paths, so the paths come from the commits.
  const names = fields(
    gitText(['log', '-m', '--root', '--no-renames', '--name-only', '--diff-filter=d', '--format=', '-z', ...revs]),
  )
  for (const path of new Set(names.map((each) => each.replace(/^\n+/, '')))) check.fileName('a file in the commits', path)
  const objects = gitText(['rev-list', '--objects', ...revs])
    .split('\n')
    .filter((line) => line.includes(' '))
    .map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)])
  const types = gitText(['cat-file', '--batch-check=%(objecttype)'], {
    input: objects.map(([sha]) => sha).join('\n') + '\n',
  }).split('\n')
  check.contents(readBlobs(objects.filter((_, index) => types[index] === 'blob')))
  return commits.length
}

const checkTagObject = (check, sha) => {
  const where = `tag ${sha.slice(0, 7)}`
  const body = gitText(['cat-file', 'tag', sha])
  const tagger = body.match(/^tagger (.*) <(.*)> \d+ [+-]\d{4}$/m)
  if (tagger) check.person(`${where}'s tagger`, tagger[1], tagger[2])
  check.text(`${where}'s message`, body.slice(body.indexOf('\n\n')))
  const target = body.match(/^object ([0-9a-f]+)$/m)[1]
  if (gitText(['cat-file', '-t', target]).trim() === 'tag') checkTagObject(check, target)
}

const main = () => {
  let values
  try {
    ;({ values } = parseArgs({
      options: { range: { type: 'string' }, stdin: { type: 'boolean' }, 'pre-push': { type: 'string' } },
    }))
  } catch (error) {
    refuse(error.message)
  }
  if (Object.keys(values).length > 1) refuse('pass one of --range, --stdin and --pre-push')

  const file = process.env.PRIVATE_TERMS_FILE || join(homedir(), '.config', 'wellness-app', 'private-terms.txt')
  const list = readList(file)
  const check = makeCheck(list)
  const pushing = values['pre-push'] !== undefined
  if (list.deny.length === 0) {
    if (pushing) refuse(`no word list at ${file}, so nothing is pushed. It has to exist on a maintainer's machine.`)
    console.error(`check:private: no word list at ${file}, so only secrets, addresses and file names were checked.`)
  }

  let what
  try {
    if (values.stdin) {
      check.text('stdin', readFileSync(0, 'utf8'))
      what = 'the text on stdin'
    } else if (values.range !== undefined) {
      if (!/^[^-]\S*$/.test(values.range)) refuse('--range takes a range, such as origin/main..HEAD')
      what = `${checkCommits(check, [values.range])} commits`
    } else if (pushing) {
      let commits = 0
      for (const line of readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
        const [, sha, remoteRef] = line.split(' ')
        if (/^0+$/.test(sha)) continue
        check.name(`the branch or tag`, remoteRef)
        if (gitText(['cat-file', '-t', sha]).trim() === 'tag') checkTagObject(check, sha)
        commits += checkCommits(check, [sha, '--not', `--remotes=${values['pre-push']}`])
      }
      what = `${commits} commits`
    } else {
      const root = gitText(['rev-parse', '--show-toplevel']).trim()
      const files = []
      for (const path of fields(gitText(['ls-files', '-z'], { cwd: root }))) {
        const onDisk = join(root, path)
        const stat = lstatSync(onDisk, { throwIfNoEntry: false })
        if (!stat) continue
        check.name('a tracked file', path)
        // git keeps a link as the path it points to, so that is what a push publishes.
        files.push([path, stat.isSymbolicLink() ? Buffer.from(readlinkSync(onDisk)) : readFileSync(onDisk)])
      }
      check.contents(files)
      what = `${files.length} files`
    }
    check.secrets()
  } catch (error) {
    refuse(`could not finish, so nothing passed: ${String(error.stderr ?? '').trim() || error.message}`)
  }

  if (check.failures.size > 0) {
    for (const failure of check.failures) console.error(`check:private: ${failure}`)
    process.exit(1)
  }
  console.log(`check:private: ${what} hold nothing private that it can see`)
}

main()
