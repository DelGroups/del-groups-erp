import type { SupabaseClient } from "@supabase/supabase-js";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { ccRequiredError, parseCcSettings, type CcDimensions, type CcDocType } from "@/lib/accounting/costCenters";

/**
 * CC-2 (COST_CENTERS): the posting check on the server. With the flag off it never refuses anything.
 * Returns the i18n key of the error (az/en/ru), or null.
 */
export async function costCenterPostingError(
  type: CcDocType,
  dims: Pick<CcDimensions, "departmentId" | "splitRuleId">
): Promise<string | null> {
  if (!isCostCentersEnabled()) return null;
  const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
  const { data, error } = await admin.from("system_settings").select("value").eq("key", "cost_centers").maybeSingle();
  if (error) return null;
  return ccRequiredError(type, parseCcSettings((data as { value?: unknown } | null)?.value), dims, true);
}
