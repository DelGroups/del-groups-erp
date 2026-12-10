"use server";
import { serverT } from "@/i18n/server";

import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { isCashTransfersEnabled } from "@/lib/features/cashTransfers";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import { fetchProfileDisplayNames, type ProfileNamesClient } from "@/lib/profiles/displayNames";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";

/**
 * TR-1: money transfers between cash and bank accounts. The database does the work in one transaction
 * (post_cash_transfer / cancel_cash_transfer in 20261201100000_cash_transfers.sql) and checks the
 * permission, the account scope, the balance and the period again. These actions run with the user's
 * own session, so the database knows who did it.
 */

export type CashTransferResult<T> = { success: true; data: T } | { success: false; error: string };

export interface CashTransferRow {
  id: string;
  transferNo: string;
  transferDate: string;
  fromAccountId: string;
  fromAccountName: string;
  toAccountId: string;
  toAccountName: string;
  amount: number;
  fee: number;
  notes: string | null;
  status: "posted" | "cancelled";
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  journalEntryId: string | null;
  cancelJournalEntryId: string | null;
  /** CUR-2: a transfer with a foreign-currency account; amount and fee above are then their AZN values. */
  fx: { fromCurrency: string; toCurrency: string; amountFrom: number; amountTo: number; feeFrom: number; aznIn: number } | null;
}

export interface CashTransferLeg {
  id: string;
  accountName: string;
  type: string;
  amount: number;
  /** CUR-2: in the account's currency; null on an AZN account. */
  amountFc: number | null;
  currency: string | null;
  category: string;
  isStorno: boolean;
  date: string;
}

export interface CashTransferJournalLine {
  entryNo: string | null;
  coaCode: string;
  accountName: string | null;
  debit: number;
  credit: number;
  memo: string | null;
  isReversal: boolean;
}

export interface CashTransferDetail {
  transfer: CashTransferRow;
  legs: CashTransferLeg[];
  journal: CashTransferJournalLine[];
}

const SELECT =
  "id, transfer_no, transfer_date, from_account_id, to_account_id, amount, fee_amount, notes, status, created_by, created_at, cancelled_at, cancelled_by, cancel_reason, journal_entry_id, cancel_journal_entry_id, from:accounts!cash_transfers_from_account_id_fkey(name), to:accounts!cash_transfers_to_account_id_fkey(name)";

/** CUR-2: every column, because the currency ones may not exist yet. */
const select = () => (isMultiCurrencyEnabled() ? "*, from:accounts!cash_transfers_from_account_id_fkey(name), to:accounts!cash_transfers_to_account_id_fkey(name)" : SELECT);

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nameOf(rel: unknown): string {
  if (Array.isArray(rel)) return nameOf(rel[0]);
  return rel && typeof rel === "object" && typeof (rel as { name?: unknown }).name === "string" ? (rel as { name: string }).name : "—";
}

function rowFrom(r: Record<string, unknown>, names: Map<string, string>): CashTransferRow {
  const createdBy = typeof r.created_by === "string" ? r.created_by : null;
  const cancelledBy = typeof r.cancelled_by === "string" ? r.cancelled_by : null;
  return {
    id: String(r.id),
    transferNo: String(r.transfer_no ?? ""),
    transferDate: String(r.transfer_date ?? ""),
    fromAccountId: String(r.from_account_id ?? ""),
    fromAccountName: nameOf(r.from),
    toAccountId: String(r.to_account_id ?? ""),
    toAccountName: nameOf(r.to),
    amount: num(r.amount),
    fee: num(r.fee_amount),
    notes: typeof r.notes === "string" ? r.notes : null,
    status: r.status === "cancelled" ? "cancelled" : "posted",
    createdBy,
    createdByName: createdBy ? (names.get(createdBy.toLowerCase()) ?? null) : null,
    createdAt: String(r.created_at ?? ""),
    cancelledAt: typeof r.cancelled_at === "string" ? r.cancelled_at : null,
    cancelledByName: cancelledBy ? (names.get(cancelledBy.toLowerCase()) ?? null) : null,
    cancelReason: typeof r.cancel_reason === "string" ? r.cancel_reason : null,
    journalEntryId: typeof r.journal_entry_id === "string" ? r.journal_entry_id : null,
    cancelJournalEntryId: typeof r.cancel_journal_entry_id === "string" ? r.cancel_journal_entry_id : null,
    fx:
      r.amount_from == null
        ? null
        : { fromCurrency: String(r.from_currency ?? "AZN"), toCurrency: String(r.to_currency ?? "AZN"), amountFrom: num(r.amount_from), amountTo: num(r.amount_to), feeFrom: num(r.fee_from), aznIn: num(r.azn_in) },
  };
}

async function userNames(rows: Record<string, unknown>[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => [r.created_by, r.cancelled_by]).filter((v): v is string => typeof v === "string"))];
  if (ids.length === 0) return new Map();
  return fetchProfileDisplayNames((await createSupabaseAdminClient()) as unknown as ProfileNamesClient, ids);
}

function fail(err: unknown, fallback: string): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? mapRpcError(err.message) : fallback };
}

async function requireFlag(permission: "can_view_finance" | "can_manage_finance") {
  if (!isCashTransfersEnabled()) throw new ActionAuthError("cashTransfers.errors.disabled");
  return requirePermissionAction(permission, { module: "accounting" });
}

export interface CreateCashTransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  fee: number;
  /** CUR-2: with a foreign-currency account, what arrives in the target account's currency (amount and fee are in the source's). */
  amountTo?: number;
  date: string;
  notes?: string;
  idempotencyKey: string;
}

export async function createCashTransferAction(input: CreateCashTransferInput): Promise<CashTransferResult<{ id: string; transferNo: string }>> {
  try {
    await requireFlag("can_manage_finance");
    if (!isValidUuid(input.fromAccountId) || !isValidUuid(input.toAccountId)) return { success: false, error: "cashTransfers.errors.fromRequired" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date ?? ""))) return { success: false, error: "cashTransfers.errors.dateRequired" };
    const foreign = input.amountTo !== undefined;
    if (foreign && !isMultiCurrencyEnabled()) return { success: false, error: (await serverT())("currency.errors.disabled") };
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc((foreign ? "post_cash_transfer_fc" : "post_cash_transfer") as never, {
      p_payload: {
        from_account_id: input.fromAccountId,
        to_account_id: input.toAccountId,
        amount: Number(input.amount),
        fee_amount: Number(input.fee || 0),
        ...(foreign ? { amount_to: Number(input.amountTo) } : {}),
        transfer_date: input.date,
        notes: clampString(input.notes ?? "", 500) || null,
        idempotency_key: clampString(input.idempotencyKey, 100) || null,
      },
    } as never);
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const res = (data ?? {}) as { transfer_id?: string; transfer_no?: string };
    if (!res.transfer_id) return { success: false, error: "cashTransfers.errors.failed" };
    return { success: true, data: { id: res.transfer_id, transferNo: String(res.transfer_no ?? "") } };
  } catch (err) {
    return fail(err, "cashTransfers.errors.failed");
  }
}

export async function cancelCashTransferAction(id: string, reason: string): Promise<CashTransferResult<true>> {
  try {
    await requireFlag("can_manage_finance");
    if (!isValidUuid(id)) return { success: false, error: "cashTransfers.errors.notFound" };
    const why = clampString(reason ?? "", 500);
    if (why.length < 3) return { success: false, error: "cashTransfers.errors.reasonRequired" };
    const client = await createSupabaseServerClient();
    const { error } = await client.rpc("cancel_cash_transfer" as never, { p_transfer_id: id, p_reason: why } as never);
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err, "cashTransfers.errors.failed");
  }
}

export async function fetchCashTransfersAction(): Promise<CashTransferResult<CashTransferRow[]>> {
  try {
    await requireFlag("can_view_finance");
    const client = await createSupabaseServerClient();
    const { data, error } = await client.from("cash_transfers" as never).select(select()).order("transfer_date", { ascending: false }).order("created_at", { ascending: false }).limit(2000);
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    const names = await userNames(rows);
    return { success: true, data: rows.map((r) => rowFrom(r, names)) };
  } catch (err) {
    return fail(err, "cashTransfers.errors.loadFailed");
  }
}

export async function fetchCashTransferAction(id: string): Promise<CashTransferResult<CashTransferDetail>> {
  try {
    await requireFlag("can_view_finance");
    if (!isValidUuid(id)) return { success: false, error: "cashTransfers.errors.notFound" };
    const client = await createSupabaseServerClient();
    const { data, error } = await client.from("cash_transfers" as never).select(select()).eq("id", id).maybeSingle();
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    if (!data) return { success: false, error: "cashTransfers.errors.notFound" };
    const raw = data as unknown as Record<string, unknown>;
    const transfer = rowFrom(raw, await userNames([raw]));

    const legsRes = await client
      .from("transactions")
      .select(transfer.fx ? "id, type, amount, amount_fc, currency_code, category, reference_type, transaction_date, created_at, accounts!account_id(name)" : "id, type, amount, category, reference_type, transaction_date, created_at, accounts!account_id(name)")
      .eq("source_type", "cash_transfer")
      .eq("source_id", id)
      .order("created_at", { ascending: true });
    const legs: CashTransferLeg[] = ((legsRes.data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      accountName: nameOf(r.accounts),
      type: String(r.type ?? ""),
      amount: num(r.amount),
      amountFc: r.amount_fc == null ? null : num(r.amount_fc),
      currency: typeof r.currency_code === "string" ? r.currency_code : null,
      category: String(r.category ?? ""),
      isStorno: r.reference_type === "storno",
      date: String(r.transaction_date ?? r.created_at ?? ""),
    }));

    const entryIds = [transfer.journalEntryId, transfer.cancelJournalEntryId].filter((v): v is string => !!v);
    let journal: CashTransferJournalLine[] = [];
    if (entryIds.length > 0) {
      const jl = await client
        .from("journal_entry_lines")
        .select("debit, credit, line_memo, journal_entry_id, account_id, chart_of_accounts!coa_id(code), accounts!account_id(name), journal_entries!journal_entry_id(entry_no)")
        .in("journal_entry_id", entryIds);
      journal = ((jl.data ?? []) as unknown as Record<string, unknown>[]).map((r) => {
        const coa = (Array.isArray(r.chart_of_accounts) ? r.chart_of_accounts[0] : r.chart_of_accounts) as { code?: string } | null;
        const je = (Array.isArray(r.journal_entries) ? r.journal_entries[0] : r.journal_entries) as { entry_no?: string } | null;
        return {
          entryNo: je?.entry_no ?? null,
          coaCode: coa?.code ?? "—",
          accountName: r.accounts ? nameOf(r.accounts) : null,
          debit: num(r.debit),
          credit: num(r.credit),
          memo: typeof r.line_memo === "string" ? r.line_memo : null,
          isReversal: r.journal_entry_id === transfer.cancelJournalEntryId,
        };
      });
    }
    return { success: true, data: { transfer, legs, journal } };
  } catch (err) {
    return fail(err, "cashTransfers.errors.loadFailed");
  }
}
