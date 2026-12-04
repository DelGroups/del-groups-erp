/**
 * VAT_GL (VAT-1): VAT split in the general ledger (sales Kt 521.01, purchases Dt 241.01). Server-only switch,
 * off unless "true". The database cannot read it: postings follow company_settings.vat_gl_enabled, which Del
 * turns on with one SQL update. This flag is for the app side (VAT screens that read vat_gl_history_gap());
 * keep both in step.
 */
export function isVatGlEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.VAT_GL ?? "").trim().toLowerCase() === "true";
}
