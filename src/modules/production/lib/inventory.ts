import { serverT } from "@/i18n/server";
import type { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { DEFAULT_FULL_SHEET_LENGTH_M, POLYWOOD_INVENTORY_MODE } from "@/lib/polywood/constants";
import { planPolywoodSaleCut } from "@/lib/polywood/cutting";
import { syncPolywoodProductStockFromPieces } from "@/lib/inventory/polywoodStock";
import { warehouseWithMostPieces } from "./warehouseStock";
import type { PolywoodPiece, PolywoodCutResult } from "@/lib/polywood/types";
import type { Product } from "@/types/database.types";

/** Untyped query builder — production tables may not be in generated Database yet. */
type DbClient = Awaited<ReturnType<typeof createSupabaseAdminClient>>;

export async function fetchProductById(admin: DbClient, productId: string): Promise<Product | null> {
  const { data, error } = await admin.from("products").select("*").eq("id", productId).maybeSingle();
  if (error || !data) return null;
  return data as Product;
}

/** Used by consignment returns — not production workflow (production uses event RPCs). */
export async function incrementStandardStock(
  admin: DbClient,
  productId: string,
  quantity: number
): Promise<{ ok: boolean; error?: string }> {
  const product = await fetchProductById(admin, productId);
  if (!product) return { ok: false, error: (await serverT())("stockTransfer.errors.productNotFound") };
  const { error } = await admin
    .from("products")
    .update({ stock: (Number(product.stock) || 0) + quantity })
    .eq("id", productId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

async function fetchAvailablePieces(
  admin: DbClient,
  productId: string,
  warehouseId: string
): Promise<PolywoodPiece[]> {
  const { data, error } = await admin
    .from("polywood_pieces")
    .select("*")
    .eq("product_id", productId)
    .eq("warehouse_id", warehouseId)
    .eq("status", "available")
    .order("piece_type", { ascending: true })
    .order("length_m", { ascending: true });
  if (error) throw new Error(error.message);
  return (data as PolywoodPiece[]) || [];
}

export async function allocatePolywoodForProduction(
  admin: DbClient,
  input: {
    productId: string;
    warehouseId: string;
    referenceId: string;
    mode: "linear_m" | "full_sheet";
    quantity: number;
    fullSheetLengthM: number;
  }
): Promise<{ ok: boolean; error?: string; cutResult?: PolywoodCutResult; usedLengthM?: number }> {
  try {
    const pieces = await fetchAvailablePieces(admin, input.productId, input.warehouseId);
    const cutResult = planPolywoodSaleCut(
      input.mode,
      input.quantity,
      pieces,
      input.fullSheetLengthM
    );
    const now = new Date().toISOString();

    for (const step of cutResult.steps) {
      if (step.action === "consume") {
        const { error } = await admin
          .from("polywood_pieces")
          .update({
            status: "sold",
            sale_item_id: input.referenceId,
            notes: `Production ${input.referenceId}`,
            updated_at: now,
          })
          .eq("id", step.pieceId)
          .eq("status", "available");
        if (error) return { ok: false, error: error.message };
        continue;
      }

      if (step.action === "partial") {
        const { error } = await admin
          .from("polywood_pieces")
          .update({
            length_m: step.remainingOnPiece,
            piece_type: "cut",
            updated_at: now,
          })
          .eq("id", step.pieceId)
          .eq("status", "available");
        if (error) return { ok: false, error: error.message };
        continue;
      }

      if (step.action === "split_full") {
        const { error: consumeError } = await admin
          .from("polywood_pieces")
          .update({
            status: "consumed",
            sale_item_id: input.referenceId,
            notes: `Production ${input.referenceId}`,
            updated_at: now,
          })
          .eq("id", step.pieceId)
          .eq("status", "available");
        if (consumeError) return { ok: false, error: consumeError.message };

        if (step.scrapLength && step.scrapLength > 0) {
          const { error: scrapError } = await admin
            .from("polywood_pieces")
            .insert([
              {
                product_id: input.productId,
                warehouse_id: input.warehouseId,
                length_m: step.scrapLength,
                piece_type: "cut",
                status: "available",
                notes: `Cut remainder from production ${input.referenceId}`,
                sale_item_id: null,
                updated_at: now,
              },
            ]);
          if (scrapError) return { ok: false, error: scrapError.message };
        }
      }
    }

    await syncPolywoodProductStockFromPieces(admin, input.productId, input.warehouseId);
    return {
      ok: true,
      cutResult: { ...cutResult, scrapCreated: cutResult.scrapCreated },
      usedLengthM:
        input.mode === "full_sheet"
          ? input.quantity * input.fullSheetLengthM
          : input.quantity,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : (await serverT())("production.errors.polywoodCutFailed") };
  }
}

/** Polywood piece allocation only — standard stock moves via production event RPCs. */
export async function allocateProductionMaterialPolywood(
  admin: DbClient,
  input: {
    productId: string;
    warehouseId: string;
    quantity: number;
    polywoodMode?: "linear_m" | "full_sheet" | null;
    referenceId: string;
  }
): Promise<{
  ok: boolean;
  error?: string;
  polywoodLengthM?: number;
  cutDetails?: PolywoodCutResult;
  /** The warehouse the pieces came from (the line's, else the one holding the most). */
  warehouseId?: string;
}> {
  const product = await fetchProductById(admin, input.productId);
  if (!product) return { ok: false, error: (await serverT())("stockTransfer.errors.productNotFound") };

  if (product.inventory_mode !== POLYWOOD_INVENTORY_MODE) {
    return { ok: false, error: "Polywood material deyil" };
  }

  // PRODUCTION-PIECES: a product counted in m² (glass, sheet metal) is not cut here yet: its pieces keep their
  // sides only when cut by the sales and stock forms.
  if ((product as { cut_mode?: string | null }).cut_mode === "area") {
    return { ok: false, error: (await serverT())("production.errors.areaPiecesNotSupported") };
  }

  // PRODUCTION-PIECES: no warehouse on the line: the one that holds the most of its pieces, of any type.
  const warehouseId = input.warehouseId || (await warehouseWithMostPieces(admin, input.productId));
  if (!warehouseId) {
    return { ok: false, error: (await serverT())("production.errors.polywoodWarehouseRequired") };
  }

  const mode = input.polywoodMode || "linear_m";
  const cut = await allocatePolywoodForProduction(admin, {
    productId: input.productId,
    warehouseId,
    referenceId: input.referenceId,
    mode,
    quantity: input.quantity,
    fullSheetLengthM: Number(product.full_sheet_length_m) || DEFAULT_FULL_SHEET_LENGTH_M,
  });

  if (!cut.ok) {
    return { ok: false, error: cut.error || (await serverT())("production.errors.polywoodCutFailed") };
  }

  return {
    ok: true,
    polywoodLengthM: cut.usedLengthM,
    cutDetails: cut.cutResult,
    warehouseId,
  };
}
