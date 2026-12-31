import type { Page } from '@playwright/test'

import { CMS_URL } from './urls'

/**
 * An authenticated REST call issued from INSIDE the page, so it carries the
 * browser's session cookie and is subject to the same access control a real
 * user gets. Every helper that writes state goes through here rather than
 * touching the database.
 *
 * Paths are relative to the cms origin, CMS_URL.
 */
export const api = <T,>(page: Page, path: string, init?: RequestInit): Promise<T> =>
  page.evaluate(
    async ({ url, init }) => {
      const res = await fetch(url, {
        ...(init as RequestInit),
        credentials: 'include',
        // MERGED, not replaced. The spread above carries `init.headers`, and a
        // bare `headers:` after it would discard them silently - a caller
        // passing `Accept` or a custom header would get a request that "works"
        // with quietly wrong semantics. Content-Type is listed first so a
        // caller can still override it deliberately.
        headers: {
          'Content-Type': 'application/json',
          ...((init as RequestInit | undefined)?.headers as Record<string, string> | undefined),
        },
      })
      if (!res.ok) throw new Error(`${url} -> ${res.status} ${await res.text()}`)
      return (await res.json()) as unknown
    },
    { url: `${CMS_URL}${path}`, init: init ?? {} },
  ) as Promise<T>

/** The signed-in caller's own user row. */
export const me = (page: Page) =>
  page.evaluate(
    // The callback is serialized into the BROWSER, so it cannot close over the
    // Node-side CMS_URL import. The origin is passed in as an argument.
    (cms) => fetch(`${cms}/api/users/me`, { credentials: 'include' }).then((r) => r.json()),
    CMS_URL,
  )

export const createFood = (page: Page, body: unknown) =>
  api<{ doc: { id: number } }>(page, '/api/foods', {
    method: 'POST',
    body: JSON.stringify(body),
  }).then((r) => r.doc.id)
