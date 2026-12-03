/**
 * VAT-2: VAT settlement rules, as supabase/migrations/20261216100000_vat_settlement.sql posts them. Pure: the
 * /finance/vat page builds its journal preview and validates its dialogs with these, and the tests use them.
 *
 *   offset      Dt vat_output (521.01) / Kt vat_input (241.01)
 *               at most the month's open payable and open receivable; default the smaller of the two
 *   pay_budget  Dt vat_output (521.01) / Kt the ƏDV deposit account's own 223 sub-account
 *               at most the month's open payable and the deposit account's balance
 */

export const VAT_SETTLEMENT_KINDS = ["offset", "pay_budget"] as const;
export type VatSettlementKind = (typeof VAT_SETTLEMENT_KINDS)[number];

export function isVatSettlementKind(v: unknown): v is VatSettlementKind {
  return typeof v === "string" && (VAT_SETTLEMENT_KINDS as readonly string[]).includes(v);
}

/** One month of vat_month_summary. */
export interface VatMonth {
  month: string; // YYYY-MM-01
  outputVat: number;
  inputVat: number;
  offsets: number;
  paidToBudget: number;
  openPayable: number;
  openReceivable: number;
}

export interface VatDepositAccount {
  id: string;
  name: string;
  balance: number;
  coaCode: string | null;
}

/** vat_settlement_preview(month). */
export interface VatPreview extends VatMonth {
  offsetDefault: number;
  vatOutputCode: string;
  vatInputCode: string;
  depositAccounts: VatDepositAccount[];
}

export interface VatJournalLine {
  code: string;
  name: "vat_output" | "vat_input" | "vat_deposit";
  debit: number;
  credit: number;
}

export function roundMoney(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** "1 234,50" / "1234.5" → 1234.5; empty → null; not a number → NaN. */
export function parseVatMoney(value: string): number | null {
  const v = String(value ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? roundMoney(n) : NaN;
}

/** The first day of the month of a YYYY-MM-DD date ("2025-01-17" → "2025-01-01"); null when not a date. */
export function vatPeriodMonth(date: string): string | null {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(date ?? ""));
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? `${m[1]}-${m[2]}-01` : null;
}

/** The most the operation may settle for the month (never negative). */
export function vatSettlementLimit(kind: VatSettlementKind, month: Pick<VatMonth, "openPayable" | "openReceivable">, depositBalance: number | null = null): number {
  const payable = Math.max(roundMoney(month.openPayable), 0);
  if (kind === "offset") return Math.max(Math.min(payable, roundMoney(month.openReceivable)), 0);
  const balance = depositBalance === null ? payable : Math.max(roundMoney(depositBalance), 0);
  return Math.min(payable, balance);
}

/** The amount the dialog proposes: the whole limit. */
export function vatSettlementDefault(kind: VatSettlementKind, month: Pick<VatMonth, "openPayable" | "openReceivable">, depositBalance: number | null = null): number {
  return vatSettlementLimit(kind, month, depositBalance);
}

/** The journal the operation posts: Dt 521.01 / Kt 241.01 (offset) or Kt the deposit sub-account (pay). */
export function vatSettlementLines(
  kind: VatSettlementKind,
  amount: number,
  codes: { vatOutput: string; vatInput: string; deposit: string | null }
): VatJournalLine[] {
  const a = roundMoney(amount);
  if (!(a > 0)) return [];
  const debit: VatJournalLine = { code: codes.vatOutput, name: "vat_output", debit: a, credit: 0 };
  if (kind === "offset") return [debit, { code: codes.vatInput, name: "vat_input", debit: 0, credit: a }];
  return [debit, { code: codes.deposit ?? "—", name: "vat_deposit", debit: 0, credit: a }];
}

export interface VatSettlementForm {
  kind: VatSettlementKind;
  month: string; // YYYY-MM-01
  accountId: string | null;
  amount: string;
  date: string;
}

export type VatFieldErrors = Partial<Record<"account" | "amount" | "date", string>>;

/**
 * Field errors (i18n keys under vatSettlement.errors), the same refusals as the database: amount > 0 and within
 * the limit (open payable; open receivable for an offset; the deposit balance for a payment), a deposit account
 * for a payment, a date inside or after the period and not in the future.
 */
export function validateVatSettlementForm(
  form: VatSettlementForm,
  ctx: { month: Pick<VatMonth, "openPayable" | "openReceivable">; depositBalance: number | null; today: string }
): VatFieldErrors {
  const e: VatFieldErrors = {};
  if (form.kind === "pay_budget" && !form.accountId) e.account = "vatSettlement.errors.vat_account_required";
  const amount = parseVatMoney(form.amount);
  if (amount === null || Number.isNaN(amount) || amount <= 0) {
    e.amount = "vatSettlement.errors.vat_amount_required";
  } else if (amount > Math.max(roundMoney(ctx.month.openPayable), 0) + 0.005) {
    e.amount = "vatSettlement.errors.vat_above_payable";
  } else if (form.kind === "offset" && amount > Math.max(roundMoney(ctx.month.openReceivable), 0) + 0.005) {
    e.amount = "vatSettlement.errors.vat_above_receivable";
  } else if (form.kind === "pay_budget" && ctx.depositBalance !== null && amount > Math.max(roundMoney(ctx.depositBalance), 0) + 0.005) {
    e.amount = "vatSettlement.errors.vat_deposit_insufficient";
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) e.date = "vatSettlement.errors.vat_date_required";
  else if (form.date > ctx.today) e.date = "vatSettlement.errors.vat_future_date";
  else if (form.date < form.month) e.date = "vatSettlement.errors.vat_date_before_period";
  return e;
}

/** The refusal codes of the migration (the text before ":" in the error message). */
export const VAT_ERROR_CODES = [
  "vat_gl_disabled",
  "vat_forbidden",
  "vat_kind_required",
  "vat_invalid",
  "vat_month_required",
  "vat_amount_required",
  "vat_future_date",
  "vat_date_before_period",
  "vat_account_required",
  "vat_above_payable",
  "vat_above_receivable",
  "vat_account_forbidden",
  "vat_account_not_found",
  "vat_not_deposit_account",
  "vat_deposit_insufficient",
  "vat_reason_required",
  "vat_not_found",
  "vat_already_cancelled",
  "vat_row_locked",
] as const;

/** "vat_above_payable: …" → "vatSettlement.errors.vat_above_payable"; null for any other message. */
export function vatErrorKey(message: string): string | null {
  const m = /\b(vat_[a-z_]+):/.exec(String(message ?? ""));
  if (!m) return null;
  return (VAT_ERROR_CODES as readonly string[]).includes(m[1]) ? `vatSettlement.errors.${m[1]}` : null;
}

export interface VatSettlementRow {
  id: string;
  docNo: string;
  kind: VatSettlementKind;
  periodMonth: string;
  docDate: string;
  amount: number;
  accountId: string | null;
  accountName: string | null;
  notes: string | null;
  status: "posted" | "cancelled";
  createdAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
}

/** Months newest first; total of the open payable and open receivable. */
export function sortVatMonths(rows: readonly VatMonth[]): VatMonth[] {
  return [...rows].sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
}

export function vatMonthTotals(rows: readonly VatMonth[]): Omit<VatMonth, "month"> {
  const t = { outputVat: 0, inputVat: 0, offsets: 0, paidToBudget: 0, openPayable: 0, openReceivable: 0 };
  for (const r of rows) {
    t.outputVat += r.outputVat;
    t.inputVat += r.inputVat;
    t.offsets += r.offsets;
    t.paidToBudget += r.paidToBudget;
    t.openPayable += r.openPayable;
    t.openReceivable += r.openReceivable;
  }
  return {
    outputVat: roundMoney(t.outputVat),
    inputVat: roundMoney(t.inputVat),
    offsets: roundMoney(t.offsets),
    paidToBudget: roundMoney(t.paidToBudget),
    openPayable: roundMoney(t.openPayable),
    openReceivable: roundMoney(t.openReceivable),
  };
}
