/** What Playwright runs by default (`testMatch`), so no spec it would run is left out. */
export const SPEC_FILES = '**/*.@(spec|test).?(c|m)[jt]s?(x)'

/** `--parts=3`, or four parts. Never more parts than there are files. */
export const partCount = (args, files) => {
  const [arg, ...rest] = args
  const parts = arg === undefined ? 4 : Number(/^--parts=(\d+)$/.exec(arg)?.[1])
  if (rest.length > 0 || !(parts >= 1)) {
    throw new Error('Usage: pnpm test:e2e:full [--parts=<number of parts, 4 by default>]')
  }
  return Math.min(parts, files)
}

/**
 * Splits the spec files into `parts` of about the same size, the largest file
 * first. A file's length stands in for its time, so there are no timings to keep.
 * A file is never split: its tests share fixtures.
 */
export const planParts = (files, parts) => {
  const plan = Array.from({ length: parts }, () => ({ size: 0, files: [] }))
  for (const { file, size } of [...files].sort((a, b) => b.size - a.size || a.file.localeCompare(b.file))) {
    const smallest = plan.reduce((least, part) => (part.size < least.size ? part : least))
    smallest.size += size
    smallest.files.push(file)
  }
  return plan.map((part) => part.files)
}
