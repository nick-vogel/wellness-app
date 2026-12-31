import crypto from 'crypto'
import type { Payload } from 'payload'

import type { User } from '@/payload-types'

// Enrollment-link tokens: 256-bit random, base64url in the URL fragment,
// SHA-256 hash at rest, 72h expiry, single-use, one live link per account.
export const TOKEN_TTL_MS = 72 * 60 * 60 * 1000

export function generateEnrollmentToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString('base64url')
  return { token, tokenHash: hashEnrollmentToken(token) }
}

export function hashEnrollmentToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

// System-level lookup on purpose: no req.user exists yet during enrollment;
// possession of an unexpired token IS the authorization (plan decision), and
// the collection's authenticated-only read rule would lock the user out.
export async function findUserByEnrollmentToken(
  payload: Payload,
  token: string,
): Promise<User | null> {
  const tokenHash = hashEnrollmentToken(token)
  const result = await payload.find({
    collection: 'users',
    limit: 1,
    pagination: false,
    showHiddenFields: true,
    where: {
      and: [
        { 'enrollment.tokenHash': { equals: tokenHash } },
        { 'enrollment.tokenExpiresAt': { greater_than: new Date().toISOString() } },
      ],
    },
  })
  return (result.docs[0] as User | undefined) ?? null
}
