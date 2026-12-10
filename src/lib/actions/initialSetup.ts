"use server";

import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import {
  ActionAuthError,
  requirePermissionAction,
} from "@/lib/auth/serverActionAuth";
import { buildProductInsert } from "@/lib/products/api";
import {
  buildProductImportExtraInfo,
  type ProductImportRow,
  type InitialSetupAccountInput,
} from "@/lib/initial-setup/types";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { accountCurrency, isForeignAccount } from "@/lib/currency/rates";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";

export type SetupActionResult<T = void> =
  | { success: true; data?: T }
  | { success: false; error: string };

export interface AccountSetupRow {
  id: string;
  code: string;
  name: string;
  type: string;
  balance: number;
  /** CUR-2: a foreign-currency account, its balance in that currency and that balance's book value in AZN. */
  currency?: string;
  balanceAzn?: number;
}

export async function fetchSetupAccountsAction(): Promise<
  SetupActionResult<AccountSetupRow[]>
> {
  try {
    await requirePermissionAction("can_manage_settings");
    const client = await createSupabaseServerClient();
    const { data, error } = await client
      .from("accounts")
      .select(isMultiCurrencyEnabled() ? "*" : "id, code, name, type, balance")
      .order("created_at", { ascending: true });

    if (error) return { success: false, error: error.message };
    return {
      success: true,
      data: ((data || []) as unknown as Record<string, unknown>[]).map((row) => ({
        id: row.id as string,
        code: (row.code as string) || "",
        name: (row.name as string) || "",
        type: (row.type as string) || "",
        balance: Number(isForeignAccount(row) ? row.balance_fc : row.balance) || 0,
        ...(isForeignAccount(row) ? { currency: accountCurrency(row), balanceAzn: Number(row.balance) || 0 } : {}),
      })),
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function saveInitialBalancesAction(
  balances: { accountId: string; balance: number; /** CUR-2: AZN per unit of a foreign-currency account. */ rate?: number }[]
): Promise<SetupActionResult<{ updated: number }>> {
  try {
    await requirePermissionAction("can_manage_settings");
    const client = await createSupabaseServerClient();
    let updated = 0;

    for (const item of balances) {
      if (!isValidUuid(item.accountId)) {
        return { success: false, error: "Invalid account id" };
      }
      const balance = Number(item.balance);
      if (!Number.isFinite(balance) || balance < 0) {
        return { success: false, error: "Balance must be zero or positive" };
      }

      const { error } =
        item.rate !== undefined
          ? await client.rpc("set_account_opening_balance_fc", { p_account_id: item.accountId, p_target: balance, p_rate: Number(item.rate) })
          : await client.rpc("set_account_opening_balance_atomic", {
              p_account_id: item.accountId,
              p_target_balance: balance,
            });

      if (error) return { success: false, error: error.message };
      updated += 1;
    }

    return { success: true, data: { updated } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function createInitialAccountAction(
  input: InitialSetupAccountInput
): Promise<SetupActionResult<{ accountId: string }>> {
  try {
    await requirePermissionAction("can_manage_settings");

    const name = clampString(input.name, 200);
    const type = input.type;
    const balance = Number(input.balance ?? 0);
    const code =
      clampString(input.code ?? "", 50) ||
      `ACC-${Math.floor(100 + Math.random() * 900)}`;

    if (!name) return { success: false, error: "Account name required" };
    if (type !== "Kassa" && type !== "Bank") {
      return { success: false, error: "Invalid account type" };
    }
    if (!Number.isFinite(balance) || balance < 0) {
      return { success: false, error: "Balance must be zero or positive" };
    }

    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("create_account_atomic", {
      p_code: code,
      p_name: name,
      p_type: type,
      p_opening_balance: balance,
    });

    if (error || !data) {
      return { success: false, error: error?.message || "Account not created" };
    }

    return { success: true, data: { accountId: data as string } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function importProductsAction(
  rows: ProductImportRow[]
): Promise<
  SetupActionResult<{ inserted: number; skipped: number; errors: string[] }>
> {
  try {
    await requirePermissionAction("can_manage_settings");

    if (!rows.length) {
      return { success: false, error: "No products to import" };
    }

    const admin = await createSupabaseAdminClient();
    const errors: string[] = [];
    let inserted = 0;
    let skipped = 0;

    for (const row of rows) {
      const payload = buildProductInsert({
        code: row.sku || undefined,
        name: row.name,
        category: row.category,
        subcategory: row.subcategory || null,
        unit: row.unit || "Ədəd",
        buy_price: row.buyPrice,
        sell_price: row.retailPrice || row.wholesalePrice || 0,
        stock: row.initialStock,
        min_stock: row.minStock,
        barcode: row.barcode || null,
        extra_info: buildProductImportExtraInfo(row),
      });

      const { error } = await admin.from("products").insert([payload]);
      if (error) {
        if (error.message.includes("duplicate") || error.code === "23505") {
          skipped += 1;
          errors.push(`${row.name}: duplicate SKU`);
        } else {
          errors.push(`${row.name}: ${error.message}`);
        }
      } else {
        inserted += 1;
      }
    }

    return { success: true, data: { inserted, skipped, errors } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}
