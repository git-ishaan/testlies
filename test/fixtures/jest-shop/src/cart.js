const { lineTotal } = require("./price");

function cartTotal(items) {
  let total = 0;
  for (const item of items) {
    total = total + lineTotal(item.base, item.qty);
  }
  return total;
}

function isFreeShipping(items) {
  return cartTotal(items) > 100 && items.length > 0;
}

module.exports = { cartTotal, isFreeShipping };
