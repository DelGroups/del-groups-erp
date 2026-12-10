"use server";

import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { isValidUuid } from "@/lib/auth/validate";
import { createSupabaseServerClient } from "@/lib/supabaseServer";

type Db = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> };

/**
 * Corrects the manufacturer batch number of received lots from their document (the import page).
 * The lot card's edit: lots.manage, a reason, lot_update with its audit event. LOT_TRACKING only
 * shows the lot screens, so it is not asked here: the lots exist with it off too.
 */
export async function correctLotBatch(
  lotIds: readonly string[],
  supplierBatchNo: string | null,
  reason: string
): Promise<{ success: true } | { success: false; forbidden: boolean; error: string }> {
  try {
    await requirePermissionAction("can_manage_lots");
    const why = (reason ?? "").trim().slice(0, 500);
    if (!why || !lotIds.every(isValidUuid)) return { success: false, forbidden: false, error: "Failed" };
    const db = (await createSupabaseServerClient()) as unknown as Db;
    for (const id of lotIds) {
      const { error } = await db.rpc("lot_update", { p_lot_id: id, p_fields: { supplier_batch_no: supplierBatchNo }, p_reason: why });
      if (error) return { success: false, forbidden: false, error: mapRpcError(error.message) };
    }
    return { success: true };
  } catch (err) {
    return { success: false, forbidden: err instanceof ActionAuthError, error: err instanceof Error ? err.message : "Failed" };
  }
}
