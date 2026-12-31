import type { User } from '@wellness/types'

// SSR-side fetch helper for the cms REST API. Browser code never uses this;
// it goes through PUBLIC_API_BASE in lib/api.ts instead.
const PAYLOAD_URL = process.env.PAYLOAD_URL || 'http://localhost:3001'

export async function payloadFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(new URL(path, PAYLOAD_URL), {
    ...init,
    headers: { Accept: 'application/json', ...(init?.headers ?? {}) },
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`payload ${path} ${res.status}`)
  return res.json() as Promise<T>
}

// Resolves the signed-in member from Payload's token cookie (forwarded from
// the incoming request during SSR). Null when signed out. The Origin header
// is required: Payload's CSRF layer treats cookie-authed requests WITHOUT an
// Origin as anonymous, and this server-side call doesn't carry one on its
// own (become-u lesson).
export async function getMe(cookie: string | null): Promise<User | null> {
  if (!cookie) return null
  const res = await fetch(new URL('/api/users/me', PAYLOAD_URL), {
    headers: {
      Accept: 'application/json',
      Cookie: cookie,
      Origin: process.env.PUBLIC_SITE_URL || 'http://localhost:3000',
    },
    cache: 'no-store',
  })
  if (!res.ok) return null
  const data = (await res.json()) as { user: User | null }
  return data.user
}
