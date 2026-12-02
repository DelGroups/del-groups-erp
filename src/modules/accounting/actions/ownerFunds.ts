"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { isOwnerFundsEnabled } from "@/lib/features/ownerFunds";
import { isOwnerKind, type OwnerKind, type OwnerOperationRow } from "@/lib/finance/ownerFunds";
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
    if (error) return { success: false, error: mapRpcError(error.message) };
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
    if (error) return { success: false, error: mapRpcError(error.message) };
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
    if (ops.error) return { success: false, error: mapRpcError(ops.error.message) };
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
    if (bal.error) return { success: false, error: mapRpcError(bal.error.message) };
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
