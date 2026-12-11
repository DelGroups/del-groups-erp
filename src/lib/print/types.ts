import type { SaleItem } from "@/types/database.types";

export type PrintMode = "official" | "unofficial";

export type InvoiceLineKind = "dimensional" | "accessory" | "service" | "standard";

export interface InvoicePrintLine {
  kind: InvoiceLineKind;
  productCode: string;
  productName: string;
  saleTypeLabel?: string | null;
  lengthM?: number | null;
  pieceCount?: number | null;
  totalMeterage?: number | null;
  packaging?: string | null;
  description?: string | null;
  quantity: number;
  unit: string;
  unitPrice: number;
  lineTotal: number;
  /** LOT-3: lot numbers printed under the line (setting lot_tracking.print_on_invoice). */
  lotNumbers?: string[] | null;
  /** KIT-UI: a kit's components, printed under the line ("ARN-AG Aren Ağ oturacaq: 3 Ədəd"). */
  kitParts?: string[] | null;
}

export interface InvoicePrintData {
  docNo: string;
  docDate: string;
  customerName: string;
  sellerName: string;
  warehouseName: string;
  paymentStatus: "paid" | "partial" | "debt";
  subtotal: number;
  discountTotal: number;
  additionalExpenses: number;
  vatTotal: number;
  grandTotal: number;
  paidAmount: number;
  remainingBalance: number;
  currency: string;
  /** CUR-4: for a foreign-currency invoice, its total in AZN and the rate (AZN per unit). */
  aznTotal?: number | null;
  exchangeRate?: number | null;
  lines: InvoicePrintLine[];
  notes?: string | null;
  variant?: "standard" | "polywood" | "consignment";
  isOfficial?: boolean;
  /**
   * VAT-U3 (VAT_UNIFIED): one invoice print with the company block and net / VAT / total, no
   * official/unofficial choice. Set by useInvoicePrint when the flag is on.
   */
  vatUnified?: boolean;
  /** The invoice's top VAT rate (sales.vat_rate), shown as "ƏDV (18%)". */
  vatRate?: number | null;
  /** Why the invoice carries less VAT than the company rate (sales.vat_override_reason). */
  vatReason?: string | null;
  /** VAT-U4: the linked contract (sales.contract_id); the print looks its number up when contractRef is not given. */
  contractId?: string | null;
  /** VAT-U4: the contract as printed ("MQ-2026-001 · 04.12.2026"); null: none. */
  contractRef?: string | null;
}

export interface CompanyBranding {
  companyName: string;
  logoUrl: string | null;
  voen: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  bankName: string | null;
  iban: string | null;
}

/** Empty branding; the real values come from useCompanyBranding (Settings → Company). */
export const DEFAULT_COMPANY_BRANDING: CompanyBranding = {
  companyName: "",
  logoUrl: null,
  voen: null,
  address: null,
  phone: null,
  email: null,
  bankName: null,
  iban: null,
};

export type SaleItemWithMeta = SaleItem & {
  sale_item_type?: SaleItem["sale_item_type"];
  piece_count?: number | null;
  polywood_sale_mode?: string | null;
  polywood_length_m?: number | null;
};
