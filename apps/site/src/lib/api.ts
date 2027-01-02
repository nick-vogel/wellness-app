// Browser-reachable cms API base. Same-origin /api in prod (Traefik routes
// it to the cms); the cms dev port locally.
//
// `vite.config.ts` always defines VITE_CMS_URL, from CMS_PORT, so a lane running
// the e2e suite on its own ports reaches its OWN cms (#29).
const DEV_CMS_URL = import.meta.env.VITE_CMS_URL as string

export const PUBLIC_API_BASE = import.meta.env.DEV ? `${DEV_CMS_URL}/api` : '/api'

/**
 * An authenticated call to the cms, from the browser.
 *
 * ONE copy, here, next to the base it builds on, so no route can quietly send a
 * cms request without the session cookie.
 */
export const api = (path: string, init?: RequestInit) =>
  fetch(`${PUBLIC_API_BASE}${path}`, { credentials: 'include', ...init })

type Refusal = { error?: string; errors?: { message?: string }[] }

const refusalOf = (res: Response): Promise<Refusal> => res.json().catch(() => ({}))

/**
 * Throws when our own endpoint refused: its sentence, or `fallback` if it sent
 * none. Also right for a collection write whose Payload text a member should not
 * read, such as removing a quick entry: it finds no `error` and uses `fallback`.
 */
export const expectOk = async (res: Response, fallback: string): Promise<void> => {
  if (!res.ok) throw new Error((await refusalOf(res)).error ?? fallback)
}

/**
 * The same for a collection write, which Payload answers itself in another shape.
 * Two functions, because our own endpoints answer in Payload's shape when they
 * crash, and a member should not read that text.
 */
export const expectPayloadOk = async (res: Response, fallback: string): Promise<void> => {
  if (!res.ok) throw new Error((await refusalOf(res)).errors?.[0]?.message ?? fallback)
}
