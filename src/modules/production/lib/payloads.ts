import { companyToday } from "@/lib/dates/today";
import { resolveProductionExpenseCategoryStorage } from "./expenseSupport";
import { azProductionT, type ProductionT } from "./productionT";
import { missingColumnFromError } from "./safeQuery";
import type { InsertReturningIdClient } from "./materialInsert";

/** Live production_materials columns — price pair + workflow fields used by RPC and UI. */
export const PRODUCTION_MATERIAL_LIVE_COLUMNS = [
  "id",
  "production_order_id",
  "product_id",
  "warehouse_id",
  "quantity",
  "unit",
  "unit_price",
  "total_price",
  "unit_cost",
  "line_cost",
  "stage_no",
  "stage_label",
  "issued",
  "issued_at",
  "notes",
] as const;

/** @deprecated Not used on live DB — product_code/name come from products join in app code. */
export const PRODUCTION_MATERIAL_EXTENDED_COLUMNS = [] as const;

export const PRODUCTION_MATERIAL_INSERT_KEYS = [
  "production_order_id",
  "product_id",
  "warehouse_id",
  "quantity",
  "unit",
  "unit_price",
  "total_price",
  "notes",
] as const;

export type ProductionMaterialInsertPayload = {
  production_order_id: string;
  product_id: string;
  warehouse_id: string | null;
  quantity: number;
  unit: string | null;
  unit_price: number;
  total_price: number;
  notes: string | null;
};

export type ProductionMaterialInsertSource = {
  production_order_id: string;
  product_id: string;
  warehouse_id?: string | null;
  quantity: number;
  unit?: string | null;
  unit_price?: number;
  unit_cost?: number;
  total_price?: number;
  line_cost?: number;
  notes?: string | null;
};

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Map app unit_cost / line_cost to live DB unit_price / total_price — never sends line_cost. */
export function buildProductionMaterialInsertPayload(
  source: ProductionMaterialInsertSource
): ProductionMaterialInsertPayload {
  const quantity = toNumber(source.quantity);
  const unitPrice = toNumber(source.unit_price ?? source.unit_cost);
  const totalPrice = toNumber(source.total_price ?? source.line_cost ?? quantity * unitPrice);

  const payload: ProductionMaterialInsertPayload = {
    production_order_id: String(source.production_order_id),
    product_id: String(source.product_id),
    warehouse_id: source.warehouse_id ?? null,
    quantity,
    unit: source.unit?.trim() || null,
    unit_price: unitPrice,
    total_price: totalPrice,
    notes: typeof source.notes === "string" ? source.notes.trim() || null : null,
  };

  // Hard allowlist — strip any accidental UI keys (line_cost, inventory_mode, temp_id, …).
  const safe: ProductionMaterialInsertPayload = {
    production_order_id: payload.production_order_id,
    product_id: payload.product_id,
    warehouse_id: payload.warehouse_id,
    quantity: payload.quantity,
    unit: payload.unit,
    unit_price: payload.unit_price,
    total_price: payload.total_price,
    notes: payload.notes,
  };

  return safe;
}

/** Hard whitelist — only the seven columns that exist on the live DB. */
export function pickProductionMaterialInsertPayload(
  source: ProductionMaterialInsertSource
): ProductionMaterialInsertPayload {
  const built = buildProductionMaterialInsertPayload(source);
  return {
    production_order_id: built.production_order_id,
    product_id: built.product_id,
    warehouse_id: built.warehouse_id ?? null,
    quantity: Number(built.quantity) || 0,
    unit: built.unit ?? null,
    unit_price: Number(built.unit_price) || 0,
    total_price: Number(built.total_price) || 0,
    notes: built.notes ?? null,
  };
}

export const OUTSOURCING_INSERT_KEYS = [
  "production_order_id",
  "supplier_id",
  "supplier_name",
  "material_description",
  "description",
  "notes",
  "sqm_quantity",
  "price_per_sqm",
] as const;

export type ProductionOutsourcingInsertSource = {
  production_order_id: string;
  supplier_id?: string | null;
  supplier_name?: string | null;
  material_description: string;
  notes?: string | null;
  sqm_quantity: number;
  price_per_sqm: number;
};

export function buildProductionOutsourcingInsertPayload(
  source: ProductionOutsourcingInsertSource
): Record<string, unknown> {
  const materialText = source.material_description.trim();
  const noteText = source.notes?.trim() || materialText;
  const descriptionText = materialText || noteText;
  const supplierName = source.supplier_name?.trim();

  const payload: Record<string, unknown> = {
    production_order_id: source.production_order_id,
    sqm_quantity: toNumber(source.sqm_quantity),
    price_per_sqm: toNumber(source.price_per_sqm),
    material_description: materialText,
    description: descriptionText,
    notes: noteText,
  };
  if (source.supplier_id) payload.supplier_id = source.supplier_id;
  if (supplierName) payload.supplier_name = supplierName;
  return payload;
}

export const EXPENSE_INSERT_KEYS = [
  "production_order_id",
  "category",
  "amount",
  "notes",
  "is_posted_to_finance",
  "finance_transaction_id",
  "description",
  "expense_date",
  "account_id",
  "account_name",
  "finance_expense_id",
  "created_by",
  "created_by_name",
] as const;

export const EXPENSE_SELECT_FIELD_ATTEMPTS = [
  "id,production_order_id,category,description,amount,expense_date,account_id,account_name,finance_expense_id,finance_transaction_id,notes,created_by_name,created_at",
  "id,production_order_id,category,amount,notes,finance_transaction_id,is_posted_to_finance,created_at",
] as const;

export type ProductionExpenseInsertSource = {
  production_order_id: string;
  category: string;
  category_id?: string | null;
  title?: string | null;
  description: string;
  amount: number;
  expense_date?: string | null;
  account_id?: string | null;
  account_name?: string | null;
  contractor_id?: string | null;
  finance_expense_id?: string | null;
  notes?: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
};

export function buildProductionExpenseInsertPayload(
  source: ProductionExpenseInsertSource
): Record<string, unknown> {
  const description = source.description.trim();
  const title = String(source.title || description).trim();
  const mergedNotes =
    source.notes?.trim() ||
    description;

  const payload: Record<string, unknown> = {
    production_order_id: source.production_order_id,
    category: source.category,
    category_id: source.category_id || null,
    title,
    amount: toNumber(source.amount),
    notes: mergedNotes,
    is_posted_to_finance: Boolean(source.finance_expense_id || source.account_id),
    finance_transaction_id: source.finance_expense_id ?? null,
    description,
    expense_date: source.expense_date || companyToday(),
    account_id: source.account_id || null,
    account_name: source.account_name?.trim() || null,
    contractor_id: source.contractor_id || null,
    finance_expense_id: source.finance_expense_id ?? null,
    created_by: source.created_by || null,
    created_by_name: source.created_by_name?.trim() || null,
  };

  return payload;
}

/** Insert with column-drop retry for mismatched production_expenses schemas. */
export async function insertProductionExpenseRow(
  admin: InsertReturningIdClient,
  source: ProductionExpenseInsertSource,
  t: ProductionT = azProductionT
): Promise<{ data: { id: string } | null; error: string | null }> {
  const payload = { ...buildProductionExpenseInsertPayload(source) };

  for (let attempt = 0; attempt < 12; attempt++) {
    const { data, error } = await admin
      .from("production_expenses")
      .insert([payload])
      .select("id")
      .single();

    if (!error && data) {
      return { data: data as { id: string }, error: null };
    }

    const blocked = productionSchemaColumnFromError(error);
    if (blocked && blocked in payload) {
      delete payload[blocked];
      continue;
    }

    return {
      data: null,
      error: formatProductionDbError(error?.message || t("production.errors.expenseNotAdded"), t),
    };
  }

  return { data: null, error: "production_expenses schema mismatch" };
}

function isCategoryConstraintError(message?: string | null): boolean {
  if (!message) return false;
  return /category|check constraint|invalid_category|22023/i.test(message);
}

export async function insertProductionExpenseRowWithCategoryFallback(
  admin: InsertReturningIdClient,
  source: ProductionExpenseInsertSource,
  t: ProductionT = azProductionT
): Promise<{ data: { id: string } | null; error: string | null }> {
  const categoryCandidates = Array.from(
    new Set(
      [
        source.category,
        resolveProductionExpenseCategoryStorage(source.category, source.category_id),
        "other",
      ].filter(Boolean)
    )
  );

  let lastError: string | null = null;
  for (const category of categoryCandidates) {
    const result = await insertProductionExpenseRow(admin, { ...source, category }, t);
    if (result.data) return result;
    lastError = result.error;
    if (!isCategoryConstraintError(result.error)) {
      return result;
    }
  }

  return { data: null, error: lastError || t("production.errors.expenseNotAdded") };
}

export async function selectProductionExpensesForOrders(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: { from: (table: string) => any },
  orderIds: string[]
): Promise<{ data: Record<string, unknown>[]; error: string | null }> {
  if (!orderIds.length) return { data: [], error: null };

  for (const fields of EXPENSE_SELECT_FIELD_ATTEMPTS) {
    const { data, error } = await admin
      .from("production_expenses")
      .select(fields)
      .in("production_order_id", orderIds)
      .order("created_at")
      .limit(5000);

    if (!error) {
      return { data: (data || []) as Record<string, unknown>[], error: null };
    }

    const blocked = productionSchemaColumnFromError(error);
    if (!blocked) {
      return { data: [], error: error.message };
    }
  }

  return { data: [], error: "production_expenses schema mismatch" };
}

export async function selectProductionExpensesWithFallback(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: { from: (table: string) => any },
  orderId: string
): Promise<{ data: Record<string, unknown>[]; error: string | null }> {
  for (const fields of EXPENSE_SELECT_FIELD_ATTEMPTS) {
    const { data, error } = await admin
      .from("production_expenses")
      .select(fields)
      .eq("production_order_id", orderId)
      .order("created_at");

    if (!error) {
      return { data: (data || []) as Record<string, unknown>[], error: null };
    }

    const blocked = productionSchemaColumnFromError(error);
    if (!blocked) {
      return { data: [], error: error.message };
    }
  }

  return { data: [], error: "production_expenses schema mismatch" };
}

export function productionSchemaColumnFromError(
  error?: { message?: string; code?: string } | null
): string | null {
  return missingColumnFromError(error);
}

export function isProductionSchemaColumnError(message?: string | null): boolean {
  if (!message) return false;
  return /schema cache|Could not find the '[^']+' column/i.test(message);
}

export function formatProductionDbError(message?: string | null, t: ProductionT = azProductionT): string {
  if (!message) return t("production.dbErrors.failed");
  const missing = message.match(/Could not find the '([^']+)' column/i);
  if (missing?.[1]) {
    const column = missing[1];
    return t("production.dbErrors.schemaMismatch", { column });
  }
  return message;
}

/** Drop missing columns from a select list until the query succeeds or no columns remain. */
export async function selectProductionMaterialsWithFallback<T>(
  run: (columns: string) => Promise<{ data: T | null; error: { message?: string } | null }>,
  options?: { maxAttempts?: number }
): Promise<{ data: T | null; error: string | null }> {
  const maxAttempts = options?.maxAttempts ?? 24;
  let columns = [...PRODUCTION_MATERIAL_LIVE_COLUMNS];

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = await run(columns.join(","));
    if (!result.error) return { data: result.data, error: null };

    const blocked = productionSchemaColumnFromError(result.error);
    if (!blocked) {
      return { data: null, error: formatProductionDbError(result.error?.message) };
    }
    if ((columns as readonly string[]).includes(blocked)) {
      columns = columns.filter((column) => column !== blocked);
    } else {
      columns = [...PRODUCTION_MATERIAL_LIVE_COLUMNS];
    }
    if (!columns.length) {
      return { data: null, error: formatProductionDbError(result.error?.message) };
    }
  }

  return { data: null, error: "production_materials schema mismatch" };
}
