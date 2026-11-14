/** Unit price after the bulk discount: 10% off from 10 items. */
function unitPrice(base, qty) {
  if (qty >= 10) {
    return base * 0.9;
  }
  return base;
}

function lineTotal(base, qty) {
  return unitPrice(base, qty) * qty;
}

module.exports = { unitPrice, lineTotal };
