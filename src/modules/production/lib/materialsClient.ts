import { buildStrictMaterialInsertPayload } from "./materialInsert";
import type { ProductionMaterialInsertPayload } from "./payloads";

type WriteResult = PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
/** The part of a Supabase client these helpers use: one insert or upsert on production_materials. */
type FromClient = {
  from: (table: string) => {
    insert: (rows: Record<string, unknown>[]) => WriteResult;
    upsert: (rows: Record<string, unknown>[], options?: { onConflict?: string }) => WriteResult;
  };
};

/** Hard-coded insert whitelist — never spread raw UI/form objects. */
export function insertProductionMaterials(client: FromClient, rows: unknown) {
  const list = (Array.isArray(rows) ? rows : [rows]).map((item) =>
    buildStrictMaterialInsertPayload(item)
  );
  return client.from("production_materials").insert(list);
}

/** Hard-coded upsert whitelist — never spread raw UI/form objects. */
export function upsertProductionMaterials(
  client: FromClient,
  rows: unknown,
  options?: { onConflict?: string }
) {
  const list = (Array.isArray(rows) ? rows : [rows]).map((item) =>
    buildStrictMaterialInsertPayload(item)
  );
  // supabase-js takes the conflict target as an upsert option (builders have no .onConflict()).
  return client
    .from("production_materials")
    .upsert(list, options?.onConflict ? { onConflict: options.onConflict } : undefined);
}

export type { ProductionMaterialInsertPayload as ProductionMaterialDbInsert };
