import { join } from 'path'
import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, afterAll, expect } from 'vitest'
import type { Food, User } from '@/payload-types'

import { clearScanCache, SCAN_FIXTURE_DIR_ENV, scanEndpoints } from '@/endpoints/scan'

// The scan history (#31), at the Payload Local API seam. Prior art:
// food-allergens.int.spec.ts for the collection, daily-endpoints.int.spec.ts for
// the in-process endpoint calls.
//
// Two things are under test and they fail differently. The COLLECTION's job is
// that the history is a household-wide, append-only event log: a member cannot
// rewrite what the other member acted on, and cannot record a scan in the other
// member's name. The ENDPOINT's job is that a reading and its history row arrive
// together, and that a lookup which never happened writes no row claiming it did.
//
// The lookup is served from the recorded fixtures, never from the live API, so
// these tests cannot rate limit the household's own IP.

let payload: Payload
let alex: User
let sam: User

const FIXTURES = join(__dirname, '../fixtures/openfoodfacts')

// Recorded responses. Frosted Flakes is the ADR 0001 product: its allergens_tags
// are empty and the gluten is only in `ingredients`.
const FROSTED_FLAKES = '0041192100437'
const CRUESLY = '3168930010265'
const MISSING = '9999999999999'
const RATE_LIMITED = '5555555555555'
// Its own barcode, so an earlier test in this file is never the "earlier check"
// the repeat-scan test is looking for.
const REPEAT = '9999999999998'

// A create or findByID answers with the member POPULATED, so the raw id has to
// be dug out before it can be compared with one.
const idOf = (value: unknown): number =>
  value && typeof value === 'object' && 'id' in value
    ? (value as { id: number }).id
    : (value as number)

const endpoint = () => {
  const found = scanEndpoints.find((e) => e.path === '/scan' && e.method === 'post')
  if (!found) throw new Error('no POST /scan endpoint')
  return found
}

const makeReq = async (user: User | null, body: unknown): Promise<PayloadRequest> => {
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  ;(req as { json?: () => Promise<unknown> }).json = async () => body
  return req
}

/** What the endpoint answers with. Named here so the assertions read as facts. */
type ScanResponse = {
  scanId?: number
  reason?: string | null
  existingFoodId?: number | null
  previous?: { at: string; member: string | null; productName: string | null } | null
  error?: string
}

const postScan = async (user: User | null, body: unknown) => {
  const res = await endpoint().handler(await makeReq(user, body))
  return { status: res.status, body: (await res.json()) as ScanResponse }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  process.env[SCAN_FIXTURE_DIR_ENV] = FIXTURES

  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-scans@example.com' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-scans@example.com' },
  })
})

// The cache lives for an hour in the cms process, so without this one test's
// lookup answers the next one's and the fixture under test is never read.
beforeEach(() => clearScanCache())

afterAll(() => {
  delete process.env[SCAN_FIXTURE_DIR_ENV]
})

describe('the scans collection is a household-wide event log', () => {
  it('a member records a scan and reads it back', async () => {
    const row = await payload.create({
      collection: 'scans',
      data: { barcode: '1000000000001', productName: 'Own Bar', member: alex.id },
      user: alex,
      overrideAccess: false,
    })

    const found = await payload.find({
      collection: 'scans',
      where: { id: { equals: row.id } },
      user: alex,
      overrideAccess: false,
    })
    expect(found.docs).toHaveLength(1)
    expect(found.docs[0]!.productName).toBe('Own Bar')
  })

  it('the OTHER member reads it too, because the pantry is shared', async () => {
    // A per-member history answers the question half the time. Sam picking up a
    // packet Alex already checked is the exact repeat this collection prevents.
    const row = await payload.create({
      collection: 'scans',
      data: { barcode: '1000000000002', productName: 'Shared Bar', member: alex.id },
      user: alex,
      overrideAccess: false,
    })

    const seenBySam = await payload.find({
      collection: 'scans',
      where: { id: { equals: row.id } },
      user: sam,
      overrideAccess: false,
    })
    expect(seenBySam.docs).toHaveLength(1)
  })

  it('a member cannot record a scan in the other member\'s name', async () => {
    // The member comes from the session, never from the body. An entry says who
    // checked the packet, and a forgeable one says nothing at all.
    const row = await payload.create({
      collection: 'scans',
      data: { barcode: '1000000000003', productName: 'Forged Bar', member: sam.id },
      user: alex,
      overrideAccess: false,
    })
    expect(idOf(row.member)).toBe(alex.id)
    expect(idOf(row.member)).not.toBe(sam.id)
  })

  it('a signed out request is refused, so the history stays behind the passkey', async () => {
    await payload.create({
      collection: 'scans',
      data: { barcode: '1000000000004', productName: 'Private Bar', member: alex.id },
      user: alex,
      overrideAccess: false,
    })

    // A boolean read rule REJECTS rather than returning an empty page, which is
    // the same shape every other household collection here has.
    await expect(
      payload.find({ collection: 'scans', user: null, overrideAccess: false }),
    ).rejects.toThrow()
  })

  it('UPDATE is denied to everyone, so a recorded reading cannot be rewritten', async () => {
    const row = await payload.create({
      collection: 'scans',
      data: {
        barcode: '1000000000005',
        productName: 'Fixed Bar',
        member: alex.id,
        readings: { gluten: { status: 'contains' } },
      },
      user: alex,
      overrideAccess: false,
    })

    await expect(
      payload.update({
        collection: 'scans',
        id: row.id,
        data: { readings: { gluten: { status: 'absent' } } },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('DELETE is denied to everyone, because pruning is not a slice one feature', async () => {
    const row = await payload.create({
      collection: 'scans',
      data: { barcode: '1000000000006', productName: 'Permanent Bar', member: alex.id },
      user: alex,
      overrideAccess: false,
    })

    await expect(
      payload.delete({ collection: 'scans', id: row.id, user: alex, overrideAccess: false }),
    ).rejects.toThrow()
  })

  it('all four allergen states persist and read back unchanged', async () => {
    // `absent` and `unknown` collapsing into one another is the failure the four
    // state model exists to prevent, and a round trip is where it would happen.
    const row = await payload.create({
      collection: 'scans',
      data: {
        barcode: '1000000000007',
        productName: 'Four State Bar',
        member: alex.id,
        readings: {
          gluten: { status: 'contains', source: 'ingredients', matched: ['en:malt-flavouring'] },
          dairy: { status: 'traces', source: 'tags', matched: [] },
        },
      },
      user: alex,
      overrideAccess: false,
    })

    const read = await payload.findByID({
      collection: 'scans',
      id: row.id,
      user: alex,
      overrideAccess: false,
    })
    expect(read.readings?.gluten?.status).toBe('contains')
    expect(read.readings?.gluten?.source).toBe('ingredients')
    expect(read.readings?.gluten?.matched).toEqual(['en:malt-flavouring'])
    expect(read.readings?.dairy?.status).toBe('traces')

    const absent = await payload.create({
      collection: 'scans',
      data: {
        barcode: '1000000000008',
        member: alex.id,
        readings: { gluten: { status: 'absent' }, dairy: { status: 'unknown' } },
      },
      user: alex,
      overrideAccess: false,
    })
    expect(absent.readings?.gluten?.status).toBe('absent')
    expect(absent.readings?.dairy?.status).toBe('unknown')
    expect(absent.readings?.dairy?.status).not.toBe('absent')
  })

  it('defaults to unknown, so a row nobody filled in claims nothing', async () => {
    const row = await payload.create({
      collection: 'scans',
      data: { barcode: '1000000000009', member: alex.id },
      user: alex,
      overrideAccess: false,
    })
    expect(row.readings?.gluten?.status).toBe('unknown')
    expect(row.readings?.dairy?.status).toBe('unknown')
    expect(row.readings?.gluten?.source).toBe('none')
  })

  it('records one row per scan EVENT, never one per barcode', async () => {
    // Upserting on the barcode would destroy the record of who checked the
    // packet first, which is half of what the screen is for.
    const barcode = '1000000000010'
    await payload.create({
      collection: 'scans',
      data: { barcode, productName: 'Twice Bar', member: alex.id },
      user: alex,
      overrideAccess: false,
    })
    await payload.create({
      collection: 'scans',
      data: { barcode, productName: 'Twice Bar', member: sam.id },
      user: sam,
      overrideAccess: false,
    })

    const found = await payload.find({
      collection: 'scans',
      where: { barcode: { equals: barcode } },
      user: alex,
      overrideAccess: false,
    })
    expect(found.docs).toHaveLength(2)
  })
})

describe('POST /scan looks the barcode up and records the scan in one request', () => {
  it('refuses a signed out caller', async () => {
    const { status } = await postScan(null, { barcode: FROSTED_FLAKES })
    expect(status).toBe(401)
  })

  it('refuses a request with no barcode', async () => {
    const { status } = await postScan(alex, {})
    expect(status).toBe(400)
  })

  it('returns the reading AND writes the history row, in one call', async () => {
    // One request, not two, so a scan can never produce a reading with no
    // history entry behind it.
    const { status, body } = await postScan(alex, { barcode: FROSTED_FLAKES })
    expect(status).toBe(200)

    const scan = await payload.findByID({
      collection: 'scans',
      id: body.scanId!,
      user: alex,
      overrideAccess: false,
    })
    expect(scan.barcode).toBe(FROSTED_FLAKES)
    expect(scan.productName).toBe('Frosted Flakes')
    expect(idOf(scan.member)).toBe(alex.id)
  })

  it('stores the reading the member acted on, heuristic source included', async () => {
    // Frosted Flakes is ADR 0001's product: empty allergens_tags, gluten only in
    // `ingredients`. The old rule reported it as gluten absent.
    const { body } = await postScan(alex, { barcode: FROSTED_FLAKES })
    const scan = await payload.findByID({
      collection: 'scans',
      id: body.scanId!,
      user: alex,
      overrideAccess: false,
    })

    expect(scan.readings?.gluten?.status).toBe('contains')
    expect(scan.readings?.gluten?.source).toBe('ingredients')
    expect(scan.readings?.gluten?.matched).toContain('en:malt-flavouring')
    expect(scan.readings?.gluten?.status).not.toBe('absent')
  })

  it('stores the RAW product too, so a later mapping change cannot rewrite history', async () => {
    const { body } = await postScan(alex, { barcode: CRUESLY })
    const scan = await payload.findByID({
      collection: 'scans',
      id: body.scanId!,
      user: alex,
      overrideAccess: false,
    })
    expect((scan.raw as { allergens_tags?: string[] })?.allergens_tags).toContain('en:gluten')
  })

  it('RECORDS A MISS, because that is the answer worth not repeating in a shop', async () => {
    const { status, body } = await postScan(alex, { barcode: MISSING })
    expect(status).toBe(200)
    expect(body.reason).toBe('miss')

    const scan = await payload.findByID({
      collection: 'scans',
      id: body.scanId!,
      user: alex,
      overrideAccess: false,
    })
    expect(scan.productName).toBeNull()
    expect(scan.readings?.gluten?.status).toBe('unknown')
    expect(scan.readings?.dairy?.status).toBe('unknown')
  })

  it('writes NO row when the lookup was rate limited, because we never asked', async () => {
    // A row claiming Open Food Facts has no data would be a lie about a call
    // that did not happen, and the member would read it in a shop.
    const before = await payload.find({
      collection: 'scans',
      where: { barcode: { equals: RATE_LIMITED } },
      user: alex,
      overrideAccess: false,
    })

    const { status, body } = await postScan(alex, { barcode: RATE_LIMITED })
    expect(status).toBe(429)
    expect(body.reason).toBe('rate-limited')

    const after = await payload.find({
      collection: 'scans',
      where: { barcode: { equals: RATE_LIMITED } },
      user: alex,
      overrideAccess: false,
    })
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('names the EARLIER check, and never reports itself as it', async () => {
    // The question a member actually has the second time they pick up a packet.
    const first = await postScan(alex, { barcode: REPEAT })
    expect(first.body.previous).toBeNull()

    const second = await postScan(sam, { barcode: REPEAT })
    expect(second.body.previous).not.toBeNull()
    expect(second.body.previous!.member).toBe('Alex')
  })

  it('hands back the id of a food that already carries the barcode', async () => {
    const food: Food = await payload.create({
      collection: 'foods',
      data: {
        name: 'Scan Known Packet',
        barcode: CRUESLY,
        macros: { calories: 100, protein: 5, carbs: 20, fat: 2, fiber: 3 },
      },
      user: alex,
      overrideAccess: false,
    })

    const { body } = await postScan(alex, { barcode: CRUESLY })
    expect(body.existingFoodId).toBe(food.id)
  })

  it('writes NOTHING to foods, which is the whole point of the scan screen', async () => {
    const before = await payload.count({ collection: 'foods', user: alex, overrideAccess: false })
    await postScan(alex, { barcode: FROSTED_FLAKES })
    const after = await payload.count({ collection: 'foods', user: alex, overrideAccess: false })
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('ignores a member in the body and uses the session', async () => {
    const { body } = await postScan(sam, { barcode: FROSTED_FLAKES, member: alex.id })
    const scan = await payload.findByID({
      collection: 'scans',
      id: body.scanId!,
      user: sam,
      overrideAccess: false,
    })
    expect(idOf(scan.member)).toBe(sam.id)
  })
})
