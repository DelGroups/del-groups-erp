"use server";

import { ActionAuthError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { canViewFinancials } from "@/lib/auth/permissionMatrix";
import { isNewImportsEnabled } from "@/lib/features/newImports";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { correctLotBatch } from "@/modules/inventory";
import { batchEditable, isUuid, lotsToCorrect, SHIPMENT_STATUSES, type ShipmentStatus } from "../lib/shipment";

type Row = Record<string, unknown>;
type Query = PromiseLike<{ data: unknown; error: { message: string } | null }> & {
  select: (columns?: string) => Query;
  eq: (column: string, value: unknown) => Query;
  in: (column: string, values: readonly unknown[]) => Query;
  maybeSingle: () => Query;
  update: (row: Row) => Query;
  insert: (row: Row) => Query;
};
type Client = { from: (table: string) => Query };

async function rows(q: Query): Promise<Row[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data as Row[] | null) ?? [];
}

/**
 * Corrects the manufacturer batch numbers of a posted shipment's lines, and of the lots received
 * from them (lots.manage, with a reason and the lot's audit event). Nothing else changes: no
 * amount, quantity or posting. The lots go first, so a refused lot leaves the line as it was.
 */
export async function saveLineBatchesAction(
  shipmentId: string,
  changes: readonly { lineId: string; supplierBatchNo: string | null }[],
  reason: string
): Promise<{ success: true; data: { lots: number } } | { success: false; error: string }> {
  try {
    if (!isNewImportsEnabled()) return { success: false, error: "imports.errors.disabled" };
    const { profile, user } = await requirePermissionAction("can_manage_imports", { module: "imports" });
    if (!canViewFinancials(profile)) return { success: false, error: "imports.errors.financialsRequired" };
    if (!isUuid(shipmentId) || !Array.isArray(changes) || changes.length > 500) return { success: false, error: "imports.errors.notFound" };
    const db = (await createSupabaseAdminClient()) as unknown as Client;
    const header = await db.from("import_shipments").select("id, status").eq("id", shipmentId).maybeSingle();
    if (header.error) throw new Error(header.error.message);
    if (!header.data) return { success: false, error: "imports.errors.notFound" };
    const status = (header.data as Row).status;
    if (!(SHIPMENT_STATUSES as readonly unknown[]).includes(status) || !batchEditable(status as ShipmentStatus)) return { success: false, error: "imports.errors.forbidden" };

    const lines = new Map((await rows(db.from("import_shipment_lines").select("*").eq("shipment_id", shipmentId))).map((l) => [String(l.id), l]));
    const wanted = changes.flatMap((c) => {
      const line = lines.get(String(c?.lineId));
      if (!line || !("supplier_batch_no" in line)) return [];
      const old = typeof line.supplier_batch_no === "string" && line.supplier_batch_no ? line.supplier_batch_no : null;
      const next = typeof c.supplierBatchNo === "string" && c.supplierBatchNo.trim() ? c.supplierBatchNo.trim().slice(0, 80) : null;
      return old === next ? [] : [{ id: String(line.id), old, next }];
    });
    if (!wanted.length) return { success: true, data: { lots: 0 } };

    const received = await rows(db.from("import_receipt_lines").select("*").in("shipment_line_id", wanted.map((w) => w.id)));
    const lotIds = [...new Set(received.map((r) => r.lot_id).filter(isUuid))];
    const lots = lotIds.length
      ? (await rows(db.from("stock_lots").select("id, supplier_batch_no, import_shipment_id").in("id", lotIds))).map((l) => ({
          id: String(l.id),
          supplierBatchNo: (l.supplier_batch_no as string | null) || null,
          importShipmentId: (l.import_shipment_id as string | null) ?? null,
        }))
      : [];
    const plan = wanted.map((w) => {
      const own = new Set(received.filter((r) => r.shipment_line_id === w.id).map((r) => String(r.lot_id)));
      return { ...w, lots: lotsToCorrect(lots.filter((l) => own.has(l.id)), shipmentId, w.old, w.next) };
    });
    const total = new Set(plan.flatMap((p) => p.lots)).size;
    const why = (reason ?? "").trim();
    if (total && !why) return { success: false, error: "imports.batch.reasonRequired" };

    for (const p of plan) {
      if (p.lots.length) {
        const r = await correctLotBatch(p.lots, p.next, why);
        if (!r.success) {
          console.error("[imports] lot batch", r.error);
          return { success: false, error: r.forbidden ? "imports.batch.lotPermission" : "imports.errors.failed" };
        }
      }
      const saved = await db.from("import_shipment_lines").update({ supplier_batch_no: p.next }).eq("id", p.id).eq("shipment_id", shipmentId);
      if (saved.error) throw new Error(saved.error.message);
      const audit = await db.from("audit_logs").insert({
        user_id: user.id,
        action: "UPDATE",
        module: "INVENTORY",
        table_name: "import_shipment_lines",
        record_id: p.id,
        old_values_json: { supplier_batch_no: p.old },
        new_values_json: { supplier_batch_no: p.next, shipment_id: shipmentId, reason: why || null },
      });
      if (audit.error) console.error("[imports] audit", audit.error.message);
    }
    return { success: true, data: { lots: total } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: "imports.errors.forbidden" };
    console.error("[imports] line batches", err);
    return { success: false, error: "imports.errors.failed" };
  }
}
