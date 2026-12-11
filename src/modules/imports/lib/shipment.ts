/**
 * An import shipment as the form edits it (IMP-1), its checks and its landed cost. Pure: the form
 * and the server action use the same functions, so the panel shows exactly what is saved.
 */
import { isImportCurrency, type ImportCurrency } from "@/lib/imports/cbar";
import { methodsFor, type ImportsConfig } from "@/lib/imports/config";
import {
  calculateLandedCost,
  COST_TYPES,
  stockQuantity,
  type CostType,
  type LandedCostInput,
  type LandedCostResult,
  type SplitMethod,
} from "@/lib/imports/landedCost";
import { allowedUnits, hasUnitRules, unitFactor, type ProductUnit } from "@/lib/products/productUnits";
import { unitChoices, unitKey } from "@/lib/products/unitChoices";
import { checkSplit, parseSplits, type LineWarehouseSplit } from "./lineWarehouses";
import type { LotFieldsValue } from "@/modules/inventory";

export { unitChoices };

export const SHIPMENT_STATUSES = ["draft", "confirmed", "cleared", "partially_received", "received", "closed", "cancelled"] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"] as const;
export type Incoterm = (typeof INCOTERMS)[number];

/** What the form needs to know about a product. */
export interface ImportProduct {
  id: string;
  code: string;
  name: string;
  unit: string | null;
  /** Metres per sheet for sheet products (stock kept in metres), else null. */
  sheetLengthM: number | null;
  /** For the receiving sheet (IMP-2). */
  barcode?: string | null;
  /** PRODUCT-UNITS: its extra units, when the unit rules are installed. */
  units?: readonly ProductUnit[];
}

export interface ShipmentLineDraft {
  /** Row id: the stored id, or a temporary one for a new row. */
  key: string;
  productId: string;
  qtyPurchase: number;
  purchaseUnit: string | null;
  /** Metres for sheet products; computed from the product, editable for others. */
  qtyStock: number;
  unitPriceFc: number;
  weightKg: number | null;
  volumeM3: number | null;
  hsCode: string | null;
  dutyRatePct: number;
  /** The line's own warehouse; null = the shipment's default warehouse. */
  warehouseId: string | null;
  /** IMP-4: the line split over several warehouses (empty = one warehouse, warehouseId or the default). */
  warehouses: LineWarehouseSplit[];
  /** LOT-2 (LOT_TRACKING): the planned lot of the line; undefined = none (saved exactly as before). */
  lot?: LotFieldsValue;
}

/** A stored or typed planned lot; undefined when it is empty. */
export function parseLineLot(raw: unknown): LotFieldsValue | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const d = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  const lot = { lotNo: s(r.lotNo ?? r.lot_no_planned, 60), supplierBatchNo: s(r.supplierBatchNo ?? r.supplier_batch_no, 80), mfgDate: d(r.mfgDate ?? r.mfg_date), expDate: d(r.expDate ?? r.exp_date) };
  return lot.lotNo || lot.supplierBatchNo || lot.mfgDate || lot.expDate ? lot : undefined;
}

export interface CostLineDraft {
  key: string;
  costType: CostType;
  partnerId: string | null;
  description: string | null;
  amount: number;
  /**
   * IMP-6, customs duty per line: `amount` (AZN) is the duty typed from the customs declaration.
   * False: the duty is computed from the lines' rates and `amount` is ignored.
   */
  amountTyped: boolean;
  currencyCode: ImportCurrency;
  rateToAzn: number;
  vatAmountAzn: number;
  isCapitalized: boolean;
  splitMethod: SplitMethod;
  isEstimate: boolean;
  paidNow: boolean;
  cashAccountId: string | null;
  /** Manual split: AZN per shipment line key. */
  manual: Record<string, number>;
}

export interface ShipmentDraft {
  id: string | null;
  number: string | null;
  status: ShipmentStatus;
  supplierId: string | null;
  currencyCode: ImportCurrency;
  invoiceNo: string | null;
  invoiceDate: string | null;
  invoiceRate: number;
  /** Set on confirmation with supplier prepayments (IMP-3): AZN per unit for the goods. */
  goodsRateAzn?: number | null;
  incoterm: Incoterm | null;
  customsDeclarationNo: string | null;
  customsDeclarationDate: string | null;
  customsRate: number | null;
  defaultWarehouseId: string | null;
  notes: string | null;
  lines: ShipmentLineDraft[];
  costs: CostLineDraft[];
}

export function emptyShipment(): ShipmentDraft {
  return {
    id: null,
    number: null,
    status: "draft",
    supplierId: null,
    currencyCode: "USD",
    invoiceNo: null,
    invoiceDate: null,
    invoiceRate: 1,
    incoterm: null,
    customsDeclarationNo: null,
    customsDeclarationDate: null,
    customsRate: null,
    defaultWarehouseId: null,
    notes: null,
    lines: [],
    costs: [],
  };
}

let keySeq = 0;
/** A temporary key for a new row (not a uuid, so it is never mistaken for a stored id). */
export function newRowKey(prefix: "l" | "c"): string {
  keySeq += 1;
  return `new-${prefix}-${Date.now().toString(36)}-${keySeq}`;
}

/** A new product line: stock quantity in metres for sheet products. */
export function newLine(product: ImportProduct, qty = 1): ShipmentLineDraft {
  return {
    key: newRowKey("l"),
    productId: product.id,
    qtyPurchase: qty,
    purchaseUnit: product.unit,
    qtyStock: stockQuantity(qty, product.sheetLengthM),
    unitPriceFc: 0,
    weightKg: null,
    volumeM3: null,
    hsCode: null,
    dutyRatePct: 0,
    warehouseId: null,
    warehouses: [],
  };
}

/** The line with another product (line grid, UI-3): its purchase unit, stock quantity from the same purchase quantity. */
export function changeLineProduct(line: ShipmentLineDraft, product: ImportProduct): ShipmentLineDraft {
  return { ...line, productId: product.id, purchaseUnit: product.unit, qtyStock: stockQuantity(line.qtyPurchase, product.sheetLengthM) };
}

/** The unit stock is kept in (not for sheet products, kept in metres): the product's, else the line's. */
export function stockUnitName(line: Pick<ShipmentLineDraft, "purchaseUnit"> | undefined, product: Pick<ImportProduct, "unit"> | undefined): string | null {
  return product?.unit?.trim() || line?.purchaseUnit || null;
}

/** The line is bought in another unit than its stock unit (e.g. packs, stocked in pieces). */
export function unitDiffers(line: Pick<ShipmentLineDraft, "purchaseUnit">, product: ImportProduct | undefined): boolean {
  if (!product || product.sheetLengthM || !unitKey(product.unit) || !unitKey(line.purchaseUnit)) return false;
  return unitKey(product.unit) !== unitKey(line.purchaseUnit);
}

/** Another unit, but the stock quantity still equals the bought one: probably not converted yet. */
export function stockQtyToCheck(line: Pick<ShipmentLineDraft, "purchaseUnit" | "qtyPurchase" | "qtyStock">, product: ImportProduct | undefined): boolean {
  return unitDiffers(line, product) && line.qtyStock === line.qtyPurchase;
}

/** The line with another manufacturer batch number (its other planned lot fields stay). */
export function setLineBatch(line: ShipmentLineDraft, batch: string | null): ShipmentLineDraft {
  if (!batch && !line.lot) return line;
  return { ...line, lot: { lotNo: null, mfgDate: null, expDate: null, ...line.lot, supplierBatchNo: batch || null } };
}

/** After posting the batch numbers can still be corrected, until the import is cancelled. */
export function batchEditable(status: ShipmentStatus): boolean {
  return status !== "draft" && status !== "cancelled";
}

/**
 * The lots a corrected batch number also goes to: lots of this shipment that still have the line's
 * old number (or none). A lot given its own number on receipt keeps it.
 */
export function lotsToCorrect(
  lots: readonly { id: string; supplierBatchNo: string | null; importShipmentId: string | null }[],
  shipmentId: string,
  oldBatch: string | null,
  newBatch: string | null
): string[] {
  return lots
    .filter((l) => l.importShipmentId === shipmentId && l.supplierBatchNo !== newBatch && (!l.supplierBatchNo || l.supplierBatchNo === oldBatch))
    .map((l) => l.id);
}

/** The line with a new purchase quantity; sheet products follow in metres (stock is kept in metres). */
export function setLineQtyPurchase(line: ShipmentLineDraft, qty: number, product: ImportProduct | undefined): ShipmentLineDraft {
  return withUnitStock({ ...line, qtyPurchase: qty, ...(product?.sheetLengthM ? { qtyStock: stockQuantity(qty, product.sheetLengthM) } : {}) }, product);
}

/** PRODUCT-UNITS: the product's extra units, or undefined when the unit rules do not apply to it. */
export function importUnits(product: ImportProduct | undefined): readonly ProductUnit[] | undefined {
  return product && !product.sheetLengthM && hasUnitRules(product) ? product.units : undefined;
}

/** The line with its stock quantity from its unit's factor (in a unit that is not allowed it stays). */
function withUnitStock(line: ShipmentLineDraft, product: ImportProduct | undefined): ShipmentLineDraft {
  const units = importUnits(product);
  const factor = product && units ? unitFactor(product, units, line.purchaseUnit, "purchase") : null;
  return factor === null ? line : { ...line, qtyStock: Math.round(line.qtyPurchase * factor * 1000) / 1000 };
}

/** The line in another purchase unit. */
export function setLineUnit(line: ShipmentLineDraft, unit: string, product: ImportProduct | undefined): ShipmentLineDraft {
  return withUnitStock({ ...line, purchaseUnit: unit.slice(0, 40) }, product);
}

/** The product is not bought in the line's unit. */
export function lineUnitRefused(line: Pick<ShipmentLineDraft, "purchaseUnit">, product: ImportProduct | undefined): boolean {
  const units = importUnits(product);
  return !!product && !!units && unitFactor(product, units, line.purchaseUnit, "purchase") === null;
}

/** The unit choices of a line. */
export function lineUnitChoices(line: Pick<ShipmentLineDraft, "purchaseUnit">, product: ImportProduct | undefined): string[] {
  const units = importUnits(product);
  if (!product || !units) return unitChoices(product?.unit, line.purchaseUnit);
  return [...(lineUnitRefused(line, product) && line.purchaseUnit ? [line.purchaseUnit] : []), ...allowedUnits(product, units, "purchase")];
}

/** A copy of the line with its own key (line grid "Duplicate"). */
export function duplicateLine(line: ShipmentLineDraft): ShipmentLineDraft {
  return { ...line, key: newRowKey("l"), warehouses: (line.warehouses ?? []).map((s) => ({ ...s, key: newRowKey("l") })) };
}

/** A new cost line with the defaults of its type (settings page). */
export function newCost(costType: CostType, config: ImportsConfig): CostLineDraft {
  const defaults = config.costTypes[costType];
  return {
    key: newRowKey("c"),
    costType,
    partnerId: defaults.defaultPartnerId,
    description: null,
    amount: 0,
    amountTyped: false,
    currencyCode: "AZN",
    rateToAzn: 1,
    vatAmountAzn: 0,
    isCapitalized: costType === "customs_vat" ? false : defaults.defaultCapitalized,
    splitMethod: defaults.defaultMethod,
    isEstimate: false,
    paidNow: false,
    cashAccountId: null,
    manual: {},
  };
}

/** IMP-6: a customs duty split per line whose amount was typed from the declaration. */
export function isTypedDuty(cost: Pick<CostLineDraft, "costType" | "splitMethod" | "amountTyped">): boolean {
  return cost.costType === "customs_duty" && cost.splitMethod === "per_line_duty" && cost.amountTyped === true;
}

/** VAT of a cost in AZN at the cost type's default rate (the user can change it). */
export function suggestedVat(cost: Pick<CostLineDraft, "amount" | "rateToAzn" | "costType">, config: ImportsConfig): number {
  const rate = config.costTypes[cost.costType].defaultVatRatePct;
  return Math.round(cost.amount * cost.rateToAzn * rate) / 100;
}

/** The calculator's input for a draft (cost and line ids are the row keys). */
export function landedCostInput(draft: ShipmentDraft, config: ImportsConfig, marginPct?: number | null): LandedCostInput {
  return {
    // Prepaid goods are valued at the prepayment rate (IMP-3): the effective goods rate, once set.
    invoiceRate: draft.goodsRateAzn ?? draft.invoiceRate,
    lines: draft.lines.map((l) => ({
      id: l.key,
      qtyPurchase: l.qtyPurchase,
      qtyStock: l.qtyStock,
      unitPriceFc: l.unitPriceFc,
      weightKg: l.weightKg,
      volumeM3: l.volumeM3,
      dutyRatePct: l.dutyRatePct,
    })),
    costs: draft.costs.map((c) => ({
      id: c.key,
      costType: c.costType,
      amount: c.amount,
      amountTyped: isTypedDuty(c),
      rateToAzn: c.currencyCode === "AZN" ? 1 : c.rateToAzn,
      vatAmountAzn: c.vatAmountAzn,
      isCapitalized: c.isCapitalized,
      splitMethod: c.splitMethod,
      manual: c.manual,
    })),
    settings: config,
    marginPct,
  };
}

export function landedCostOf(draft: ShipmentDraft, config: ImportsConfig, marginPct?: number | null): LandedCostResult {
  return calculateLandedCost(landedCostInput(draft, config, marginPct));
}

// ── Checks ──────────────────────────────────────────────────────────────────

export type DraftIssue =
  | "supplier_required"
  | "rate_required"
  | "line_product"
  | "line_quantity"
  | "line_price"
  | "line_duty"
  | "cost_amount"
  | "cost_rate"
  | "cost_method"
  | "cost_paid_account"
  | "manual_mismatch"
  /** IMP-4: a capitalized cost with nothing to split by (every price, weight or quantity 0). */
  | "cost_unallocated"
  /** IMP-4: a line's warehouse split does not add up, or a row has no warehouse. */
  | "line_warehouse_split"
  | "not_draft";

/** Optional: metres per sheet by product id, so a split of sheet products is checked in whole sheets. */
export type SheetLengths = ReadonlyMap<string, number | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

const ok = (n: unknown) => typeof n === "number" && Number.isFinite(n);

/** The problems that stop a draft from being saved (empty list = fine). */
export function draftIssues(draft: ShipmentDraft, config: ImportsConfig, sheetLengths?: SheetLengths): DraftIssue[] {
  const issues = new Set<DraftIssue>();
  if (draft.status !== "draft") issues.add("not_draft");
  if (!isUuid(draft.supplierId)) issues.add("supplier_required");
  if (!ok(draft.invoiceRate) || draft.invoiceRate <= 0) issues.add("rate_required");
  for (const l of draft.lines) {
    if (!isUuid(l.productId)) issues.add("line_product");
    if (!ok(l.qtyPurchase) || l.qtyPurchase <= 0 || !ok(l.qtyStock) || l.qtyStock <= 0) issues.add("line_quantity");
    if (!ok(l.unitPriceFc) || l.unitPriceFc < 0) issues.add("line_price");
    if (!ok(l.dutyRatePct) || l.dutyRatePct < 0 || l.dutyRatePct > 100) issues.add("line_duty");
    if ((l.warehouses ?? []).length && checkSplit(l, l.warehouses, sheetLengths?.get(l.productId) ?? null).issues.length) issues.add("line_warehouse_split");
  }
  for (const c of draft.costs) {
    if (!ok(c.amount) || c.amount < 0 || !ok(c.vatAmountAzn) || c.vatAmountAzn < 0) issues.add("cost_amount");
    if (c.currencyCode !== "AZN" && (!ok(c.rateToAzn) || c.rateToAzn <= 0)) issues.add("cost_rate");
    if (!methodsFor(c.costType).includes(c.splitMethod)) issues.add("cost_method");
    if (c.paidNow && !isUuid(c.cashAccountId)) issues.add("cost_paid_account");
  }
  const errors = landedCostOf(draft, config).errors;
  if (errors.some((e) => e.code === "manual_mismatch")) issues.add("manual_mismatch");
  if (errors.some((e) => e.code === "zero_basis")) issues.add("cost_unallocated");
  return [...issues];
}

// ── Parsing what the client sends ───────────────────────────────────────────

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const numOr = (v: unknown, fallback: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const isoDate = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const uuidOrNull = (v: unknown) => (isUuid(v) ? v : null);
const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback);

/** A draft from untrusted input (server action), with every field normalised. */
export function parseShipmentDraft(value: unknown): ShipmentDraft {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const lines = Array.isArray(raw.lines) ? raw.lines.slice(0, 500) : [];
  const costs = Array.isArray(raw.costs) ? raw.costs.slice(0, 200) : [];
  return {
    id: uuidOrNull(raw.id),
    number: text(raw.number, 40),
    status: pick(raw.status, SHIPMENT_STATUSES, "draft"),
    supplierId: uuidOrNull(raw.supplierId),
    currencyCode: isImportCurrency(raw.currencyCode) ? raw.currencyCode : "USD",
    invoiceNo: text(raw.invoiceNo, 100),
    invoiceDate: isoDate(raw.invoiceDate),
    invoiceRate: numOr(raw.invoiceRate, 0),
    incoterm: typeof raw.incoterm === "string" && (INCOTERMS as readonly string[]).includes(raw.incoterm) ? (raw.incoterm as Incoterm) : null,
    customsDeclarationNo: text(raw.customsDeclarationNo, 100),
    customsDeclarationDate: isoDate(raw.customsDeclarationDate),
    customsRate: numOrNull(raw.customsRate),
    defaultWarehouseId: uuidOrNull(raw.defaultWarehouseId),
    notes: text(raw.notes, 10000),
    lines: lines.map((x, i) => {
      const l = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      return {
        key: typeof l.key === "string" && l.key ? l.key.slice(0, 80) : `row-l-${i}`,
        productId: typeof l.productId === "string" ? l.productId : "",
        qtyPurchase: numOr(l.qtyPurchase, 0),
        purchaseUnit: text(l.purchaseUnit, 40),
        qtyStock: numOr(l.qtyStock, 0),
        unitPriceFc: numOr(l.unitPriceFc, 0),
        weightKg: numOrNull(l.weightKg),
        volumeM3: numOrNull(l.volumeM3),
        hsCode: text(l.hsCode, 20),
        dutyRatePct: numOr(l.dutyRatePct, 0),
        warehouseId: uuidOrNull(l.warehouseId),
        warehouses: parseSplits(l.warehouses),
        lot: parseLineLot(l.lot),
      };
    }),
    costs: costs.map((x, i) => {
      const c = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const costType = pick(c.costType, COST_TYPES, "other");
      const manualRaw = c.manual && typeof c.manual === "object" ? (c.manual as Record<string, unknown>) : {};
      const manual: Record<string, number> = {};
      for (const [k, v] of Object.entries(manualRaw)) if (Number.isFinite(Number(v))) manual[k.slice(0, 80)] = Number(v);
      return {
        key: typeof c.key === "string" && c.key ? c.key.slice(0, 80) : `row-c-${i}`,
        costType,
        partnerId: uuidOrNull(c.partnerId),
        description: text(c.description, 500),
        amount: numOr(c.amount, 0),
        amountTyped: c.amountTyped === true,
        currencyCode: isImportCurrency(c.currencyCode) ? c.currencyCode : "AZN",
        rateToAzn: numOr(c.rateToAzn, 1),
        vatAmountAzn: numOr(c.vatAmountAzn, 0),
        isCapitalized: costType === "customs_vat" ? false : c.isCapitalized !== false,
        splitMethod: typeof c.splitMethod === "string" ? (c.splitMethod as SplitMethod) : "by_value",
        isEstimate: c.isEstimate === true,
        paidNow: c.paidNow === true,
        cashAccountId: uuidOrNull(c.cashAccountId),
        manual,
      };
    }),
  };
}
