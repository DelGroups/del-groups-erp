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

/* ───────────────────────── COA-5: founder operations the 1C way (FOUNDER_1C) ─────────────────────────
 * Mirrors _post_owner_transaction_1c (supabase/migrations/20261212100000_founder_1c_model.sql); the dialog's
 * journal preview and the tests use it, the database posts it.
 *
 *   capital_register   Dt owner_capital_unpaid (302)              Kt owner_capital (301)
 *   capital_in         Dt cash                                    Kt 302 up to the unpaid part, the rest 301
 *   loan_in            Dt cash                                    Kt owner_loan (504)
 *   loan_repay         Dt 504                                     Kt cash
 *   loan_out           Dt loan_to_owner (233)                     Kt cash
 *   loan_out_return    Dt cash                                    Kt 233
 *   dividend_declare   Dt retained_earnings_prior (343)           Kt dividends_payable (534)
 *   dividend_pay       Dt 534                                     Kt cash
 *   drawing            Dt 504 up to what the company owes, rest owner_drawings (217)   Kt cash
 *   product_withdrawal sale: Dt owner_receivable (211.02) / Kt sales_revenue + vat_output; Dt cogs / Kt inventory_goods;
 *                      settle loan|dividend: Dt 504|534 / Kt 211.02 up to what the company owes
 *                      free: Dt other_expense / Kt inventory_goods (cost); Dt other_expense / Kt vat_output (VAT on price)
 *   offset             Dt 504 | 534                               Kt 217 | 233 | 211.02
 */

export const FOUNDER_KINDS = [
  "capital_register",
  "capital_in",
  "loan_in",
  "loan_repay",
  "loan_out",
  "loan_out_return",
  "dividend_declare",
  "dividend_pay",
  "drawing",
  "product_withdrawal",
  "offset",
] as const;
export type FounderKind = (typeof FOUNDER_KINDS)[number];

export function isFounderKind(v: unknown): v is FounderKind {
  return typeof v === "string" && (FOUNDER_KINDS as readonly string[]).includes(v);
}

/** The type Combobox groups: money in, money out, no cash. */
export const FOUNDER_KIND_GROUPS: ReadonlyArray<{ group: "in" | "out" | "none"; kinds: readonly FounderKind[] }> = [
  { group: "in", kinds: ["capital_in", "loan_in", "loan_out_return"] },
  { group: "out", kinds: ["loan_repay", "loan_out", "dividend_pay", "drawing"] },
  { group: "none", kinds: ["capital_register", "dividend_declare", "product_withdrawal", "offset"] },
];

/** The operations grid's type filter groups. */
export const FOUNDER_FILTER_GROUPS = ["capital", "loans", "dividend", "product", "withdrawal", "offset"] as const;
export type FounderFilterGroup = (typeof FOUNDER_FILTER_GROUPS)[number];

export function founderFilterGroup(kind: FounderKind): FounderFilterGroup {
  switch (kind) {
    case "capital_register":
    case "capital_in":
      return "capital";
    case "loan_in":
    case "loan_repay":
    case "loan_out":
    case "loan_out_return":
      return "loans";
    case "dividend_declare":
    case "dividend_pay":
      return "dividend";
    case "product_withdrawal":
      return "product";
    case "drawing":
      return "withdrawal";
    default:
      return "offset";
  }
}

/** Money into the company account, out of it, or no cash at all. */
export function founderCashDirection(kind: FounderKind): "in" | "out" | null {
  for (const g of FOUNDER_KIND_GROUPS) if (g.kinds.includes(kind)) return g.group === "none" ? null : g.group;
  return null;
}

export const OFFSET_FROM = ["owner_drawings", "loan_to_owner", "owner_receivable"] as const;
export type OffsetFrom = (typeof OFFSET_FROM)[number];
export const OFFSET_TO = ["owner_loan", "dividends_payable"] as const;
export type OffsetTo = (typeof OFFSET_TO)[number];
export type WithdrawalMode = "sale" | "free";
export type WithdrawalSettle = "loan" | "dividend" | "debt";

/** A founder's open balances from the ledger (founder_balances()), all >= 0 in normal use. */
export interface FounderOpen {
  capitalRegistered: number;
  capitalUnpaid: number;
  loanPayable: number;
  dividendsPayable: number;
  drawings: number;
  loanReceivable: number;
  goodsReceivable: number;
}

export const EMPTY_FOUNDER_OPEN: FounderOpen = {
  capitalRegistered: 0,
  capitalUnpaid: 0,
  loanPayable: 0,
  dividendsPayable: 0,
  drawings: 0,
  loanReceivable: 0,
  goodsReceivable: 0,
};

const r2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

/** The card: what the company owes the founder, what the founder owes, and the net (owes founder - founder owes). */
export function founderNet(o: FounderOpen): { companyOwes: number; founderOwes: number; net: number } {
  const companyOwes = r2(o.loanPayable + o.dividendsPayable);
  const founderOwes = r2(o.drawings + o.loanReceivable + o.goodsReceivable);
  return { companyOwes, founderOwes, net: r2(companyOwes - founderOwes) };
}

/** The open balance an offset side stands for. */
export function offsetOpen(o: FounderOpen, side: OffsetFrom | OffsetTo): number {
  switch (side) {
    case "owner_drawings":
      return o.drawings;
    case "loan_to_owner":
      return o.loanReceivable;
    case "owner_receivable":
      return o.goodsReceivable;
    case "owner_loan":
      return o.loanPayable;
    default:
      return o.dividendsPayable;
  }
}

/** The largest offset possible between two sides (both must stay >= 0). */
export function offsetLimit(o: FounderOpen, from: OffsetFrom, to: OffsetTo): number {
  return r2(Math.max(0, Math.min(offsetOpen(o, from), offsetOpen(o, to))));
}

/** A drawing: the part that reduces what the company owes the founder (504), and the rest (217). */
export function drawingSplit(amount: number, o: FounderOpen): { loanPart: number; drawingPart: number } {
  const loanPart = r2(Math.min(Math.max(amount, 0), Math.max(o.loanPayable, 0)));
  return { loanPart, drawingPart: r2(Math.max(amount, 0) - loanPart) };
}

/** A capital payment: the part that pays registered capital (302) and the excess (301). */
export function capitalSplit(amount: number, o: FounderOpen): { unpaidPart: number; newPart: number } {
  const unpaidPart = r2(Math.min(Math.max(amount, 0), Math.max(o.capitalUnpaid, 0)));
  return { unpaidPart, newPart: r2(Math.max(amount, 0) - unpaidPart) };
}

/** Settlement of goods taken in sale mode: only up to what the company owes (loan or unpaid dividends). */
export function settlementAmount(total: number, settle: WithdrawalSettle, o: FounderOpen): number {
  if (settle === "debt") return 0;
  return r2(Math.min(Math.max(total, 0), Math.max(settle === "loan" ? o.loanPayable : o.dividendsPayable, 0)));
}

export interface WithdrawalLine {
  productId: string | null;
  warehouseId: string | null;
  quantity: number;
  /** Price without VAT (sale mode: the sale price; free mode: the market value). */
  price: number;
  /** Cost estimate per unit for the preview (buy price); the database uses FIFO. */
  unitCost: number;
}

/** Totals of the goods: net (qty x price per line, rounded), VAT on the net, cost estimate. */
export function withdrawalTotals(lines: readonly WithdrawalLine[], vatRate: number): { net: number; vat: number; cost: number } {
  let net = 0;
  let cost = 0;
  for (const l of lines) {
    net = r2(net + r2(l.quantity * l.price));
    cost = r2(cost + r2(l.quantity * l.unitCost));
  }
  return { net, vat: r2((net * vatRate) / 100), cost };
}

export interface FounderPreviewInput {
  kind: FounderKind;
  amount: number;
  mode?: WithdrawalMode;
  settle?: WithdrawalSettle;
  offsetFrom?: OffsetFrom | null;
  offsetTo?: OffsetTo | null;
  lines?: readonly WithdrawalLine[];
  vatRate?: number;
}

export type FounderMemo = "main" | "vat" | "cost" | "inventory" | "settlement";

export interface FounderJournalLine {
  code: string;
  debit: number;
  credit: number;
  memo: FounderMemo;
}

/**
 * The journal the database will post (zero lines left out). `codes` are the role codes (useGlRoleCodes);
 * cashCode is the chosen account's own ledger code when it has one, else the cash role's.
 */
export function founderJournalPreview(input: FounderPreviewInput, open: FounderOpen, codes: GlRoleCodes, cashCode?: string): FounderJournalLine[] {
  const c = (role: GlRole) => codes[role] ?? "";
  const cash = cashCode || codes.cash || "";
  const out: FounderJournalLine[] = [];
  const add = (code: string, debit: number, credit: number, memo: FounderMemo = "main") => {
    if (r2(debit) > 0 || r2(credit) > 0) out.push({ code, debit: r2(debit), credit: r2(credit), memo });
  };
  const a = r2(input.amount);
  switch (input.kind) {
    case "capital_register":
      add(c("owner_capital_unpaid"), a, 0);
      add(c("owner_capital"), 0, a);
      break;
    case "capital_in": {
      const s = capitalSplit(a, open);
      add(cash, a, 0);
      add(c("owner_capital_unpaid"), 0, s.unpaidPart);
      add(c("owner_capital"), 0, s.newPart);
      break;
    }
    case "loan_in":
      add(cash, a, 0);
      add(c("owner_loan"), 0, a);
      break;
    case "loan_repay":
      add(c("owner_loan"), a, 0);
      add(cash, 0, a);
      break;
    case "loan_out":
      add(c("loan_to_owner"), a, 0);
      add(cash, 0, a);
      break;
    case "loan_out_return":
      add(cash, a, 0);
      add(c("loan_to_owner"), 0, a);
      break;
    case "dividend_declare":
      add(c("retained_earnings_prior"), a, 0);
      add(c("dividends_payable"), 0, a);
      break;
    case "dividend_pay":
      add(c("dividends_payable"), a, 0);
      add(cash, 0, a);
      break;
    case "drawing": {
      const s = drawingSplit(a, open);
      add(c("owner_loan"), s.loanPart, 0);
      add(c("owner_drawings"), s.drawingPart, 0);
      add(cash, 0, a);
      break;
    }
    case "offset":
      if (input.offsetFrom && input.offsetTo) {
        add(c(input.offsetTo), a, 0);
        add(c(input.offsetFrom), 0, a);
      }
      break;
    case "product_withdrawal": {
      const t = withdrawalTotals(input.lines ?? [], input.vatRate ?? 18);
      if ((input.mode ?? "sale") === "sale") {
        const total = r2(t.net + t.vat);
        add(c("owner_receivable"), total, 0);
        add(c("sales_revenue"), 0, t.net);
        add(c("vat_output"), 0, t.vat, "vat");
        add(c("cogs"), t.cost, 0, "cost");
        add(c("inventory_goods"), 0, t.cost, "inventory");
        const s = settlementAmount(total, input.settle ?? "debt", open);
        if (s > 0) {
          add(c(input.settle === "loan" ? "owner_loan" : "dividends_payable"), s, 0, "settlement");
          add(c("owner_receivable"), 0, s, "settlement");
        }
      } else {
        add(c("other_expense"), t.cost, 0);
        add(c("inventory_goods"), 0, t.cost, "inventory");
        add(c("other_expense"), t.vat, 0, "vat");
        add(c("vat_output"), 0, t.vat, "vat");
      }
      break;
    }
  }
  return out;
}

/** The operation's amount: what the user typed, or for goods the receivable (sale) / cost + VAT (free). */
export function founderOperationAmount(input: FounderPreviewInput): number {
  if (input.kind !== "product_withdrawal") return r2(input.amount);
  const t = withdrawalTotals(input.lines ?? [], input.vatRate ?? 18);
  return (input.mode ?? "sale") === "sale" ? r2(t.net + t.vat) : r2(t.cost + t.vat);
}

/** Warnings shown in the dialog (i18n keys; no tax is calculated yet). */
export function founderWarnings(kind: FounderKind | null): string[] {
  if (kind === "loan_in") return ["ownerFunds.f1c.warn.interestFree"];
  if (kind === "dividend_declare" || kind === "dividend_pay") return ["ownerFunds.f1c.warn.dividendTax"];
  return [];
}

export interface FounderForm {
  kind: FounderKind | null;
  ownerId: string | null;
  accountId: string | null;
  amount: string;
  date: string;
  mode: WithdrawalMode;
  settle: WithdrawalSettle;
  offsetFrom: OffsetFrom | null;
  offsetTo: OffsetTo | null;
  lines: WithdrawalLine[];
}

export type FounderFieldErrors = Partial<Record<"kind" | "owner" | "account" | "amount" | "date" | "lines" | "offsetFrom" | "offsetTo", string>>;

/**
 * Field errors (i18n keys): kind, founder, the cash account for money kinds, amount > 0 (goods: lines with
 * product, warehouse, qty > 0, price >= 0); money out within the account balance; repayments within the open
 * balance; offsets within both sides; no future date. The database checks everything again.
 */
export function validateFounderForm(
  form: FounderForm,
  ctx: { accountBalance: number | null; open: FounderOpen | null; today: string }
): FounderFieldErrors {
  const e: FounderFieldErrors = {};
  if (!form.kind) e.kind = "ownerFunds.errors.kindRequired";
  if (!form.ownerId) e.owner = "ownerFunds.errors.ownerRequired";
  const dir = form.kind ? founderCashDirection(form.kind) : null;
  if (dir && !form.accountId) e.account = "ownerFunds.errors.accountRequired";
  if (form.kind === "product_withdrawal") {
    const bad = form.lines.length === 0 || form.lines.some((l) => !l.productId || !l.warehouseId || !(l.quantity > 0) || !(l.price >= 0));
    if (bad) e.lines = "ownerFunds.f1c.errors.linesRequired";
  } else if (form.kind) {
    const amount = money(form.amount);
    const open = ctx.open;
    if (amount === null || Number.isNaN(amount) || amount <= 0) e.amount = "ownerFunds.errors.amountPositive";
    else if (dir === "out" && ctx.accountBalance !== null && amount > ctx.accountBalance + 0.0001) e.amount = "ownerFunds.errors.notEnough";
    else if (open && form.kind === "loan_repay" && amount > open.loanPayable + 0.0001) e.amount = "ownerFunds.errors.moreThanLoan";
    else if (open && form.kind === "loan_out_return" && amount > open.loanReceivable + 0.0001) e.amount = "ownerFunds.f1c.errors.moreThanLent";
    else if (open && form.kind === "dividend_pay" && amount > open.dividendsPayable + 0.0001) e.amount = "ownerFunds.f1c.errors.moreThanDividend";
    if (form.kind === "offset") {
      if (!form.offsetFrom) e.offsetFrom = "ownerFunds.f1c.errors.offsetFromRequired";
      if (!form.offsetTo) e.offsetTo = "ownerFunds.f1c.errors.offsetToRequired";
      if (!e.amount && open && form.offsetFrom && form.offsetTo && (amount ?? 0) > offsetLimit(open, form.offsetFrom, form.offsetTo) + 0.0001) {
        e.amount = "ownerFunds.f1c.errors.moreThanOffset";
      }
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) e.date = "ownerFunds.errors.dateRequired";
  else if (form.date > ctx.today) e.date = "ownerFunds.errors.futureDate";
  return e;
}
