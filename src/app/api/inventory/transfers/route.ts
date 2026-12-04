import { type NextRequest, NextResponse } from "next/server";
import { handleOptions } from "@/lib/apiSecurity";
import { requirePermissionApi } from "@/lib/auth/apiAuth";
import { resolveEffectiveAccess } from "@/lib/auth/permissionMatrix";
import { submitStockTransfer, transferPath, type SubmitStockTransferPayload } from "@/modules/inventory";
import { requireModuleApi } from "@/lib/modules/server";
import { serverLocale } from "@/i18n/server";
import { isLotTrackingEnabled } from "@/lib/features/lotTracking";
import { isStockTransfersV2Enabled, warehousesInScope } from "@/lib/features/stockTransfersV2";

export const runtime = "nodejs";

export function OPTIONS() {
  return handleOptions();
}

export async function POST(request: NextRequest) {
  const auth = await requirePermissionApi("can_manage_warehouses");
  if (auth.error) return auth.error;
  const notInPlan = await requireModuleApi("inventory");
  if (notInPlan) return notInPlan;

  let body: SubmitStockTransferPayload;
  try {
    body = (await request.json()) as SubmitStockTransferPayload;
  } catch {
    return NextResponse.json({ success: false, error: "Sorğu formatı yanlışdır" }, { status: 400 });
  }

  // STK-1: with STOCK_TRANSFERS_V2 on, both warehouses must be in the user's warehouse scope, and the
  // database numbers the document (sequence) and keeps the idempotency key.
  const v2 = isStockTransfersV2Enabled();
  if (v2) {
    const access = resolveEffectiveAccess(auth.profile);
    if (!warehousesInScope({ isAdmin: access.isAdmin, allowed: access.scopes.allowed_warehouses, from: body.from_warehouse_id, to: body.to_warehouse_id })) {
      return NextResponse.json({ success: false, error: "Bu anbarlarla işləmək icazəniz yoxdur" }, { status: 403 });
    }
  }

  // LOT-3 / STK-1: with LOT_TRACKING or STOCK_TRANSFERS_V2 on, one database transaction
  // (post_stock_transfer); off, the old path, and the lines' "lots" key is ignored.
  const result = await submitStockTransfer(
    {
      ...body,
      created_by: auth.user?.id ?? null,
      idempotency_key: v2 && typeof body.idempotency_key === "string" ? body.idempotency_key.slice(0, 100) : null,
    },
    { atomic: transferPath(isLotTrackingEnabled(), v2) === "rpc", databaseNumber: v2, locale: await serverLocale() }
  );

  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  }

  return NextResponse.json({
    success: true,
    transferId: result.transferId,
    print: result.print,
  });
}
