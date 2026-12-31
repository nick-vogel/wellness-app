// Browser-reachable cms API base. Same-origin /api in prod (Traefik routes
// it to the cms); the cms dev port locally.
//
// VITE_CMS_URL is defined in `vite.config.ts` from CMS_PORT, so a lane running
// the e2e suite on its own ports reaches its OWN cms (#29). The fallback is the
// historical default, for a build that defines nothing.
const DEV_CMS_URL = (import.meta.env.VITE_CMS_URL as string | undefined) ?? 'http://localhost:3001'

export const PUBLIC_API_BASE = import.meta.env.DEV ? `${DEV_CMS_URL}/api` : '/api'

/**
 * An authenticated call to the cms, from the browser.
 *
 * ONE copy, here, next to the base it builds on, so no route can quietly send a
 * cms request without the session cookie.
 */
export const api = (path: string, init?: RequestInit) =>
  fetch(`${PUBLIC_API_BASE}${path}`, { credentials: 'include', ...init })
