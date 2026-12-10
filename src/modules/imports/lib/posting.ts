/**
 * IMP-2 pure logic: what is left to receive, the Receive dialog's rows and checks, the receiving
 * sheets (one page per warehouse), payment splits, the new cost's split for the database and the
 * database's error codes. No database access: the dialogs and the tests use the same functions.
 */
import type { ImportsConfig } from "@/lib/imports/config";
import { round2, toCents } from "@/lib/imports/landedCost";
import { effectiveWarehouses, receivePrefill } from "./lineWarehouses";
import { landedCostOf, newRowKey, stockUnitName, type CostLineDraft, type ImportProduct, type ShipmentDraft, type ShipmentStatus } from "./shipment";
import type { LotFieldsValue, LotSplitRow } from "@/modules/inventory";

const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

// ── Status and actions ──────────────────────────────────────────────────────

export type PostingAction = "confirm" | "receive" | "addCost" | "pay" | "close" | "reopen" | "cancel";

/** Which buttons a shipment in this status shows (permissions are checked separately). */
/**
 * How a shipment is taken back (UI-5): a draft with nothing posted is deleted (with its lines and
 * costs); a prepaid draft and anything confirmed are cancelled with a reason, which reverses their
 * entries; closed and cancelled shipments neither (a closed one is reopened first).
 */
export function removalFor(status: ShipmentStatus, hasPrepayment: boolean): "delete" | "cancel" | null {
  if (status === "draft") return hasPrepayment ? "cancel" : "delete";
  return actionsFor(status).includes("cancel") ? "cancel" : null;
}

export function actionsFor(status: ShipmentStatus): PostingAction[] {
  switch (status) {
    case "draft":
      return ["confirm", "cancel"];
    case "confirmed":
    case "cleared":
      return ["receive", "addCost", "pay", "cancel"];
    case "partially_received":
      return ["receive", "addCost", "pay", "cancel"];
    case "received":
      return ["addCost", "pay", "close", "cancel"];
    case "closed":
      return ["reopen"];
    default:
      return [];
  }
}

// ── Receiving ───────────────────────────────────────────────────────────────

export interface ReceivedSoFar {
  shipmentLineId: string;
  qtyStockUnit: number;
  /** IMP-4: where it went, so each planned warehouse knows what is left. */
  warehouseId?: string | null;
}

export interface ReceiveLine {
  shipmentLineId: string;
  productId: string;
  /** Ordered, in the stock unit (metres for sheet products). */
  orderedStock: number;
  received: number;
  remaining: number;
  /** Metres per sheet for sheet products, else null (stock unit = purchase unit). */
  sheetLengthM: number | null;
  purchaseUnit: string | null;
  /** The stock unit when there are no sheets. */
  stockUnitName: string | null;
  defaultWarehouseId: string | null;
  /** IMP-4: the planned warehouses of the line (its split, else its own or the header's), stock unit. */
  plan?: { warehouseId: string | null; qtyStock: number }[];
  /** What was received so far, per warehouse (for what is left of the plan). */
  receivedInto?: { warehouseId: string | null; qtyStockUnit: number }[];
  /** LOT-2: the line's planned lot (prefills the receipt's lot fields). */
  lot?: LotFieldsValue;
}

/** Every product line with what is still to receive. */
export function receiveLines(draft: ShipmentDraft, products: ReadonlyMap<string, ImportProduct>, received: readonly ReceivedSoFar[]): ReceiveLine[] {
  return draft.lines.map((l) => {
    const got = received.filter((r) => r.shipmentLineId === l.key).reduce((s, r) => s + r.qtyStockUnit, 0);
    const product = products.get(l.productId);
    return {
      shipmentLineId: l.key,
      productId: l.productId,
      orderedStock: l.qtyStock,
      received: r3(got),
      remaining: Math.max(0, r3(l.qtyStock - got)),
      sheetLengthM: product?.sheetLengthM ?? null,
      purchaseUnit: l.purchaseUnit,
      stockUnitName: stockUnitName(l, product),
      defaultWarehouseId: l.warehouseId ?? draft.defaultWarehouseId,
      plan: effectiveWarehouses(l, draft.defaultWarehouseId, product?.sheetLengthM ?? null).map((w) => ({ warehouseId: w.warehouseId, qtyStock: w.qtyStock })),
      receivedInto: received.filter((r) => r.shipmentLineId === l.key).map((r) => ({ warehouseId: r.warehouseId ?? null, qtyStockUnit: r.qtyStockUnit })),
      lot: l.lot,
    };
  });
}

/** A row of the Receive dialog: one line into one warehouse; a line may have several rows. */
export interface ReceiveRow {
  key: string;
  shipmentLineId: string;
  warehouseId: string | null;
  /** What the sheet says is coming (stock unit). */
  expected: number;
  /** What the keeper counted (stock unit); null until entered. */
  actual: number | null;
  /** IMP-4: the row's planned warehouse and quantity (null: a row the user added, not in the plan). */
  plannedWarehouseId?: string | null;
  plannedQty?: number | null;
  /** LOT-2 (LOT_TRACKING): the row's lots; undefined = no lot keys sent (the line's plan, one lot). */
  lots?: LotSplitRow[];
}

/**
 * The dialog's first rows, from the document's plan (IMP-4): one row per planned warehouse with
 * what is still to receive into it, so in the normal case the keeper only confirms.
 */
export function initialReceiveRows(lines: readonly ReceiveLine[]): ReceiveRow[] {
  const prefill = receivePrefill(
    lines.map((l) => ({
      shipmentLineId: l.shipmentLineId,
      orderedStock: l.orderedStock,
      shares: l.plan?.length ? l.plan : [{ warehouseId: l.defaultWarehouseId, qtyStock: l.orderedStock }],
    })),
    lines.flatMap((l) =>
      l.receivedInto
        ? l.receivedInto.map((r) => ({ shipmentLineId: l.shipmentLineId, ...r }))
        : l.received > 0
          ? [{ shipmentLineId: l.shipmentLineId, warehouseId: null, qtyStockUnit: l.received }]
          : []
    )
  );
  return prefill.map((r) => ({
    key: newRowKey("l"),
    shipmentLineId: r.shipmentLineId,
    warehouseId: r.warehouseId,
    expected: r.expected,
    actual: null,
    plannedWarehouseId: r.plannedWarehouseId,
    plannedQty: r.plannedQty,
  }));
}

/** Splits a row: the new row takes half of what is expected (whole sheets for sheet products). */
export function splitReceiveRow(rows: readonly ReceiveRow[], key: string, line: ReceiveLine): ReceiveRow[] {
  const row = rows.find((r) => r.key === key);
  if (!row) return [...rows];
  const unit = line.sheetLengthM ?? 0;
  let half = row.expected / 2;
  if (unit > 0) half = Math.floor(row.expected / unit / 2) * unit;
  else half = r3(half);
  const next: ReceiveRow = { key: newRowKey("l"), shipmentLineId: row.shipmentLineId, warehouseId: null, expected: r3(row.expected - half), actual: null, plannedWarehouseId: null, plannedQty: null };
  return rows.flatMap((r) => (r.key === key ? [{ ...r, expected: half }, next] : [r]));
}

/** Sheets for a quantity in metres (sheet products), else null. */
export function sheetsOf(qtyStock: number, sheetLengthM: number | null): number | null {
  return sheetLengthM && sheetLengthM > 0 ? r3(qtyStock / sheetLengthM) : null;
}

export type ReceiveIssue = "nothing" | "warehouse" | "whole_sheets" | "over" | "negative" | "lots";

export interface ReceiveCheck {
  issues: { code: ReceiveIssue; shipmentLineId?: string; rowKey?: string }[];
  /** Counted − expected per row where they differ (shown before posting). */
  differences: { rowKey: string; shipmentLineId: string; expected: number; actual: number; difference: number }[];
  /** The RPC payload. */
  payload: { shipment_line_id: string; warehouse_id: string; qty_stock_unit: number; expected_qty_stock_unit: number; lots?: Record<string, string | number>[] }[];
}

/**
 * LOT-2: checks a row's lots and builds their payload (given by the dialog from the inventory
 * module's lot helpers, so this file stays free of them); ok false = the row shows an issue.
 */
export type ReceiptLotCheck = (lots: readonly LotSplitRow[], qty: number, line: ReceiveLine) => { ok: boolean; payload: Record<string, string | number>[] };

/** Checks the counted quantities and builds what receive_import_shipment gets. */
export function checkReceipt(rows: readonly ReceiveRow[], lines: readonly ReceiveLine[], checkLots?: ReceiptLotCheck): ReceiveCheck {
  const issues: ReceiveCheck["issues"] = [];
  const differences: ReceiveCheck["differences"] = [];
  const payload: ReceiveCheck["payload"] = [];
  const byLine = new Map(lines.map((l) => [l.shipmentLineId, l]));
  const perLine = new Map<string, number>();
  for (const row of rows) {
    const qty = row.actual ?? row.expected;
    const line = byLine.get(row.shipmentLineId);
    if (!line) continue;
    if (qty < 0) {
      issues.push({ code: "negative", rowKey: row.key });
      continue;
    }
    if (row.actual !== null && Math.abs(row.actual - row.expected) > EPS) {
      differences.push({ rowKey: row.key, shipmentLineId: row.shipmentLineId, expected: row.expected, actual: row.actual, difference: r3(row.actual - row.expected) });
    }
    if (qty <= EPS) continue;
    if (!row.warehouseId) issues.push({ code: "warehouse", rowKey: row.key });
    if (line.sheetLengthM) {
      const sheets = qty / line.sheetLengthM;
      if (Math.abs(sheets - Math.round(sheets)) > 0.001) issues.push({ code: "whole_sheets", rowKey: row.key, shipmentLineId: row.shipmentLineId });
    }
    perLine.set(row.shipmentLineId, (perLine.get(row.shipmentLineId) ?? 0) + qty);
    // LOT-2: the row's lots (only when the dialog has them: lot tracking on).
    const lots = row.lots && checkLots ? checkLots(row.lots, r3(qty), line) : null;
    if (lots && !lots.ok) issues.push({ code: "lots", rowKey: row.key });
    if (row.warehouseId) {
      payload.push({
        shipment_line_id: row.shipmentLineId,
        warehouse_id: row.warehouseId,
        qty_stock_unit: r3(qty),
        expected_qty_stock_unit: r3(row.expected),
        ...(lots ? { lots: lots.payload } : {}),
      });
    }
  }
  for (const [lineId, qty] of perLine) {
    const line = byLine.get(lineId);
    if (line && qty > line.remaining + EPS) issues.push({ code: "over", shipmentLineId: lineId });
  }
  if (payload.length === 0 && !issues.length) issues.push({ code: "nothing" });
  return { issues, differences, payload };
}

// ── Receiving sheet (print) ─────────────────────────────────────────────────

export interface SheetRow {
  no: number;
  productId: string;
  code: string;
  name: string;
  barcode: string | null;
  /** In the purchase unit (sheets, rolls) when it can be derived, else null. */
  qtyPurchase: number | null;
  purchaseUnit: string | null;
  qtyStock: number;
  stockUnit: "m" | null;
  /** The stock unit when it is not metres. */
  stockUnitName: string | null;
}

export interface SheetPage {
  warehouseId: string;
  rows: SheetRow[];
}

/** One page per destination warehouse; no prices or costs. */
export function receivingSheetPages(
  rows: readonly { shipmentLineId: string; warehouseId: string | null; qtyStock: number }[],
  draft: ShipmentDraft,
  products: ReadonlyMap<string, ImportProduct & { barcode?: string | null }>
): SheetPage[] {
  const pages = new Map<string, SheetRow[]>();
  for (const row of rows) {
    if (!row.warehouseId || row.qtyStock <= EPS) continue;
    const line = draft.lines.find((l) => l.key === row.shipmentLineId);
    if (!line) continue;
    const product = products.get(line.productId);
    const sheet = product?.sheetLengthM ?? null;
    const perPurchase = sheet ?? (line.qtyPurchase > 0 && line.qtyStock > 0 ? line.qtyStock / line.qtyPurchase : null);
    const list = pages.get(row.warehouseId) ?? [];
    list.push({
      no: list.length + 1,
      productId: line.productId,
      code: product?.code ?? "",
      name: product?.name ?? "",
      barcode: product?.barcode ?? null,
      qtyPurchase: perPurchase ? r3(row.qtyStock / perPurchase) : null,
      purchaseUnit: line.purchaseUnit,
      qtyStock: r3(row.qtyStock),
      stockUnit: sheet ? "m" : null,
      stockUnitName: stockUnitName(line, product),
    });
    pages.set(row.warehouseId, list);
  }
  return [...pages.entries()].map(([warehouseId, list]) => ({ warehouseId, rows: list }));
}

// ── Payments ────────────────────────────────────────────────────────────────

export interface PaySplit {
  key: string;
  accountId: string | null;
  amount: number | null;
}

export interface PayTotals {
  thisPayment: number;
  remainingAfter: number;
  overpay: boolean;
  /** Every row has an account and a positive amount, and at least one row exists. */
  complete: boolean;
  duplicateAccount: boolean;
}

export function payTotals(open: number, splits: readonly PaySplit[]): PayTotals {
  const cents = splits.reduce((s, x) => s + toCents(x.amount ?? 0), 0);
  const openCents = toCents(open);
  const accounts = splits.map((s) => s.accountId).filter(Boolean);
  return {
    thisPayment: cents / 100,
    remainingAfter: (openCents - cents) / 100,
    overpay: cents > openCents,
    complete: splits.length > 0 && splits.every((s) => !!s.accountId && (s.amount ?? 0) > 0),
    duplicateAccount: new Set(accounts).size !== accounts.length,
  };
}

/** The RPC's splits. */
export function paySplitsPayload(splits: readonly PaySplit[]): { account_id: string; amount: number }[] {
  return splits.filter((s) => s.accountId && (s.amount ?? 0) > 0).map((s) => ({ account_id: s.accountId as string, amount: round2(s.amount as number) }));
}

// ── A cost added or settled after confirmation ──────────────────────────────

/** The cost computed with every other cost of the shipment (its AZN amount and split). */
function computedCost(draft: ShipmentDraft, config: ImportsConfig, cost: CostLineDraft) {
  const withCost = { ...draft, costs: [...draft.costs.filter((c) => c.key !== cost.key), cost] };
  return landedCostOf(withCost, config).costs.find((c) => c.id === cost.key) ?? null;
}

/** The split of one cost over the stored lines, computed with every other cost of the shipment. */
export function allocationsFor(draft: ShipmentDraft, config: ImportsConfig, cost: CostLineDraft): { shipment_line_id: string; amount_azn: number }[] {
  const computed = computedCost(draft, config, cost);
  if (!computed) return [];
  return Object.entries(computed.allocations).map(([lineKey, amount]) => ({ shipment_line_id: lineKey, amount_azn: amount }));
}

/** The cost as add_import_cost / finalize_import_cost read it (amount in its currency; a duty split per line in AZN). */
export function costPayload(draft: ShipmentDraft, config: ImportsConfig, cost: CostLineDraft) {
  const duty = cost.splitMethod === "per_line_duty";
  return {
    cost_type: cost.costType,
    partner_id: cost.partnerId,
    description: cost.description,
    amount: duty ? computedCost(draft, config, cost)?.amountAzn ?? 0 : cost.amount,
    currency_code: duty ? "AZN" : cost.currencyCode,
    rate_to_azn: cost.currencyCode === "AZN" || duty ? 1 : cost.rateToAzn,
    vat_amount_azn: cost.vatAmountAzn,
    is_capitalized: cost.costType === "customs_vat" ? false : cost.isCapitalized,
    split_method: cost.splitMethod,
    // IMP-6: a duty typed from the declaration (its amount above is that duty, split by allocationsFor).
    amount_typed: duty && cost.amountTyped === true,
    is_estimate: cost.isEstimate,
    allocations: allocationsFor(draft, config, cost),
  };
}

/** Cost + VAT in AZN, what is paid at once or owed. */
export function costTotalAzn(cost: Pick<CostLineDraft, "amount" | "currencyCode" | "rateToAzn" | "vatAmountAzn">): number {
  const rate = cost.currencyCode === "AZN" ? 1 : cost.rateToAzn;
  return round2(round2(cost.amount * rate) + cost.vatAmountAzn);
}

// ── Database errors ─────────────────────────────────────────────────────────

/** The posting functions raise "imports_<code>: <text>"; the text is Azerbaijani detail. */
export function parsePostingError(message: string | null | undefined): { code: string | null; detail: string } {
  const text = String(message ?? "");
  const m = /imports_([a-z_]+):\s*([\s\S]*)$/.exec(text);
  if (m) return { code: m[1], detail: m[2].trim() };
  // LOT-2: lot checks of a receipt (lot_split_sum, lot_batch_required, ...).
  const lot = /\b(lot_[a-z_]+):\s*([\s\S]*)$/.exec(text);
  if (lot) return { code: lot[1], detail: lot[2].trim() };
  if (/bağlı maliyyə dövrünə/.test(text)) return { code: "period_closed", detail: text };
  if (/balansı kifayət etmir/.test(text)) return { code: "insufficient_balance", detail: text };
  return { code: null, detail: text };
}

export const POSTING_ERROR_CODES = [
  "lot_split_sum",
  "lot_batch_required",
  "lot_exp_required",
  "lot_dates_invalid",
  "lot_no_taken",
  "lot_no_duplicate",
  "forbidden",
  "not_found",
  "not_draft",
  "supplier_required",
  "no_lines",
  "allocation_stale",
  "allocation_mismatch",
  "cost_partner_required",
  "cannot_receive",
  "receipt_empty",
  "line_not_found",
  "over_receipt",
  "whole_sheets",
  "warehouse_required",
  "date_before_confirm",
  "closed",
  "cannot_post",
  "not_estimate",
  "below_paid",
  "refund_not_supported",
  "splits_mismatch",
  "cannot_pay",
  "payment_before_document",
  "splits_required",
  "invalid_split",
  "overpay",
  "insufficient_balance",
  "account_not_found",
  "cannot_close",
  "estimates_open",
  "transit_not_zero",
  "not_closed",
  "reason_required",
  "cannot_cancel",
  "stock_consumed",
  "period_closed",
  "invalid_amount",
  "fx_required",
  "prepayment_exceeds",
  "prepay_draft_only",
  "delete_draft_only",
  "delete_has_postings",
] as const;

/** A new pay split row. */
export function newSplit(accountId: string | null = null, amount: number | null = null): PaySplit {
  return { key: newRowKey("c"), accountId, amount };
}
