import { supabase } from "@/lib/supabase";
import { costCentersErrorKey } from "@/lib/accounting/costCenters";

/** CC-2 (COST_CENTERS): the Şöbə / Layihə of a sales or purchase document header. */
export interface DocumentCostCenter {
  departmentId: string | null;
  projectId: string | null;
}

type UntypedRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }>;

/**
 * Writes the header of a saved draft (cc_set_document_dims, 20270111100000) before it is posted, so the journal
 * picks the dimensions up. Returns the i18n key of a refusal, else null.
 */
export async function setDocumentCostCenter(kind: "sale" | "purchase", id: string, dims: DocumentCostCenter): Promise<string | null> {
  // The generated types make the nullable arguments plain strings; null clears the field.
  const client = supabase as unknown as { rpc: UntypedRpc };
  const { error } = await client.rpc("cc_set_document_dims", {
    p_kind: kind,
    p_id: id,
    p_department: dims.departmentId || null,
    p_project: dims.projectId || null,
  });
  if (!error) return null;
  return costCentersErrorKey(error.message) ?? "costCenters.errors.failed";
}
