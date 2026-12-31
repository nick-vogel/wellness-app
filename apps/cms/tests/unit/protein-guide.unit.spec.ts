import { describe, expect, it } from 'vitest'

import { proteinGuideGrams } from '@/lib/proteinGuide'
import { summarizeWeightReadings, type RawWeightReading } from '@/lib/weight'

// wellness#119: about 1.6 g of protein per kg of the member's recent average
// weight. Every expected figure is worked out by hand from the weights below.

const TZ = 'America/New_York'
const NOW = new Date('2026-12-31T17:00:00.000Z')

const reading = (id: number, day: string, weightKg: number): RawWeightReading => ({
  id,
  recordedAt: `${day}T12:00:00.000Z`,
  weightKg,
  source: 'manual',
})

const guide = (...readings: RawWeightReading[]) =>
  proteinGuideGrams(summarizeWeightReadings(readings, TZ, NOW))

describe('proteinGuideGrams (wellness#119)', () => {
  it('is 1.6 g per kg, to the nearest 5 g', () => {
    // 81.65 kg is 180 lb: 130.6 g.
    expect(guide(reading(1, '2026-12-31', 81.65))).toBe(130)
    // 60 kg: 96 g.
    expect(guide(reading(1, '2026-12-31', 60))).toBe(95)
    // 83 kg: 132.8 g.
    expect(guide(reading(1, '2026-12-31', 83))).toBe(135)
  })

  it('follows the average of the last 7 weigh-in days, not the newest weigh-in', () => {
    // The last 7 days average 80 kg (128 g). The newest alone is 74 kg (118 g),
    // and the eighth day back, at 200 kg, would pull the average to 95 kg.
    expect(
      guide(
        reading(1, '2026-12-24', 200),
        reading(2, '2026-12-25', 81),
        reading(3, '2026-12-26', 81),
        reading(4, '2026-12-27', 81),
        reading(5, '2026-12-28', 81),
        reading(6, '2026-12-29', 81),
        reading(7, '2026-12-30', 81),
        reading(8, '2026-12-31', 74),
      ),
    ).toBe(130)
  })

  it('stays while the newest weigh-in is up to 30 days old, then goes', () => {
    expect(guide(reading(1, '2026-12-01', 80))).toBe(130)
    expect(guide(reading(1, '2026-11-30', 80))).toBeNull()
  })

  it('has nothing to say without a weigh-in', () => {
    expect(guide()).toBeNull()
  })
})
