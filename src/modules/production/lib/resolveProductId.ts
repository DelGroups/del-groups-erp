import type { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { isValidUuid } from "@/lib/auth/validate";
import type { Product } from "@/types/database.types";
import { azProductionT, type ProductionT } from "./productionT";

const PRODUCT_LOOKUP_FIELDS =
  "id,code,name,unit,buy_price,stock,inventory_mode,barcode";

type ProductLookupClient = Awaited<ReturnType<typeof createSupabaseAdminClient>>;

export type ResolveProductionProductInput = {
  product_id?: string | null;
  product_name?: string | null;
  product_code?: string | null;
  warehouse_id?: string | null;
};

export async function resolveProductionProduct(
  admin: ProductLookupClient,
  input: ResolveProductionProductInput,
  t: ProductionT = azProductionT
): Promise<{ product: Product } | { error: string }> {
  const direct = input.product_id?.trim() || "";

  if (direct && !isValidUuid(direct)) {
    return {
      error: t("production.productLookup.invalidUuid", { id: direct }),
    };
  }

  if (direct && isValidUuid(direct)) {
    const { data, error } = await admin
      .from("products")
      .select(PRODUCT_LOOKUP_FIELDS)
      .eq("id", direct)
      .maybeSingle();
    if (error) {
      return { error: t("production.productLookup.queryFailed", { message: error.message }) };
    }
    if (data) return { product: data as Product };
  }

  const code = input.product_code?.trim();
  if (code) {
    const { data, error } = await admin
      .from("products")
      .select(PRODUCT_LOOKUP_FIELDS)
      .eq("code", code)
      .maybeSingle();
    if (!error && data) return { product: data as Product };
  }

  const name = input.product_name?.trim();
  if (name) {
    const { data, error } = await admin
      .from("products")
      .select(PRODUCT_LOOKUP_FIELDS)
      .ilike("name", name)
      .limit(1)
      .maybeSingle();
    if (!error && data) return { product: data as Product };
  }

  return {
    error: t("production.productLookup.notFound", { id: direct || "null", name: name || "—", code: code || "—" }),
  };
}
