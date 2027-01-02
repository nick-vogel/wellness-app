/** A relationship value can be a plain id or a populated document. An empty one has no id. */
export const relationshipId = (value: unknown): string | undefined => {
  if (value == null || value === '') return undefined
  if (typeof value === 'object' && 'id' in value) {
    return String((value as { id: string | number }).id)
  }
  return String(value)
}
