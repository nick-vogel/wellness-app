// Encrypted files in the deploy's backup bucket. Every file is encrypted to
// BACKUP_AGE_RECIPIENT before it touches the disk, so neither the runner nor
// the bucket holds anything readable without the private key, which is kept off
// GitHub. The bucket's own rules keep each file for a week and then delete it
// (README.md beside this file).
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'

const SETTINGS = [
  'BACKUP_AGE_RECIPIENT',
  'BACKUP_S3_ENDPOINT',
  'BACKUP_S3_BUCKET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
]

/** Throws naming each setting of `names` that has no value. */
export const requireSettings = (names, env = process.env) => {
  const missing = names.filter((name) => !env[name])
  if (missing.length > 0) throw new Error(`not set: ${missing.join(', ')}`)
}
export const requireStorage = (env) => requireSettings(SETTINGS, env)

/** Takes addresses out of a tool's message, which the log's masks know only by host name. */
export const withoutAddresses = (text) =>
  text.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[address]').replace(/[0-9a-f]*:[0-9a-f:]*:[0-9a-f:]+/gi, '[address]')

/** A name for a file of this deploy: the time first, so the bucket lists in order. */
export const fileName = (kind, { now = new Date(), sha = process.env.GITHUB_SHA ?? 'local' } = {}) =>
  `${now.toISOString().replace(/[-:]|\.\d+/g, '')}-${sha.slice(0, 7)}-${kind}.age`

/** Encrypts a stream into `file`. Resolves when age has written all of it. */
export const encryptStream = async (input, file) => {
  const age = spawn('age', ['--recipient', process.env.BACKUP_AGE_RECIPIENT, '--output', file], {
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  const closed = once(age, 'close')
  closed.catch(() => {}) // the pipeline's own error is the one thrown
  await pipeline(input, age.stdin)
  const [code] = await closed
  if (code !== 0) throw new Error(`age failed (exit ${code})`)
  // age's first line, in its own file format. Nothing else may be uploaded.
  const head = Buffer.alloc(21)
  const fd = openSync(file, 'r')
  readSync(fd, head)
  closeSync(fd)
  if (head.toString() !== 'age-encryption.org/v1') throw new Error('the file is not an age file, so it is not uploaded')
}

const aws = (...args) => {
  const { status, stdout, stderr, error } = spawnSync(
    'aws',
    ['s3api', ...args, '--endpoint-url', process.env.BACKUP_S3_ENDPOINT, '--region', 'auto', '--output', 'json'],
    {
      encoding: 'utf8',
      timeout: 120_000,
      // By default aws adds a CRC64NVME checksum beside the MD5 one, and an
      // S3-compatible store may refuse the two together.
      env: {
        ...process.env,
        AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
        AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
      },
    },
  )
  if (error) throw new Error(`aws could not run (${error.code})`)
  if (status !== 0) throw new Error(`aws s3api ${args[0]} failed (exit ${status}): ${withoutAddresses(stderr.trim())}`)
  return stdout.trim() === '' ? {} : JSON.parse(stdout)
}

/** Uploads `file`, then asks the bucket for it again. Resolves to its size only when the bucket holds all of it. */
export const store = (file, key) => {
  const size = statSync(file).size
  const where = ['--bucket', process.env.BACKUP_S3_BUCKET, '--key', key]
  // The storage checks the bytes it got against the digest and refuses others.
  const md5 = createHash('md5').update(readFileSync(file)).digest('base64')
  aws('put-object', ...where, '--body', file, '--content-md5', md5)
  const held = aws('head-object', ...where).ContentLength
  if (held !== size) throw new Error(`the bucket holds ${held} bytes of ${key}, not ${size}`)
  return size
}
