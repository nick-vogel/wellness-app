// The admin shows a refusal in a toast that does not scroll, so a much-used
// item names a few of its uses and counts the rest.
const SHOWN = 5

export const listUses = (totalDocs: number, names: (string | null | undefined)[]): string => {
  const shown = names.slice(0, SHOWN).map((name) => `"${name}"`)
  const more = totalDocs - shown.length
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '')
}
