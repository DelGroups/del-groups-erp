export type {
  CompositeTypes,
  Database,
  Enums,
  Json,
  Tables,
  TablesInsert,
  TablesUpdate,
} from "./supabase.generated";

import type { Database, Json, Tables, TablesInsert } from "./supabase.generated";
import { toJson } from "@/lib/supabase/json";
import type { SavedVatInclusive, VatInMark } from "@/lib/finance/vatUnified";
import type { AznBefore } from "@/lib/currency/documentCurrency";
import type { SystemCurrency } from "@/lib/currency/rates";

type PublicTable = keyof Database["public"]["Tables"];

/**
 * App row types built on the generated schema (TYPES-1): `Req` columns are required with their
 * database type, `Opt` columns are optional and may be null. A renamed or dropped column then
 * fails the type check here instead of at run time.
 */
type RowOf<T extends PublicTable, Req extends keyof Tables<T>, Opt extends keyof Tables<T> = never> =
  Pick<Tables<T>, Req> & { [K in Opt]?: Tables<T>[K] | null };

/** Form line item (UI) — persisted in sale_items table */
export type InvoiceCurrency = SystemCurrency;

/** Whether a line's discount value is a percentage of the line, or a flat currency amount. */
export type DiscountType = "percentage" | "fixed";

export interface SaleItem {
  id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  warehouse_id: string;
  warehouse_name: string;
  quantity: number;
  unit: string;
  /** PRODUCT-UNITS: quantity in the product's own unit, when unit is another one. */
  stock_quantity?: number | null;
  unit_price: number;
  /** Discount value: a percent (0-100) when discount_type is "percentage", or a flat AZN-line amount when "fixed". */
  discount_percent: number;
  /** How discount_percent is interpreted; undefined = "percentage" (legacy default). */
  discount_type?: DiscountType;
  vat_rate: number;
  available_stock?: number;
  total: number;
  extra_info: string;
  /** Which product price column unit_price was resolved from; undefined = retail */
  price_tier?: PriceTier;
  /** Line's own currency; undefined = AZN */
  currency?: InvoiceCurrency;
  /** Rate to convert this line into AZN for the invoice's blended total; undefined = 1 */
  exchange_rate?: number;
  /** Polywood: sell by linear meters or full sheets */
  polywood_sale_mode?: "linear_m" | "full_sheet" | null;
  polywood_length_m?: number | null;
  polywood_full_sheet_length_m?: number;
  polywood_total_length_m?: number;
  polywood_full_sheet_count?: number;
  /** Polywood custom dimensions (polywood invoice only) */
  polywood_width_m?: number | null;
  polywood_pieces?: number | null;
  polywood_total_area_m2?: number | null;
  polywood_cutting_option?: string | null;
  polywood_edge_option?: string | null;
  /** PIECES-GENERAL: the piece picked to cut from (null: the suggested one). */
  cut_piece_id?: string | null;
  /** PIECES-GENERAL: the weighed quantity, in the product's unit, of a line in an approximate unit. */
  actual_quantity?: number | null;
  /** UI-only: user confirmed cutting from a full sheet */
  polywood_cut_confirmed?: boolean;
  /** Mixed dimensional-sale grid: which engine should process this line */
  sale_item_type?: "standard" | "dimensional" | "accessory" | "service";
  /** Number of identical cuts/pieces requested (meter-mode dimensional lines) */
  piece_count?: number;
  /** VAT-INCL-1, form only: the line's prices with VAT while "prices include VAT" is on (lib/finance/vatUnified). */
  vat_in?: VatInMark | null;
  /** CUR-4, form only: the line's AZN price before the document currency was changed. */
  azn_before?: AznBefore | null;
  /** LOT-3 (LOT_TRACKING): the lots chosen for the line, as stored (sale_items.lots); none = automatic (FEFO). */
  lots?: { lot_id: string; qty: number }[] | null;
  /** KIT-UI, read only: a kit line's components (what it took when posted, the kit's composition before that). */
  kit_parts?: SaleKitPart[] | null;
}

export interface SaleKitPart {
  productId: string;
  code: string;
  name: string;
  unit: string;
  /** Per kit. */
  quantity: number;
  /** For the whole line. */
  total: number;
}

/** Payment row stored in sales.payments JSONB */
export interface SalePayment {
  id: string;
  account_id: string;
  method: string;
  amount: number;
  /** YYYY-MM-DD, from the invoice date to today; missing = the invoice date (fix F1). */
  date?: string;
}

export interface SaleTotals {
  subtotal: number;
  discount_total: number;
  vat_total: number;
  delivery_cost: number;
  grand_total: number;
  paid_amount: number;
  remaining_balance: number;
}

export function calcLineTotal(
  quantity: number,
  unitPrice: number,
  discountValue: number,
  discountType: DiscountType = "percentage"
): number {
  const qty = Number(quantity) || 0;
  const price = Number(unitPrice) || 0;
  const disc = Number(discountValue) || 0;
  const gross = qty * price;
  if (discountType === "fixed") {
    return Math.max(0, gross - disc);
  }
  return gross - (gross * disc) / 100;
}

/** The line's discount amount in its own currency (not yet AZN-converted). */
export function calcLineDiscountAmount(
  item: Pick<SaleItem, "quantity" | "unit_price" | "discount_percent" | "discount_type">
): number {
  const qty = Number(item.quantity) || 0;
  const price = Number(item.unit_price) || 0;
  const disc = Number(item.discount_percent) || 0;
  const gross = qty * price;
  if (item.discount_type === "fixed") {
    return Math.min(disc, gross);
  }
  return (gross * disc) / 100;
}

/** AZN-equivalent multiplier for a line: 1 for AZN (or unset), else its exchange_rate. */
export function lineAznMultiplier(item: { currency?: string | null; exchange_rate?: number | null }): number {
  if (!item.currency || item.currency === "AZN") return 1;
  return Number(item.exchange_rate) || 1;
}

export function calcSubtotal(items: SaleItem[]): number {
  return items.reduce(
    (sum, item) =>
      sum + (Number(item.quantity) || 0) * (Number(item.unit_price) || 0) * lineAznMultiplier(item),
    0
  );
}

export function calcDiscountTotal(items: SaleItem[]): number {
  return items.reduce(
    (sum, item) => sum + calcLineDiscountAmount(item) * lineAznMultiplier(item),
    0
  );
}

export function calcVatTotal(items: SaleItem[]): number {
  return items.reduce((sum, item) => {
    const lineNet = calcLineTotal(
      item.quantity,
      item.unit_price,
      item.discount_percent,
      item.discount_type
    );
    return sum + lineNet * ((Number(item.vat_rate) || 0) / 100) * lineAznMultiplier(item);
  }, 0);
}

/** Per-currency subtotal for footer display: unconverted line totals grouped by currency. */
export function calcCurrencyBreakdown(items: SaleItem[]): Record<string, number> {
  const breakdown: Record<string, number> = {};
  for (const item of items) {
    const currency = item.currency || "AZN";
    const lineNet = calcLineTotal(
      item.quantity,
      item.unit_price,
      item.discount_percent,
      item.discount_type
    );
    breakdown[currency] = (breakdown[currency] || 0) + lineNet;
  }
  return breakdown;
}

export function calcDeliveryCost(
  deliveryType: "paid" | "free",
  deliveryFee: number
): number {
  return deliveryType === "paid" ? Number(deliveryFee) || 0 : 0;
}

export function calcGrandTotal(
  subtotal: number,
  discountTotal: number,
  deliveryCost: number
): number {
  return subtotal - discountTotal + deliveryCost;
}

export function calcTotalPaid(payments: SalePayment[]): number {
  return payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
}

export function calcRemainingBalance(grandTotal: number, paidAmount: number): number {
  return grandTotal - paidAmount;
}

export function calcSaleTotals(
  items: SaleItem[],
  payments: SalePayment[],
  deliveryType: "paid" | "free",
  deliveryFee: number,
  additionalExpensesTotal = 0
): SaleTotals {
  const subtotal = calcSubtotal(items);
  const discount_total = calcDiscountTotal(items);
  const vat_total = calcVatTotal(items);
  const delivery_cost = calcDeliveryCost(deliveryType, deliveryFee);
  const addExp = Number(additionalExpensesTotal) || 0;
  const grand_total = calcGrandTotal(subtotal, discount_total, delivery_cost) + addExp;
  const paid_amount = calcTotalPaid(payments);
  const remaining_balance = calcRemainingBalance(grand_total, paid_amount);

  return {
    subtotal,
    discount_total,
    vat_total,
    delivery_cost,
    grand_total,
    paid_amount,
    remaining_balance,
  };
}

export function createEmptySaleItem(
  warehouseId = "",
  warehouseName = ""
): SaleItem {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: "",
    product_code: "",
    product_name: "",
    warehouse_id: warehouseId,
    warehouse_name: warehouseName,
    quantity: 1,
    unit: "Ədəd",
    unit_price: 0,
    discount_percent: 0,
    discount_type: "percentage",
    vat_rate: 0,
    available_stock: 0,
    total: 0,
    extra_info: "",
  };
}

export function toSaleItemsJson(items: SaleItem[]): Json {
  return items.map((item) => ({
    id: item.id,
    product_id: item.product_id,
    product_code: item.product_code,
    product_name: item.product_name,
    warehouse_id: item.warehouse_id,
    warehouse_name: item.warehouse_name,
    quantity: item.quantity,
    unit: item.unit,
    unit_price: item.unit_price,
    discount_percent: item.discount_percent,
    vat_rate: item.vat_rate,
    available_stock: item.available_stock ?? 0,
    total: item.total,
    extra_info: item.extra_info,
  }));
}

export function toSalePaymentsJson(payments: SalePayment[]): Json {
  return payments.map((p) => ({
    id: p.id,
    account_id: p.account_id,
    method: p.method,
    amount: p.amount,
    ...(p.date ? { date: p.date } : {}),
  }));
}

// ─── Products & Inventory ───────────────────────────────────────────────────

export type Category = RowOf<"categories", "id" | "name" | "parent_id", "created_at">;

export type Warehouse = RowOf<"warehouses", "id" | "code" | "name", "location" | "is_default" | "created_at"> & {
  warehouse_type?: "general" | "polywood" | string | null;
};

export interface Product {
  id: string;
  code: string;
  name: string;
  category: string | null;
  subcategory?: string | null;
  unit: string | null;
  buy_price: number | null;
  /** Cut/custom-length buy price per meter for metric products */
  buy_price_cut?: number | null;
  sell_price: number | null;
  /** Cut/custom-length sell price per meter for metric products */
  sell_price_cut?: number | null;
  /** Optional price-tier overrides; null means "fall back to sell_price" (the retail tier) */
  price_wholesale?: number | null;
  price_distributor?: number | null;
  stock: number | null;
  min_stock?: number | null;
  min_stock_level?: number | null;
  barcode?: string | null;
  qr_code?: string | null;
  image_url?: string | null;
  extra_info?: string | null;
  warehouse_id?: string | null;
  inventory_mode?: "standard" | "polywood" | string | null;
  full_sheet_length_m?: number | null;
  /** PIECES-GENERAL: how it is cut (length / area), the name of a whole one, the smallest remnant kept (m), the cut step (m). */
  cut_mode?: string | null;
  cut_unit_name?: string | null;
  cut_min_remnant?: number | null;
  cut_step?: number | null;
  /** PIECES-GENERAL: how far the weighed quantity may be from the approximate one, in percent (null: 10). */
  weight_tolerance_pct?: number | null;
  /** FK to categories.id — resolved alongside the legacy free-text category/subcategory */
  category_id?: string | null;
  /** Full sheet/roll length in metres (e.g. 4.10 for Polywood, 3.60 for Sinelik). Null for accessories. */
  base_length?: number | null;
  /** Full sheet/roll width in metres (e.g. 0.60). Null for accessories. */
  base_width?: number | null;
  /** True for sheet/roll products tracked as full sheets + off-cuts (Polywood, Sinelik, ...) */
  is_dimensional?: boolean | null;
  /** True for billable services (cutting fee, edge banding, etc.) — no physical stock */
  is_service?: boolean | null;
  /** True for kit/bundle products assembled from BOM components */
  is_composite?: boolean | null;
  /** Parent sheet product when this row is an individual off-cut piece SKU */
  parent_id?: string | null;
  brand?: string | null;
  country_of_origin?: string | null;
  mfg_date?: string | null;
  exp_date?: string | null;
  created_at?: string | null;
}

/** NOT NULL columns with a database default: an insert may leave them out but never send null. */
type ProductInsertDefaultedKeys =
  | "full_sheet_length_m"
  | "inventory_mode"
  | "is_dimensional"
  | "is_service"
  | "is_composite";

/** warehouse_id is not a products column (stock lives in warehouse_stocks); an insert with it fails. */
export type ProductInsert = Omit<Product, "id" | "created_at" | "warehouse_id" | ProductInsertDefaultedKeys> &
  Pick<TablesInsert<"products">, ProductInsertDefaultedKeys> & {
  id?: string;
  created_at?: string | null;
};

export type ProductColumnKey =
  | "name"
  | "code"
  | "category"
  | "subcategory"
  | "buy_price"
  | "sell_price"
  | "barcode"
  | "unit"
  | "brand"
  | "country"
  | "extra_info";

export interface ProductFilters {
  name: string;
  code: string;
  category: string;
  subcategory: string;
  brand: string;
  warehouseId: string;
  barcode: string;
}

export const DEFAULT_PRODUCT_FILTERS: ProductFilters = {
  name: "",
  code: "",
  category: "",
  subcategory: "",
  brand: "",
  warehouseId: "",
  barcode: "",
};

export interface DamagedGoodsItem {
  id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  quantity: number;
  unit: string;
  issue_description: string;
  available_stock: number;
  /** LOT-3 (LOT_TRACKING): the lots chosen for the line; none = automatic (FEFO). */
  lots?: { lot_id: string; qty: number }[] | null;
  /** PIECES-GENERAL: the pieces of a product sold with cutting. */
  piece_ids?: string[] | null;
  /** What the line's pieces cost (set by the database). */
  cost?: number | null;
}

export interface InventoryWriteoff {
  id: string;
  document_number: string;
  warehouse_id: string | null;
  checker_name: string;
  writeoff_date: string;
  items: DamagedGoodsItem[];
  notes: string | null;
  created_at: string | null;
}

export type InventoryWriteoffInsert = {
  document_number: string;
  warehouse_id?: string | null;
  checker_name: string;
  writeoff_date: string;
  items: Json;
  notes?: string | null;
};

export function createEmptyDamagedGoodsItem(): DamagedGoodsItem {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: "",
    product_code: "",
    product_name: "",
    quantity: 1,
    unit: "Ədəd",
    issue_description: "",
    available_stock: 0,
  };
}

export function toDamagedGoodsItemsJson(items: DamagedGoodsItem[]): Json {
  return items.map((item) => ({
    id: item.id,
    product_id: item.product_id,
    product_code: item.product_code,
    product_name: item.product_name,
    quantity: item.quantity,
    unit: item.unit,
    issue_description: item.issue_description,
    available_stock: item.available_stock,
    ...(item.piece_ids?.length ? { piece_ids: item.piece_ids } : {}),
  }));
}

export function generateWriteoffDocumentNumber(): string {
  const year = new Date().getFullYear();
  const seq = Math.floor(10000 + Math.random() * 90000);
  return `DG-${year}-${seq}`;
}

export function generateStockTransferDocumentNumber(): string {
  const year = new Date().getFullYear();
  const seq = Math.floor(1000 + Math.random() * 9000);
  return `TRN-${year}-${seq}`;
}

export interface StockTransfer {
  id: string;
  reference_number: string;
  from_warehouse_id: string;
  to_warehouse_id: string;
  transfer_date: string;
  status: "pending" | "completed";
  notes: string | null;
  created_by: string | null;
  created_at: string | null;
}

export interface StockTransferItem {
  id: string;
  transfer_id: string;
  product_id: string;
  offcut_id: string | null;
  quantity: number;
  product_code: string | null;
  product_name: string | null;
  unit: string | null;
  barcode: string | null;
}

/** @deprecated use generateWriteoffDocumentNumber */
export const generateWriteoffDocNo = generateWriteoffDocumentNumber;

// ─── Warehouse slips ─────────────────────────────────────────────────────────

export type WarehouseSlipType = "inbound" | "outbound" | "waste";
export type WarehouseSlipStatus = "pending" | "approved" | "rejected";
export type WarehouseSlipSourceType = "purchase" | "sale" | "writeoff" | "production";

export interface WarehouseSlipItem {
  product_id: string;
  product_code: string;
  product_name: string;
  quantity: number;
  unit: string;
  unit_price?: number;
  issue_description?: string;
}

export interface WarehouseSlip {
  id: string;
  slip_number: string;
  type: WarehouseSlipType;
  status: WarehouseSlipStatus;
  source_document_id: string | null;
  source_document_no: string | null;
  source_type: WarehouseSlipSourceType | null;
  warehouse_id: string | null;
  warehouse_name: string | null;
  items: WarehouseSlipItem[];
  notes: string | null;
  created_by: string | null;
  approved_by: string | null;
  created_at: string | null;
  approved_at: string | null;
  delivery_due_at: string | null;
}

export type WarehouseSlipInsert = {
  slip_number: string;
  type: WarehouseSlipType;
  status?: WarehouseSlipStatus;
  source_document_id?: string | null;
  source_document_no?: string | null;
  source_type?: WarehouseSlipSourceType | null;
  warehouse_id?: string | null;
  warehouse_name?: string | null;
  items: Json;
  notes?: string | null;
  created_by?: string | null;
  approved_by?: string | null;
  created_at?: string | null;
  approved_at?: string | null;
  delivery_due_at?: string | null;
};

export function toWarehouseSlipItemsJson(items: WarehouseSlipItem[]): Json {
  return items.map((item) => ({
    product_id: item.product_id,
    product_code: item.product_code,
    product_name: item.product_name,
    quantity: item.quantity,
    unit: item.unit,
    unit_price: item.unit_price ?? null,
    issue_description: item.issue_description ?? null,
  }));
}

export function generateProductCode(): string {
  return `PRD-${Math.floor(1000 + Math.random() * 9000)}`;
}

// ─── Sales (normalized sale_items) ──────────────────────────────────────────

export interface SaleItemRow {
  id?: string;
  sale_id?: string;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  warehouse_id: string | null;
  warehouse_name: string | null;
  quantity: number;
  unit: string | null;
  unit_price: number;
  discount_percent: number;
  vat_rate: number;
  line_total: number;
  extra_info: string | null;
  polywood_sale_mode?: string | null;
  polywood_length_m?: number | null;
  polywood_cut_details?: Json | null;
  sale_item_type?: "standard" | "dimensional" | "accessory" | "service" | null;
  piece_count?: number | null;
  created_at?: string | null;
}

export type SaleItemInsert = Omit<SaleItemRow, "id" | "created_at"> & {
  id?: string;
  sale_id: string;
};

export type PriceTier = "retail" | "wholesale" | "distributor";

export type Customer = RowOf<
  "customers",
  "id",
  "code" | "full_name" | "name" | "phone" | "company_name" | "address" | "voen" | "balance" | "created_at"
> & {
  entity_type?: "physical" | "legal" | null;
  /** Who signs for a company customer (delivery act); 20261121150000_delivery_act_directors.sql. */
  director_name?: string | null;
  default_price_tier?: PriceTier | null;
  /** Studio custom field values, keyed by x_ field name. */
  custom_fields?: Record<string, unknown> | null;
};

export interface CompanySettings {
  id: string;
  company_name: string | null;
  voen: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  bank_name: string | null;
  iban: string | null;
  vat_rate: number | null;
  currency: string | null;
  created_at?: string | null;
}

export interface ExpenseRow {
  id: string;
  code: string | null;
  category: string | null;
  amount: number | null;
  account_id: string | null;
  notes: string | null;
  created_at: string | null;
}

export type ChartOfAccountType =
  | "asset"
  | "liability"
  | "equity"
  | "income"
  | "expense"
  | "contra";

export type ChartOfAccount = RowOf<"chart_of_accounts", "id" | "code" | "name" | "parent_id", "created_at"> & {
  account_type: ChartOfAccountType;
  is_active: boolean;
};

export type JournalEntry = RowOf<
  "journal_entries",
  "id" | "entry_no" | "entry_date" | "source_type" | "source_id" | "idempotency_key" | "memo" | "created_by"
> & {
  posted_at: string | null;
};

export type JournalEntryLine = RowOf<
  "journal_entry_lines",
  "id" | "journal_entry_id" | "coa_id" | "debit" | "credit" | "partner_type" | "partner_id" | "account_id" | "line_memo"
> & {
  chart_of_accounts?: ChartOfAccount | null;
};

/** Audit log row for Phase 2 atomic ERP event processors. */
export type ErpEvent = RowOf<
  "erp_events",
  | "id"
  | "event_type"
  | "source_table"
  | "source_id"
  | "idempotency_key"
  | "payload"
  | "result"
  | "journal_entry_id"
  | "created_at"
>;

export interface ProductionMaterialIssueEventResult {
  success: boolean;
  event_type: "production_material_issue";
  order_id: string;
  issued_count?: number;
  issue_cost?: number;
  journal_entry_id?: string | null;
  materials_allocated?: boolean;
  status?: string;
  event_id?: string;
  error?: string;
}

export interface ProductionReadyEventResult {
  success: boolean;
  event_type: "production_ready";
  order_id: string;
  finished_product_id?: string;
  quantity?: number;
  wip_cost?: number;
  journal_entry_id?: string | null;
  finished_goods_posted?: boolean;
  status?: string;
  already_completed?: boolean;
  event_id?: string;
  error?: string;
}

export interface ProductionDeliveryEventResult {
  success: boolean;
  event_type: "production_delivery";
  order_type: "Custom" | "Series";
  order_id: string;
  sale_id?: string | null;
  doc_no?: string;
  product_id?: string;
  invoice_created?: boolean;
  revenue_journal_entry_id?: string | null;
  cogs_journal_entry_id?: string | null;
  transaction_id?: string | null;
  already_completed?: boolean;
  event_id?: string;
  error?: string;
}

export type CommissionRule = RowOf<"commission_rules", "id" | "category_name" | "max_sales", "created_at"> & {
  min_sales: number;
  commission_percentage: number;
};

export type CommissionRuleInsert = Omit<CommissionRule, "id" | "created_at"> & {
  id?: string;
  created_at?: string | null;
};

/** Empty "Maks. Satış" means no upper limit → store null in Supabase. */
export function parseNullableMaxSales(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = parseFloat(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function normalizeCommissionRule(row: Record<string, unknown>): CommissionRule {
  return {
    id: row.id as string,
    category_name: (row.category_name as string) || "",
    min_sales: Number(row.min_sales) || 0,
    max_sales:
      row.max_sales === null || row.max_sales === undefined
        ? null
        : Number(row.max_sales),
    commission_percentage:
      Number(row.commission_percentage ?? row.commission_rate) || 0,
    created_at: (row.created_at as string) || null,
  };
}

export interface ConsignmentOrder {
  id: string;
  customer_name: string;
  seller_name?: string | null;
  product_name: string;
  category_name?: string | null;
  sent_qty: number;
  sold_qty: number;
  returned_qty: number;
  remaining_qty: number;
  unit_price: number;
  created_at?: string | null;
}

export type ConsignmentOrderInsert = Omit<ConsignmentOrder, "id" | "created_at"> & {
  id?: string;
};

export function saleLineItemsToRows(saleId: string, items: SaleItem[]): SaleItemInsert[] {
  return items.map((item) => ({
    sale_id: saleId,
    product_id: item.product_id || null,
    product_code: item.product_code || null,
    product_name: item.product_name || null,
    warehouse_id: item.warehouse_id || null,
    warehouse_name: item.warehouse_name || null,
    quantity: item.quantity,
    unit: item.unit || "Ədəd",
    unit_price: item.unit_price,
    discount_percent: item.discount_percent,
    vat_rate: item.vat_rate,
    line_total: item.total,
    extra_info: item.extra_info || null,
    polywood_sale_mode: item.polywood_sale_mode || null,
    polywood_length_m:
      item.polywood_sale_mode === "linear_m"
        ? item.quantity
        : item.polywood_sale_mode === "full_sheet"
          ? (item.polywood_full_sheet_length_m || 4) * item.quantity
          : null,
  }));
}

// ─── Purchases ──────────────────────────────────────────────────────────────

export type Supplier = RowOf<
  "suppliers",
  "id",
  | "code"
  | "full_name"
  | "company_name"
  | "phone"
  | "voen"
  | "address"
  | "balance"
  | "quality_score"
  | "delivery_speed_score"
  | "rating_count"
  | "created_at"
> & {
  entity_type?: "physical" | "legal" | null;
};

export interface PurchaseLineItem {
  id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  quantity: number;
  unit: string;
  /** PURCHASE-UNIT: the quantity in the product's own unit when `unit` is another one (0 = to be typed); null = the same unit. */
  stock_quantity?: number | null;
  unit_price: number;
  total: number;
  /** Metric intake: full bars vs custom piece lengths */
  metric_receive_mode?: "full_bars" | "custom_pieces" | null;
  metric_full_bar_count?: number;
  metric_custom_lengths?: string;
  /** The lengths of its pieces as they are saved with a draft ("4,4,2.5"); null = not a sheet product. */
  piece_lengths?: string | null;
  /** WEIGHT-PURCHASE: a line in an approximate unit (3000 nails): what it weighed, in the product's unit (stock_quantity). */
  actual_quantity?: number | null;
  /** Line's own currency; undefined = AZN */
  currency?: InvoiceCurrency;
  /** Rate to convert this line into AZN for the invoice's blended total; undefined = 1 */
  exchange_rate?: number;
  /** LOT-2 (LOT_TRACKING): the line's lot (same shape as LotFieldsValue in @/modules/inventory); undefined = none. */
  lot?: { lotNo: string | null; supplierBatchNo: string | null; mfgDate: string | null; expDate: string | null };
  /** VAT-U2 (VAT_UNIFIED): the line's input VAT % (company rate or 0); undefined = not set (flag off). */
  vat_rate?: number | null;
  /** VAT-INCL-1, form only: the line's prices with VAT while "prices include VAT" is on (lib/finance/vatUnified). */
  vat_in?: VatInMark | null;
  /** CUR-4, form only: the line's AZN price before the document currency was changed. */
  azn_before?: AznBefore | null;
}

export interface PurchaseItemRow {
  id?: string;
  purchase_id?: string;
  product_id: string | null;
  product_code?: string | null;
  product_name?: string | null;
  quantity: number;
  unit?: string | null;
  unit_price: number;
  total_price: number;
  currency?: InvoiceCurrency;
  exchange_rate?: number;
}

export type PurchaseItemInsert = Omit<PurchaseItemRow, "id"> & {
  id?: string;
  purchase_id: string;
};

export interface Purchase {
  id: string;
  invoice_number: string;
  supplier_id: string | null;
  warehouse_id?: string | null;
  doc_date?: string | null;
  responsible_id?: string | null;
  responsible_name?: string | null;
  total_amount: number;
  paid_amount: number;
  debt_amount: number;
  status: string | null;
  notes?: string | null;
  due_date?: string | null;
  additional_expenses?: unknown;
  created_at: string | null;
  warehouse_sent?: boolean;
  warehouse_slip_status?: WarehouseSlipStatus | null;
  is_official?: boolean;
  contract_id?: string | null;
  vat_mode?: "exclusive" | "inclusive" | "none" | null;
  subtotal_amount?: number | null;
  vat_rate?: number | null;
  vat_amount?: number | null;
  grand_total?: number | null;
  /** VAT-U2 (VAT_UNIFIED): why a product line carries less input VAT than the company rate. */
  vat_override_reason?: string | null;
  /** VAT-INCL-1: set when the prices were entered with VAT (lib/finance/vatUnified SavedVatInclusive). */
  vat_inclusive?: unknown;
}

export type PurchaseInsert = {
  invoice_number: string;
  supplier_id: string;
  warehouse_id?: string | null;
  doc_date?: string | null;
  responsible_id?: string | null;
  responsible_name?: string | null;
  total_amount: number;
  paid_amount: number;
  debt_amount: number;
  status?: string | null;
  notes?: string | null;
};

export interface PurchaseRecord extends Purchase {
  supplier_name?: string;
  supplier_company?: string;
  warehouse_name?: string;
  /** Prompt 24c: who created the invoice (purchases.created_by) and their name. */
  created_by?: string | null;
  created_by_name?: string | null;
  /** VAT-U4: the linked contract as printed ("MQ-2026-001 · 04.12.2026"), read for the print only. */
  contract_ref?: string | null;
  /** CUR-4: the invoice's currency, its rate (AZN per unit) and its total in that currency. */
  currency?: string | null;
  exchange_rate?: number | null;
  total_fc?: number | null;
  items: PurchaseLineItem[];
}

/** Payment row captured on purchase form submit */
export interface PurchasePaymentRow {
  id: string;
  account_id: string;
  amount: number;
  payment_date: string;
  note: string;
}

// ─── Access control (roles, profiles, permissions) ───────────────────────────

export const PERMISSION_MODULES = [
  {
    id: "dashboard",
    title: "Əsas Panel",
    permissions: [
      { key: "can_view_dashboard", label: "Ana səhifəni görmək" },
      // Money amounts and sales/purchase counts on the home page (prompt 24b); admins always.
      { key: "can_view_financials", label: "Ana səhifədə maliyyə rəqəmlərini görmək" },
    ],
  },
  {
    id: "sales",
    title: "Satış",
    permissions: [
      { key: "can_view_sales", label: "Satışları görmək" },
      { key: "can_create_invoice", label: "Satış fakturası yaratmaq" },
      { key: "can_edit_sales", label: "Satışları redaktə etmək" },
      { key: "can_delete_sales", label: "Satışları silmək" },
      // Fix F1: change a posted invoice (reversed and posted again). Admins always; nobody else by default.
      { key: "can_edit_posted_sales", label: "Təsdiqlənmiş satış fakturasını dəyişmək" },
      // VAT-U1: set a sales line's VAT to 0 (with a reason). Admins always; nobody else by default.
      { key: "can_change_vat", label: "ƏDV-ni dəyişmək (ƏDV-siz satış)" },
    ],
  },
  {
    id: "purchases",
    title: "Alış",
    permissions: [
      { key: "can_view_purchases", label: "Alışları görmək" },
      { key: "can_create_purchase", label: "Alış fakturası yaratmaq" },
      { key: "can_edit_purchases", label: "Alışları redaktə etmək" },
      { key: "can_delete_purchases", label: "Alışları silmək" },
      { key: "can_edit_posted_purchases", label: "Təsdiqlənmiş alış fakturasını dəyişmək" },
    ],
  },
  {
    // Imports module (IMP-1): import shipments and landed cost; admins have all three.
    id: "imports",
    title: "İdxal",
    permissions: [
      { key: "can_view_imports", label: "İdxal sənədlərini görmək" },
      { key: "can_manage_imports", label: "İdxal sənədlərini idarə etmək" },
      { key: "can_approve_imports", label: "İdxal sənədlərini təsdiqləmək" },
    ],
  },
  {
    id: "consignments",
    title: "Əmanət Satışı",
    permissions: [
      { key: "can_view_consignments", label: "Əmanət sənədlərini görmək" },
      { key: "can_manage_consignments", label: "Əmanət sənədlərini idarə etmək" },
    ],
  },
  {
    id: "inventory",
    title: "Anbar və Məhsul",
    permissions: [
      { key: "can_view_products", label: "Məhsulları görmək" },
      { key: "can_manage_products", label: "Məhsulları idarə etmək" },
      { key: "can_manage_warehouses", label: "Anbarları idarə etmək" },
      { key: "can_writeoff_inventory", label: "Zədələnmə çıxışı etmək" },
      { key: "can_unpost_inventory", label: "Təsdiqlənmiş anbar sənədini qaralamaya qaytarmaq" },
      { key: "can_post_inventory_count", label: "İnventarizasiyanı təsdiqləyib tətbiq etmək" },
      { key: "can_view_warehouse_slips", label: "Anbar qaimələrini görmək" },
      { key: "can_approve_warehouse_slips", label: "Anbar qaimələrini təsdiqləmək" },
      { key: "can_send_to_warehouse", label: "Fakturanı anbara göndərmək" },
      // LOT-1: lot tracking (lots_can in 20261115100000_lot_core.sql); admins have both.
      { key: "can_view_lots", label: "Lotları görmək" },
      { key: "can_manage_lots", label: "Lotları idarə etmək" },
    ],
  },
  {
    id: "production",
    title: "İstehsalat",
    permissions: [
      { key: "can_view_production", label: "İstehsalatı görmək" },
      { key: "can_manage_production", label: "İstehsalatı idarə etmək" },
      { key: "can_view_production_financials", label: "Maliyyə məlumatlarını görmək" },
      { key: "can_approve_purchase_requests", label: "Satın alma tələbi təsdiqləmək" },
    ],
  },
  {
    id: "crm",
    title: "Əlaqələr",
    permissions: [
      { key: "can_view_customers", label: "Müştəriləri görmək" },
      { key: "can_manage_customers", label: "Müştəriləri idarə etmək" },
      { key: "can_view_crm", label: "CRM boru xəttini görmək" },
      { key: "can_manage_crm", label: "CRM boru xəttini idarə etmək" },
      { key: "can_view_suppliers", label: "Təchizatçıları görmək" },
      { key: "can_manage_suppliers", label: "Təchizatçıları idarə etmək" },
    ],
  },
  {
    id: "finance",
    title: "Maliyyə",
    permissions: [
      { key: "can_view_finance", label: "Kassa və tranzaksiyaları görmək" },
      { key: "can_manage_finance", label: "Kassa və tranzaksiyaları idarə etmək" },
      { key: "can_view_expenses", label: "Xərcləri görmək" },
      { key: "can_manage_expenses", label: "Xərcləri idarə etmək" },
      { key: "can_approve_budget", label: "Büdcəni təsdiq etmək" },
    ],
  },
  {
    id: "hr",
    title: "İnsan Resursları",
    permissions: [
      { key: "can_view_hr", label: "İşçiləri görmək" },
      { key: "can_manage_hr", label: "İşçiləri və maaşları idarə etmək" },
      { key: "can_view_commissions", label: "Komissiyaları görmək" },
      { key: "can_manage_commissions", label: "Komissiyaları idarə etmək" },
    ],
  },
  {
    id: "reports",
    title: "Hesabatlar",
    permissions: [
      { key: "can_view_reports", label: "Satış hesabatlarını görmək" },
      { key: "can_view_financial_reports", label: "Maliyyə hesabatlarını görmək" },
    ],
  },
  {
    id: "administration",
    title: "Administrasiya",
    permissions: [
      { key: "can_view_settings", label: "Tənzimləmələri görmək" },
      { key: "can_manage_settings", label: "Tənzimləmələri dəyişmək" },
      { key: "can_manage_users", label: "İstifadəçiləri idarə etmək" },
      { key: "can_manage_roles", label: "Rol və icazələri idarə etmək" },
    ],
  },
] as const;

export type PermissionKey =
  (typeof PERMISSION_MODULES)[number]["permissions"][number]["key"];

export type PermissionMap = Partial<Record<PermissionKey, boolean>>;

export type RecordAccessScope = "OWN_ONLY" | "ALL_RECORDS";

export type RoleScopes = {
  allowed_warehouses: string[];
  allowed_financial_accounts: string[];
  record_access: RecordAccessScope;
};

/** Role name that bypasses the "own documents only" constraint. */
export const ADMIN_ROLE_NAME = "Admin";
export const MANAGER_ROLE_NAME = "Manager";

export interface Role {
  id: string;
  name: string;
  description: string | null;
  permissions: PermissionMap;
  scopes: RoleScopes;
  is_system: boolean;
  created_at: string;
}

export type RoleInsert = {
  name: string;
  description?: string | null;
  permissions: PermissionMap | Record<string, unknown>;
  scopes?: RoleScopes;
  is_system?: boolean;
  created_at?: string;
};

/** Supabase `roles` table row (permissions stored as JSONB). */
export type RoleDbRow = {
  id: string;
  name: string;
  description: string | null;
  permissions: Json;
  scopes?: Json;
  is_system: boolean;
  created_at: string;
};

export type RoleDbInsert = {
  id?: string;
  name: string;
  description?: string | null;
  permissions?: Json;
  is_system?: boolean;
  created_at?: string;
};

export type RoleDbUpdate = Partial<RoleDbInsert>;

export interface ProfileRow {
  id: string;
  email: string | null;
  full_name: string | null;
  role_id: string | null;
  employee_id: string | null;
  is_active: boolean | null;
  locale?: string | null;
  permission_overrides?: Json | null;
  scope_overrides?: Json | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export type ProfileInsert = {
  id: string;
  email?: string | null;
  full_name?: string | null;
  role_id?: string | null;
  employee_id?: string | null;
  is_active?: boolean | null;
  locale?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ProfileUpdate = Partial<Omit<ProfileInsert, "id">>;

/** A profile joined with its role — what the UI works with. */
export interface UserProfile extends Omit<ProfileRow, "is_active" | "permission_overrides" | "scope_overrides"> {
  is_active: boolean;
  role: Role | null;
  permission_overrides?: Record<string, unknown> | null;
  scope_overrides?: RoleScopes | null;
}

export function allPermissionKeys(): PermissionKey[] {
  return PERMISSION_MODULES.flatMap((mod) =>
    mod.permissions.map((perm) => perm.key as PermissionKey)
  );
}

export function createPermissionMap(value: boolean): PermissionMap {
  const map: PermissionMap = {};
  for (const key of allPermissionKeys()) map[key] = value;
  return map;
}

export function normalizePermissions(raw: unknown): PermissionMap {
  const source = (raw ?? {}) as Record<string, unknown>;
  const map: PermissionMap = {};
  for (const key of allPermissionKeys()) {
    map[key] = source[key] === true;
  }
  return map;
}

export function normalizeRoleScopes(raw: unknown): RoleScopes {
  const source = (raw ?? {}) as Record<string, unknown>;
  return {
    allowed_warehouses: Array.isArray(source.allowed_warehouses)
      ? source.allowed_warehouses.map(String).filter(Boolean)
      : [],
    allowed_financial_accounts: Array.isArray(source.allowed_financial_accounts)
      ? source.allowed_financial_accounts.map(String).filter(Boolean)
      : [],
    record_access: source.record_access === "OWN_ONLY" ? "OWN_ONLY" : "ALL_RECORDS",
  };
}

export function normalizeRole(row: Record<string, unknown>): Role {
  const rawPermissions =
    row.permissions && typeof row.permissions === "object" && !Array.isArray(row.permissions)
      ? (row.permissions as PermissionMap)
      : normalizePermissions(row.permissions);
  return {
    id: row.id as string,
    name: (row.name as string) || "",
    description: (row.description as string) ?? null,
    permissions: rawPermissions,
    scopes: normalizeRoleScopes(row.scopes),
    is_system: row.is_system === true,
    created_at: typeof row.created_at === "string" ? row.created_at : "",
  };
}

export function hasPermission(
  permissions: PermissionMap | null | undefined,
  key: PermissionKey
): boolean {
  return permissions?.[key] === true;
}

export function isAdminRole(role: Role | null | undefined): boolean {
  return role?.name === ADMIN_ROLE_NAME;
}

export function isManagerRole(role: Role | null | undefined): boolean {
  return role?.name === MANAGER_ROLE_NAME;
}

export function canDelegateInvoiceIssuer(role: Role | null | undefined): boolean {
  return isAdminRole(role) || isManagerRole(role);
}


// --- Generated schema aliases (from linked Supabase project) ----------------

export type AccountRow = Tables<"accounts">;
export type PolywoodPieceRow = Tables<"polywood_pieces">;
export type PolywoodPieceInsert = TablesInsert<"polywood_pieces">;
export type ProductRow = Tables<"products">;
export type SaleItemDbRow = Tables<"sale_items">;

export type ProcessMixedDimensionalSaleRpcArgs =
  Database["public"]["Functions"]["process_mixed_dimensional_sale"]["Args"];
export type ProcessMixedDimensionalSaleRpcReturns =
  Database["public"]["Functions"]["process_mixed_dimensional_sale"]["Returns"];
export type RollbackMixedDimensionalSaleRpcArgs =
  Database["public"]["Functions"]["rollback_mixed_dimensional_sale"]["Args"];
export type SaleInsert = Database["public"]["Tables"]["sales"]["Insert"] & {
  issued_by?: string | null;
  created_by?: string | null;
  /** VAT-U5 (VAT_UNIFIED): the line prices include the invoice VAT rate; read by save_sales_invoice_draft. */
  prices_include_vat?: boolean;
  /** VAT-INCL-1: the prices were entered with VAT and the lines are net; null clears it. */
  vat_inclusive?: SavedVatInclusive | null;
};
export type PurchaseInsertType = Database["public"]["Tables"]["purchases"]["Insert"];

// ─── Dashboard & Reports ────────────────────────────────────────────────────

export type ReportDatePreset = "today" | "week" | "month" | "custom";

export interface ReportFilters {
  datePreset: ReportDatePreset;
  startDate: string;
  endDate: string;
  warehouseId: string;
  category: string;
  employeeId: string;
}

export interface DashboardKpis {
  monthlyRevenue: number;
  monthlyExpenses: number;
  netProfit: number;
  customerDebts: number;
  supplierDebts: number;
  salesOpenAr?: number;
}

export interface LowStockProduct {
  id: string;
  code: string;
  name: string;
  stock: number;
  min_stock: number;
  unit: string;
  category: string;
}

export interface RecentActivityRow {
  id: string;
  date: string;
  type: string;
  reference: string;
  party: string;
  amount: number;
  direction: "in" | "out";
}

export interface MonthlyTrendPoint {
  label: string;
  revenue: number;
  expenses: number;
}

export interface CustomerArDiscrepancyRow {
  customer_id: string;
  customer_name: string;
  stored_balance: number;
  ledger_balance: number;
  delta: number;
}

export interface DashboardData {
  kpis: DashboardKpis;
  lowStockAlerts: LowStockProduct[];
  recentActivities: RecentActivityRow[];
  monthlyTrend: MonthlyTrendPoint[];
  arDiscrepancies?: CustomerArDiscrepancyRow[];
}

export interface ProjectProfitabilityRow {
  orderId: string;
  orderNo: string;
  customerName: string;
  status: string;
  netRevenue: number;
  rawMaterialCost: number;
  laborCost: number;
  generalExpenses: number;
  grossProfit: number;
  netProfit: number;
  marginPercent: number;
  estimatedProfit: number;
  actualProfit: number;
  estimatedMarginPercent: number;
  actualMarginPercent: number;
}

export interface CashFlowDayPoint {
  date: string;
  label: string;
  inflows: number;
  outflows: number;
  net: number;
  balance: number;
}

export interface MaterialUsageRow {
  productId: string;
  code: string;
  name: string;
  unit: string;
  category: string;
  totalUsed: number;
  stock: number;
  minStock: number;
  belowMin: boolean;
  daysIdle?: number;
}

export interface ExecutiveDashboardData {
  projectProfitability: ProjectProfitabilityRow[];
  cashFlowForecast: CashFlowDayPoint[];
  cashFlowSummary: {
    totalInflows: number;
    totalOutflows: number;
    netPosition: number;
    openingCash: number;
    closingCash: number;
  };
  topMaterials: MaterialUsageRow[];
  deficitAlerts: MaterialUsageRow[];
  deadstock: MaterialUsageRow[];
}

export interface TopSellingProduct {
  product_id: string;
  product_name: string;
  product_code: string;
  category: string;
  quantity: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPercent: number;
}

export interface SalesReportSummary {
  totalVolume: number;
  totalRevenue: number;
  totalCost: number;
  totalProfit: number;
  averageMargin: number;
  invoiceCount: number;
}

export interface SalesReportData {
  topProducts: TopSellingProduct[];
  summary: SalesReportSummary;
}

export interface FinanceLedgerRow {
  id: string;
  date: string;
  type: string;
  category: string;
  account_name: string;
  notes: string | null;
  amount: number;
  direction: "in" | "out";
}

export interface FinancialCategoryTotal {
  category: string;
  type: string;
  total: number;
}

export interface FinancialReportSummary {
  totalIncome: number;
  totalExpense: number;
  netFlow: number;
  byCategory: FinancialCategoryTotal[];
}

export interface FinancialReportData {
  ledger: FinanceLedgerRow[];
  summary: FinancialReportSummary;
}

export interface EmployeeOption {
  id: string;
  full_name: string;
}

// ─── HR & Payroll ───────────────────────────────────────────────────────────

export const EMPLOYEE_DEPARTMENTS = [
  { value: "furniture", label: "Mebel istehsalı" },
  { value: "design", label: "Interyer dizayn" },
  { value: "advertising", label: "Reklam" },
  { value: "stationery", label: "Dəftərxana satışı" },
  { value: "general", label: "Ümumi" },
] as const;

export type EmployeeDepartment = (typeof EMPLOYEE_DEPARTMENTS)[number]["value"];
export type EmployeeStatus = "active" | "inactive" | "on_leave";
export type CommissionStatus = "pending" | "paid";

export interface Employee {
  id: string;
  employee_code: string;
  full_name: string;
  role: string;
  department: string;
  phone: string | null;
  base_salary: number;
  default_commission: number;
  status: string;
  fin_code: string | null;
  iban: string | null;
  bank_name: string | null;
  hire_date: string | null;
  contract_end_date: string | null;
  emergency_phone: string | null;
  documents_json: Record<string, unknown>;
  created_at?: string | null;
}

/** Exact column names sent to Supabase `employees` table. */
type EmployeeFields = {
  /** NOT NULL record key on `employees`; derived in toEmployeeDbRow. */
  code: string;
  employee_code: string;
  full_name: string;
  role: string;
  department: string;
  phone: string | null;
  base_salary: number;
  default_commission: number;
  status: string;
  fin_code?: string | null;
  iban?: string | null;
  bank_name?: string | null;
  hire_date?: string | null;
  contract_end_date?: string | null;
  emergency_phone?: string | null;
  documents_json?: Record<string, unknown>;
};

/** The employees insert row (documents_json as the jsonb value the database takes). */
export type EmployeeDbInsert = Omit<EmployeeFields, "documents_json"> & { documents_json?: Json };

/** What a form supplies. `code` is derived in toEmployeeDbRow, never typed by hand. */
export type EmployeeInsert = Omit<EmployeeFields, "code">;

export function toEmployeeDbRow(payload: EmployeeInsert): EmployeeDbInsert {
  // `employees` carries two code columns: `code` (NOT NULL, the record key shown
  // in listings) and `employee_code` (the HR-facing number). Only the second was
  // ever filled, so every insert failed with a raw not-null violation and no
  // employee could be created from the UI at all. Both now share one value.
  const employeeCode = payload.employee_code.trim() || generateEmployeeCode();

  return {
    code: employeeCode,
    employee_code: employeeCode,
    full_name: payload.full_name.trim(),
    role: payload.role.trim(),
    department: payload.department.trim() || "general",
    phone: payload.phone?.trim() || null,
    base_salary: Number(payload.base_salary) || 0,
    default_commission: Number(payload.default_commission) || 0,
    status: payload.status.trim() || "active",
    fin_code: payload.fin_code?.trim() || null,
    iban: payload.iban?.trim() || null,
    bank_name: payload.bank_name?.trim() || null,
    hire_date: payload.hire_date || null,
    contract_end_date: payload.contract_end_date || null,
    emergency_phone: payload.emergency_phone?.trim() || null,
    documents_json: toJson(payload.documents_json ?? {}),
  };
}

export type AdvanceStatus = "PENDING" | "PAID" | "DEDUCTED";
export type LeaveType = "PAID" | "UNPAID" | "SICK";
export type LeaveStatus = "APPROVED" | "PENDING" | "REJECTED";
export type PayrollRunStatus = "DRAFT" | "APPROVED" | "PAID";

export interface EmployeeAdvance {
  id: string;
  employee_id: string;
  amount: number;
  request_date: string;
  status: AdvanceStatus;
  account_id: string | null;
  transaction_id: string | null;
  description: string | null;
  created_at: string | null;
  employees?: { full_name: string } | null;
  accounts?: { name: string } | null;
}

export interface EmployeeLeave {
  id: string;
  employee_id: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  days_count: number;
  status: LeaveStatus;
  notes: string | null;
  created_at: string | null;
  employees?: { full_name: string } | null;
}

export interface PayrollRun {
  id: string;
  period_month: number;
  period_year: number;
  employee_id: string;
  base_salary: number;
  bonuses_commissions: number;
  advances_deducted: number;
  other_deductions: number;
  gross_salary: number;
  dsmf_employee: number;
  dsmf_employer: number;
  its_employee: number;
  its_employer: number;
  /** Compulsory medical insurance; null on rows calculated before the 2026 rate sets. */
  medical_employee?: number | null;
  medical_employer?: number | null;
  /** payroll_rate_sets row the draft was calculated with. */
  rate_set_id?: string | null;
  income_tax: number;
  taxable_income: number;
  net_salary: number;
  status: PayrollRunStatus;
  paid_at: string | null;
  account_id: string | null;
  transaction_id: string | null;
  notes: string | null;
  created_at: string | null;
  employees?: { full_name: string; employee_code?: string } | null;
}

export const ANNUAL_PAID_LEAVE_DAYS = 21;

export interface EmployeeCommissionRule {
  id: string;
  employee_id: string;
  category_name: string;
  commission_rate: number;
  created_at?: string | null;
}

export type EmployeeCommissionRuleInsert = Omit<
  EmployeeCommissionRule,
  "id" | "created_at"
> & { id?: string };

export interface SalesCommission {
  id: string;
  sale_id: string;
  employee_id: string | null;
  seller_name: string | null;
  sale_doc_no: string | null;
  product_category: string;
  product_name: string | null;
  sale_amount: number;
  commission_rate: number;
  commission_amount: number;
  status: CommissionStatus;
  payroll_id: string | null;
  created_at: string | null;
}

export type SalesCommissionInsert = Omit<SalesCommission, "id" | "created_at"> & {
  id?: string;
};

export type AuditAction = "CREATE" | "UPDATE" | "DELETE";
export type AuditModule = "FINANCE" | "PRODUCTION" | "INVENTORY" | "PAYROLL" | "SECURITY";

export interface AuditLog {
  id: string;
  user_id: string | null;
  action: AuditAction;
  module: AuditModule;
  table_name: string | null;
  record_id: string | null;
  old_values_json: Json | null;
  new_values_json: Json | null;
  ip_address: string | null;
  created_at: string;
}

export interface PayrollRecord {
  id: string;
  employee_id: string;
  account_id: string;
  month_year: string;
  base_salary: number;
  commission_total: number;
  deductions: number;
  net_amount: number;
  amount: number;
  status: "paid" | "draft";
  notes: string | null;
  created_at: string | null;
  employees?: { full_name: string } | null;
  accounts?: { name: string } | null;
}

export interface PendingCommissionSummary {
  employee_id: string;
  employee_name: string;
  department: string;
  pending_count: number;
  pending_total: number;
  commissions: SalesCommission[];
}

export interface ProcessPayrollPayload {
  employeeId: string;
  accountId: string;
  monthYear: string;
  baseSalary: number;
  commissionIds: string[];
  commissionTotal: number;
  deductions: number;
  notes: string;
}

export interface ProcessPayrollResult {
  success: boolean;
  error?: string;
  payrollId?: string;
}

export function getDepartmentLabel(
  dept: string,
  departments?: { code: string; name: string }[]
): string {
  const fromDb = departments?.find((d) => d.code === dept)?.name;
  if (fromDb) return fromDb;
  return EMPLOYEE_DEPARTMENTS.find((d) => d.value === dept)?.label ?? dept;
}

export function getEmployeeStatusLabel(status: string): string {
  switch (status) {
    case "active":
      return "Aktiv";
    case "inactive":
      return "Qeyri-aktiv";
    case "on_leave":
      return "Məzuniyyətdə";
    default:
      return status;
  }
}

export function generateEmployeeCode(): string {
  return `EMP-${Math.floor(100 + Math.random() * 900)}`;
}

export function normalizeEmployee(row: Record<string, unknown>): Employee {
  const docs = row.documents_json;
  return {
    id: row.id as string,
    employee_code:
      (row.employee_code as string) ||
      (row.code as string) ||
      "",
    full_name: (row.full_name as string) || (row.name as string) || "",
    role: (row.role as string) || (row.position as string) || "",
    department: (row.department as string) || "general",
    phone: (row.phone as string) || null,
    base_salary: Number(row.base_salary ?? row.salary) || 0,
    default_commission:
      Number(row.default_commission ?? row.default_commission_rate) || 0,
    status: (row.status as string) || "active",
    fin_code: (row.fin_code as string) || null,
    iban: (row.iban as string) || null,
    bank_name: (row.bank_name as string) || null,
    hire_date: (row.hire_date as string) || null,
    contract_end_date: (row.contract_end_date as string) || null,
    emergency_phone: (row.emergency_phone as string) || null,
    documents_json:
      docs && typeof docs === "object" && !Array.isArray(docs)
        ? (docs as Record<string, unknown>)
        : {},
    created_at: (row.created_at as string) || null,
  };
}

export function calcLeaveDays(startDate: string, endDate: string): number {
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return 0;
  }
  const diff = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
  return diff + 1;
}

export function calcRemainingPaidLeave(usedDays: number): number {
  return Math.max(0, ANNUAL_PAID_LEAVE_DAYS - usedDays);
}

export function calcPayrollNet(
  baseSalary: number,
  commissionTotal: number,
  deductions: number
): number {
  return Math.max(0, baseSalary + commissionTotal - deductions);
}

// ─── CRM pipeline ───────────────────────────────────────────────────────────

export const DEAL_STAGES = ["LEAD", "QUALIFIED", "PROPOSAL", "WON", "LOST"] as const;
export type DealStage = string;

export const QUOTATION_STATUSES = [
  "DRAFT",
  "SENT",
  "ACCEPTED",
  "REJECTED",
  "WON",
  "CONVERTED",
] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];

export interface QuotationItem {
  product_id: string | null;
  product_code: string;
  product_name: string;
  unit: string;
  quantity: number;
  cost_price: number;
  margin_percent: number;
  unit_price: number;
  line_total: number;
}

export interface CrmDeal {
  id: string;
  client_id: string | null;
  title: string;
  stage: DealStage;
  expected_value: number;
  assigned_to: string | null;
  notes: string | null;
  production_order_id: string | null;
  created_at: string | null;
  updated_at: string | null;
  customers?: { full_name: string; company_name: string | null } | null;
  profiles?: { full_name: string | null } | null;
  quotations?: CrmQuotation[];
}

export interface CrmQuotation {
  id: string;
  deal_id: string;
  quote_number: string;
  total_amount: number;
  discount: number;
  tax: number;
  valid_until: string | null;
  status: QuotationStatus;
  items_json: QuotationItem[];
  notes: string | null;
  production_order_id: string | null;
  /** Draft sales invoice made from the quotation (new CRM, prompt 21). */
  sale_id?: string | null;
  /** CUR-6: the currency of the lines, discount_fc, tax_fc and total_fc; total_amount, discount and tax are AZN. */
  currency?: string;
  exchange_rate?: number;
  total_fc?: number | null;
  discount_fc?: number | null;
  tax_fc?: number | null;
  created_at: string | null;
}

export function calcQuotationLine(
  quantity: number,
  costPrice: number,
  marginPercent: number
): { unitPrice: number; lineTotal: number } {
  const qty = Math.max(0, Number(quantity) || 0);
  const cost = Math.max(0, Number(costPrice) || 0);
  const margin = Number(marginPercent) || 0;
  const unitPrice = cost * (1 + margin / 100);
  return { unitPrice, lineTotal: qty * unitPrice };
}

export function calcQuotationTotals(items: QuotationItem[], discount: number, taxRate: number) {
  const subtotal = items.reduce((sum, item) => sum + (Number(item.line_total) || 0), 0);
  const discountAmount = Math.max(0, Number(discount) || 0);
  const taxable = Math.max(0, subtotal - discountAmount);
  const tax = taxable * ((Number(taxRate) || 0) / 100);
  return {
    subtotal,
    discount: discountAmount,
    tax,
    total: taxable + tax,
  };
}
