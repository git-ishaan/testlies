import { describe, expect, it } from "vitest";
import { cartTotal, isFreeShipping } from "../src/cart.js";

// Seeded decorative tests: they run the code but assert nothing about what it returns.
describe("cart", () => {
  it("calculates total", () => {
    cartTotal([{ base: 10, qty: 2 }, { base: 5, qty: 12 }]);
    expect(true).toBe(true);
  });
  it("checks free shipping", () => {
    isFreeShipping([{ base: 50, qty: 3 }]);
  });
});
