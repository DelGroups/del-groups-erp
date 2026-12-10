/**
 * One payment from several accounts (IMP-5, Del 2026-11-04): the lines of the unified payment
 * dialog, their defaults, totals and checks, and the entry preview. Pure: the dialog, every
 * caller and the tests use the same functions. The database posts the lines as ONE payment
 * event and ONE journal entry (process_invoice_payment_event, create_partner_payment,
 * pay_import_payable, prepay_import_supplier, pay_import_cost_advance).
 */

import { aznToFc, fcToAzn } from "../currency/fx";

export const PAYMENT_METHODS = ["cash", "transfer", "card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PaymentDirection = "in" | "out";

/** A cash / bank account the dialog can pay from (or into). */
export interface PaymentAccountOption {
  id: string;
  name: string;
  /** accounts.type: "cash", "bank", "card" … (free text in older data). */
  type?: string | null;
  balance?: number | null;
  isVatAccount?: boolean | null;
  /** CUR-2: a foreign-currency account's currency; AZN (or nothing) for the others. */
  currency?: string | null;
}

/** CUR-2: the currency of a line on a foreign-currency account, or null for AZN. */
export function foreignCurrency(account: Pick<PaymentAccountOption, "currency"> | null | undefined): string | null {
  return account?.currency && account.currency !== "AZN" ? account.currency : null;
}

export interface PaymentLine {
  key: string;
  accountId: string | null;
  method: PaymentMethod;
  /** AZN. */
  amount: number;
  note: string | null;
  /** CUR-2: on a foreign-currency account, the amount in it and AZN per unit (amount follows from them). */
  currency?: string | null;
  amountFc?: number | null;
  rate?: number | null;
}

/** What one line sends to the database. */
export interface PaymentLinePayload {
  account_id: string;
  amount: number;
  method: string;
  note: string | null;
  /** CUR-2: only on a foreign-currency account. */
  amount_fc?: number;
  rate?: number;
}

const EPS = 0.005;
const cents = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100 + (n >= 0 ? 1e-7 : -1e-7)) / 100;

let seq = 0;
export function newPaymentLineKey(): string {
  seq += 1;
  return `pay-${Date.now().toString(36)}-${seq}`;
}

/** The method an account suggests: a cash desk → cash, a card → card, a bank account → transfer. */
export function methodForAccount(account: Pick<PaymentAccountOption, "type" | "name"> | null | undefined): PaymentMethod {
  const t = `${account?.type ?? ""} ${account?.name ?? ""}`.toLowerCase();
  if (/card|kart|карт/.test(t)) return "card";
  if (/cash|kassa|nağd|nagd|касс|налич/.test(t)) return "cash";
  if (/bank|банк/.test(t)) return "transfer";
  return account?.type ? "transfer" : "cash";
}

export interface InitialLinesInput {
  /** What is prefilled on the first line (the open balance, AZN). */
  amount: number;
  accounts: readonly PaymentAccountOption[];
  /** The account this user paid from last time, if it still exists. */
  lastAccountId?: string | null;
  /** Lines to start from instead (a preset such as the base / VAT split). */
  preset?: readonly Omit<PaymentLine, "key">[] | null;
}

/** The first line: the open balance from the last-used account (else the first non-VAT one). */
export function initialPaymentLines({ amount, accounts, lastAccountId, preset }: InitialLinesInput): PaymentLine[] {
  if (preset?.length) return preset.map((p) => ({ ...p, key: newPaymentLineKey(), amount: cents(p.amount) }));
  // A form opens on an AZN account (CUR-2); a foreign-currency one is picked by hand.
  const azn = accounts.filter((a) => !foreignCurrency(a));
  const account = (lastAccountId ? azn.find((a) => a.id === lastAccountId) : undefined) ?? azn.find((a) => !a.isVatAccount) ?? azn[0] ?? null;
  return [{ key: newPaymentLineKey(), accountId: account?.id ?? null, method: methodForAccount(account), amount: cents(Math.max(0, amount)), note: null }];
}

/** A new line for "+ Add an account": what is still left, the method of no account yet. */
export function addPaymentLine(lines: readonly PaymentLine[], left: number): PaymentLine[] {
  return [...lines, { key: newPaymentLineKey(), accountId: null, method: "cash", amount: cents(Math.max(0, left)), note: null }];
}

/** A line with another account: its method follows the account's type unless the user changed it. */
export function setLineAccount(line: PaymentLine, account: PaymentAccountOption | null, methodTouched = false): PaymentLine {
  const next = { ...line, accountId: account?.id ?? null, method: methodTouched ? line.method : methodForAccount(account) };
  const currency = foreignCurrency(account);
  if (currency === (line.currency ?? null)) return next;
  // Another currency: its amount and rate are asked again, the AZN amount stays as the amount to reach.
  const plain: PaymentLine = { key: next.key, accountId: next.accountId, method: next.method, amount: next.amount, note: next.note };
  return currency ? { ...plain, currency, amountFc: null, rate: null } : plain;
}

/**
 * CUR-2: a foreign line with a new amount or rate. `target` is the AZN the line should close (what is left
 * of the debt), so a payment in dollars can pay an AZN debt to the cent. A first rate fills the amount.
 */
export function setLineForeign(line: PaymentLine, patch: { amountFc?: number | null; rate?: number | null }, target?: number | null, settlement?: Settlement | null): PaymentLine {
  // CUR-5: a payment in the invoice's own currency closes its foreign amount, whatever the rate of the day.
  if (settlement && line.currency === settlement.currency) {
    const own = patch.rate !== undefined ? patch.rate : (line.rate ?? null);
    let fc = patch.amountFc !== undefined ? patch.amountFc : (line.amountFc ?? null);
    if (patch.rate !== undefined && fc === null && line.amount > 0) fc = aznToFc(target ?? line.amount, settlement.rate);
    return { ...line, rate: own, amountFc: fc, ...(own || patch.amountFc !== undefined ? { amount: fcToAzn(fc, own) } : {}) };
  }
  const rate = patch.rate !== undefined ? patch.rate : (line.rate ?? null);
  let amountFc = patch.amountFc !== undefined ? patch.amountFc : (line.amountFc ?? null);
  if (patch.rate !== undefined && amountFc === null && line.amount > 0) {
    amountFc = aznToFc(line.amount, rate);
    return { ...line, rate, amountFc, amount: fcToAzn(amountFc, rate, line.amount) };
  }
  // Without a rate the AZN amount is not known yet.
  if (!rate && patch.amountFc === undefined) return { ...line, rate, amountFc };
  return { ...line, rate, amountFc, amount: fcToAzn(amountFc, rate, target) };
}

/** What is left of the open balance for one line (the other lines taken off), or null without a balance. */
export function lineTarget(lines: readonly PaymentLine[], key: string, openBalance: number | null, settlement?: Settlement | null): number | null {
  if (openBalance === null) return null;
  return cents(openBalance - settledAzn(lines.filter((l) => l.key !== key), openBalance, settlement));
}

/** CUR-5: the paid invoice's own currency and the AZN per unit it is booked at; none for an AZN invoice. */
export interface Settlement {
  currency: string;
  rate: number;
}

/** The booking rate of an invoice: its total over its total in the currency, else its rate (as the database). */
export function documentSettlement(doc: { currency?: string | null; exchange_rate?: number | null; total_fc?: number | null }, totalAzn: number): Settlement | null {
  const currency = doc.currency?.trim().toUpperCase();
  if (!currency || currency === "AZN") return null;
  const fc = Number(doc.total_fc) || 0;
  const rate = fc > 0 && totalAzn > 0 ? totalAzn / fc : Number(doc.exchange_rate) || 0;
  return rate > 0 ? { currency, rate } : null;
}

/**
 * What the lines take off the open balance, in AZN. A line in the invoice's own currency counts at the invoice's
 * rate (the rest is an exchange difference); the cent lost in rounding does not keep the invoice open.
 */
export function settledAzn(lines: readonly PaymentLine[], openBalance: number, settlement?: Settlement | null): number {
  let left = openBalance;
  let total = 0;
  for (const l of lines) {
    let azn = Number.isFinite(l.amount) ? l.amount : 0;
    if (settlement && l.currency === settlement.currency && Number(l.amountFc) > 0 && azn > 0) {
      azn = cents(Number(l.amountFc) * settlement.rate);
      if (Math.abs(azn - left) <= 0.01 + 1e-9) azn = left;
    }
    left = cents(left - azn);
    total = cents(total + azn);
  }
  return total;
}

export interface PaymentContext {
  /** The document's currency; AZN for most documents. */
  currency: string;
  /** What is still open, in the document's currency. */
  openBalance: number;
  /** Paying more than the open balance (an advance) is allowed. */
  allowAdvance?: boolean;
  /** For another currency: the amount paid in it and AZN per unit on the payment date. */
  amountFc?: number | null;
  rate?: number | null;
  /** CUR-5: an AZN balance of a foreign-currency invoice. */
  settlement?: Settlement | null;
  /** Lines the caller's database accepts (1 for a single-account RPC). */
  maxLines?: number;
}

export interface PaymentTotals {
  /** AZN leaving / entering the accounts (the lines' sum). */
  totalAzn: number;
  /** AZN off the open balance: totalAzn, unless lines are in the invoice's own currency (CUR-5). */
  settledAzn: number;
  /** For another currency: amount × rate that the lines must add up to. */
  targetAzn: number | null;
  /** What stays open after this payment, in the document's currency (negative = an advance). */
  remaining: number;
  /** What the lines still have to cover (other currency), or 0. */
  unassignedAzn: number;
}

export function paymentTotals(lines: readonly PaymentLine[], ctx: PaymentContext): PaymentTotals {
  const totalAzn = cents(lines.reduce((s, l) => s + (Number.isFinite(l.amount) ? l.amount : 0), 0));
  if (ctx.currency !== "AZN") {
    const fc = cents(ctx.amountFc ?? 0);
    const targetAzn = cents(fc * (ctx.rate ?? 0));
    return { totalAzn, settledAzn: totalAzn, targetAzn, remaining: cents(ctx.openBalance - fc), unassignedAzn: cents(targetAzn - totalAzn) };
  }
  const settled = settledAzn(lines, ctx.openBalance, ctx.settlement);
  return { totalAzn, settledAzn: settled, targetAzn: null, remaining: cents(ctx.openBalance - settled), unassignedAzn: 0 };
}

export type PaymentIssue =
  | "no_lines"
  | "too_many_lines"
  | "account_required"
  | "amount_positive"
  | "duplicate_account"
  | "overpay"
  | "rate_required"
  | "amount_fc_required"
  | "lines_mismatch";

export interface PaymentCheck {
  issues: PaymentIssue[];
  /** Line keys with a problem (outlined in the grid). */
  badLines: string[];
  totals: PaymentTotals;
}

/** Everything that stops the payment: every line an account and a positive amount, each account once, no overpayment. */
export function checkPayment(lines: readonly PaymentLine[], ctx: PaymentContext): PaymentCheck {
  const issues = new Set<PaymentIssue>();
  const bad = new Set<string>();
  const totals = paymentTotals(lines, ctx);
  if (!lines.length) issues.add("no_lines");
  if (ctx.maxLines !== undefined && lines.length > ctx.maxLines) issues.add("too_many_lines");
  const seen = new Set<string>();
  for (const l of lines) {
    if (!l.accountId) {
      issues.add("account_required");
      bad.add(l.key);
    } else if (seen.has(l.accountId)) {
      issues.add("duplicate_account");
      bad.add(l.key);
    } else seen.add(l.accountId);
    if (l.currency && !(Number(l.rate) > 0)) {
      issues.add("rate_required");
      bad.add(l.key);
    }
    if (!(l.amount > 0) || (l.currency && !(Number(l.amountFc) > 0))) {
      issues.add("amount_positive");
      bad.add(l.key);
    }
  }
  if (ctx.currency !== "AZN") {
    if (!(Number(ctx.rate) > 0)) issues.add("rate_required");
    if (!(Number(ctx.amountFc) > 0)) issues.add("amount_fc_required");
    else if (!ctx.allowAdvance && (ctx.amountFc ?? 0) > ctx.openBalance + EPS) issues.add("overpay");
    if (totals.targetAzn !== null && Math.abs(totals.unassignedAzn) > 0.011) issues.add("lines_mismatch");
  } else if (!ctx.allowAdvance && totals.settledAzn > ctx.openBalance + EPS) {
    issues.add("overpay");
  }
  return { issues: [...issues], badLines: [...bad], totals };
}

/** The lines as the database takes them; the method as its code (cash / transfer / card) or the caller's label. */
export function paymentLinesPayload(lines: readonly PaymentLine[], methodLabel?: (m: PaymentMethod) => string): PaymentLinePayload[] {
  return lines
    .filter((l) => l.accountId && l.amount > 0)
    .map((l) => ({ account_id: l.accountId as string, amount: cents(l.amount), method: methodLabel ? methodLabel(l.method) : l.method, note: l.note?.trim() || null, ...(l.currency && l.amountFc && l.rate ? { amount_fc: cents(l.amountFc), rate: l.rate } : {}) }));
}

// ── Entry preview ─────────────────────────────────────────────────────────────

export interface EntryPreviewRow {
  side: "Dt" | "Kt";
  /** The account code (2100, 1200, 1100 …) when it is known. */
  code: string | null;
  label: string;
  amount: number;
}

/**
 * "Dt 2100 DGK 150.00 / Kt ABB 100.00, Kt Kassa 50.00": money out debits the counterparty and
 * credits each account; money in the reverse. An exchange difference (foreign-currency payable)
 * is shown on its own row.
 */
export function entryPreview(input: {
  direction: PaymentDirection;
  counterpartyCode: string | null;
  counterpartyLabel: string;
  lines: readonly PaymentLine[];
  accounts: readonly PaymentAccountOption[];
  /** The booking value the counterparty side moves by, when it differs from the cash (FX). */
  settledAzn?: number | null;
  fxLabels?: { loss: string; gain: string };
  /** Account codes of the fx_loss / fx_gain roles (useGlRoleCodes); a missing one shows no code. */
  fxCodes?: { loss?: string | null; gain?: string | null };
}): EntryPreviewRow[] {
  const cash = input.lines
    .filter((l) => l.accountId && l.amount > 0)
    .map((l) => ({ label: input.accounts.find((a) => a.id === l.accountId)?.name ?? "—", amount: cents(l.amount) }));
  const total = cents(cash.reduce((s, c) => s + c.amount, 0));
  const settled = input.settledAzn != null ? cents(input.settledAzn) : total;
  const diff = cents(total - settled);
  const counter: EntryPreviewRow = { side: input.direction === "out" ? "Dt" : "Kt", code: input.counterpartyCode, label: input.counterpartyLabel, amount: settled };
  const cashRows: EntryPreviewRow[] = cash.map((c) => ({ side: input.direction === "out" ? "Kt" : "Dt", code: null, label: c.label, amount: c.amount }));
  const rows = input.direction === "out" ? [counter, ...cashRows] : [...cashRows, counter];
  if (diff !== 0 && input.fxLabels) {
    // Paid more AZN than booked: a loss (Dt fx_loss); less: a gain (Kt fx_gain). Received: the other way round.
    const codes = input.fxCodes ?? {};
    const loss = input.direction === "out" ? diff : -diff;
    rows.push(loss > 0 ? { side: "Dt", code: codes.loss ?? null, label: input.fxLabels.loss, amount: loss } : { side: "Kt", code: codes.gain ?? null, label: input.fxLabels.gain, amount: -loss });
  }
  return rows;
}

/** One line of text for a preview row: "Dt 2100 DGK 150.00". */
export function previewText(row: EntryPreviewRow, money: (n: number) => string): string {
  return [row.side, row.code, row.label, money(row.amount)].filter(Boolean).join(" ");
}

// ── Last-used account (per user, per browser) ────────────────────────────────

export function lastAccountStorageKey(userId: string | null | undefined, direction: PaymentDirection): string {
  return `payment:last-account:${userId || "anon"}:${direction}`;
}
