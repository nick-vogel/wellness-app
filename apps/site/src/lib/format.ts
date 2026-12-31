// Sheet-derived and merged quantities carry float noise (0.8333333332999999);
// two decimals is plenty for a kitchen quantity.
export const formatQty = (qty: number): string => {
  const rounded = Math.round(qty * 100) / 100
  return String(rounded)
}
