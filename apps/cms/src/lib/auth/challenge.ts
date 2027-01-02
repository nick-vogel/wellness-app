import crypto from 'crypto'

import { secureCookies } from './webauthn'

// Stateless ceremony-challenge transport: an HMAC-signed, purpose-bound,
// 5-minute cookie instead of a challenges collection (two-user app,
// single-instance deploy). Signed with the runtime payload.secret.

export const CHALLENGE_COOKIE = 'wellness-challenge'
const TTL_MS = 5 * 60 * 1000

export type ChallengePurpose = 'register' | 'authenticate'

type ChallengePayload = {
  challenge: string
  purpose: ChallengePurpose
  exp: number
}

function hmac(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url')
}

export function signChallenge(challenge: string, purpose: ChallengePurpose, secret: string): string {
  const payload: ChallengePayload = { challenge, purpose, exp: Date.now() + TTL_MS }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${encoded}.${hmac(encoded, secret)}`
}

export function verifyChallenge(
  value: string | undefined,
  purpose: ChallengePurpose,
  secret: string,
): string | null {
  if (!value) return null
  const [encoded, signature] = value.split('.')
  if (!encoded || !signature) return null
  const expected = hmac(encoded, secret)
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as ChallengePayload
    if (payload.purpose !== purpose) return null
    if (payload.exp < Date.now()) return null
    return payload.challenge
  } catch {
    return null
  }
}

const attributes = ['Path=/', 'HttpOnly', 'SameSite=Lax', ...(secureCookies ? ['Secure'] : [])]

export function challengeCookie(value: string): string {
  return [`${CHALLENGE_COOKIE}=${value}`, ...attributes, 'Max-Age=300'].join('; ')
}

export function clearChallengeCookie(): string {
  return [
    `${CHALLENGE_COOKIE}=`,
    ...attributes,
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ].join('; ')
}
