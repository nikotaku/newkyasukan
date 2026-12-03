export type SupplyMinimum = { quantity: number; quantity_confirmed: boolean; minimum_quantity: number | null };
export function isBelowMinimum(item: SupplyMinimum) {
  return item.quantity_confirmed && item.minimum_quantity != null && item.quantity < item.minimum_quantity;
}
