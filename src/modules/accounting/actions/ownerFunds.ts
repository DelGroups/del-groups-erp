"use server";
import { serverT } from "@/i18n/server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { isFounder1cEnabled } from "@/lib/features/founder1c";
import { isOwnerFundsEnabled } from "@/lib/features/ownerFunds";
import {
  OFFSET_FROM,
  OFFSET_TO,
  founderCashDirection,
  isFounderKind,
  isOwnerKind,
  type FounderKind,
  type FounderOpen,
  type OffsetFrom,
  type OffsetTo,
  type OwnerKind,
  type OwnerOperationRow,
  type WithdrawalMode,
  type WithdrawalSettle,
} from "@/lib/finance/ownerFunds";
import { TAX_PAYROLL_CONFIG_KEY, parseTaxPayrollConfig, vatRateToNumber } from "@/lib/tax/payrollConfig";
import { fetchProfileDisplayNames, type ProfileNamesClient } from "@/lib/profiles/displayNames";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";

/**
 * OWN-1: owner / founder money (capital, loans and repayments, drawings). The database does the work in one
 * transaction (post_owner_transaction / cancel_owner_transaction in 20261201120000_owner_funds.sql) and checks
 * the permission, the account scope, the balances and the period again. Run with the user's own session.
 */

export type OwnerFundsResult<T> = { success: true; data: T } | { success: false; error: string };

export interface OwnerOperation extends OwnerOperationRow {
  id: string;
  accountId: string;
  accountName: string;
  createdByName: string | null;
  createdAt: string;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  journalEntryId: string | null;
}

export interface OwnerBalance {
  ownerId: string;
  ownerName: string;
  capital: number;
  loansIn: number;
  loansRepaid: number;
  loanOutstanding: number;
  drawings: number;
  lastDate: string | null;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nameOf(rel: unknown): string {
  if (Array.isArray(rel)) return nameOf(rel[0]);
  if (!rel || typeof rel !== "object") return "—";
  const r = rel as Record<string, unknown>;
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
  return pick(r.full_name) || pick(r.company_name) || pick(r.name) || "—";
}

async function guard(permission: "can_view_finance" | "can_manage_finance") {
  if (!isOwnerFundsEnabled()) throw new ActionAuthError("ownerFunds.errors.disabled");
  return requirePermissionAction(permission, { module: "accounting" });
}

function fail(err: unknown, fallback: string): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? mapRpcError(err.message) : fallback };
}

async function db(): Promise<SupabaseClient> {
  return (await createSupabaseServerClient()) as unknown as SupabaseClient;
}

export interface CreateOwnerOperationInput {
  kind: OwnerKind;
  ownerId: string;
  accountId: string;
  amount: number;
  date: string;
  notes?: string;
  idempotencyKey: string;
}

export async function createOwnerOperationAction(input: CreateOwnerOperationInput): Promise<OwnerFundsResult<{ id: string; docNo: string }>> {
  try {
    await guard("can_manage_finance");
    if (!isOwnerKind(input.kind)) return { success: false, error: "ownerFunds.errors.kindRequired" };
    if (!isValidUuid(input.ownerId)) return { success: false, error: "ownerFunds.errors.ownerRequired" };
    if (!isValidUuid(input.accountId)) return { success: false, error: "ownerFunds.errors.accountRequired" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date ?? ""))) return { success: false, error: "ownerFunds.errors.dateRequired" };
    const client = await db();
    const { data, error } = await client.rpc("post_owner_transaction", {
      p_payload: {
        kind: input.kind,
        owner_id: input.ownerId,
        account_id: input.accountId,
        amount: Number(input.amount),
        doc_date: input.date,
        notes: clampString(input.notes ?? "", 500) || null,
        idempotency_key: clampString(input.idempotencyKey, 100) || null,
      },
    });
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const res = (data ?? {}) as { id?: string; doc_no?: string };
    if (!res.id) return { success: false, error: "ownerFunds.errors.failed" };
    return { success: true, data: { id: res.id, docNo: String(res.doc_no ?? "") } };
  } catch (err) {
    return fail(err, "ownerFunds.errors.failed");
  }
}

export async function cancelOwnerOperationAction(id: string, reason: string): Promise<OwnerFundsResult<true>> {
  try {
    await guard("can_manage_finance");
    if (!isValidUuid(id)) return { success: false, error: "ownerFunds.errors.notFound" };
    const why = clampString(reason ?? "", 500);
    if (why.length < 3) return { success: false, error: "ownerFunds.errors.reasonRequired" };
    const client = await db();
    const { error } = await client.rpc("cancel_owner_transaction", { p_id: id, p_reason: why });
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err, "ownerFunds.errors.failed");
  }
}

export async function fetchOwnerFundsAction(): Promise<OwnerFundsResult<{ operations: OwnerOperation[]; balances: OwnerBalance[] }>> {
  try {
    await guard("can_view_finance");
    const client = await db();
    const ops = await client
      .from("owner_transactions")
      .select("id, doc_no, kind, owner_id, account_id, amount, doc_date, notes, status, created_by, created_at, cancelled_at, cancelled_by, cancel_reason, journal_entry_id, owner:partners!owner_transactions_owner_id_fkey(name, full_name, company_name), account:accounts!owner_transactions_account_id_fkey(name)")
      .order("doc_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(3000);
    if (ops.error) return { success: false, error: mapRpcError(ops.error.message, await serverT()) };
    const rows = (ops.data ?? []) as unknown as Record<string, unknown>[];
    const ids = [...new Set(rows.flatMap((r) => [r.created_by, r.cancelled_by]).filter((v): v is string => typeof v === "string"))];
    const who = ids.length ? await fetchProfileDisplayNames((await createSupabaseAdminClient()) as unknown as ProfileNamesClient, ids) : new Map<string, string>();
    const operations: OwnerOperation[] = rows.flatMap((r) => {
      if (!isOwnerKind(r.kind)) return [];
      const createdBy = typeof r.created_by === "string" ? r.created_by : null;
      const cancelledBy = typeof r.cancelled_by === "string" ? r.cancelled_by : null;
      return [
        {
          id: String(r.id),
          docNo: String(r.doc_no ?? ""),
          docDate: String(r.doc_date ?? ""),
          kind: r.kind,
          ownerId: String(r.owner_id ?? ""),
          ownerName: nameOf(r.owner),
          accountId: String(r.account_id ?? ""),
          accountName: nameOf(r.account),
          amount: num(r.amount),
          status: r.status === "cancelled" ? "cancelled" : "posted",
          notes: typeof r.notes === "string" ? r.notes : null,
          createdByName: createdBy ? (who.get(createdBy.toLowerCase()) ?? null) : null,
          createdAt: String(r.created_at ?? ""),
          cancelledAt: typeof r.cancelled_at === "string" ? r.cancelled_at : null,
          cancelledByName: cancelledBy ? (who.get(cancelledBy.toLowerCase()) ?? null) : null,
          cancelReason: typeof r.cancel_reason === "string" ? r.cancel_reason : null,
          journalEntryId: typeof r.journal_entry_id === "string" ? r.journal_entry_id : null,
        },
      ];
    });
    const bal = await client.rpc("owner_fund_balances");
    if (bal.error) return { success: false, error: mapRpcError(bal.error.message, await serverT()) };
    const balances: OwnerBalance[] = ((bal.data ?? []) as Record<string, unknown>[]).map((b) => ({
      ownerId: String(b.owner_id),
      ownerName: String(b.owner_name ?? "—"),
      capital: num(b.capital),
      loansIn: num(b.loans_in),
      loansRepaid: num(b.loans_repaid),
      loanOutstanding: num(b.loan_outstanding),
      drawings: num(b.drawings),
      lastDate: typeof b.last_date === "string" ? b.last_date : null,
    }));
    return { success: true, data: { operations, balances } };
  } catch (err) {
    return fail(err, "ownerFunds.errors.loadFailed");
  }
}

/* ───────────── COA-5: founder operations the 1C way (FOUNDER_1C; 20261212100000_founder_1c_model.sql) ─────────────
 * The database cannot read FOUNDER_1C, so these actions send model = '1c'; post_owner_transaction then posts
 * through _post_owner_transaction_1c. Balances come from the ledger (founder_balances()). */

export interface FounderOperation extends Omit<OwnerOperation, "kind" | "accountId"> {
  kind: FounderKind;
  accountId: string | null;
  model: "own1" | "1c";
  mode: WithdrawalMode | null;
  settle: WithdrawalSettle | null;
  settledAmount: number | null;
  offsetFrom: OffsetFrom | null;
  offsetTo: OffsetTo | null;
  debitCodes: string;
  creditCodes: string;
}

export interface FounderBalance extends FounderOpen {
  ownerId: string;
  ownerName: string;
  companyOwes: number;
  founderOwes: number;
  net: number;
  lastDate: string | null;
}

async function founderGuard(permission: "can_view_finance" | "can_manage_finance") {
  if (!isFounder1cEnabled()) throw new ActionAuthError("ownerFunds.errors.disabled");
  return guard(permission);
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);

export interface CreateFounderOperationInput {
  kind: FounderKind;
  ownerId: string;
  accountId: string | null;
  amount: number;
  date: string;
  notes?: string;
  idempotencyKey: string;
  mode?: WithdrawalMode;
  settle?: WithdrawalSettle;
  offsetFrom?: OffsetFrom | null;
  offsetTo?: OffsetTo | null;
  lines?: Array<{ productId: string; warehouseId: string; quantity: number; price: number; unit?: string | null; lots?: Array<{ lot_id: string; qty: number }> | null }>;
}

export async function createFounderOperationAction(input: CreateFounderOperationInput): Promise<OwnerFundsResult<{ id: string; docNo: string }>> {
  try {
    await founderGuard("can_manage_finance");
    if (!isFounderKind(input.kind)) return { success: false, error: "ownerFunds.errors.kindRequired" };
    if (!isValidUuid(input.ownerId)) return { success: false, error: "ownerFunds.errors.ownerRequired" };
    const cash = founderCashDirection(input.kind) !== null;
    if (cash && !isValidUuid(input.accountId ?? "")) return { success: false, error: "ownerFunds.errors.accountRequired" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date ?? ""))) return { success: false, error: "ownerFunds.errors.dateRequired" };
    const lines =
      input.kind === "product_withdrawal"
        ? (input.lines ?? []).map((l) => ({
            product_id: l.productId,
            warehouse_id: l.warehouseId,
            quantity: Number(l.quantity),
            price: Number(l.price),
            unit: l.unit ? clampString(l.unit, 30) : null,
            lots: Array.isArray(l.lots) && l.lots.length ? l.lots.filter((x) => isValidUuid(x.lot_id)).map((x) => ({ lot_id: x.lot_id, qty: Number(x.qty) })) : null,
          }))
        : null;
    if (lines && (lines.length === 0 || lines.some((l) => !isValidUuid(l.product_id) || !isValidUuid(l.warehouse_id)))) {
      return { success: false, error: "ownerFunds.f1c.errors.linesRequired" };
    }
    const client = await db();
    const { data, error } = await client.rpc("post_owner_transaction", {
      p_payload: {
        model: "1c",
        kind: input.kind,
        owner_id: input.ownerId,
        account_id: cash ? input.accountId : null,
        amount: input.kind === "product_withdrawal" ? null : Number(input.amount),
        doc_date: input.date,
        notes: clampString(input.notes ?? "", 500) || null,
        idempotency_key: clampString(input.idempotencyKey, 100) || null,
        mode: input.kind === "product_withdrawal" ? (oneOf(["sale", "free"] as const, input.mode) ?? "sale") : null,
        settle: input.kind === "product_withdrawal" ? oneOf(["loan", "dividend", "debt"] as const, input.settle) : null,
        offset_from: input.kind === "offset" ? oneOf(OFFSET_FROM, input.offsetFrom) : null,
        offset_to: input.kind === "offset" ? oneOf(OFFSET_TO, input.offsetTo) : null,
        lines,
      },
    });
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const res = (data ?? {}) as { id?: string; doc_no?: string };
    if (!res.id) return { success: false, error: "ownerFunds.errors.failed" };
    return { success: true, data: { id: res.id, docNo: String(res.doc_no ?? "") } };
  } catch (err) {
    return fail(err, "ownerFunds.errors.failed");
  }
}

export async function fetchFounderFundsAction(): Promise<
  OwnerFundsResult<{ operations: FounderOperation[]; balances: FounderBalance[]; vatRate: number; accountCodes: Record<string, string> }>
> {
  try {
    await founderGuard("can_view_finance");
    const client = await db();
    const ops = await client
      .from("owner_transactions")
      .select("id, doc_no, kind, owner_id, account_id, amount, doc_date, notes, status, created_by, created_at, cancelled_at, cancelled_by, cancel_reason, journal_entry_id, model, mode, settle, settled_amount, offset_from, offset_to, owner:partners!owner_transactions_owner_id_fkey(name, full_name, company_name), account:accounts!owner_transactions_account_id_fkey(name)")
      .order("doc_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(3000);
    if (ops.error) return { success: false, error: mapRpcError(ops.error.message, await serverT()) };
    const [codesRes, balRes, admin] = await Promise.all([client.rpc("owner_transaction_codes"), client.rpc("founder_balances"), createSupabaseAdminClient()]);
    if (codesRes.error) return { success: false, error: mapRpcError(codesRes.error.message, await serverT()) };
    if (balRes.error) return { success: false, error: mapRpcError(balRes.error.message, await serverT()) };
    const codes = new Map(((codesRes.data ?? []) as Record<string, unknown>[]).map((c) => [String(c.id), c]));
    const rows = (ops.data ?? []) as unknown as Record<string, unknown>[];
    const ids = [...new Set(rows.flatMap((r) => [r.created_by, r.cancelled_by]).filter((v): v is string => typeof v === "string"))];
    const who = ids.length ? await fetchProfileDisplayNames(admin as unknown as ProfileNamesClient, ids) : new Map<string, string>();
    const operations: FounderOperation[] = rows.flatMap((r) => {
      if (!isFounderKind(r.kind)) return [];
      const createdBy = typeof r.created_by === "string" ? r.created_by : null;
      const cancelledBy = typeof r.cancelled_by === "string" ? r.cancelled_by : null;
      const c = codes.get(String(r.id));
      return [
        {
          id: String(r.id),
          docNo: String(r.doc_no ?? ""),
          docDate: String(r.doc_date ?? ""),
          kind: r.kind,
          ownerId: String(r.owner_id ?? ""),
          ownerName: nameOf(r.owner),
          accountId: typeof r.account_id === "string" ? r.account_id : null,
          accountName: r.account ? nameOf(r.account) : "—",
          amount: num(r.amount),
          status: r.status === "cancelled" ? "cancelled" : "posted",
          notes: typeof r.notes === "string" ? r.notes : null,
          createdByName: createdBy ? (who.get(createdBy.toLowerCase()) ?? null) : null,
          createdAt: String(r.created_at ?? ""),
          cancelledAt: typeof r.cancelled_at === "string" ? r.cancelled_at : null,
          cancelledByName: cancelledBy ? (who.get(cancelledBy.toLowerCase()) ?? null) : null,
          cancelReason: typeof r.cancel_reason === "string" ? r.cancel_reason : null,
          journalEntryId: typeof r.journal_entry_id === "string" ? r.journal_entry_id : null,
          model: r.model === "1c" ? "1c" : "own1",
          mode: oneOf(["sale", "free"] as const, r.mode),
          settle: oneOf(["loan", "dividend", "debt"] as const, r.settle),
          settledAmount: r.settled_amount == null ? null : num(r.settled_amount),
          offsetFrom: oneOf(OFFSET_FROM, r.offset_from),
          offsetTo: oneOf(OFFSET_TO, r.offset_to),
          debitCodes: typeof c?.debit_codes === "string" ? c.debit_codes : "",
          creditCodes: typeof c?.credit_codes === "string" ? c.credit_codes : "",
        },
      ];
    });
    const balances: FounderBalance[] = ((balRes.data ?? []) as Record<string, unknown>[]).map((b) => ({
      ownerId: String(b.owner_id),
      ownerName: String(b.owner_name ?? "—"),
      capitalRegistered: num(b.capital_registered),
      capitalUnpaid: num(b.capital_unpaid),
      loanPayable: num(b.loan_payable),
      dividendsPayable: num(b.dividends_payable),
      drawings: num(b.drawings),
      loanReceivable: num(b.loan_receivable),
      goodsReceivable: num(b.goods_receivable),
      companyOwes: num(b.company_owes),
      founderOwes: num(b.founder_owes),
      net: num(b.net),
      lastDate: typeof b.last_date === "string" ? b.last_date : null,
    }));
    const tax = await (admin as unknown as SupabaseClient).from("system_settings").select("value").eq("key", TAX_PAYROLL_CONFIG_KEY).maybeSingle();
    const vatRate = tax.data?.value ? vatRateToNumber(parseTaxPayrollConfig(tax.data.value).default_vat_rate) : 18;
    // Each cash / bank account's own ledger code (COA-3 sub-accounts), for the journal preview.
    const accountCodes: Record<string, string> = {};
    const accs = await client.from("accounts").select("id, coa_id");
    const coaIds = [...new Set(((accs.data ?? []) as { coa_id: string | null }[]).map((a) => a.coa_id).filter((v): v is string => !!v))];
    if (coaIds.length) {
      const chart = await client.from("chart_of_accounts").select("id, code").in("id", coaIds);
      const code = new Map(((chart.data ?? []) as { id: string; code: string }[]).map((c) => [c.id, c.code]));
      for (const a of (accs.data ?? []) as { id: string; coa_id: string | null }[]) if (a.coa_id && code.has(a.coa_id)) accountCodes[a.id] = code.get(a.coa_id) as string;
    }
    return { success: true, data: { operations, balances, vatRate, accountCodes } };
  } catch (err) {
    return fail(err, "ownerFunds.errors.loadFailed");
  }
}
