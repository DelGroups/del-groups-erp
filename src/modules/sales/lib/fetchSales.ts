import { supabase } from "@/lib/supabase";
import { withProfileNames, type ProfileNamesClient } from "@/lib/profiles/displayNames";
import { isSystemCurrency } from "@/lib/currency/rates";
import { isInvoiceCancelled } from "@/lib/invoices/invoiceStatus";
import type { SaleItem, SalePayment, WarehouseSlipStatus } from "@/types/database.types";


/**
 * The two sale modes a sale line stores. "meter" is the older name of linear metres (the sale
 * RPC treats both the same), so it reads as "linear_m"; anything else is no Polywood mode.
 */
export function toPolywoodSaleMode(value: unknown): "linear_m" | "full_sheet" | null {
  if (value === "full_sheet") return "full_sheet";
  if (value === "linear_m" || value === "meter") return "linear_m";
  return null;
}

export interface SaleRecord {
  id: string;
  doc_no: string | null;
  doc_date: string | null;
  customer_id: string | null;
  customer_name: string | null;
  seller_name: string | null;
  seller_id?: string | null;
  created_by?: string | null;
  issued_by?: string | null;
  created_by_name?: string | null;
  issued_by_name?: string | null;
  warehouse_name: string | null;
  warehouses?: { name?: string | null } | null;
  subtotal: number;
  discount_total: number;
  vat_total: number;
  total_amount: number;
  paid_amount: number;
  remaining_balance: number;
  total_cogs?: number;
  cogs_journal_entry_id?: string | null;
  delivery_address: string | null;
  delivery_type: string | null;
  delivery_fee: number;
  note: string | null;
  created_at: string | null;
  warehouse_sent: boolean;
  warehouse_slip_status: WarehouseSlipStatus | null;
  status?: string | null;
  is_official?: boolean;
  contract_id?: string | null;
  vat_mode?: "exclusive" | "inclusive" | "none" | null;
  subtotal_amount?: number | null;
  vat_rate?: number | null;
  vat_amount?: number | null;
  grand_total?: number | null;
  /** VAT-U1: why lines carry less VAT than the company rate. */
  vat_override_reason?: string | null;
  /** VAT-INCL-1: set when the prices were entered with VAT (the lines are net). */
  vat_inclusive?: unknown;
  additional_expenses?: unknown;
  additional_expenses_total?: number;
  payment_type?: string | null;
  due_date?: string | null;
  currency?: string | null;
  exchange_rate?: number | null;
  /** CUR-4: the invoice total in its currency; null for an AZN invoice. */
  total_fc?: number | null;
  items: SaleItem[];
  payments: SalePayment[];
}

const SALES_LIST_SELECT =
  "id, doc_no, doc_date, customer_id, customer_name, seller_id, seller_name, created_by, issued_by, warehouse_name, subtotal, discount_total, vat_total, total_amount, paid_amount, remaining_balance, delivery_address, delivery_type, delivery_fee, note, notes, created_at, warehouse_sent, warehouse_slip_status, status, payments, is_official, contract_id, vat_mode, subtotal_amount, vat_rate, vat_amount, grand_total, payment_type, due_date, currency, exchange_rate, total_fc, additional_expenses, additional_expenses_total, sale_items (warehouse_name)";

const SALES_LIST_SELECT_NO_ITEMS =
  "id, doc_no, doc_date, customer_id, customer_name, seller_name, warehouse_name, subtotal, discount_total, vat_total, total_amount, paid_amount, remaining_balance, delivery_address, delivery_type, delivery_fee, note, notes, created_at, warehouse_sent, warehouse_slip_status, status, payments, is_official, contract_id, vat_mode, subtotal_amount, vat_rate, vat_amount, grand_total";

const SALES_LIST_SELECT_NO_ITEMS_LEGACY =
  "id, doc_no, doc_date, customer_id, customer_name, seller_name, warehouse_name, subtotal, discount_total, vat_total, total_amount, paid_amount, remaining_balance, delivery_address, delivery_type, delivery_fee, note, notes, created_at, payments";

const SALES_LIST_SELECT_LEGACY =
  "id, doc_no, doc_date, customer_id, customer_name, seller_name, warehouse_name, subtotal, discount_total, vat_total, total_amount, paid_amount, remaining_balance, delivery_address, delivery_type, delivery_fee, note, notes, created_at, payments, sale_items (warehouse_name)";

type SalesListRow = Record<string, unknown>;

function normalizeWarehouseSlipStatus(value: unknown): WarehouseSlipStatus | null {
  if (value === "pending" || value === "approved" || value === "rejected") {
    return value;
  }
  return null;
}

function toAmount(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

export function getSaleRemaining(
  sale: Pick<SaleRecord, "total_amount" | "paid_amount" | "remaining_balance"> | null | undefined
): number {
  if (!sale) return 0;

  const total = toAmount(sale.total_amount);
  const paid = toAmount(sale.paid_amount);
  const computed = Math.max(0, total - paid);
  const stored = toAmount(sale.remaining_balance);

  if (stored > 0) return stored;
  return computed;
}

export const DEFAULT_SALE_WAREHOUSE_LABEL = "Əsas Anbar";

export function formatSaleAmount(amount: unknown, currencyLabel = "AZN"): string {
  return `${Number(amount || 0).toFixed(2)} ${currencyLabel}`;
}

export function getSaleWarehouseLabel(
  sale: Pick<SaleRecord, "warehouse_name" | "items" | "warehouses"> | null | undefined
): string {
  if (!sale) return DEFAULT_SALE_WAREHOUSE_LABEL;

  const headerName = sale.warehouse_name?.trim();
  if (headerName) return headerName;

  const joinedName = sale.warehouses?.name?.trim();
  if (joinedName) return joinedName;

  const itemName = (sale.items ?? []).find((item) => item.warehouse_name?.trim())?.warehouse_name?.trim();
  if (itemName) return itemName;

  return DEFAULT_SALE_WAREHOUSE_LABEL;
}

function resolveSaleWarehouseName(row: SalesListRow): string | null {
  const headerName =
    typeof row.warehouse_name === "string" ? row.warehouse_name.trim() : "";
  if (headerName) return headerName;

  const items = row.sale_items;
  if (!Array.isArray(items)) return null;

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const name =
      typeof (item as Record<string, unknown>).warehouse_name === "string"
        ? String((item as Record<string, unknown>).warehouse_name).trim()
        : "";
    if (name) return name;
  }

  return null;
}

function normalizePayments(value: unknown): SalePayment[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.filter((row): row is SalePayment => row != null && typeof row === "object");
  }
  return [];
}

function mapSaleRow(row: SalesListRow): SaleRecord | null {
  const id = typeof row.id === "string" ? row.id : null;
  if (!id) return null;

  const totalAmount = toAmount(row.total_amount);
  const paidAmount = toAmount(row.paid_amount);

  return {
    id,
    doc_no: typeof row.doc_no === "string" ? row.doc_no : null,
    doc_date: typeof row.doc_date === "string" ? row.doc_date : null,
    customer_id: typeof row.customer_id === "string" ? row.customer_id : null,
    customer_name: typeof row.customer_name === "string" ? row.customer_name : null,
    seller_id: typeof row.seller_id === "string" ? row.seller_id : null,
    seller_name: typeof row.seller_name === "string" ? row.seller_name : null,
    created_by: typeof row.created_by === "string" ? row.created_by : null,
    issued_by: typeof row.issued_by === "string" ? row.issued_by : null,
    created_by_name:
      typeof row.created_by_name === "string" ? row.created_by_name : null,
    issued_by_name:
      typeof row.issued_by_name === "string" ? row.issued_by_name : null,
    warehouse_name: resolveSaleWarehouseName(row) ?? DEFAULT_SALE_WAREHOUSE_LABEL,
    subtotal: toAmount(row.subtotal),
    discount_total: toAmount(row.discount_total),
    vat_total: toAmount(row.vat_total),
    total_amount: totalAmount,
    paid_amount: paidAmount,
    total_cogs: toAmount(row.total_cogs),
    cogs_journal_entry_id:
      typeof row.cogs_journal_entry_id === "string" ? row.cogs_journal_entry_id : null,
    remaining_balance:
      row.remaining_balance != null
        ? toAmount(row.remaining_balance)
        : Math.max(0, totalAmount - paidAmount),
    delivery_address: typeof row.delivery_address === "string" ? row.delivery_address : null,
    delivery_type: typeof row.delivery_type === "string" ? row.delivery_type : null,
    delivery_fee: toAmount(row.delivery_fee),
    note:
      typeof row.note === "string"
        ? row.note
        : typeof row.notes === "string"
          ? row.notes
          : null,
    created_at: typeof row.created_at === "string" ? row.created_at : null,
    warehouse_sent: row.warehouse_sent === true,
    warehouse_slip_status: normalizeWarehouseSlipStatus(row.warehouse_slip_status),
    status: typeof row.status === "string" ? row.status : null,
    is_official: row.is_official === true,
    contract_id: typeof row.contract_id === "string" ? row.contract_id : null,
    vat_mode:
      row.vat_mode === "exclusive" || row.vat_mode === "inclusive" || row.vat_mode === "none"
        ? row.vat_mode
        : null,
    subtotal_amount: row.subtotal_amount != null ? toAmount(row.subtotal_amount) : null,
    vat_rate: row.vat_rate != null ? toAmount(row.vat_rate) : null,
    vat_amount: row.vat_amount != null ? toAmount(row.vat_amount) : null,
    grand_total: row.grand_total != null ? toAmount(row.grand_total) : null,
    vat_override_reason: typeof row.vat_override_reason === "string" ? row.vat_override_reason : null,
    vat_inclusive: (row as { vat_inclusive?: unknown }).vat_inclusive ?? null,
    additional_expenses: row.additional_expenses,
    additional_expenses_total: toAmount(row.additional_expenses_total),
    payment_type: typeof row.payment_type === "string" ? row.payment_type : null,
    due_date: typeof row.due_date === "string" ? row.due_date : null,
    currency: typeof row.currency === "string" ? row.currency : null,
    exchange_rate: row.exchange_rate != null ? toAmount(row.exchange_rate) : null,
    total_fc: row.total_fc != null ? toAmount(row.total_fc) : null,
    items: [],
    payments: normalizePayments(row.payments),
  };
}

function mapSaleItemRow(row: Record<string, unknown>): SaleItem {
  return {
    id: typeof row.id === "string" ? row.id : "",
    product_id: typeof row.product_id === "string" ? row.product_id : "",
    product_code: typeof row.product_code === "string" ? row.product_code : "",
    product_name: typeof row.product_name === "string" ? row.product_name : "",
    warehouse_id: typeof row.warehouse_id === "string" ? row.warehouse_id : "",
    warehouse_name: typeof row.warehouse_name === "string" ? row.warehouse_name : "",
    quantity: Number(row.quantity) || 0,
    unit: typeof row.unit === "string" ? row.unit : "Ədəd",
    unit_price: Number(row.unit_price) || 0,
    discount_percent: Number(row.discount_percent) || 0,
    discount_type: row.discount_type === "fixed" ? "fixed" : "percentage",
    vat_rate: Number(row.vat_rate) || 0,
    total: Number(row.line_total) || 0,
    extra_info: typeof row.extra_info === "string" ? row.extra_info : "",
    sale_item_type:
      row.sale_item_type === "dimensional" ||
      row.sale_item_type === "accessory" ||
      row.sale_item_type === "service" ||
      row.sale_item_type === "standard"
        ? row.sale_item_type
        : undefined,
    piece_count: row.piece_count != null ? Number(row.piece_count) || 1 : undefined,
    polywood_sale_mode: toPolywoodSaleMode(row.polywood_sale_mode),
    polywood_length_m:
      row.polywood_length_m != null ? Number(row.polywood_length_m) || null : null,
    polywood_width_m: Number(row.polywood_width_m) || null,
    polywood_pieces: Number(row.polywood_pieces) || null,
    // DRAFT-CUTS: a line sold by m² shows its area again.
    ...(row.unit === "m²" && row.polywood_sale_mode === "linear_m" && Number(row.quantity) > 0 ? { polywood_total_area_m2: Number(row.quantity) } : {}),
    ...(typeof row.cut_piece_id === "string" ? { cut_piece_id: row.cut_piece_id } : {}),
    ...(Number(row.stock_quantity) > 0 ? { actual_quantity: Number(row.stock_quantity) } : {}),
    price_tier:
      row.price_tier === "wholesale" || row.price_tier === "distributor"
        ? row.price_tier
        : "retail",
    currency:
      isSystemCurrency(row.currency) ? row.currency : "AZN",
    exchange_rate: row.exchange_rate != null ? Number(row.exchange_rate) || 1 : 1,
  };
}

export type FetchSalesListResult = {
  sales: SaleRecord[];
  error?: string;
};

export async function fetchSalesList(): Promise<SaleRecord[]> {
  const result = await fetchSalesListWithMeta();
  return result.sales;
}

/** User id columns of a sale and the fields that get their names. */
export const SALE_USER_FIELDS = [
  ["created_by", "created_by_name"],
  ["issued_by", "issued_by_name"],
] as const;

export async function fetchSalesListWithMeta(): Promise<FetchSalesListResult> {
  try {
    const selectAttempts = [
      SALES_LIST_SELECT,
      SALES_LIST_SELECT_LEGACY,
      SALES_LIST_SELECT_NO_ITEMS,
      SALES_LIST_SELECT_NO_ITEMS_LEGACY,
    ];

    let data: unknown[] | null = null;
    let error: { message: string } | null = null;

    for (const select of selectAttempts) {
      const result = await supabase
        .from("sales")
        .select(select)
        .order("created_at", { ascending: false });

      if (!result.error) {
        data = result.data;
        error = null;
        break;
      }

      error = result.error;
    }

    if (error) {
      console.error("Sales fetch error:", error.message);
      return { sales: [], error: error.message };
    }

    const mapped = (data || [])
      .map((row) => mapSaleRow(row as SalesListRow))
      .filter((row): row is SaleRecord => row != null)
      .filter((row) => !isInvoiceCancelled(row.status));
    // Creator and issuer names for the list columns (prompt 24c): one lookup for all rows.
    const sales = await withProfileNames(supabase as unknown as ProfileNamesClient, mapped as unknown as Record<string, unknown>[], SALE_USER_FIELDS) as unknown as SaleRecord[];

    return { sales };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown sales fetch error";
    console.error("Sales fetch exception:", message);
    return { sales: [], error: message };
  }
}

async function enrichSaleAuditTrail(sale: SaleRecord): Promise<SaleRecord> {
  const profileIds = [sale.created_by, sale.issued_by].filter(
    (value, index, array): value is string =>
      typeof value === "string" && value.length > 0 && array.indexOf(value) === index
  );
  if (profileIds.length === 0) {
    return {
      ...sale,
      issued_by_name: sale.seller_name,
    };
  }

  const { data } = await supabase
    .from("profiles")
    .select("id, full_name, email")
    .in("id", profileIds);

  const nameById = new Map<string, string>();
  for (const row of data || []) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) continue;
    const label =
      (typeof row.full_name === "string" && row.full_name.trim()) ||
      (typeof row.email === "string" && row.email.trim()) ||
      "";
    if (label) nameById.set(id, label);
  }

  return {
    ...sale,
    issued_by_name:
      (sale.issued_by ? nameById.get(sale.issued_by) : null) || sale.seller_name || null,
    created_by_name: sale.created_by ? nameById.get(sale.created_by) || null : null,
  };
}

/**
 * KIT-UI: the components of the invoice's kit lines: what posting took out of stock (KIT-3), or the kit's composition
 * for a line that is not posted. Never fails the invoice: without them the line shows as before.
 */
async function withKitParts(saleId: string, items: SaleItem[]): Promise<SaleItem[]> {
  const productIds = [...new Set(items.map((item) => item.product_id).filter(Boolean))];
  if (productIds.length === 0) return items;
  try {
    const [saved, bom] = await Promise.all([
      supabase.from("sale_item_components").select("sale_item_id, component_product_id, qty_per_unit, total_qty").eq("sale_id", saleId),
      supabase.from("product_bom").select("parent_product_id, component_product_id, quantity").in("parent_product_id", productIds),
    ]);
    const ids = [...new Set([...(saved.data ?? []), ...(bom.data ?? [])].map((row) => row.component_product_id))];
    if (ids.length === 0) return items;
    const { data: products } = await supabase.from("products").select("id, code, name, unit, is_composite").in("id", [...ids, ...productIds]);
    const byId = new Map((products ?? []).map((row) => [row.id, row]));
    const part = (productId: string, quantity: number, total: number) => {
      const product = byId.get(productId);
      return { productId, code: product?.code ?? "", name: product?.name ?? "", unit: product?.unit ?? "", quantity, total };
    };
    return items.map((item) => {
      const taken = (saved.data ?? []).filter((row) => row.sale_item_id === item.id);
      const parts = taken.length
        ? taken.map((row) => part(row.component_product_id, Number(row.qty_per_unit), Number(row.total_qty)))
        : byId.get(item.product_id)?.is_composite
          ? (bom.data ?? [])
              .filter((row) => row.parent_product_id === item.product_id)
              .map((row) => part(row.component_product_id, Number(row.quantity), Number(row.quantity) * item.quantity))
          : [];
      return parts.length ? { ...item, kit_parts: parts } : item;
    });
  } catch (err) {
    console.error("Sale kit components fetch exception:", err);
    return items;
  }
}

export async function fetchSaleById(id: string): Promise<SaleRecord | null> {
  if (!id?.trim()) return null;

  try {
    const { data: sale, error } = await supabase.from("sales").select("*").eq("id", id).single();
    if (error || !sale) {
      if (error) console.error("Sale fetch error:", error.message);
      return null;
    }

    const { data: itemRows, error: itemsError } = await supabase
      .from("sale_items")
      .select("*")
      .eq("sale_id", id);

    if (itemsError) {
      console.error("Sale items fetch error:", itemsError.message);
    }

    const mapped = mapSaleRow(sale as SalesListRow);
    if (!mapped) return null;

    const items = await withKitParts(id, (itemRows || []).map((row) => mapSaleItemRow(row as Record<string, unknown>)));
    const warehouseFromItems = items.find((item) => item.warehouse_name?.trim())?.warehouse_name?.trim();

    return enrichSaleAuditTrail({
      ...mapped,
      warehouse_name:
        mapped.warehouse_name || warehouseFromItems || DEFAULT_SALE_WAREHOUSE_LABEL,
      items,
      payments: normalizePayments(sale.payments),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown sale fetch error";
    console.error("Sale fetch exception:", message);
    return null;
  }
}
