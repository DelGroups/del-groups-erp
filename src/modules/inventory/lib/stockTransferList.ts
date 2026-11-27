/** STK-1: pure helpers of the stock transfer list and document page. */

export interface TransferListItem {
  referenceNumber: string;
  transferDate: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  status: "pending" | "completed" | "cancelled";
  notes: string | null;
  productText: string;
  createdBy: string | null;
  totalQuantity: number;
}

export interface TransferListFilter {
  search: string;
  status: "all" | "completed" | "cancelled";
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  createdBy: string | null;
  from: string | null;
  to: string | null;
}

export const EMPTY_TRANSFER_FILTER: TransferListFilter = { search: "", status: "all", fromWarehouseId: null, toWarehouseId: null, createdBy: null, from: null, to: null };

/** Rows that match: number, product code / name or note; warehouses; status; who; dates. */
export function filterStockTransfers<R extends TransferListItem>(rows: readonly R[], f: TransferListFilter): R[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (f.status === "all" || r.status === f.status) &&
      (!f.fromWarehouseId || r.fromWarehouseId === f.fromWarehouseId) &&
      (!f.toWarehouseId || r.toWarehouseId === f.toWarehouseId) &&
      (!f.createdBy || r.createdBy === f.createdBy) &&
      (!f.from || r.transferDate >= f.from) &&
      (!f.to || r.transferDate <= f.to) &&
      (!q || r.referenceNumber.toLowerCase().includes(q) || r.productText.toLowerCase().includes(q) || (r.notes ?? "").toLowerCase().includes(q)),
  );
}

/** Documents and quantity of the completed transfers among the rows (cancelled ones moved nothing). */
export function stockTransferTotals(rows: readonly TransferListItem[]): { count: number; quantity: number } {
  return rows.reduce(
    (acc, r) => (r.status === "completed" ? { count: acc.count + 1, quantity: Math.round((acc.quantity + r.totalQuantity) * 1000) / 1000 } : acc),
    { count: 0, quantity: 0 },
  );
}

export function stockTransferHref(id: string): string {
  return `/inventory/transfers/${id}`;
}
