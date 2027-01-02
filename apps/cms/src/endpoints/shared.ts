import { APIError, type PayloadRequest } from 'payload'

export const json = (data: unknown, status = 200) => Response.json(data, { status })

/** The request's JSON body, or `{}` when it has none or it does not parse. */
export const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    return ((await req.json?.()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

const isMissing = (err: unknown): boolean =>
  err instanceof APIError && (err.status === 403 || err.status === 404)

// An id that is no whole number (22P02), or too large for the integer column
// (22003), reaches Postgres and comes back as a query error, not a NotFound.
const isImpossibleId = (err: unknown): boolean => {
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code
  return code === '22P02' || code === '22003'
}

/**
 * A findByID's document, or null when its id names none the caller may read.
 * Any other failure throws, so Payload logs it and answers 500.
 */
export const orNull = async <T>(lookup: Promise<T>): Promise<T | null> => {
  try {
    return await lookup
  } catch (err) {
    if (isMissing(err) || isImpossibleId(err)) return null
    throw err
  }
}

/**
 * The answer to a write that threw. A refusal keeps its own status and message,
 * except that a row which went away since it was read is a 404 saying `gone`.
 * Anything else is a fault on the server: logged, and answered as a 500 saying
 * `failed`, because the site shows the text to the member.
 */
export const writeError = (
  req: PayloadRequest,
  err: unknown,
  { failed, gone }: { failed: string; gone?: string },
) => {
  if (gone !== undefined && isMissing(err)) return json({ error: gone }, 404)
  if (err instanceof APIError && err.status < 500) return json({ error: err.message }, err.status)
  req.payload.logger.error({ err, msg: failed })
  return json({ error: failed }, 500)
}
