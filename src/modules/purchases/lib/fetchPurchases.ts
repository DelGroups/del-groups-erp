import { supabase } from "@/lib/supabase";
import { isSystemCurrency } from "@/lib/currency/rates";
import { lotFromRow } from "@/modules/inventory";
import { withProfileNames, type ProfileNamesClient } from "@/lib/profiles/displayNames";
import { isInvoiceCancelled } from "@/lib/invoices/invoiceStatus";
import type { VatMode } from "@/lib/finance/vatEngine";
import type {
  PurchaseInsert,
  PurchaseLineItem,
  PurchaseRecord,
  Product,
  Supplier,
  Warehouse,
  WarehouseSlipStatus,
} from "@/types/database.types";

/** purchases.vat_mode is free text in the database; anything else than the three modes reads as null. */
function toVatMode(value: string | null | undefined): VatMode | null {
  return value === "none" || value === "exclusive" || value === "inclusive" ? value : null;
}

function mapItemRow(row: {
  product_id: string | null;
  product_code?: string | null;
  product_name?: string | null;
  quantity: number;
  unit?: string | null;
  /** PURCHASE-UNIT (20261231230000). */
  stock_quantity?: number | string | null;
  /** 20270104100000. */
  piece_lengths?: string | null;
  unit_price: number;
  total_price: number;
  id?: string;
  /** LOT-2 columns (20261115110000). */
  lot_no?: string | null;
  supplier_batch_no?: string | null;
  mfg_date?: string | null;
  exp_date?: string | null;
  /** VAT-U2 (20261222100000). */
  vat_rate?: number | string | null;
  currency?: string | null;
  exchange_rate?: number | string | null;
}): PurchaseLineItem {
  return {
    id: row.id || `${row.product_id}-${row.quantity}`,
    product_id: row.product_id || "",
    product_code: row.product_code || "",
    product_name: row.product_name || "",
    quantity: Number(row.quantity) || 0,
    unit: row.unit || "Ədəd",
    stock_quantity: row.stock_quantity != null ? Number(row.stock_quantity) : null,
    // WEIGHT-PURCHASE: what was kept is what a line in an approximate unit weighed (any other line ignores it).
    ...(Number(row.stock_quantity) > 0 ? { actual_quantity: Number(row.stock_quantity) } : {}),
    piece_lengths: row.piece_lengths ?? null,
    unit_price: Number(row.unit_price) || 0,
    total: Number(row.total_price) || 0,
    lot: lotFromRow(row),
    vat_rate: row.vat_rate != null ? Number(row.vat_rate) : null,
    currency: isSystemCurrency(row.currency) ? row.currency : "AZN",
    exchange_rate: Number(row.exchange_rate) || 1,
  };
}

export async function fetchPurchaseList(): Promise<PurchaseRecord[]> {
  const [{ data, error }, { data: warehouseRows }] = await Promise.all([
    supabase
      .from("purchases")
      .select("*, suppliers!supplier_id(full_name, company_name)")
      .order("created_at", { ascending: false }),
    // Warehouse names for the list columns (prompt 24c), one read for all rows.
    supabase.from("warehouses").select("id, name"),
  ]);
  const warehouseNames = new Map((warehouseRows || []).map((w) => [String(w.id), String(w.name ?? "")]));

  if (error) {
    console.error("Purchases fetch error:", error.message);
    return [];
  }

  const rows: PurchaseRecord[] = (data || [])
    .filter((row) => !isInvoiceCancelled(row.status))
    .map((row) => ({
    id: row.id,
    invoice_number: row.invoice_number,
    supplier_id: row.supplier_id,
    warehouse_id: row.warehouse_id,
    doc_date: row.doc_date,
    responsible_id: row.responsible_id ?? null,
    responsible_name: row.responsible_name ?? null,
    total_amount: Number(row.total_amount) || 0,
    paid_amount: Number(row.paid_amount) || 0,
    debt_amount: Number(row.debt_amount) || 0,
    status: row.status,
    notes: row.notes,
    created_at: row.created_at,
    warehouse_sent: row.warehouse_sent === true,
    warehouse_slip_status: (row.warehouse_slip_status as WarehouseSlipStatus) || null,
    is_official: row.is_official === true,
    contract_id: row.contract_id ?? null,
    vat_mode: toVatMode(row.vat_mode),
    subtotal_amount: row.subtotal_amount != null ? Number(row.subtotal_amount) : null,
    vat_rate: row.vat_rate != null ? Number(row.vat_rate) : null,
    vat_amount: row.vat_amount != null ? Number(row.vat_amount) : null,
    grand_total: row.grand_total != null ? Number(row.grand_total) : null,
    supplier_name: (row.suppliers as Supplier | null)?.full_name || undefined,
    supplier_company: (row.suppliers as Supplier | null)?.company_name || undefined,
    due_date: (row as { due_date?: string | null }).due_date ?? null,
    // purchases.created_by exists once migration 20261028141000 ran; before, it is absent.
    created_by: (row as { created_by?: string | null }).created_by ?? null,
    warehouse_name: (row.warehouse_id && warehouseNames.get(String(row.warehouse_id))) || undefined,
    items: [],
  }));
  // Creator names for the list columns (prompt 24c): one lookup for all rows.
  return withProfileNames(supabase as unknown as ProfileNamesClient, rows as unknown as Record<string, unknown>[], PURCHASE_USER_FIELDS) as unknown as Promise<PurchaseRecord[]>;
}

/** User id columns of a purchase and the fields that get their names. */
export const PURCHASE_USER_FIELDS = [["created_by", "created_by_name"]] as const;

export async function fetchPurchaseById(id: string): Promise<PurchaseRecord | null> {
  const { data: purchase, error } = await supabase
    .from("purchases")
    .select("*, suppliers!supplier_id(full_name, company_name)")
    .eq("id", id)
    .single();

  if (error || !purchase) return null;

  const { data: itemRows } = await supabase
    .from("purchase_items")
    .select("*")
    .eq("purchase_id", id);

  let warehouse_name: string | undefined;
  if (purchase.warehouse_id) {
    const { data: wh } = await supabase
      .from("warehouses")
      .select("name")
      .eq("id", purchase.warehouse_id)
      .single();
    warehouse_name = wh?.name;
  }

  return {
    id: purchase.id,
    invoice_number: purchase.invoice_number,
    supplier_id: purchase.supplier_id,
    warehouse_id: purchase.warehouse_id,
    doc_date: purchase.doc_date,
    responsible_id: purchase.responsible_id ?? null,
    responsible_name: purchase.responsible_name ?? null,
    total_amount: Number(purchase.total_amount) || 0,
    paid_amount: Number(purchase.paid_amount) || 0,
    debt_amount: Number(purchase.debt_amount) || 0,
    status: purchase.status,
    notes: purchase.notes,
    due_date: (purchase as { due_date?: string | null }).due_date ?? null,
    additional_expenses: (purchase as { additional_expenses?: unknown }).additional_expenses,
    created_at: purchase.created_at,
    warehouse_sent: purchase.warehouse_sent === true,
    warehouse_slip_status: (purchase.warehouse_slip_status as WarehouseSlipStatus) || null,
    is_official: purchase.is_official === true,
    contract_id: purchase.contract_id ?? null,
    vat_mode: toVatMode(purchase.vat_mode),
    subtotal_amount: purchase.subtotal_amount != null ? Number(purchase.subtotal_amount) : null,
    vat_rate: purchase.vat_rate != null ? Number(purchase.vat_rate) : null,
    vat_amount: purchase.vat_amount != null ? Number(purchase.vat_amount) : null,
    grand_total: purchase.grand_total != null ? Number(purchase.grand_total) : null,
    vat_override_reason: (purchase as { vat_override_reason?: string | null }).vat_override_reason ?? null,
    // CUR-4 (20261231200000).
    currency: (purchase as { currency?: string | null }).currency ?? null,
    exchange_rate: Number((purchase as { exchange_rate?: unknown }).exchange_rate) || null,
    total_fc: Number((purchase as { total_fc?: unknown }).total_fc) || null,
    vat_inclusive: (purchase as { vat_inclusive?: unknown }).vat_inclusive ?? null,
    supplier_name: (purchase.suppliers as Supplier | null)?.full_name || undefined,
    supplier_company: (purchase.suppliers as Supplier | null)?.company_name || undefined,
    warehouse_name,
    items: (itemRows || []).map(mapItemRow),
  };
}

export async function fetchPurchaseFormData(): Promise<{
  suppliers: Supplier[];
  products: Product[];
  warehouses: Warehouse[];
}> {
  const [{ data: suppliers }, { data: products }, { data: warehouses }] = await Promise.all([
    supabase.from("suppliers").select("*").order("full_name", { ascending: true }),
    supabase.from("products").select("*").order("name", { ascending: true }),
    supabase.from("warehouses").select("*").order("created_at", { ascending: true }),
  ]);

  return {
    suppliers: (suppliers as Supplier[]) || [],
    products: (products as Product[]) || [],
    warehouses: (warehouses as Warehouse[]) || [],
  };
}

export type { PurchaseInsert };
