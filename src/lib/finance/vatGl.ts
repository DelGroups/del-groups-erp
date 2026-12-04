/**
 * VAT-1: the journal lines of a sales or purchase invoice, as supabase/migrations/20261213100000_vat_gl_split.sql
 * posts them (roles, not codes). Off, or no VAT on the document: the grand total, as before. On: the VAT
 * goes to vat_output / vat_input and revenue / inventory get the net amount. Used by previews and tests.
 */
export type VatGlLine = { role: string; debit: number; credit: number };

function money(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** The VAT the ledger splits: used only when 0 < VAT < total. */
export function vatGlAmount(total: number, vat: number): number {
  const t = money(total);
  const v = money(vat);
  return v > 0 && v < t ? v : 0;
}

export function vatGlSaleLines(total: number, vat: number, enabled: boolean): VatGlLine[] {
  const t = money(total);
  const v = enabled ? vatGlAmount(t, vat) : 0;
  const lines: VatGlLine[] = [
    { role: "ar_customers", debit: t, credit: 0 },
    { role: "sales_revenue", debit: 0, credit: money(t - v) },
  ];
  if (v > 0) lines.push({ role: "vat_output", debit: 0, credit: v });
  return lines;
}

export function vatGlPurchaseLines(
  total: number,
  vat: number,
  vatMode: "none" | "exclusive" | "inclusive",
  enabled: boolean
): VatGlLine[] {
  const t = money(total);
  const v = enabled && vatMode !== "none" ? vatGlAmount(t, vat) : 0;
  const lines: VatGlLine[] = [{ role: "inventory_goods", debit: money(t - v), credit: 0 }];
  if (v > 0) lines.push({ role: "vat_input", debit: v, credit: 0 });
  lines.push({ role: "ap_suppliers", debit: 0, credit: t });
  return lines;
}

/**
 * The FIFO layer cost of a purchase line. Exclusive prices are already net; inclusive prices carry VAT, and
 * with the split on the layer is scaled by (items gross − VAT) / items gross (4 decimals, like the column).
 */
export function vatGlLayerCost(
  unitPrice: number,
  itemsGross: number,
  vat: number,
  vatMode: "none" | "exclusive" | "inclusive",
  enabled: boolean
): number {
  const price = Number(unitPrice) || 0;
  const gross = Number(itemsGross) || 0;
  const v = money(vat);
  if (!enabled || vatMode !== "inclusive" || v <= 0 || gross <= v) return price;
  return Math.round((price * (gross - v)) / gross * 10000) / 10000;
}
