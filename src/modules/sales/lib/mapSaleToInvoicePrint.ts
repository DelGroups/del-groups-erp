import type { SaleRecord } from "./fetchSales";
import { getSaleRemaining } from "./fetchSales";
import { documentCurrency, documentTotalFc, totalFromAzn } from "@/lib/currency/documentCurrency";
import type { SaleKitPart } from "@/types/database.types";
import { clientT } from "@/i18n/client";
import type { InvoiceLineKind, InvoicePrintData, InvoicePrintLine, SaleItemWithMeta } from "@/lib/print/types";

function inferLineKind(item: SaleItemWithMeta): InvoiceLineKind {
  if (item.sale_item_type === "service") return "service";
  if (item.sale_item_type === "dimensional") return "dimensional";
  if (item.sale_item_type === "accessory") return "accessory";
  if (item.polywood_sale_mode === "full_sheet" || item.polywood_sale_mode === "linear_m") {
    return "dimensional";
  }
  return "standard";
}

function mapDimensionalLine(item: SaleItemWithMeta): Partial<InvoicePrintLine> {
  const mode = item.polywood_sale_mode;
  const isFullSheet = mode === "full_sheet";
  const lengthM = item.polywood_length_m ?? (isFullSheet ? null : item.quantity);
  const pieceCount = item.piece_count ?? 1;

  return {
    saleTypeLabel: isFullSheet ? "Tam" : "Kəsim",
    lengthM: isFullSheet ? null : lengthM,
    pieceCount: isFullSheet ? item.quantity : pieceCount,
    totalMeterage: isFullSheet ? null : Number(item.quantity) || 0,
  };
}

function kitPartText(part: SaleKitPart): string {
  const qty = Math.round(part.total * 1000) / 1000;
  return `${[part.code, part.name].filter(Boolean).join(" ")}: ${qty} ${part.unit}`.trim();
}

function mapLine(item: SaleItemWithMeta, index: number): InvoicePrintLine {
  const kind = inferLineKind(item);
  const base: InvoicePrintLine = {
    kind,
    productCode: item.product_code || "",
    productName: item.product_name || "-",
    quantity: Number(item.quantity) || 0,
    unit: item.unit || "Ədəd",
    unitPrice: Number(item.unit_price) || 0,
    lineTotal: Number(item.total) || 0,
    ...(item.kit_parts?.length ? { kitParts: item.kit_parts.map(kitPartText) } : {}),
  };

  if (kind === "dimensional") {
    return { ...base, ...mapDimensionalLine(item) };
  }

  if (kind === "service") {
    return {
      ...base,
      description: item.extra_info || item.product_name || null,
    };
  }

  return {
    ...base,
    packaging: item.unit || "Ədəd",
  };
}

function resolvePaymentStatus(
  sale: Pick<SaleRecord, "total_amount" | "paid_amount" | "remaining_balance">
): InvoicePrintData["paymentStatus"] {
  const remaining = getSaleRemaining(sale);
  const paid = Number(sale.paid_amount) || 0;
  if (remaining <= 0.009) return "paid";
  if (paid > 0) return "partial";
  return "debt";
}

function detectVariant(items: SaleItemWithMeta[]): InvoicePrintData["variant"] {
  if (items.some((item) => inferLineKind(item) === "dimensional")) return "polywood";
  return "standard";
}

export function mapSaleToInvoicePrint(
  sale: SaleRecord,
  options?: {
    variant?: InvoicePrintData["variant"];
    additionalExpenses?: number;
    /** LOT-3: the lot numbers of a line (by sale_items.id), printed under it when given. */
    lotNumbers?: (lineId: string, productId: string) => string[];
  }
): InvoicePrintData {
  const items = (sale.items ?? []) as SaleItemWithMeta[];
  const remaining = getSaleRemaining(sale);
  // CUR-4: a foreign-currency invoice prints in its currency, with the AZN total under it.
  const doc = documentCurrency(sale);
  const fc = (azn: number) => (doc.foreign ? totalFromAzn(azn, doc.rate) : azn);
  const total = Number(sale.total_amount) || 0;
  const paid = Number(sale.paid_amount) || 0;
  const grandTotal = documentTotalFc(sale, total) ?? total;

  return {
    docNo: sale.doc_no || "-",
    docDate: sale.doc_date || "-",
    customerName: sale.customer_name || clientT("common.anonymousCustomer"),
    sellerName: sale.issued_by_name || sale.seller_name || "-",
    warehouseName: sale.warehouse_name || "-",
    paymentStatus: resolvePaymentStatus(sale),
    subtotal: fc(Number(sale.subtotal) || 0),
    discountTotal: fc(Number(sale.discount_total) || 0),
    additionalExpenses: fc(options?.additionalExpenses ?? 0),
    vatTotal: fc(Number(sale.vat_total) || 0),
    grandTotal,
    paidAmount: fc(paid),
    remainingBalance: doc.foreign && paid === 0 && remaining > 0 ? grandTotal : fc(remaining),
    currency: doc.currency,
    ...(doc.foreign ? { aznTotal: total, exchangeRate: doc.rate } : {}),
    lines: items.map((item, index) => {
      const line = mapLine(item, index);
      const lots = options?.lotNumbers?.(item.id, item.product_id) ?? [];
      return lots.length ? { ...line, lotNumbers: lots } : line;
    }),
    notes: sale.note,
    variant: options?.variant ?? detectVariant(items),
    isOfficial: sale.is_official === true,
    vatRate: sale.vat_rate != null ? Number(sale.vat_rate) || 0 : null,
    vatReason: sale.vat_override_reason ?? null,
    contractId: sale.contract_id ?? null,
  };
}
