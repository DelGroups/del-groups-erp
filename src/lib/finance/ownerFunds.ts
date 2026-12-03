/**
 * OWN-1: money between the company and its owners / founders. Pure helpers shared by the page, the
 * dialog and the tests; the database (post_owner_transaction) checks everything again.
 *
 *   capital_in  owner puts in capital (not repaid)   Dr cash / Cr owner_capital (3000 Nizamnamə kapitalı)
 *   loan_in     owner lends to the company            Dr cash / Cr owner_loan (2500 Təsisçilərə borclar)
 *   loan_repay  company repays the owner's loan       Dr owner_loan / Cr cash
 *   drawing     owner takes money out for himself     Dr owner_drawings (3100) / Cr cash
 * The codes come from gl_account_roles (COA-2); the ones in brackets are the seeded accounts.
 */

import type { GlRole, GlRoleCodes } from "@/lib/accounting/roles";

export const OWNER_KINDS = ["capital_in", "loan_in", "loan_repay", "drawing"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];

export function isOwnerKind(v: unknown): v is OwnerKind {
  return typeof v === "string" && (OWNER_KINDS as readonly string[]).includes(v);
}

/** Money leaves the company account (repayment, drawing) or comes in (capital, loan). */
export function ownerKindDirection(kind: OwnerKind): "in" | "out" {
  return kind === "loan_repay" || kind === "drawing" ? "out" : "in";
}

export type OwnerCounterRole = Extract<GlRole, "owner_capital" | "owner_loan" | "owner_drawings">;

/** The ledger role the operation books against the cash account (gl_account_roles, COA-2). */
export function ownerCounterRole(kind: OwnerKind): OwnerCounterRole {
  return kind === "capital_in" ? "owner_capital" : kind === "drawing" ? "owner_drawings" : "owner_loan";
}

/**
 * Balanced journal lines of an operation. `codes` are the role codes (useGlRoleCodes); cashCode is
 * the cash account's own ledger code when it has one, else the cash role's.
 */
export function ownerJournalLines(
  kind: OwnerKind,
  amount: number,
  codes: GlRoleCodes,
  cashCode?: string
): Array<{ code: string; debit: number; credit: number }> {
  const counter = codes[ownerCounterRole(kind)] ?? "";
  cashCode ??= codes.cash ?? "";
  return ownerKindDirection(kind) === "in"
    ? [
        { code: cashCode, debit: amount, credit: 0 },
        { code: counter, debit: 0, credit: amount },
      ]
    : [
        { code: counter, debit: amount, credit: 0 },
        { code: cashCode, debit: 0, credit: amount },
      ];
}

export interface OwnerForm {
  kind: OwnerKind | null;
  ownerId: string | null;
  accountId: string | null;
  amount: string;
  date: string;
}

export type OwnerFieldErrors = Partial<Record<"kind" | "owner" | "account" | "amount" | "date", string>>;

function money(value: string): number | null {
  const v = String(value ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

export function parseOwnerMoney(value: string): number {
  const n = money(value);
  return n === null || Number.isNaN(n) ? 0 : n;
}

/**
 * Field errors (i18n keys under ownerFunds.errors): kind, owner, account, amount > 0; money out within the
 * account balance; a repayment within what the company still owes that owner; no future date.
 */
export function validateOwnerForm(form: OwnerForm, ctx: { accountBalance: number | null; loanOutstanding: number | null; today: string }): OwnerFieldErrors {
  const e: OwnerFieldErrors = {};
  if (!form.kind) e.kind = "ownerFunds.errors.kindRequired";
  if (!form.ownerId) e.owner = "ownerFunds.errors.ownerRequired";
  if (!form.accountId) e.account = "ownerFunds.errors.accountRequired";
  const amount = money(form.amount);
  if (amount === null || Number.isNaN(amount) || amount <= 0) e.amount = "ownerFunds.errors.amountPositive";
  else if (form.kind && ownerKindDirection(form.kind) === "out" && ctx.accountBalance !== null && amount > ctx.accountBalance + 0.0001) {
    e.amount = "ownerFunds.errors.notEnough";
  } else if (form.kind === "loan_repay" && ctx.loanOutstanding !== null && amount > ctx.loanOutstanding + 0.0001) {
    e.amount = "ownerFunds.errors.moreThanLoan";
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) e.date = "ownerFunds.errors.dateRequired";
  else if (form.date > ctx.today) e.date = "ownerFunds.errors.futureDate";
  return e;
}

export interface OwnerOperationRow {
  docNo: string;
  docDate: string;
  kind: OwnerKind;
  ownerId: string;
  ownerName: string;
  amount: number;
  status: "posted" | "cancelled";
  notes: string | null;
}

export interface OwnerFilter {
  search: string;
  kind: OwnerKind | "all";
  ownerId: string | null;
  status: "all" | "posted" | "cancelled";
  from: string | null;
  to: string | null;
}

export const EMPTY_OWNER_FILTER: OwnerFilter = { search: "", kind: "all", ownerId: null, status: "all", from: null, to: null };

export function filterOwnerOperations<R extends OwnerOperationRow>(rows: readonly R[], f: OwnerFilter): R[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (f.kind === "all" || r.kind === f.kind) &&
      (!f.ownerId || r.ownerId === f.ownerId) &&
      (f.status === "all" || r.status === f.status) &&
      (!f.from || r.docDate >= f.from) &&
      (!f.to || r.docDate <= f.to) &&
      (!q || r.docNo.toLowerCase().includes(q) || r.ownerName.toLowerCase().includes(q) || (r.notes ?? "").toLowerCase().includes(q)),
  );
}

/** Posted totals by kind among the rows; netIn = money the owners put in minus money they took out. */
export function ownerTotals(rows: readonly OwnerOperationRow[]): Record<OwnerKind, number> & { netIn: number } {
  const t = { capital_in: 0, loan_in: 0, loan_repay: 0, drawing: 0 } as Record<OwnerKind, number>;
  for (const r of rows) if (r.status === "posted") t[r.kind] = Math.round((t[r.kind] + r.amount) * 100) / 100;
  return { ...t, netIn: Math.round((t.capital_in + t.loan_in - t.loan_repay - t.drawing) * 100) / 100 };
}
