import { describe, expect, it } from "vitest";
import { lineTotal, unitPrice } from "../src/price.js";

describe("price", () => {
  it("charges full price below 10 items", () => {
    expect(unitPrice(10, 9)).toBe(10);
  });
  it("gives 10% off from exactly 10 items", () => {
    expect(unitPrice(10, 10)).toBe(9);
  });
  it("multiplies by quantity", () => {
    expect(lineTotal(10, 2)).toBe(20);
  });
});
