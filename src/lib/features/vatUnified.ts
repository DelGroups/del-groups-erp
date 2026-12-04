/**
 * VAT_UNIFIED (VAT-U1): one VAT model in the sales invoice forms. No "official / unofficial" switch and no
 * VAT 0% / 18% box: every line carries the company VAT rate inside its price, a user with can_change_vat may
 * set it to 0 with a reason. Server-only switch, off unless "true". The database follows
 * company_settings.vat_unified_enabled (save_sales_invoice_draft recomputes the totals); turn both on together.
 */
export function isVatUnifiedEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.VAT_UNIFIED ?? "").trim().toLowerCase() === "true";
}
