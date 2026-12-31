import { KG_PER_POUND, daysBetween, type WeightSummary } from './weight'

// For people who lift: more than about 1.6 g/kg a day added no further muscle
// on average (Morton et al. 2018, https://pubmed.ncbi.nlm.nih.gov/28698222/).
const PROTEIN_GRAMS_PER_KG = 1.6
// The cutoff is an estimate, so a figure to the gram would claim too much.
const ROUND_TO_GRAMS = 5
const MAX_WEIGH_IN_AGE_DAYS = 30

/**
 * About how much protein to eat in a day, from the same recent average the
 * Weight page shows. Null when there is no weigh-in recent enough to go by.
 */
export const proteinGuideGrams = ({
  recentAverage,
  chart,
}: Pick<WeightSummary, 'recentAverage' | 'chart'>): number | null => {
  const newest = chart.points.at(-1)
  if (recentAverage.averageLbs === null || !newest) return null
  if (daysBetween(newest.day, chart.windowEndDay) > MAX_WEIGH_IN_AGE_DAYS) return null
  const grams = recentAverage.averageLbs * KG_PER_POUND * PROTEIN_GRAMS_PER_KG
  return Math.round(grams / ROUND_TO_GRAMS) * ROUND_TO_GRAMS
}
