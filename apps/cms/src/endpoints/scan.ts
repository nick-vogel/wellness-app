import { readFile } from 'fs/promises'
import { join } from 'path'
import type { Endpoint, PayloadRequest } from 'payload'

import {
  fetchProduct,
  readingsOf,
  type FetchResult,
  type OffProduct,
  type ScanPrefill,
} from '../lib/openFoodFacts'

// THE LOOKUP PROXY (docs/adr/0001-allergen-data-source.md, epic #25).
//
// The phone posts a barcode here; this calls Open Food Facts, writes the `scans`
// row, and returns the reading plus the id of any food that already carries the
// barcode. ONE REQUEST, not two, so a scan cannot produce a reading with no
// history entry behind it.
//
// It lives in the cms rather than in `apps/site` for two reasons. `fetchProduct`
// and its unit tests are already here and `apps/site` has no test runner; and a
// browser cannot send a `User-Agent` at all, which Open Food Facts asks callers
// to set.
//
// BOTH scan flows call it. The daily view's "Add an item" scan stopped calling
// Open Food Facts from the browser, so there is exactly one lookup path and a
// lookup from the daily view also writes a history row.

const json = (data: unknown, status = 200) => Response.json(data, { status })

const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    return ((await req.json?.()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * The e2e fixture seam, and the same kind of seam as `__wellnessDecode__` in
 * `apps/site/src/lib/barcode.ts`.
 *
 * Playwright CANNOT intercept a request the cms server makes, so moving the
 * lookup in here broke the six `page.route('**\/world.openfoodfacts.org/**')`
 * interceptions the scan spec relied on. Letting the suite hit the live API
 * instead is not an option: Open Food Facts allows 15 product queries a minute
 * per IP, and one run of the suite could rate limit itself.
 *
 * OPT-IN, by Alex's call. The e2e config sets it and nothing else does, so a
 * lane dev server still performs a real lookup and a real packet can be scanned
 * against it.
 */
export const SCAN_FIXTURE_DIR_ENV = 'WELLNESS_SCAN_FIXTURE_DIR'

const fixtureFetch = (dir: string): typeof fetch =>
  (async (url: string | URL | Request) => {
    const barcode = String(url).split('/').pop()?.split('.')[0] ?? ''
    try {
      const body = await readFile(join(dir, `${barcode}.json`), 'utf8')
      // A fixture carrying `httpStatus` is served with that status instead of
      // 200. It is the only way a test can drive the RATE LIMITED path, which
      // is the one outcome that must write no history row at all, and a
      // recorded Open Food Facts response never carries the key.
      const status = (JSON.parse(body) as { httpStatus?: number }).httpStatus ?? 200
      return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
    } catch {
      // An absent fixture is a MISS, not a crash. That is the honest mapping:
      // Open Food Facts answers an unknown barcode with 200 and status 0.
      return new Response(JSON.stringify({ status: 0 }), { status: 200 })
    }
  }) as unknown as typeof fetch

// An in-memory cache in the cms process, keyed by barcode, one hour to live.
//
// It deliberately does NOT read the `scans` table. Doing that would make "the
// reading at scan time" a copy of an older reading, which is the one property
// the event log exists to keep. This cache only ever saves an outbound call
// inside one hour, and the row it writes still carries the current reading.
//
// No outbound token bucket: two members scanning packets by hand cannot reach 15
// requests a minute.
const CACHE_TTL_MS = 60 * 60 * 1000
const cache = new Map<string, { at: number; result: FetchResult }>()

/** Exported for the tests, which must not inherit another test's cached lookup. */
export const clearScanCache = () => cache.clear()

const lookUp = async (barcode: string): Promise<FetchResult> => {
  const cached = cache.get(barcode)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result

  const dir = process.env[SCAN_FIXTURE_DIR_ENV]
  const result = await fetchProduct(barcode, dir ? fixtureFetch(dir) : undefined)

  // Only a real ANSWER is cached. Caching a rate limit or a transport error
  // would keep repeating a non-answer for an hour, which is exactly the state a
  // member would retry their way out of.
  if (result.hit || result.reason === 'miss') cache.set(barcode, { at: Date.now(), result })
  return result
}

const rowMacros = (prefill: ScanPrefill | null) => ({
  calories: prefill?.macros.calories ?? null,
  protein: prefill?.macros.protein ?? null,
  carbs: prefill?.macros.carbs ?? null,
  fat: prefill?.macros.fat ?? null,
  fiber: prefill?.macros.fiber ?? null,
  gramsPerServing: prefill?.gramsPerServing ?? null,
  servingFromLabel: prefill?.servingFromLabel ?? false,
})

export const scanEndpoints: Endpoint[] = [
  {
    path: '/scan',
    method: 'post',
    handler: async (req: PayloadRequest) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)

      const body = await readBody(req)
      const barcode = typeof body.barcode === 'string' ? body.barcode.trim() : ''
      if (barcode === '') return json({ error: 'A barcode is required.' }, 400)

      let result: FetchResult
      try {
        result = await lookUp(barcode)
      } catch {
        result = { hit: false, reason: 'error' }
      }

      // NEITHER OF THESE WRITES A ROW. We never got an answer, and a history
      // entry saying Open Food Facts has no data would be a lie about a call
      // that did not happen. The member would then read it in a shop.
      if (!result.hit && result.reason === 'rate-limited') {
        return json(
          {
            error:
              'Open Food Facts is rate limiting us, so we did not get an answer. Try again in a minute.',
            reason: 'rate-limited',
          },
          429,
        )
      }
      if (!result.hit && result.reason === 'error') {
        return json(
          { error: 'We could not reach the food database, so we did not get an answer.', reason: 'error' },
          502,
        )
      }

      const prefill = result.hit ? result.prefill : null
      const product: OffProduct | null = result.hit ? result.product : null

      // The EARLIER check, read before this one is written, so a scan never
      // reports itself as the previous time the packet was checked.
      const earlier = await req.payload.find({
        collection: 'scans',
        where: { barcode: { equals: barcode } },
        sort: '-createdAt',
        limit: 1,
        depth: 1,
        req,
        overrideAccess: false,
      })
      const previous = earlier.docs[0] ?? null

      // Strictly by barcode, never by name: a renamed food still IS the same
      // product, and a fuzzy name match could pick a plausibly-wrong food, which
      // is this app's forbidden failure mode.
      const existing = await req.payload.find({
        collection: 'foods',
        where: { barcode: { equals: barcode } },
        limit: 1,
        depth: 0,
        req,
        overrideAccess: false,
      })

      const scan = await req.payload.create({
        collection: 'scans',
        data: {
          barcode,
          productName: prefill?.name || null,
          readings: readingsOf(prefill),
          evidence: {
            allergensTags: product?.allergens_tags ?? [],
            tracesTags: product?.traces_tags ?? [],
          },
          macros: rowMacros(prefill),
          raw: product ?? null,
          // Overwritten from the session by the collection's beforeChange hook.
          // Sent here so the required field validates; never taken from the body.
          member: req.user.id,
        },
        depth: 0,
        req,
        overrideAccess: false,
      })

      return json({
        scanId: scan.id,
        barcode,
        prefill,
        reason: result.hit ? null : 'miss',
        existingFoodId: existing.docs[0]?.id ?? null,
        previous: previous
          ? {
              at: previous.createdAt,
              member:
                typeof previous.member === 'object' && previous.member !== null
                  ? previous.member.name
                  : null,
              productName: previous.productName ?? null,
            }
          : null,
      })
    },
  },
]
