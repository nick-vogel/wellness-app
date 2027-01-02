import type { PayloadRequest } from 'payload'

import { dateStringInTz, todayInHousehold } from './day'
import type { RawWeightReading } from './weight'

const PAGE_SIZE = 100

export type ReadingsSoFar = {
  count: number
  /** Days with a reading, up to today in the household's zone. */
  distinctDays: number
  oldestDay: string
}

/**
 * The caller's own weight readings, newest first, a page at a time until
 * `isEnough` says so or there are no more.
 */
export const loadOwnWeightReadings = async (
  req: PayloadRequest,
  timezone: string,
  now: Date,
  isEnough: (soFar: ReadingsSoFar) => boolean,
): Promise<RawWeightReading[]> => {
  const today = todayInHousehold(timezone, now)
  const collected: RawWeightReading[] = []
  const days = new Set<string>()

  for (let page = 1; ; page += 1) {
    const batch = await req.payload.find({
      collection: 'weight-readings',
      where: { member: { equals: req.user!.id } },
      sort: '-recordedAt',
      limit: PAGE_SIZE,
      page,
      // No count of every reading: a page under its limit is the last one.
      pagination: false,
      depth: 0,
      req,
      overrideAccess: false,
    })

    let oldestDay: string | null = null
    for (const doc of batch.docs) {
      oldestDay = dateStringInTz(new Date(doc.recordedAt), timezone)
      if (oldestDay <= today) days.add(oldestDay)
      collected.push({
        id: doc.id,
        recordedAt: doc.recordedAt,
        weightKg: doc.weightKg,
        source: doc.source,
      })
    }

    if (batch.docs.length < PAGE_SIZE || oldestDay === null) return collected
    if (isEnough({ count: collected.length, distinctDays: days.size, oldestDay })) return collected
  }
}
