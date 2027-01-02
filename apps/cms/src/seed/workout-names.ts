// The one place workout names are made canonical, so the seed and the fresh
// parse in verify-workouts.ts never disagree about a name.

// Applied to ALL seeded names, categories and exercises alike: collapse
// runs of whitespace and drop spaces around slashes, so the sheet's literal
// "Chest / Shoulders / Triceps" seeds as "Chest/Shoulders/Triceps".
export const normalizeWorkoutName = (raw: string): string =>
  raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*\/\s*/g, '/')

// Sheet-to-library aliases, applied AFTER normalization to exercise references
// in day templates and program rows. Any other name that isn't in the library
// stops the seed: fix the sheet, or add the name here.
const EXERCISE_ALIASES: Record<string, string> = {
  'BB Squat': 'BB Back Squat',
}

export const canonicalExerciseName = (raw: string): string => {
  const normalized = normalizeWorkoutName(raw)
  return EXERCISE_ALIASES[normalized] ?? normalized
}
