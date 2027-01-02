'use client'

// The admin components' REST calls. All go out with the session cookie, so
// collection access control runs against the signed-in user.

/**
 * A read either answered or failed. A failure is never an empty answer: an empty
 * list means there is nothing to show, and a failed one has to be said on screen
 * (wellness#131).
 */
export type Loaded<T> = { ok: true; data: T } | { ok: false }

export const getJson = async <T,>(path: string): Promise<Loaded<T>> => {
  try {
    const res = await fetch(path, { credentials: 'include' })
    return res.ok ? { ok: true, data: (await res.json()) as T } : { ok: false }
  } catch {
    return { ok: false }
  }
}

/**
 * One document write, answering with the document. Throws the server's own message
 * as it is, which is how the collection hooks explain a refusal, or `fallback`
 * when there is none to show: no network, or a body that is not JSON.
 */
export const writeDoc = async <T,>(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  fallback: string,
): Promise<T> => {
  const answer = await fetch(path, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
    .then(async (res) => ({
      ok: res.ok,
      json: (await res.json()) as { doc?: T; errors?: { message?: string }[] },
    }))
    .catch(() => null)
  if (!answer?.ok || !answer.json.doc) {
    throw new Error(answer?.json.errors?.[0]?.message ?? fallback)
  }
  return answer.json.doc
}
