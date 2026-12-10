/**
 * TR-1: money transfers between cash and bank accounts. Pure helpers shared by the ledger, the
 * transfer dialog and the tests. The database (post_cash_transfer) checks everything again.
 */

export type TransferDirection = "in" | "out";

/**
 * Which way a TRANSFER ledger row moves its own account: a transfer leg keeps its legacy type
 * (Mədaxil = money in, Məxaric = money out). Old rows of type "transfer" with no direction move
 * nothing (null), as before.
 */
export function transferDirection(legacyType: string | null | undefined): TransferDirection | null {
  const t = String(legacyType ?? "").toLowerCase();
  if (t.includes("mədaxil") || t.includes("medaxil") || t.endsWith("daxil")) return "in";
  if (t.includes("məxaric") || t.includes("mexaric") || t.endsWith("xaric")) return "out";
  return null;
}

/** Signed effect of a transfer row on its account's balance (in +, out −, unknown 0). */
export function transferSignedAmount(legacyType: string | null | undefined, amount: number): number {
  const d = transferDirection(legacyType);
  return d === "in" ? amount : d === "out" ? -amount : 0;
}

export interface TransferForm {
  fromAccountId: string | null;
  toAccountId: string | null;
  amount: string;
  fee: string;
  date: string;
  /** CUR-2: what arrives, when the two accounts have different currencies. */
  amountTo?: string | null;
}

export type TransferFieldErrors = Partial<Record<"from" | "to" | "amount" | "amountTo" | "fee" | "date", string>>;

function money(value: string): number | null {
  const v = String(value ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

/**
 * Field errors (i18n keys under cashTransfers.errors) for the dialog: both accounts, different,
 * amount > 0, fee >= 0, amount + fee within the source balance, date not in the future.
 */
export function validateTransferForm(form: TransferForm, ctx: { sourceBalance: number | null; today: string }): TransferFieldErrors {
  const errors: TransferFieldErrors = {};
  if (!form.fromAccountId) errors.from = "cashTransfers.errors.fromRequired";
  if (!form.toAccountId) errors.to = "cashTransfers.errors.toRequired";
  else if (form.fromAccountId && form.fromAccountId === form.toAccountId) errors.to = "cashTransfers.errors.sameAccount";
  const amount = money(form.amount);
  const fee = money(form.fee) ?? 0;
  if (amount === null || Number.isNaN(amount) || amount <= 0) errors.amount = "cashTransfers.errors.amountPositive";
  if (Number.isNaN(fee) || fee < 0) errors.fee = "cashTransfers.errors.feeNonNegative";
  if (!errors.amount && !errors.fee && ctx.sourceBalance !== null && (amount as number) + fee > ctx.sourceBalance + 0.0001) {
    errors.amount = "cashTransfers.errors.notEnough";
  }
  if (form.amountTo != null) {
    const amountTo = money(form.amountTo);
    if (amountTo === null || Number.isNaN(amountTo) || amountTo <= 0) errors.amountTo = "cashTransfers.errors.amountPositive";
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) errors.date = "cashTransfers.errors.dateRequired";
  else if (form.date > ctx.today) errors.date = "cashTransfers.errors.futureDate";
  return errors;
}

export function parseTransferMoney(value: string): number {
  const n = money(value);
  return n === null || Number.isNaN(n) ? 0 : n;
}

export interface TransferListRow {
  transferNo: string;
  transferDate: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  fee: number;
  status: "posted" | "cancelled";
  notes: string | null;
}

export interface TransferFilter {
  search: string;
  status: "all" | "posted" | "cancelled";
  accountId: string | null;
  from: string | null;
  to: string | null;
}

/** The rows of the transfer list that match the filters (number or note search, either side of the account). */
export function filterTransfers<R extends TransferListRow>(rows: readonly R[], f: TransferFilter): R[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (f.status === "all" || r.status === f.status) &&
      (!f.accountId || r.fromAccountId === f.accountId || r.toAccountId === f.accountId) &&
      (!f.from || r.transferDate >= f.from) &&
      (!f.to || r.transferDate <= f.to) &&
      (!q || r.transferNo.toLowerCase().includes(q) || (r.notes ?? "").toLowerCase().includes(q)),
  );
}

/** Totals of the posted transfers among the rows (cancelled ones moved no money). */
export function transferTotals(rows: readonly TransferListRow[]): { amount: number; fee: number; count: number } {
  return rows.reduce(
    (acc, r) => (r.status === "posted" ? { amount: Math.round((acc.amount + r.amount) * 100) / 100, fee: Math.round((acc.fee + r.fee) * 100) / 100, count: acc.count + 1 } : acc),
    { amount: 0, fee: 0, count: 0 },
  );
}

export function cashTransferHref(id: string): string {
  return `/cash-bank/transfers/${id}`;
}
