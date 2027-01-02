// Runs the real check, and real pushes to a repository on this disk, with an
// invented word list. What it cannot show: that a clone has the hook, which
// `pnpm guard:install` writes once, and `git push --no-verify`, which skips
// every hook.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

import { envWithoutGitDiscovery } from './lib/repo-root.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'wellness-check-private-'))
after(() => rmSync(work, { recursive: true, force: true }))

const LIST = `# invented
word:marlow
hearth.test
quiet river chapel
allow:marlow-example
allow-author:Marlow Example
`
const listFile = join(work, 'terms.txt')
writeFileSync(listFile, LIST)
const NOREPLY = '1+marlow-example@users.noreply.github.com'
// Built at run time, so this file holds no token and no real-looking address.
const TOKEN = `gh${'p'}_${'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0hJ3lN6r'.slice(0, 36)}`
const ADDRESS = [100, 64, 1, 2].join('.')

const env = (more = {}) => ({
  ...envWithoutGitDiscovery(),
  PRIVATE_TERMS_FILE: listFile,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Marlow Example',
  GIT_AUTHOR_EMAIL: NOREPLY,
  GIT_COMMITTER_NAME: 'Marlow Example',
  GIT_COMMITTER_EMAIL: NOREPLY,
  ...more,
})
const run = (command, args, { cwd, input, ...more } = {}) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd, input, encoding: 'utf8', env: env(more.env) })
  return { status, out: `${stdout}${stderr}` }
}

/** git in `dir`: `git` gives the result, `must` fails the test on a red one. */
const gitIn = (dir) => {
  const git = (...args) => run('git', args, { cwd: dir })
  const must = (...args) => {
    const result = git(...args)
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.out}`)
    return result.out
  }
  return { git, must }
}

// A clone with the check, its hook and one pushed commit, and the bare
// repository it pushed to. Each test works in a copy of the two.
const template = join(work, 'template')
before(() => {
  const { must } = gitIn(template)
  mkdirSync(join(template, 'scripts'), { recursive: true })
  for (const path of ['check-private.mjs', 'install-push-guard.mjs', 'lib/scan', 'lib/repo-root.mjs']) {
    cpSync(join(scripts, path), join(template, 'scripts', path), { recursive: true })
  }
  run('git', ['init', '--quiet', '--bare', `${template}.git`], { cwd: work })
  must('init', '--quiet', '--initial-branch=main')
  must('remote', 'add', 'origin', `${template}.git`)
  must('add', '.')
  must('commit', '--quiet', '-m', 'First commit')
  const installed = run('node', ['scripts/install-push-guard.mjs'], { cwd: template })
  assert.equal(installed.status, 0, installed.out)
  must('push', '--quiet', 'origin', 'main')
})

let clones = 0
const makeClone = () => {
  const dir = join(work, `clone-${(clones += 1)}`)
  const remote = `${dir}.git`
  cpSync(template, dir, { recursive: true })
  cpSync(`${template}.git`, remote, { recursive: true })
  const { git, must } = gitIn(dir)
  must('remote', 'set-url', 'origin', remote)
  const write = (path, data) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), data)
  }
  const commit = (message, files = {}) => {
    for (const [path, data] of Object.entries(files)) write(path, data)
    must('add', '--all')
    must('commit', '--quiet', '--allow-empty', '-m', message)
  }
  const onRemote = (ref) => run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: remote }).status === 0
  return { dir, git, must, commit, onRemote, write }
}

const png = (type, text) => {
  const chunk = (name, data) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    return Buffer.concat([length, Buffer.from(name), data, Buffer.alloc(4)])
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk(type, Buffer.concat([Buffer.from('Comment\0\0'), deflateSync(text)])),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** A zip of one stored entry, which is all an .xlsx has to be for the scan. */
const xlsx = (path, text) => {
  const name = Buffer.from(path)
  const data = Buffer.from(text)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(name.length, 26)
  const entry = Buffer.alloc(46)
  entry.writeUInt32LE(0x02014b50, 0)
  entry.writeUInt32LE(data.length, 20)
  entry.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(local.length + name.length + data.length, 16)
  return Buffer.concat([local, name, data, entry, name, end])
}

const refusesPush = (clone, ref = 'HEAD:refs/heads/topic', says) => {
  const pushed = clone.git('push', 'origin', ref)
  assert.notEqual(pushed.status, 0, pushed.out)
  assert.match(pushed.out, says)
  assert.equal(clone.onRemote(ref.split(':').pop()), false, 'the remote has none of it')
  return pushed.out
}

describe('a push', () => {
  it('goes through when it holds nothing private', () => {
    const clone = makeClone()
    clone.commit('A plain change, by marlow-example', { 'a.md': 'https://github.com/marlow-example/app\n127.0.0.1\n' })
    const pushed = clone.git('push', 'origin', 'HEAD:refs/heads/topic')
    assert.equal(pushed.status, 0, pushed.out)
    assert.equal(clone.onRemote('refs/heads/topic'), true)
  })

  for (const [what, files, says] of [
    ['a word in a file', { 'a.ts': 'const marlowTargets = 1' }, /a\.ts: line 1 holds denylisted word "line 2 of the word list"/],
    ['a name that a line break parts', { 'a.md': '> at Quiet River\n> Chapel' }, /line 4 of the word list" \(wrapped\)/],
    ['a word in compressed image text', { 'i.png': png('zTXt', 'by Marlow') }, /i\.png: inside holds denylisted word/],
    ['a secret', { 'a.ts': `const t = "${TOKEN}"` }, /a\.ts: line 1 looks like a secret/],
    ['a real address', { 'a.md': `ssh ${ADDRESS}` }, /a\.md: holds an IP address/],
    ['a real address in a workbook', { 'a.xlsx': xlsx('xl/sharedStrings.xml', `<t>ssh ${ADDRESS}</t>`) }, /a\.xlsx: holds an IP address/],
    ['an env file', { '.env': 'A=1' }, /\.env: an env file, which never ships/],
    ['a binary it cannot read', { 'a.bin': Buffer.from([0, 1, 2]) }, /a\.bin: a binary file in a format the scan cannot read/],
  ]) {
    it(`is refused for ${what}`, () => {
      const clone = makeClone()
      clone.commit('A change', files)
      refusesPush(clone, undefined, says)
    })
  }

  it('is refused for a word that a later commit took out again', () => {
    const clone = makeClone()
    clone.commit('Add', { 'a.md': 'Marlow' })
    clone.commit('Remove', { 'a.md': 'nobody' })
    refusesPush(clone, undefined, /a\.md: line 1 holds denylisted word/)
  })

  it('is refused for a word that only a merge commit brought in', () => {
    const clone = makeClone()
    clone.must('checkout', '--quiet', '-b', 'side')
    clone.commit('Side', { 'side.md': 'x' })
    clone.must('checkout', '--quiet', 'main')
    clone.commit('Main', { 'main.md': 'y' })
    clone.must('merge', '--quiet', '--no-commit', '--no-ff', 'side')
    clone.write('merged.md', 'Marlow')
    clone.must('add', '.')
    clone.must('commit', '--quiet', '-m', 'Merge')
    refusesPush(clone, undefined, /merged\.md: line 1 holds denylisted word/)
  })

  it('is refused for a file name that holds a word, and does not print the name', () => {
    const clone = makeClone()
    clone.commit('A change', { 'notes/marlow-plan.md': 'x' })
    const out = refusesPush(clone, undefined, /a file in the commits: the name holds a private word/)
    assert.doesNotMatch(out, /marlow-plan/i)
  })

  it('is refused for a second name of a file whose first name is fine', () => {
    const clone = makeClone()
    clone.commit('A change', { 'a.md': 'same', 'z/marlow.md': 'same' })
    refusesPush(clone, undefined, /a file in the commits: the name holds a private word/)
  })

  // git sends no blob the remote has, and sends a new one under one name, so
  // neither of these files reaches the scan of contents under its own name.
  it('is refused for a file that never ships, when the remote has its contents or a twin comes first', () => {
    const clone = makeClone()
    clone.commit('Some files', { 'empty.txt': '' })
    clone.must('push', '--quiet', 'origin', 'main')
    clone.commit('A change', { 'apps/.env': '' })
    refusesPush(clone, undefined, /apps\/\.env: an env file, which never ships/)
    clone.must('reset', '--quiet', '--hard', 'origin/main')
    clone.commit('A change', { 'a.txt': 'A=1', 'marlow.env': 'A=1' })
    const out = refusesPush(clone, undefined, /\(a name that holds a private word\): an env file, which never ships/)
    assert.doesNotMatch(out, /marlow\.env/i)
  })

  it('takes a branch whose name only looks like a file that never ships', () => {
    const clone = makeClone()
    clone.commit('A change')
    const pushed = clone.git('push', 'origin', 'HEAD:refs/heads/fix-backup.sql')
    assert.equal(pushed.status, 0, pushed.out)
  })

  it('takes the allowed text in a path and in a workbook, and still refuses a word beside it', () => {
    const clone = makeClone()
    clone.commit('A change', {
      'docs/marlow-example/a.md': 'x',
      'a.xlsx': xlsx('xl/sharedStrings.xml', '<t>marlow-example</t>'),
    })
    const pushed = clone.git('push', 'origin', 'HEAD:refs/heads/topic')
    assert.equal(pushed.status, 0, pushed.out)
    clone.commit('A change', { 'docs/marlow-example/marlow.md': 'y' })
    refusesPush(clone, 'HEAD:refs/heads/other', /the path holds denylisted word "line 2 of the word list"/)
  })

  it('is refused for a word in a commit message', () => {
    const clone = makeClone()
    clone.commit("Fix Marlow's targets")
    refusesPush(clone, undefined, /commit [0-9a-f]{7}'s message: line 1 holds the word on line 2/)
  })

  it("is refused for an author's name on the list, and for an address that is not noreply", () => {
    const clone = makeClone()
    const commit = (name, email) =>
      run('git', ['commit', '--allow-empty', '-m', 'x'], {
        cwd: clone.dir,
        env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email },
      })
    commit('Marlow Somebody', NOREPLY)
    refusesPush(clone, undefined, /author's name: line 1 holds the word on line 2/)
    clone.must('reset', '--quiet', '--hard', 'origin/main')
    commit('Someone', 'someone@example.com')
    refusesPush(clone, undefined, /author's address is not a GitHub noreply address/)
  })

  it('is refused for a branch name that holds a word', () => {
    const clone = makeClone()
    clone.commit('A change')
    refusesPush(clone, 'HEAD:refs/heads/fix-marlow', /the branch or tag: the name holds a private word/)
  })

  it("is refused for a word in an annotated tag's message", () => {
    const clone = makeClone()
    clone.must('tag', '-a', 'v1', '-m', 'For Marlow')
    refusesPush(clone, 'refs/tags/v1:refs/tags/v1', /tag [0-9a-f]{7}'s message: line \d holds the word on line 2/)
  })

  it("is refused for a secret in a commit's or an annotated tag's message, and does not print it", () => {
    const clone = makeClone()
    clone.must('tag', '-a', 'v1', '-m', `Made with ${TOKEN}`)
    const tag = refusesPush(clone, 'refs/tags/v1:refs/tags/v1', /tag [0-9a-f]{7}'s message: line \d looks like a secret/)
    clone.commit(`Debug\n\ncurl -H "${TOKEN}"`)
    const commit = refusesPush(clone, undefined, /commit [0-9a-f]{7}'s message: line 3 looks like a secret/)
    assert.ok(!`${tag}${commit}`.includes(TOKEN))
  })

  it('is refused when the word list is missing or empty', () => {
    const clone = makeClone()
    clone.commit('A change')
    const empty = join(work, 'empty.txt')
    writeFileSync(empty, '# nothing\n')
    for (const PRIVATE_TERMS_FILE of [join(work, 'absent.txt'), empty]) {
      const pushed = run('git', ['push', 'origin', 'HEAD:refs/heads/topic'], { cwd: clone.dir, env: { PRIVATE_TERMS_FILE } })
      assert.notEqual(pushed.status, 0)
      assert.match(pushed.out, /no word list at .*, so nothing is pushed/)
    }
  })

  it('is refused from a branch that does not have the check', () => {
    const clone = makeClone()
    clone.must('rm', '--quiet', '-r', 'scripts')
    clone.commit('No scripts')
    refusesPush(clone, undefined, /this branch has no scripts\/check-private\.mjs/)
  })

  it('is refused from a worktree of the clone too', () => {
    const clone = makeClone()
    const tree = `${clone.dir}-tree`
    clone.must('worktree', 'add', '--quiet', '-b', 'topic', tree)
    writeFileSync(join(tree, 'a.md'), 'Marlow')
    run('git', ['add', '.'], { cwd: tree })
    run('git', ['commit', '--quiet', '-m', 'A change'], { cwd: tree })
    const pushed = run('git', ['push', 'origin', 'topic'], { cwd: tree })
    assert.notEqual(pushed.status, 0, pushed.out)
    assert.equal(clone.onRemote('refs/heads/topic'), false)
  })

  it('may take a branch off the remote', () => {
    const clone = makeClone()
    clone.must('push', '--quiet', 'origin', 'HEAD:refs/heads/topic')
    assert.equal(clone.git('push', 'origin', ':refs/heads/topic').status, 0)
    assert.equal(clone.onRemote('refs/heads/topic'), false)
  })
})

describe('the other modes', () => {
  const check = join(scripts, 'check-private.mjs')
  let clone
  before(() => {
    clone = makeClone()
  })

  it('--stdin refuses text that holds a word, a secret or an address, and prints none of them', () => {
    for (const held of ['Ask Marlow', `token ${TOKEN}`, `at ${ADDRESS}`]) {
      const { status, out } = run('node', [check, '--stdin'], { cwd: clone.dir, input: `Title\n\n${held}\n` })
      assert.equal(status, 1, out)
      assert.ok(!out.toLowerCase().includes(held.split(' ')[1].toLowerCase()), out)
    }
    assert.equal(run('node', [check, '--stdin'], { cwd: clone.dir, input: 'A plain body' }).status, 0)
  })

  it('--range reads the commits it names', () => {
    clone.commit('For Marlow')
    assert.equal(run('node', [check, '--range', 'origin/main..HEAD'], { cwd: clone.dir }).status, 1)
    assert.equal(run('node', [check, '--range', 'origin/main..origin/main'], { cwd: clone.dir }).status, 0)
    assert.equal(run('node', [check, '--range', 'nowhere..HEAD'], { cwd: clone.dir }).status, 2)
  })

  it('reads the tracked files, and without a list still finds a secret', () => {
    clone.write('b.ts', `const t = "${TOKEN}"`)
    clone.must('add', 'b.ts')
    const { status, out } = run('node', [check], { cwd: clone.dir, env: { PRIVATE_TERMS_FILE: join(work, 'absent.txt') } })
    assert.equal(status, 1, out)
    assert.match(out, /b\.ts: line 1 looks like a secret/)
    assert.match(out, /no word list at/)
  })

  // git keeps a link as the path it points to, never what is there.
  it('reads a tracked link as its name and target, wherever it points', () => {
    const linked = makeClone()
    const scan = () => run('node', [check], { cwd: linked.dir })
    symlinkSync('scripts', join(linked.dir, 'folder'))
    linked.must('add', 'folder')
    assert.equal(scan().status, 0, scan().out)
    symlinkSync('/nowhere/marlow/plan', join(linked.dir, 'notes'))
    symlinkSync('/nowhere/settings', join(linked.dir, '.env'))
    linked.must('add', 'notes', '.env')
    const { status, out } = scan()
    assert.equal(status, 1, out)
    assert.match(out, /notes: line 1 holds denylisted word/)
    assert.match(out, /\.env: an env file, which never ships/)
  })
})

describe('guard:install', () => {
  it('leaves another hook alone', () => {
    const clone = makeClone()
    writeFileSync(join(clone.dir, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n')
    const { status, out } = run('node', ['scripts/install-push-guard.mjs'], { cwd: clone.dir })
    assert.equal(status, 1)
    assert.match(out, /is another hook/)
  })
})
