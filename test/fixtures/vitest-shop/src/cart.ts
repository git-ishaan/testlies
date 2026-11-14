import { lineTotal } from "./price.js";

export interface Item {
  base: number;
  qty: number;
}

export function cartTotal(items: Item[]): number {
  let total = 0;
  for (const item of items) {
    total = total + lineTotal(item.base, item.qty);
  }
  return total;
}

export function isFreeShipping(items: Item[]): boolean {
  return cartTotal(items) > 100 && items.length > 0;
}
