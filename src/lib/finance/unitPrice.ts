/**
 * Unit prices are shown with 2 decimals; a net price of "prices include VAT" (VAT-INCL-1) keeps 4, so
 * 8.4746 is not shown as 8.47.
 */
export function unitPriceDecimals(price: number): 2 | 4 {
  return Math.abs(price * 100 - Math.round(price * 100)) > 0.001 ? 4 : 2;
}

export function unitPriceText(price: number): string {
  return price.toFixed(unitPriceDecimals(price));
}
