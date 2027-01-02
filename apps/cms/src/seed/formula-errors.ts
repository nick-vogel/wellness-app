import * as XLSX from 'xlsx'

/**
 * Stops the import at a cell whose formula failed. sheet_to_json reads such a
 * cell as null, the same as a blank one, so only the worksheet can tell.
 */
export const rejectFormulaError = (
  sheet: XLSX.WorkSheet,
  sheetName: string,
  r: number,
  c: number,
): void => {
  const address = XLSX.utils.encode_cell({ r, c })
  const cell: XLSX.CellObject | undefined = sheet[address]
  if (cell?.t === 'e') {
    throw new Error(`${sheetName} ${address}: formula error ${cell.w ?? cell.v}. Fix the cell.`)
  }
}
