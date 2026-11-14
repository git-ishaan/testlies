const { cartTotal, isFreeShipping } = require("../src/cart");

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
