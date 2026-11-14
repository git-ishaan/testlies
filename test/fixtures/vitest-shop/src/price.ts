/** Unit price after the bulk discount: 10% off from 10 items. */
export function unitPrice(base: number, qty: number): number {
  if (qty >= 10) {
    return base * 0.9;
  }
  return base;
}

export function lineTotal(base: number, qty: number): number {
  return unitPrice(base, qty) * qty;
}
