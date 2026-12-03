"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { isVatGlEnabled } from "@/lib/features/vatGl";
import {
  isVatSettlementKind,
  vatErrorKey,
  vatPeriodMonth,
  type VatMonth,
  type VatPreview,
  type VatSettlementKind,
  type VatSettlementRow,
} from "@/lib/finance/vatSettlement";
import { createSupabaseServerClient } from "@/lib/supabaseServer";

/**
 * VAT-2: the VAT settlement page (/finance/vat). The database does the work and checks everything again
 * (20261216100000_vat_settlement.sql: admin or can_manage_finance, the VAT switch, the period lock, the limits,
 * idempotency, an audit row). Run with the user's own session, never the service role.
 */

export type VatResult<T> = { success: true; data: T } | { success: false; error: string };

export interface VatHistoryGapRow {
  month: string;
  docOutputVat: number;
  glOutputVat: number;
  outputGap: number;
  docInputVat: number;
  glInputVat: number;
  inputGap: number;
}

export interface VatPageData {
  months: VatMonth[];
  operations: VatSettlementRow[];
  history: VatHistoryGapRow[];
}

async function guard() {
  if (!isVatGlEnabled()) throw new ActionAuthError("vatSettlement.errors.disabled");
  return requirePermissionAction("can_manage_finance", { module: "accounting" });
}

async function db(): Promise<SupabaseClient> {
  return (await createSupabaseServerClient()) as unknown as SupabaseClient;
}

/** An RPC refusal as an i18n key where the page knows the code (vat_above_payable → vatSettlement.errors.vat_above_payable). */
function rpcError(message: string): string {
  return vatErrorKey(message) ?? mapRpcError(message);
}

function fail(err: unknown): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? rpcError(err.message) : "vatSettlement.errors.failed" };
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const day = (v: unknown) => String(v ?? "").slice(0, 10);

function toMonth(r: Record<string, unknown>): VatMonth {
  return {
    month: day(r.month),
    outputVat: num(r.output_vat),
    inputVat: num(r.input_vat),
    offsets: num(r.offsets),
    paidToBudget: num(r.paid_to_budget),
    openPayable: num(r.open_payable),
    openReceivable: num(r.open_receivable),
  };
}

function accountName(rel: unknown): string | null {
  if (Array.isArray(rel)) return accountName(rel[0]);
  if (!rel || typeof rel !== "object") return null;
  return str((rel as Record<string, unknown>).name);
}

export async function fetchVatPageAction(): Promise<VatResult<VatPageData>> {
  try {
    await guard();
    const client = await db();
    const [summary, ops, gap] = await Promise.all([
      client.rpc("vat_month_summary", { p_from: null, p_to: null }),
      client
        .from("vat_settlements")
        .select("id, doc_no, kind, period_month, doc_date, amount, account_id, notes, status, created_at, cancelled_at, cancel_reason, accounts(name)")
        .order("doc_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(500),
      client.rpc("vat_gl_history_gap"),
    ]);
    if (summary.error) return { success: false, error: rpcError(summary.error.message) };
    if (ops.error) return { success: false, error: rpcError(ops.error.message) };
    if (gap.error) return { success: false, error: rpcError(gap.error.message) };
    const operations: VatSettlementRow[] = ((ops.data ?? []) as Record<string, unknown>[])
      .filter((r) => isVatSettlementKind(r.kind))
      .map((r) => ({
        id: String(r.id),
        docNo: String(r.doc_no ?? ""),
        kind: r.kind as VatSettlementKind,
        periodMonth: day(r.period_month),
        docDate: day(r.doc_date),
        amount: num(r.amount),
        accountId: str(r.account_id),
        accountName: accountName(r.accounts),
        notes: str(r.notes),
        status: r.status === "cancelled" ? "cancelled" : "posted",
        createdAt: String(r.created_at ?? ""),
        cancelledAt: str(r.cancelled_at),
        cancelReason: str(r.cancel_reason),
      }));
    const history: VatHistoryGapRow[] = ((gap.data ?? []) as Record<string, unknown>[]).map((r) => ({
      month: day(r.month),
      docOutputVat: num(r.doc_output_vat),
      glOutputVat: num(r.gl_output_vat),
      outputGap: num(r.output_gap),
      docInputVat: num(r.doc_input_vat),
      glInputVat: num(r.gl_input_vat),
      inputGap: num(r.input_gap),
    }));
    return { success: true, data: { months: ((summary.data ?? []) as Record<string, unknown>[]).map(toMonth), operations, history } };
  } catch (err) {
    return fail(err);
  }
}

export async function fetchVatPreviewAction(month: string): Promise<VatResult<VatPreview>> {
  try {
    await guard();
    const m = vatPeriodMonth(month);
    if (!m) return { success: false, error: "vatSettlement.errors.vat_month_required" };
    const client = await db();
    const { data, error } = await client.rpc("vat_settlement_preview", { p_month: m });
    if (error) return { success: false, error: rpcError(error.message) };
    const p = (data ?? {}) as Record<string, unknown>;
    const accounts = Array.isArray(p.deposit_accounts) ? (p.deposit_accounts as Record<string, unknown>[]) : [];
    return {
      success: true,
      data: {
        ...toMonth(p),
        offsetDefault: num(p.offset_default),
        vatOutputCode: String(p.vat_output_code ?? ""),
        vatInputCode: String(p.vat_input_code ?? ""),
        depositAccounts: accounts.map((a) => ({ id: String(a.id), name: String(a.name ?? ""), balance: num(a.balance), coaCode: str(a.coa_code) })),
      },
    };
  } catch (err) {
    return fail(err);
  }
}

export interface PostVatSettlementInput {
  kind: VatSettlementKind;
  month: string;
  date: string;
  amount: number;
  accountId: string | null;
  notes?: string;
  idempotencyKey: string;
}

export async function postVatSettlementAction(input: PostVatSettlementInput): Promise<VatResult<{ id: string; docNo: string }>> {
  try {
    await guard();
    if (!isVatSettlementKind(input.kind)) return { success: false, error: "vatSettlement.errors.vat_kind_required" };
    const month = vatPeriodMonth(input.month);
    if (!month) return { success: false, error: "vatSettlement.errors.vat_month_required" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date ?? ""))) return { success: false, error: "vatSettlement.errors.vat_date_required" };
    if (input.kind === "pay_budget" && !isValidUuid(input.accountId ?? "")) return { success: false, error: "vatSettlement.errors.vat_account_required" };
    const client = await db();
    const { data, error } = await client.rpc("vat_settlement_post", {
      p_payload: {
        kind: input.kind,
        period_month: month,
        doc_date: input.date,
        amount: Number(input.amount),
        account_id: input.kind === "pay_budget" ? input.accountId : null,
        notes: clampString(input.notes ?? "", 500) || null,
        idempotency_key: clampString(input.idempotencyKey, 100) || null,
      },
    });
    if (error) return { success: false, error: rpcError(error.message) };
    const res = (data ?? {}) as { id?: string; doc_no?: string };
    if (!res.id) return { success: false, error: "vatSettlement.errors.failed" };
    return { success: true, data: { id: res.id, docNo: String(res.doc_no ?? "") } };
  } catch (err) {
    return fail(err);
  }
}

export async function cancelVatSettlementAction(id: string, reason: string): Promise<VatResult<true>> {
  try {
    await guard();
    if (!isValidUuid(id)) return { success: false, error: "vatSettlement.errors.vat_not_found" };
    const why = clampString(reason ?? "", 500);
    if (why.trim().length < 3) return { success: false, error: "vatSettlement.errors.vat_reason_required" };
    const client = await db();
    const { error } = await client.rpc("vat_settlement_cancel", { p_id: id, p_reason: why });
    if (error) return { success: false, error: rpcError(error.message) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}
