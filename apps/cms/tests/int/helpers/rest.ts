import config from '@/payload.config'
import { GRAPHQL_POST, REST_DELETE, REST_GET, REST_PATCH, REST_POST } from '@payloadcms/next/routes'
import type { Payload } from 'payload'
import { createSessionCookie } from '@/lib/auth/sessions'
import type { User } from '@/payload-types'

// Drives Payload's real Next.js REST and GraphQL route handlers, so the auth
// strategies, csrf allowlist and access rules all run as they do in prod.

export const SITE_ORIGIN = process.env.PUBLIC_SITE_URL || 'http://localhost:3000'

const handlers = {
  GET: REST_GET(config),
  POST: REST_POST(config),
  PATCH: REST_PATCH(config),
  DELETE: REST_DELETE(config),
}
const graphqlPost = GRAPHQL_POST(config)

export type CallOptions = {
  cookie?: string | null
  bearer?: string | null
  body?: unknown
  rawBody?: string
  origin?: string | null
}

export type CallResult = {
  status: number
  headers: Headers
  body: any
}

const buildHeaders = ({ cookie, bearer, body, rawBody, origin }: CallOptions) => {
  const headers: Record<string, string> = {}
  const resolvedOrigin = origin === undefined ? SITE_ORIGIN : origin
  if (resolvedOrigin) headers.Origin = resolvedOrigin
  if (cookie) headers.Cookie = cookie
  if (bearer) headers.Authorization = `Bearer ${bearer}`
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json'
  return headers
}

/** `cookiePair(await createSessionCookie(payload, user))` gives a Cookie header value. */
export const cookiePair = (setCookie: string): string => setCookie.split(';')[0]!

/** A new member with a live session. All specs share one database, so each email is used once. */
export const signedInUser = async (
  payload: Payload,
  data: Pick<User, 'name' | 'email' | 'role'>,
): Promise<{ user: User; cookie: string }> => {
  const user = await payload.create({ collection: 'users', data })
  return { user, cookie: cookiePair(await createSessionCookie(payload, user)) }
}

export const restCall = async (
  method: keyof typeof handlers,
  slugPath: string,
  options: CallOptions = {},
): Promise<CallResult> => {
  const [pathname, query] = slugPath.split('?')
  const slug = pathname!.split('/').filter(Boolean)
  const url = `http://localhost:3001/api/${slug.join('/')}${query ? `?${query}` : ''}`
  const payloadBody =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined
  const req = new Request(url, {
    method,
    headers: buildHeaders(options),
    ...(payloadBody !== undefined ? { body: payloadBody } : {}),
  })
  const res = await handlers[method](req, { params: Promise.resolve({ slug }) })
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: res.status, headers: res.headers, body }
}

export const graphqlCall = async (
  query: string,
  options: Omit<CallOptions, 'body' | 'rawBody'> = {},
): Promise<CallResult> => {
  const req = new Request('http://localhost:3001/api/graphql', {
    method: 'POST',
    headers: buildHeaders({ ...options, body: { query } }),
    body: JSON.stringify({ query }),
  })
  const res = await graphqlPost(req)
  const body = await res.json().catch(() => null)
  return { status: res.status, headers: res.headers, body }
}
