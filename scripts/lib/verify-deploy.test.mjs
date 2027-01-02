// The post-deploy check, run against a local server that behaves as a rollout
// does: nothing listens, then the old build answers, then the new one.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = join(dirname(fileURLToPath(import.meta.url)), '../verify-deploy.sh')

const listen = async (server, port = 0) => {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

const close = async (server) => {
  server.close()
  await once(server, 'close')
}

const verify = (port, { onOutput = () => {}, env = {} } = {}) =>
  new Promise((resolve) => {
    const child = spawn('bash', [script, 'cms', '/api/access'], {
      env: {
        PATH: process.env.PATH,
        SITE_URL: `http://127.0.0.1:${port}`,
        EXPECTED_SHA: 'new-sha',
        GITHUB_RUN_ID: '1',
        VERIFY_DELAY: '0.5',
        ...env,
      },
    })
    let output = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
      onOutput(output)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', (code) => resolve({ code, output, stderr }))
  })

it('a deploy passes when the origin refuses, then serves the old sha, then the new one', async () => {
  const shas = ['old-sha', 'new-sha']
  const requests = []
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    res.setHeader('X-Wellness-Build', shas[Math.min(requests.length, shas.length) - 1])
    res.end()
  })
  const port = await listen(server)
  await close(server)

  let restarted
  const { code, output, stderr } = await verify(port, {
    onOutput: (soFar) => {
      if (soFar.includes('attempt 1:')) restarted ??= listen(server, port)
    },
  })
  if (restarted) {
    await restarted
    await close(server)
  }

  assert.equal(code, 0, output)
  assert.match(stderr, /curl: \(\d+\)/)
  assert.match(output, /attempt 1: x-wellness-build=<missing>/)
  assert.match(output, /x-wellness-build=old-sha/)
  assert.equal(requests.length, 2, output)
  // Cloudflare caches the site's path, so each attempt needs its own URL.
  assert.equal(new Set(requests).size, 2, requests.join(', '))
  assert.ok(requests.every((request) => request.startsWith('HEAD /api/access?')), requests.join(', '))
})

it('a deploy fails when the origin never serves the expected sha', async () => {
  const server = createServer((req, res) => {
    res.setHeader('X-Wellness-Build', 'old-sha')
    res.end()
  })
  const port = await listen(server)
  const { code, output } = await verify(port, { env: { VERIFY_DELAY: '0.1' } })
  await close(server)
  assert.equal(code, 1, output)
  assert.match(output, /::error::Deployed cms build sha did not match new-sha/)
})

it('a deploy fails and shows the curl error when the origin refuses every attempt', async () => {
  const server = createServer()
  const port = await listen(server)
  await close(server)
  const { code, output, stderr } = await verify(port, { env: { VERIFY_DELAY: '0.1' } })
  assert.equal(code, 1, output)
  assert.equal(stderr.match(/curl: \(\d+\)/g)?.length, 5, stderr)
  assert.equal(output.match(/x-wellness-build=<missing>/g)?.length, 5, output)
  assert.match(output, /::error::Deployed cms build sha did not match new-sha/)
})

it('a check run outside GitHub Actions passes, and no two runs share a URL', async () => {
  const urls = []
  const server = createServer((req, res) => {
    urls.push(req.url)
    res.setHeader('X-Wellness-Build', 'new-sha')
    res.end()
  })
  const port = await listen(server)
  const runs = [
    await verify(port, { env: { GITHUB_RUN_ID: undefined } }),
    await verify(port, { env: { GITHUB_RUN_ID: undefined } }),
  ]
  await close(server)
  for (const { code, output, stderr } of runs) assert.equal(code, 0, output + stderr)
  assert.equal(new Set(urls).size, 2, urls.join(', '))
})

it('a re-run of a failed deploy job gets past the old sha Cloudflare cached for its first attempt', async () => {
  const cached = new Map()
  let originSha = 'old-sha'
  const server = createServer((req, res) => {
    if (!cached.has(req.url)) cached.set(req.url, originSha)
    res.setHeader('X-Wellness-Build', cached.get(req.url))
    res.end()
  })
  const port = await listen(server)
  const attempt = (number) => verify(port, { env: { GITHUB_RUN_ATTEMPT: number, VERIFY_DELAY: '0.1' } })
  const first = await attempt('1')
  originSha = 'new-sha'
  const second = await attempt('2')
  const unnumbered = await attempt(undefined)
  await close(server)

  assert.equal(first.code, 1, first.output)
  assert.equal(second.code, 0, second.output + second.stderr)
  assert.equal(unnumbered.code, 0, unnumbered.output + unnumbered.stderr)
  const urls = [...cached.keys()]
  assert.equal(urls.length, 7, urls.join(', '))
  assert.match(urls[5], /cb=1-2-/, 'a process id can repeat on a fresh runner, so the URL carries the attempt number')
})

for (const name of ['EXPECTED_SHA', 'SITE_URL']) {
  it(`an empty ${name} fails the check before its first attempt`, async () => {
    const server = createServer((req, res) => res.end())
    const port = await listen(server)
    const { code, output, stderr } = await verify(port, { env: { [name]: '' } })
    await close(server)
    assert.notEqual(code, 0, output)
    assert.match(stderr, new RegExp(name))
    assert.doesNotMatch(output, /attempt 1:/)
  })
}
