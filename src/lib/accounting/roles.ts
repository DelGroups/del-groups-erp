import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

/**
 * Ledger account roles (COA-1, supabase/migrations/20261209100000_coa_structure_roles.sql).
 *
 * Each role names what an account is used for ("cash", "ar_customers"), so posting code can ask
 * the database for the account instead of hard-coding a code like '1200'. The `_legacy` roles are
 * the second account of today's duplicate pairs (1000/1100, 4000/4100, 5000/5100); COA-3 merges them.
 * Nothing calls this yet: COA-2 moves the posting functions onto roles.
 *
 * Keep this list equal to the roles the migration seeds (tests/coaRoles.test.mjs checks it).
 */
export const GL_ROLES = [
  "cash",
  "cash_legacy",
  "ar_customers",
  "inventory_goods",
  "wip",
  "goods_in_transit",
  "vat_input",
  "ap_suppliers",
  "grni",
  "employee_payable",
  "owner_loan",
  "owner_capital",
  "owner_drawings",
  "opening_balance",
  "sales_revenue",
  "sales_revenue_legacy",
  "inventory_surplus",
  "fx_gain",
  "other_income",
  "cogs",
  "cogs_legacy",
  "general_expense",
  "other_expense",
  "inventory_shortage",
  "fx_loss",
] as const;

export type GlRole = (typeof GL_ROLES)[number];

/**
 * The chart_of_accounts id assigned to a role. The database raises `gl_role_missing:<role>` when
 * the role has no active account; formatRpcError shows it as rpcErrors.glRoleMissing.
 */
export async function getAccountIdForRole(client: SupabaseClient<Database>, role: GlRole): Promise<string> {
  const { data, error } = await client.rpc("gl_account_for_role", { p_role: role });
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`gl_role_missing:${role}`);
  return data;
}
