import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

/**
 * Ledger account roles (COA-1, supabase/migrations/20261209100000_coa_structure_roles.sql).
 *
 * Each role names what an account is used for ("cash", "ar_customers"), so posting code can ask
 * the database for the account instead of hard-coding its code. The `_legacy` roles are
 * the second account of the old duplicate pairs (1000/1100, 4000/4100, 5000/5100); since COA-3 each pair
 * is one national account (221.00, 601.01, 701.01) and both roles point at it.
 * COA-2 moved every posting and report function onto roles; the app uses them for previews and the
 * imports transit report.
 *
 * Keep this list equal to the roles the migrations seed (tests/coaRoles.test.mjs checks it).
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
  // COA-3 (supabase/migrations/20261211100000_coa_national_chart.sql): national accounts kept ready
  // for payroll, VAT, dividends, advances and the year-end close; nothing posts to them yet.
  "vat_output",
  "pit_payable",
  "dsmf_payable",
  "unemployment_payable",
  "medical_payable",
  "payroll_payable",
  "dividends_payable",
  "dividends_declared",
  "retained_earnings",
  "advances_given",
  "advances_received",
  "cash_in_transit",
  "loan_to_owner",
  "sales_returns",
  // COA-5 (supabase/migrations/20261212100000_founder_1c_model.sql): founder operations the 1C way.
  "owner_capital_unpaid",
  "owner_receivable",
  "retained_earnings_prior",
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

/** Role -> account code, for screens that show the code ("Dt 2100 ..."). Roles without an active account are left out. */
export type GlRoleCodes = Partial<Record<GlRole, string>>;

export function isGlRole(value: unknown): value is GlRole {
  return typeof value === "string" && (GL_ROLES as readonly string[]).includes(value);
}

/** The account code of every role, read from gl_account_roles (readable by every active user). */
export async function fetchGlRoleCodes(client: SupabaseClient<Database>): Promise<GlRoleCodes> {
  const { data, error } = await client.from("gl_account_roles").select("role_key, chart_of_accounts(code, is_active)");
  if (error) throw new Error(error.message);
  const codes: GlRoleCodes = {};
  for (const row of data ?? []) {
    const account = row.chart_of_accounts as { code: string; is_active: boolean } | null;
    if (isGlRole(row.role_key) && account?.is_active) codes[row.role_key] = account.code;
  }
  return codes;
}
