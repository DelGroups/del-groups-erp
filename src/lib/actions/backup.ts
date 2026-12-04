"use server";
import { serverT } from "@/i18n/server";

import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import {
  ActionAuthError,
  requirePermissionAction,
} from "@/lib/auth/serverActionAuth";
import type { XlsxCellType } from "@/lib/export/exportXlsx";
import {
  BACKUP_DELETE_ORDER,
  BACKUP_TABLES,
  BACKUP_VERSION,
  buildBackupFilename,
  type BackupTableName,
  type SystemBackupPayload,
} from "@/lib/backup/manifest";
import {
  insertProductionMaterials,
  insertProductionOrders,
  PRODUCTION_MATERIAL_LIVE_COLUMNS,
} from "@/modules/production";
import { PRODUCT_SLUG } from "@/lib/brand";

/**
 * One sheet of a modular export (prompt 24c: list exports are .xlsx, never .csv). The browser
 * writes the file with src/lib/export/exportXlsx, so numbers and dates keep their types.
 */
export interface SheetExport {
  filename: string;
  sheetName: string;
  headers: string[];
  types: XlsxCellType[];
  rows: (string | number | null)[][];
}

const cellValue = (v: unknown): string | number | null => (v === null || v === undefined ? null : typeof v === "number" ? v : String(v));

export type BackupActionResult<T = void> =
  | { success: true; data: T }
  | { success: false; error: string };

async function fetchTableRows(table: BackupTableName): Promise<Record<string, unknown>[]> {
  const admin = await createSupabaseAdminClient();
  const select =
    table === "production_materials" ? PRODUCTION_MATERIAL_LIVE_COLUMNS.join(",") : "*";
  const { data, error } = await admin
    .from(table)
    .select(select)
    .overrideTypes<Record<string, unknown>[], { merge: false }>();
  if (error) {
    throw new Error(`${table}: ${error.message}`);
  }
  return data || [];
}

export async function createFullBackupAction(): Promise<
  BackupActionResult<{ filename: string; payload: SystemBackupPayload }>
> {
  try {
    await requirePermissionAction("can_manage_settings");

    const tables: SystemBackupPayload["tables"] = {};
    const errors: string[] = [];

    for (const table of BACKUP_TABLES) {
      try {
        tables[table] = await fetchTableRows(table);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        tables[table] = [];
      }
    }

    const payload: SystemBackupPayload = {
      version: BACKUP_VERSION,
      createdAt: new Date().toISOString(),
      app: PRODUCT_SLUG,
      tables,
    };

    if (errors.length > 0) {
      console.warn("[backup] partial table errors:", errors);
    }

    return {
      success: true,
      data: { filename: buildBackupFilename(), payload },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Backup failed" };
  }
}

export async function restoreFullBackupAction(
  payload: SystemBackupPayload
): Promise<BackupActionResult<{ restoredTables: number; warnings: string[] }>> {
  try {
    await requirePermissionAction("can_manage_settings");

    if (!payload || payload.app !== PRODUCT_SLUG) {
      return { success: false, error: "Invalid backup file" };
    }
    if (!payload.tables || typeof payload.tables !== "object") {
      return { success: false, error: "Backup tables missing" };
    }

    const admin = await createSupabaseAdminClient();
    const warnings: string[] = [];

    for (const table of BACKUP_DELETE_ORDER) {
      const { error } =
        table === "system_settings"
          ? await admin.from(table).delete().neq("key", "")
          : await admin.from(table).delete().neq("id", "00000000-0000-0000-0000-000000000000");
      if (error) {
        warnings.push(`Delete ${table}: ${error.message}`);
      }
    }

    let restoredTables = 0;
    for (const table of BACKUP_TABLES) {
      const rows = payload.tables[table];
      if (!rows?.length) continue;

      const { error } =
        table === "production_orders"
          ? await insertProductionOrders(
              admin,
              rows.map((row) => ({ ...(row as Record<string, unknown>) }))
            )
          : table === "production_materials"
            ? await insertProductionMaterials(
                admin,
                (rows as Record<string, unknown>[]).map((row) => ({
                  production_order_id: String(row.production_order_id),
                  product_id: String(row.product_id),
                  warehouse_id: (row.warehouse_id as string | null | undefined) ?? null,
                  quantity: row.quantity,
                  unit: (row.unit as string | null | undefined) ?? null,
                  unit_price: row.unit_price,
                  unit_cost: row.unit_cost,
                  total_price: row.total_price,
                  line_cost: row.line_cost,
                  notes: (row.notes as string | null | undefined) ?? null,
                }))
              )
            : await admin.from(table).insert(rows as never);
      if (error) {
        warnings.push(`Insert ${table}: ${error.message}`);
      } else {
        restoredTables += 1;
      }
    }

    return { success: true, data: { restoredTables, warnings } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Restore failed" };
  }
}

export async function exportCustomersSheetAction(): Promise<
  BackupActionResult<SheetExport>
> {
  try {
    await requirePermissionAction("can_manage_settings");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin
      .from("customers")
      .select("code, full_name, name, phone, company_name, address, voen, balance")
      .order("created_at", { ascending: true });

    if (error) return { success: false, error: error.message };

    const t = await serverT();
    const headers = [
      t("backup.export.code"),
      t("backup.export.fullName"),
      t("backup.export.name"),
      t("backup.export.phone"),
      t("backup.export.company"),
      t("backup.export.address"),
      t("backup.export.voen"),
      t("backup.export.balance"),
    ];
    const rows = (data || []).map((row) => [
      row.code,
      row.full_name,
      row.name,
      row.phone,
      row.company_name,
      row.address,
      row.voen,
      row.balance,
    ]);

    return {
      success: true,
      data: {
        filename: "Musteri_Siyahisi.xlsx",
        sheetName: "Musteriler",
        headers,
        types: ["text", "text", "text", "text", "text", "text", "text", "money"],
        rows: rows.map((r) => r.map(cellValue)),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Export failed" };
  }
}

export async function exportProductsSheetAction(): Promise<
  BackupActionResult<SheetExport>
> {
  try {
    await requirePermissionAction("can_manage_settings");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin
      .from("products")
      .select("code, name, category, buy_price, sell_price, stock, min_stock, unit")
      .order("created_at", { ascending: true });

    if (error) return { success: false, error: error.message };

    const t = await serverT();
    const headers = [
      t("backup.export.sku"),
      t("backup.export.productName"),
      t("backup.export.category"),
      t("backup.export.buyPrice"),
      t("backup.export.sellPrice"),
      t("backup.export.stock"),
      t("backup.export.minStock"),
      t("backup.export.unit"),
    ];
    const rows = (data || []).map((row) => [
      row.code,
      row.name,
      row.category,
      row.buy_price,
      row.sell_price,
      row.stock,
      row.min_stock,
      row.unit,
    ]);

    return {
      success: true,
      data: {
        filename: "Mahsullar_ve_Stok.xlsx",
        sheetName: "Mahsullar",
        headers,
        types: ["text", "text", "text", "money", "money", "number", "number", "text"],
        rows: rows.map((r) => r.map(cellValue)),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Export failed" };
  }
}

export async function exportInvoicesSheetAction(): Promise<
  BackupActionResult<SheetExport>
> {
  try {
    await requirePermissionAction("can_manage_settings");
    const admin = await createSupabaseAdminClient();

    const [{ data: sales, error: salesError }, { data: purchases, error: purchasesError }] =
      await Promise.all([
        admin
          .from("sales")
          .select("doc_no, doc_date, customer_name, total_amount, paid_amount, remaining_balance")
          .order("created_at", { ascending: false }),
        admin
          .from("purchases")
          .select("invoice_number, doc_date, total_amount, paid_amount, debt_amount, status")
          .order("created_at", { ascending: false }),
      ]);

    if (salesError) return { success: false, error: salesError.message };
    if (purchasesError) return { success: false, error: purchasesError.message };

    const t = await serverT();
    const headers = [
      t("backup.export.type"),
      t("backup.export.docNo"),
      t("backup.export.date"),
      t("backup.export.party"),
      t("backup.export.total"),
      t("backup.export.paid"),
      t("backup.export.balanceDue"),
      t("backup.export.status"),
    ];

    const salesRows = (sales || []).map((row) => [
      t("backup.export.typeSale"),
      row.doc_no,
      row.doc_date,
      row.customer_name,
      row.total_amount,
      row.paid_amount,
      row.remaining_balance,
      Number(row.remaining_balance) > 0 ? t("backup.export.debtOpen") : t("backup.export.paidStatus"),
    ]);

    const purchaseRows = (purchases || []).map((row) => [
      t("backup.export.typePurchase"),
      row.invoice_number,
      row.doc_date,
      "-",
      row.total_amount,
      row.paid_amount,
      row.debt_amount,
      row.status || "-",
    ]);

    return {
      success: true,
      data: {
        filename: "Satisi_ve_Alis_Fakturalari.xlsx",
        sheetName: "Fakturalar",
        headers,
        types: ["text", "text", "date", "text", "money", "money", "money", "text"],
        rows: [...salesRows, ...purchaseRows].map((r) => r.map(cellValue)),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Export failed" };
  }
}

export async function exportExpensesPayrollSheetAction(): Promise<
  BackupActionResult<SheetExport>
> {
  try {
    await requirePermissionAction("can_manage_settings");
    const admin = await createSupabaseAdminClient();

    const [{ data: expenses, error: expError }, { data: payroll, error: payError }] =
      await Promise.all([
        admin
          .from("expenses")
          .select("code, category, amount, notes, created_at")
          .order("created_at", { ascending: false }),
        admin
          .from("salary_payments")
          .select("month_year, amount, notes, created_at")
          .order("created_at", { ascending: false }),
      ]);

    if (expError) return { success: false, error: expError.message };
    if (payError) return { success: false, error: payError.message };

    const t = await serverT();
    const headers = [
      t("backup.export.type"),
      t("backup.export.codePeriod"),
      t("backup.export.category"),
      t("backup.export.amount"),
      t("backup.export.extra"),
      t("backup.export.status"),
      t("backup.export.date"),
      t("backup.export.note"),
    ];

    const expenseRows = (expenses || []).map((row) => [
      t("backup.export.typeExpense"),
      row.code,
      row.category,
      row.amount,
      "-",
      "-",
      row.created_at,
      row.notes,
    ]);

    const payrollRows = (payroll || []).map((row) => [
      t("backup.export.typePayroll"),
      row.month_year,
      "-",
      row.amount,
      "-",
      "-",
      row.created_at,
      row.notes,
    ]);

    return {
      success: true,
      data: {
        filename: "Xercler_ve_Emekhaqqi.xlsx",
        sheetName: "Xercler",
        headers,
        types: ["text", "text", "text", "money", "text", "text", "datetime", "text"],
        rows: [...expenseRows, ...payrollRows].map((r) => r.map(cellValue)),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Export failed" };
  }
}
