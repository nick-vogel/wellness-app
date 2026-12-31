// Single source of workout name canonicalization (Decision 5), shared by
// workouts.ts and verify-workouts.ts so the verify script's fresh re-parse
// applies the identical transform and never flags false mismatches.

// Applied to ALL seeded names, categories and exercises alike: collapse
// runs of whitespace and drop spaces around slashes, so the sheet's literal
// "Chest / Shoulders / Triceps" seeds as "Chest/Shoulders/Triceps".
export const normalizeWorkoutName = (raw: string): string =>
  raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*\/\s*/g, '/')

// Sheet-to-library aliases, applied AFTER normalization to exercise
// references in day templates and program rows. One entry, confirmed by
// Alex 2026-07-09: the "A Legs" column's "BB Squat" is the library's
// "BB Back Squat". Any other unmatched name throws at seed time (fail loud,
// resolve with Alex, extend this map).
const EXERCISE_ALIASES: Record<string, string> = {
  'BB Squat': 'BB Back Squat',
}

export const canonicalExerciseName = (raw: string): string => {
  const normalized = normalizeWorkoutName(raw)
  return EXERCISE_ALIASES[normalized] ?? normalized
}
