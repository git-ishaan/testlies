export function money(cents: number): string {
  const negative = cents < 0;
  const value = (Math.abs(cents) / 100).toFixed(2);
  return negative ? `-$${value}` : `$${value}`;
}
