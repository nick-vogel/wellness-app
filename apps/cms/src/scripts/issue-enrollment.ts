// Operator command: issue a one-time passkey enrollment link.
// Usage: pnpm --filter @wellness/cms enroll <email>
// (positional, not --email=: `payload run` rebuilds process.argv from
// minimist positionals only, so --flags never reach the script)
// Overwrites any outstanding link for the account (exactly one live link),
// prints the URL with the token in the fragment so it never reaches server
// or proxy access logs. Top-level await so `payload run` waits for the work.
import { getPayload } from 'payload'
import config from '@payload-config'

import { generateEnrollmentToken, TOKEN_TTL_MS } from '../lib/auth/enrollment'
import { publicSiteUrl } from '../lib/auth/webauthn'

const email = process.argv
  .slice(2)
  .find((arg) => arg.includes('@'))
  ?.toLowerCase()

if (!email) {
  console.error('Usage: pnpm --filter @wellness/cms enroll <email>')
  process.exit(1)
}

const payload = await getPayload({ config })

const result = await payload.find({
  collection: 'users',
  limit: 1,
  pagination: false,
  where: { email: { equals: email } },
})
const user = result.docs[0]

if (!user) {
  console.error(`no user with email ${email}`)
  process.exit(1)
}

const { token, tokenHash } = generateEnrollmentToken()
const tokenExpiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString()

await payload.update({
  collection: 'users',
  id: user.id,
  data: { enrollment: { tokenHash, tokenExpiresAt } },
})

console.log(`enrollment link for ${user.email} (expires ${tokenExpiresAt}):`)
console.log(`${publicSiteUrl}/enroll#${token}`)
process.exit(0)
