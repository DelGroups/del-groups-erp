"use server";
import { serverT } from "@/i18n/server";

import {
  ActionAuthError,
  requirePermissionAction,
} from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { mapInventoryTurnover, type InventoryTurnoverReport } from "@/lib/reports/inventoryTurnover";
import { mapPartnerReconciliation, type PartnerReconciliationReport } from "@/lib/reports/partnerReconciliation";
import { mapTrialBalance, type TrialBalanceReport } from "@/lib/reports/trialBalance";
import { mapPartnerStatement, statementToReconciliation } from "@/lib/reports/partnerStatement";
import { ledgerClient, partnerLedgersActiveForRequest } from "@/lib/features/partnerLedgersServer";

export type ReportActionResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

export async function fetchTrialBalanceAction(
  startDate: string,
  endDate: string
): Promise<ReportActionResult<TrialBalanceReport>> {
  try {
    await requirePermissionAction("can_view_financial_reports");
    if (!startDate || !endDate) {
      return { success: false, error: (await serverT())("glReports.errors.dateRange") };
    }

    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("get_gl_trial_balance", {
      p_start_date: startDate,
      p_end_date: endDate,
    });

    if (error) return { success: false, error: error.message };
    return { success: true, data: mapTrialBalance(data) };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return {
      success: false,
      error: err instanceof Error ? err.message : (await serverT())("glReports.errors.osvNotLoaded"),
    };
  }
}

export async function fetchPartnerReconciliationAction(
  partnerId: string,
  startDate: string,
  endDate: string
): Promise<ReportActionResult<PartnerReconciliationReport>> {
  try {
    await requirePermissionAction("can_view_financial_reports");
    if (!partnerId) return { success: false, error: (await serverT())("payments.partnerRequired") };
    if (!startDate || !endDate) {
      return { success: false, error: (await serverT())("glReports.errors.dateRange") };
    }

    // PARTNER_LEDGERS (LED-3): the act reads the partner ledger (invoice payments, opening
    // balances and imports included). Flag off, or a user outside its audience: the old RPC.
    if (await partnerLedgersActiveForRequest()) {
      const db = await ledgerClient();
      const { data, error } = await db.rpc("get_partner_statement", {
        p_partner_id: partnerId,
        p_from: startDate,
        p_to: endDate,
        p_side: "net",
      });
      if (error) return { success: false, error: error.message };
      return { success: true, data: statementToReconciliation(mapPartnerStatement(data), startDate, endDate) };
    }

    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("get_partner_reconciliation_act", {
      p_partner_id: partnerId,
      p_start_date: startDate,
      p_end_date: endDate,
    });

    if (error) return { success: false, error: error.message };
    return { success: true, data: mapPartnerReconciliation(data) };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return {
      success: false,
      error: err instanceof Error ? err.message : (await serverT())("glReports.errors.reconciliationNotLoaded"),
    };
  }
}

export async function fetchInventoryTurnoverAction(
  startDate: string,
  endDate: string,
  categoryId?: string | null
): Promise<ReportActionResult<InventoryTurnoverReport>> {
  try {
    await requirePermissionAction("can_view_reports");
    if (!startDate || !endDate) {
      return { success: false, error: (await serverT())("glReports.errors.dateRange") };
    }

    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("get_inventory_turnover_report", {
      p_start_date: startDate,
      p_end_date: endDate,
      p_category_id: categoryId || undefined,
    });

    if (error) return { success: false, error: error.message };
    return { success: true, data: mapInventoryTurnover(data) };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return {
      success: false,
      error: err instanceof Error ? err.message : (await serverT())("glReports.errors.turnoverNotLoaded"),
    };
  }
}
