import * as XLSX from 'xlsx'

/**
 * A check, for one list on one sheet, that stops the import at a name listed
 * twice. The import keys every item by name, so the second would replace the
 * first with no word.
 */
export const rejectRepeats = (sheetName: string, what: string) => {
  const firstCell = new Map<string, string>()
  return (name: string, r: number, c: number, key = name): void => {
    const address = XLSX.utils.encode_cell({ r, c })
    const first = firstCell.get(key)
    if (first) {
      throw new Error(
        `${sheetName} ${address}: the ${what} "${name}" is already in ${first}. List it once.`,
      )
    }
    firstCell.set(key, address)
  }
}
