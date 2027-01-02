import { createLocalReq, getPayload } from 'payload'
import config from '@/payload.config'
import type { User } from '@/payload-types'

type CallOptions = {
  /** Each value is one string, as Payload parses a query: `?ids=1,2` arrives as '1,2'. */
  query?: Record<string, string>
  routeParams?: Record<string, string>
}

/**
 * Runs a custom endpoint's handler in-process on a request signed in as `user`
 * (null is signed out). It skips cookies, csrf and Payload's own routes: use
 * `rest.ts` for those.
 */
export const callEndpoint = async <Body = any>(
  path: string,
  method: 'get' | 'post' | 'patch' | 'delete',
  user: User | null,
  body: unknown = {},
  { query = {}, routeParams = {} }: CallOptions = {},
): Promise<{ status: number; body: Body }> => {
  const payload = await getPayload({ config })
  const endpoint = payload.config.endpoints.find((e) => e.path === path && e.method === method)
  if (!endpoint) throw new Error(`no endpoint ${method} ${path}`)
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  req.query = query
  req.routeParams = routeParams
  req.json = async () => body
  const res = await endpoint.handler(req)
  return { status: res.status, body: await res.json() }
}
