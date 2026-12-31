import type { ScanPrefill } from '@wellness/open-food-facts'

import { api } from '@/lib/api'

// The ONE lookup path (docs/adr/0001-allergen-data-source.md, epic #25).
//
// The browser no longer calls Open Food Facts. It posts the barcode to the cms,
// which performs the lookup, records the scan, and answers with the reading, the
// earlier check of the same packet, and the id of any food that already carries
// the barcode. One request, so a reading can never arrive with no history entry
// behind it.
//
// Both scan surfaces call this: the daily view's "Add an item" scan and the
// `/scan` screen. A second lookup path would be a second set of rules about what
// may be claimed, which is the thing the four state model exists to prevent.

/** The last time this packet was checked, and by whom. Null the first time. */
export type PreviousCheck = {
  at: string
  member: string | null
  productName: string | null
}

export type ScanLookup =
  | {
      ok: true
      scanId: number
      prefill: ScanPrefill | null
      /** `miss` means Open Food Facts genuinely has no data for this barcode. */
      reason: 'miss' | null
      existingFoodId: number | null
      previous: PreviousCheck | null
    }
  | {
      // NOT a miss, and the distinction is the point. We never got an answer, so
      // nothing was recorded and nothing may be reported as "not in the database".
      ok: false
      reason: 'rate-limited' | 'error'
      message: string
    }

const UNREACHABLE = 'We could not reach the food database, so we did not get an answer.'

export const lookUpBarcode = async (barcode: string): Promise<ScanLookup> => {
  let res: Response
  try {
    res = await api('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ barcode }),
    })
  } catch {
    return { ok: false, reason: 'error', message: UNREACHABLE }
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>

  if (!res.ok) {
    const reason = data.reason === 'rate-limited' ? 'rate-limited' : 'error'
    return {
      ok: false,
      reason,
      message: typeof data.error === 'string' ? data.error : UNREACHABLE,
    }
  }

  return {
    ok: true,
    scanId: data.scanId as number,
    prefill: (data.prefill as ScanPrefill | null) ?? null,
    reason: (data.reason as 'miss' | null) ?? null,
    existingFoodId: (data.existingFoodId as number | null) ?? null,
    previous: (data.previous as PreviousCheck | null) ?? null,
  }
}

/**
 * Which of these barcodes ALREADY have a food.
 *
 * The `/scan` screen needs this per history entry (#32): an entry whose barcode
 * already has a food carries no add action, because adding it again would be the
 * duplicate the unique barcode index exists to prevent, and there is no food
 * detail route for a plain food to send the member to instead.
 *
 * ONE request for the whole page rather than one per entry. `barcode` is unique
 * and indexed on `foods`, so the answer is at most one food per barcode and the
 * limit can be the number of barcodes asked about.
 *
 * THIS IS NOT THE REQUEST THE EPIC REMOVED, and the difference matters. ADR 0001
 * dropped the daily view's `/foods?where[barcode][equals]` lookup because the
 * scan endpoint answers that question for the ONE barcode just scanned, in the
 * same round trip. The history asks a different question: which of N barcodes,
 * most of them scanned days ago, have a food TODAY. A scan response cannot carry
 * that, and reading it off the `scans` row would be a stale copy.
 *
 * The array form of `in` rather than a comma joined string: a barcode is digits
 * today, and a value that ever contained a comma would silently become two
 * terms.
 */
export const foodsByBarcode = async (barcodes: string[]): Promise<Set<string>> => {
  const unique = [...new Set(barcodes)]
  if (unique.length === 0) return new Set()

  const where = unique
    .map((barcode) => `where[barcode][in][]=${encodeURIComponent(barcode)}`)
    .join('&')
  const res = await api(`/foods?limit=${unique.length}&depth=0&${where}`)
  if (!res.ok) throw new Error('could not check which packets are already foods')

  const { docs } = (await res.json()) as { docs: { barcode?: string | null }[] }
  return new Set(docs.map((food) => food.barcode).filter((b): b is string => typeof b === 'string'))
}

/**
 * The FACT behind every outcome that is not a hit, in one place.
 *
 * Both scan surfaces render these: the daily view's confirm form and the `/scan`
 * screen. They differ in what they ask the member to do next, which each one
 * appends itself, but they must never differ on what happened.
 *
 * The distinction these sentences carry is the whole point. A MISS means Open
 * Food Facts has no data for this packet, and the check is recorded so it is not
 * repeated. RATE LIMITED and ERROR mean we never got an answer, so nothing was
 * recorded and nothing may be reported as "not in the database".
 */
export type ScanReason = 'miss' | 'no-camera' | 'denied' | 'manual' | 'rate-limited' | 'error'

export const SCAN_REASON_FACT: Record<ScanReason, (barcode: string | null) => string> = {
  miss: (barcode) => `The food database does not have ${barcode}.`,
  'rate-limited': () =>
    'The food database is rate limiting us, so we did not get an answer. Nothing was recorded.',
  error: () =>
    'We could not reach the food database, so we did not get an answer. Nothing was recorded.',
  denied: () => 'The camera permission is turned off for this site, so there is nothing to scan with.',
  'no-camera': () => 'This device has no camera.',
  manual: () => 'Nothing was scanned.',
}
