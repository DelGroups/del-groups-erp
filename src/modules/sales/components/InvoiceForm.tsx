"use client";

import { companyToday } from "@/lib/dates/today";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { payableAccounts } from "@/lib/currency/rates";
import { convertLinePrice, inDocumentCurrency, withDocumentCurrency } from "@/lib/currency/documentCurrency";
import { supabase } from "@/lib/supabase";
import {
  calcCurrencyBreakdown,
  calcDiscountTotal,
  calcLineTotal,
  calcSaleTotals,
  calcSubtotal,
  canDelegateInvoiceIssuer,
  createEmptySaleItem,
  type Customer,
  type DiscountType,
  type InvoiceCurrency,
  type PriceTier,
  type SaleInsert,
  type SaleItem,
  type SalePayment,
  type Product as DbProduct,
} from "@/types/database.types";
import { useAuth } from "@/components/auth/AuthProvider";
import { submitSale, type SaleSavedHook } from "../lib/submitSale";
import {
  addScannedLine,
  applySaleLinePatch,
  duplicateSaleLine,
  isPolywoodMeterLine,
  isPolywoodProductRow,
  saleCurrencyPatch,
  salePriceTierPatch,
  saleQuantityBlurPatch,
  saleMetricHint,
  saleQuantityPatch,
  saleLineBaseQuantity,
  saleLineBaseUnit,
  saleLineMetres,
  saleSheetAvailable,
  saleSheetUnitPatch,
} from "../lib/saleLineEdits";
import {
  normalizeSaleItemProductId,
  validateSaleItemsHaveProductIds,
} from "@/lib/sales/saleItemProductId";
import {
  collectSaleSubmitPreflightIssues,
  getSaleLineStockWarning,
  preflightMessage,
  validatePaymentRowsRequireAccount,
  validatePaymentsNotExceedTotal,
  validateSaleInvoiceLines,
} from "@/lib/forms/documentPreflight";
import { fetchSaleStockAction } from "@/lib/actions/saleStock";
import { formatStockQty, saleAvailable, saleShortageMessage, saleStockShortages, type SaleStockShortage } from "@/lib/sales/saleStock";
import { useSaleStock } from "../hooks/useSaleStock";
import { KitBuilderDrawer } from "./KitBuilderDrawer";
import { SaleShortageBox } from "./SaleShortageBox";
import { createSaleKitsAction, discardSaleKitsAction } from "@/lib/actions/saleKits";
import { kitParts, newKitProduct, type PendingKit } from "@/lib/sales/saleKits";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { cn } from "@/lib/cn";
import DocumentAdditionalExpensesSection from "@/components/documents/DocumentAdditionalExpensesSection";
import {
  DocumentFooter,
  DocumentFooterMain,
  DocumentFooterTotals,
} from "@/components/documents/DocumentFooter";
import {
  parseDocumentAdditionalExpenses,
  sumDocumentAdditionalExpenses,
  validateDocumentAdditionalExpenses,
  type DocumentAdditionalExpense,
} from "@/lib/forms/documentExpenses";
import SalesDocumentStatusBadge from "./SalesDocumentStatusBadge";
import { InvoicePrintSystem, useInvoicePrintSystem } from "@/components/print/InvoicePrintSystem";
import { mapSaleToInvoicePrint } from "../lib/mapSaleToInvoicePrint";
import { fetchSaleById, type SaleRecord } from "../lib/fetchSales";
import { fetchPartnerNetBalance } from "@/lib/partners/fetchPartners";
import {
  isSalesDraft,
  isSalesPosted,
  type SalesDocumentStatus,
  type SalesPaymentType,
} from "@/lib/invoices/invoiceStatus";
import BarcodeScanField from "@/components/documents/BarcodeScanField";
import ResponsiblePersonField from "@/components/documents/ResponsiblePersonField";
import { useResponsiblePerson } from "@/hooks/useResponsiblePerson";
import { resolveIssuedByProfileId } from "../lib/invoiceIssuer";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { useI18n } from "@/i18n/I18nProvider";
import { DuplicateCandidatesPanel, useDuplicateCandidates } from "@/components/duplicates/DuplicateWarning";
import type { DuplicateCandidate } from "@/lib/duplicates/duplicateCandidates";
import { fetchProductByBarcode, findProductByBarcodeInList } from "@/lib/products/barcode";
import { POLYWOOD_INVENTORY_MODE, POLYWOOD_WAREHOUSE_TYPE } from "@/lib/polywood/constants";
import OfficialTransactionSection from "@/components/finance/OfficialTransactionSection";
import InvoiceContractField from "@/components/finance/InvoiceContractField";
import { contractRefText } from "@/lib/finance/contractRef";
import OfficialTotalsBreakdown from "@/components/finance/OfficialTotalsBreakdown";
import OfficialPaymentSplitBanner from "@/components/finance/OfficialPaymentSplitBanner";
import { buildOfficialPaymentAccountPatch, formatTreasuryAccountLabel } from "@/lib/finance/officialPaymentAutoFill";
import {
  buildOfficialDocumentFields,
  type OfficialTransactionState,
} from "@/lib/finance/officialTransaction";
import { calcOfficialTransactionTotals, type VatMode } from "@/lib/finance/vatEngine";
import {
  calcGlobalDiscountAmount,
  type GlobalDiscountMode,
} from "@/lib/finance/invoiceDiscounts";
import { useTaxPayrollConfig } from "@/hooks/useTaxPayrollConfig";
import { defaultVatMode, vatRateToNumber } from "@/lib/tax/payrollConfig";
import {
  filterLegalCustomers,
  hasValidVoen,
  isLegalEntity,
  isLegalEntityWithVoen,
} from "@/lib/customers/entityType";
import { useVatUnified } from "@/components/invoices/VatUnifiedFlag";
import VatUnifiedSummary from "@/components/invoices/VatUnifiedSummary";
import { AznEquivalent, DocumentCurrencyFields } from "@/components/invoices/DocumentCurrencyFields";
import { DocumentCostCenterFields, useCostCenterPicker, useCostCentersFlag } from "@/modules/accounting";
import { ccRequiredError } from "@/lib/accounting/costCenters";
import { useDocumentCurrency } from "@/components/invoices/useDocumentCurrency";
import VatReasonDialog from "@/components/invoices/VatReasonDialog";
import {
  calcVatInclusiveTotals,
  calcVatUnifiedTotals,
  hasReducedVat,
  savedInvoiceVatRate,
  linesForVatSwitch,
  linesFromSavedVatInclusive,
  unsettleVatInLine,
  savedPricesIncludeVat,
  settleVatInLine,
  typedNetPricePatch,
  vatInclusiveForSave,
  type VatInMark,
  vatUnifiedProblem,
  withInvoiceVatRate,
} from "@/lib/finance/vatUnified";
import type { PolywoodPiece } from "@/lib/polywood/types";
import {
  buildInventorySummary,
  fetchAvailablePolywoodPieces,
  fetchPolywoodInventorySummary,
} from "@/lib/polywood/inventory";
import { cutSource, evaluateSmartCut, formatPieceBreakdown } from "@/lib/polywood/smartCut";
import MetricLinePriceHint from "@/components/polywood/MetricLinePriceHint";
import PolywoodCutConfirmModal, {
  type PolywoodCutConfirmState,
} from "@/components/polywood/PolywoodCutConfirmModal";
import {
  fetchProductAvailableStockAction,
} from "@/lib/actions/productBom";
import { InvoiceNewProductButton, useInvoiceNewProductAllowed } from "@/components/invoices/InvoiceNewProductButton";
import { createdProductTarget, isEmptySaleLine } from "@/lib/invoices/newProduct";
import type { LookupHint, LookupRecord } from "@/components/lookups";
import { ensurePolywoodWarehouseAction } from "@/lib/actions/polywood";
import { createEmptySaleItems } from "@/lib/forms/invoiceDefaults";
import InvoiceCutPieceModal, {
  type InvoiceCutPieceResult,
  type CutPieceInitial,
} from "@/components/invoices/InvoiceCutPieceModal";
import {
  defaultInvoiceUnitForProduct,
  getProductSaleUnitOptions,
  isDimensionalInvoiceProduct,
  resolveInvoiceLineUnitPrice,
} from "../lib/resolveInvoiceLinePrice";
import { productCode } from "@/lib/products/productOptionLabel";
import { unitFactor, unitStockQuantity, unitsOf, approxQuantity, baseUnit, extraUnit, weightFarOff, weightTolerance } from "@/lib/products/productUnits";
import { useProductUnits } from "@/lib/products/productUnitsData";
import ProductCombobox from "@/components/products/ProductCombobox";
import { EntityLookup, mergeRecord } from "@/components/lookups";
import { useDocumentDateChange } from "@/components/documents/DocumentDateChange";
import { onlyDateChanged } from "@/lib/documents/dateChange";
import { Button as DsButton, Combobox, DateField, SegmentedControl, useUiStandard } from "@/design-system/components";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { plainPlaceholder } from "@/lib/ui/plainPlaceholder";
import { reorderByKeys } from "@/components/line-grid";
import { SalesLinesGrid } from "./SalesLinesGrid";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { cutModeOf, fullUnitName, measureUnit } from "@/lib/pieces/cutProduct";
import { cutUnitsOf } from "@/lib/pieces/cutUnits";
import { findPieceWarehouse } from "@/lib/pieces/pieceWarehouse";
import { cutChoices, cutPlanText, offStep, pieceSizes, planSaleCuts } from "../lib/saleCuts";
import { DeliveryActButton } from "@/components/deliveryAct/DeliveryActButton";
import { useAssistantWatch, useSavedDocumentWatch } from "@/components/assistant/useAssistantWatch";
import { draftFromForm, formLinePatch } from "@/lib/assistant/watch/formDraft";
import Button from "@/components/ui/button";
import AmendPostedDialog from "@/components/documents/AmendPostedDialog";
import { isBackdatedDocument, todayLocalDate } from "@/lib/forms/paymentDate";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormActionsBar } from "@/components/ui/form-sticky-actions";
import { ResizableTh } from "@/components/ui/table";
import { useTableResize, type TableColumnSpecs } from "@/hooks/useTableResize";
import {
  formControlClass,
  formLabelClass,
  formTableCompactControlClass,
  formTableCompactSelectClass,
  formTableInputClass,
  formTextareaClass,
} from "@/components/ui/form-field-styles";
import {
  Building2,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  AlertTriangle,
  FileText,
  Plus,
  Printer,
  Scissors,
  Trash2,
  Truck,
  User,
  UserPlus,
  X,
} from "lucide-react";

function InvoiceDetailCard({
  isPageLayout,
  children,
  className,
}: {
  isPageLayout: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return isPageLayout ? (
    <Card className={cn("space-y-2 text-sm", className)}>{children}</Card>
  ) : (
    <div className={cn("app-card space-y-2 p-4 text-xs", className)}>{children}</div>
  );
}

export interface InvoicePageHeader {
  title: string;
  docNo: string;
  status: React.ReactNode;
  actions: React.ReactNode;
}

export interface InvoiceFormProps {
  /** UI_UNIFIED: the page draws the one header (title, number, status, buttons) around the form. */
  renderPage?: (header: InvoicePageHeader, form: React.ReactNode) => React.ReactNode;
  isOpen: boolean;
  onClose?: () => void;
  onSuccess?: () => void;
  defaultType?: "sale" | "purchase" | "consignment";
  invoiceMode?: "standard" | "polywood";
  layoutMode?: "modal" | "page";
  draftId?: string | null;
  onDraftSaved?: (saleId: string, docNo: string) => void;
  /** Run after a sale is saved (see SaleSavedHook); commissions records its commission here. */
  afterSaleSaved?: SaleSavedHook;
  /** Opened from a list's "Edit" on a posted invoice: ask an admin for the reason right away (fix F1). */
  amendOnOpen?: boolean;
}

interface Employee {
  id: string;
  full_name?: string;
  name?: string;
}

interface Warehouse {
  id: string;
  name: string;
  warehouse_type?: string | null;
}

type Product = DbProduct;

function isPolywoodWarehouseRow(warehouseId: string, warehouses: Warehouse[]): boolean {
  const wh = warehouses.find((w) => w?.id === warehouseId);
  return (wh?.warehouse_type ?? "general") === POLYWOOD_WAREHOUSE_TYPE;
}

function findPolywoodWarehouse(warehouses: Warehouse[]): Warehouse | undefined {
  return warehouses.find((warehouse) => warehouse.warehouse_type === POLYWOOD_WAREHOUSE_TYPE);
}

function filterProductsForWarehouse(
  products: Product[],
  warehouseId: string,
  warehouses: Warehouse[]
): Product[] {
  if (!warehouseId) return products;

  // A Polywood warehouse row only holds dimensional stock, so narrow it.
  if (isPolywoodWarehouseRow(warehouseId, warehouses)) {
    return products.filter((product) => isPolywoodProductRow(product));
  }

  // A normal warehouse row shows the WHOLE catalogue. Dimensional products were
  // hidden here, which made roughly two thirds of the catalogue unreachable from
  // the sales invoice: searching a real code such as PW-301-M answered "product
  // not found". Selecting one is safe because handleProductSelect already moves
  // the row onto the Polywood warehouse.
  return products;
}

interface Account {
  id: string;
  name: string;
  type?: string;
  is_vat_account?: boolean | null;
}

function customerLabel(c: Customer, t: (key: string) => string) {
  return c.full_name || c.name || t("invoice.anonymousCustomer");
}

function employeeLabel(e: Employee, t: (key: string) => string) {
  return e.full_name || e.name || t("invoice.anonymousEmployee");
}

function productPrice(p: Product, tier?: PriceTier | null) {
  if (tier === "wholesale" && p.price_wholesale != null) return Number(p.price_wholesale) || 0;
  if (tier === "distributor" && p.price_distributor != null) return Number(p.price_distributor) || 0;
  return Number(p.sell_price) || 0;
}

function roundPrice(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolvePolywoodRowUnitPrice(
  prod: Product | null | undefined,
  row: Pick<
    SaleItem,
    "polywood_sale_mode" | "polywood_length_m" | "quantity" | "polywood_full_sheet_length_m"
  >
): number {
  if (!prod) return 0;
  const mode = (row.polywood_sale_mode || "linear_m") as "linear_m" | "full_sheet";
  const requestedM =
    mode === "full_sheet"
      ? Number(row.polywood_full_sheet_length_m) || Number(prod.full_sheet_length_m) || 4
      : Number(row.polywood_length_m ?? row.quantity) || 0;
  if (requestedM <= 0) {
    return roundPrice(productPrice(prod));
  }
  return resolveInvoiceLineUnitPrice(prod, {
    unit: mode === "full_sheet" ? "Vərəq" : "Metr",
    quantity: requestedM,
    polywood_sale_mode: mode,
    polywood_length_m: requestedM,
    polywood_full_sheet_length_m: row.polywood_full_sheet_length_m,
  });
}

const INVOICE_CARD = "app-card flex h-full flex-col rounded-xl p-4 text-xs";
const INVOICE_LABEL = formLabelClass;
const INVOICE_INPUT = formControlClass;
const INVOICE_TABLE_INPUT = formTableInputClass;
const INVOICE_TEXTAREA = formTextareaClass;

/**
 * Column layout for the Sales invoice line-item grid — user-resizable via
 * `useTableResize`. Product name and notes are fluid (`grow`) and soak up all
 * spare width; every other column is sized to fit its inline controls
 * (content + 32px cell padding) and never stretches.
 */
const SALES_GRID_COLUMNS: TableColumnSpecs = {
  select: { width: 40, minWidth: 36, maxWidth: 60 },
  idx: { width: 44, minWidth: 36, maxWidth: 70 },
  product: { width: 280, minWidth: 260, maxWidth: 1200, grow: 2 },
  warehouse: { width: 130, minWidth: 100, maxWidth: 280 },
  quantity: { width: 90, minWidth: 70, maxWidth: 180 },
  unit: { width: 110, minWidth: 80, maxWidth: 220 },
  price: { width: 320, minWidth: 316, maxWidth: 520 },
  discount: { width: 150, minWidth: 140, maxWidth: 280 },
  vat: { width: 96, minWidth: 80, maxWidth: 160 },
  info: { width: 160, minWidth: 100, maxWidth: 900, grow: 1 },
  total: { width: 110, minWidth: 80, maxWidth: 240 },
  actions: { width: 56, minWidth: 50, maxWidth: 100 },
};
const SALES_GRID_POLYWOOD_HIDDEN = ["warehouse", "unit"] as const;
/** VAT-U1: the line VAT column exists only while VAT_UNIFIED is on. */
const SALES_GRID_NO_VAT = ["vat"] as const;
const SALES_GRID_POLYWOOD_NO_VAT = [...SALES_GRID_POLYWOOD_HIDDEN, ...SALES_GRID_NO_VAT] as const;

function ItemsSectionWrap({
  isPageLayout,
  children,
}: {
  isPageLayout: boolean;
  children: React.ReactNode;
}) {
  if (isPageLayout) {
    return (
      <Card padding={false} className="w-full overflow-visible border border-[color:var(--gt-border-color)]">
        {children}
      </Card>
    );
  }
  return <div className="app-table-wrap w-full overflow-visible">{children}</div>;
}

function BottomTabsWrap({
  isPageLayout,
  children,
}: {
  isPageLayout: boolean;
  children: React.ReactNode;
}) {
  if (isPageLayout) {
    return <Card className="flex w-full flex-col gap-3">{children}</Card>;
  }
  return <div className="flex w-full flex-col gap-3">{children}</div>;
}

const NO_SHORTAGES: readonly SaleStockShortage[] = [];

type InvoiceBottomTab = "delivery" | "expenses" | "notes" | "payments";

/** A line with its total redone (VAT-INCL-1). */
const saleLineWithTotal = (row: SaleItem): SaleItem => applySaleLinePatch(row, {});

export default function UniversalInvoiceForm({
  renderPage,
  isOpen,
  onClose,
  onSuccess,
  invoiceMode = "standard",
  layoutMode = "modal",
  draftId = null,
  onDraftSaved,
  afterSaleSaved,
  amendOnOpen = false,
}: InvoiceFormProps) {
  const [docNo, setDocNo] = useState("");
  const [docDate, setDocDate] = useState(companyToday());

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [issuerProfiles, setIssuerProfiles] = useState<
    Array<{ id: string; employee_id: string | null; is_active: boolean | null }>
  >([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [productRows, setProducts] = useState<Product[]>([]);
  // PRODUCT-UNITS: the units each product is sold in.
  const unitsMap = useProductUnits();
  const piecesGeneral = usePiecesGeneral();
  // UNITS-CUT: a product cut by length also has its own units (1 Rulon = 100 m).
  const products = useMemo(() => (unitsMap ? productRows.map((p) => ({ ...p, units: unitsOf(p, unitsMap), cut_units: cutUnitsOf(p, unitsMap) })) : productRows), [productRows, unitsMap]);

  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [selectedSellerId, setSelectedSellerId] = useState("");
  const [sellerName, setSellerName] = useState("");

  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryType, setDeliveryType] = useState<"paid" | "free">("free");
  const [deliveryFee, setDeliveryFee] = useState(0);
  const [notes, setNotes] = useState("");
  const [savedSaleId, setSavedSaleId] = useState<string | null>(null);
  /** AST-5: the invoice just posted from this form (the assistant checks it for guard findings for a while). */
  const [justPostedId, setJustPostedId] = useState<string | null>(null);
  const [documentStatus, setDocumentStatus] = useState<SalesDocumentStatus>("draft");
  // CC-2 (COST_CENTERS): header Şöbə (default: the first line's warehouse, editable) and Layihə.
  const costCenters = useCostCentersFlag();
  const ccPicker = useCostCenterPicker();
  const [ccDims, setCcDims] = useState<{ departmentId: string | null; projectId: string | null; touched: boolean }>({
    departmentId: null,
    projectId: null,
    touched: false,
  });
  const [paymentType, setPaymentType] = useState<SalesPaymentType>("cash");
  const [dueDate, setDueDate] = useState("");
  const [creditLimit, setCreditLimit] = useState(0);
  const [openReceivables, setOpenReceivables] = useState(0);
  const [bottomTab, setBottomTab] = useState<InvoiceBottomTab>("delivery");

  const [additionalExpenses, setAdditionalExpenses] = useState<DocumentAdditionalExpense[]>([]);
  const [showAddCustomer, setShowAddCustomer] = useState(false);
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [newCustomerData, setNewCustomerData] = useState({
    full_name: "",
    phone: "",
    company_name: "",
    address: "",
    voen: "",
  });

  const [items, setItems] = useState<SaleItem[]>(() => createEmptySaleItems(5));
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [payments, setPayments] = useState<SalePayment[]>([
    { id: "1", account_id: "", method: "Nəğd", amount: 0 },
  ]);
  const [saving, setSaving] = useState(false);
  // KIT-UI: kits built on this invoice; their products are made when it is saved.
  const [newKits, setNewKits] = useState<PendingKit[]>([]);
  const [kitBuilder, setKitBuilder] = useState<{ rowId: string; kit: PendingKit | null } | null>(null);
  const [cutConfirmState, setCutConfirmState] = useState<PolywoodCutConfirmState | null>(null);
  const [cutPieceModal, setCutPieceModal] = useState<{
    rowId: string;
    productId: string;
    warehouseId: string;
    productName: string;
    defaultWidthM: number;
    mode?: "area";
    areaOnly?: boolean;
  } | null>(null);
  const [isOfficialChoice, setIsOfficial] = useState(false);
  const [vatMode, setVatMode] = useState<VatMode>("none");
  const [globalDiscountMode, setGlobalDiscountMode] = useState<GlobalDiscountMode>("percent");
  const [globalDiscountValue, setGlobalDiscountValue] = useState(0);
  const [contractId, setContractId] = useState<string | null>(null);
  // VAT-U4: the picked contract as printed; null until one is picked here (the print then looks it up).
  const [contractRef, setContractRef] = useState<string | null>(null);
  const handleContractChange = useCallback((id: string | null, contract: { contract_number?: string | null; contract_date?: string | null } | null) => {
    setContractId(id);
    setContractRef(contract ? contractRefText(contract) : null);
  }, []);
  const [voenVerification, setVoenVerification] = useState("");
  const { message: toastMessage, variant: toastVariant, showError: showToastError, showSuccess: showToastSuccess } = useToast();
  const invoicePrint = useInvoicePrintSystem();
  const { can, profile } = useAuth();
  // Fix F1: only admins (or a role granted it) change a posted invoice; the database checks it too.
  const mayEditPosted = can("can_edit_posted_sales");
  const [amendDialogOpen, setAmendDialogOpen] = useState(false);
  /** Reason of the admin change in progress; null = not amending. */
  const [amendReason, setAmendReason] = useState<string | null>(null);
  /** DATE-1: what the invoice was when the amendment started (fingerprint and date). */
  const [amendBaseline, setAmendBaseline] = useState<{ fp: string; date: string } | null>(null);
  const { t, locale } = useI18n();
  // UI_UNIFIED: own date fields and pickers, plain placeholders, one button style.
  const unified = useUiUnified();
  const placeholder = (text: string) => (unified ? plainPlaceholder(text) : text);
  // UI_STANDARD (UI-2 lookups): customer and payment accounts through EntityLookup.
  const uiStandard = useUiStandard();
  const { config: taxConfig } = useTaxPayrollConfig();
  const defaultVatRate = vatRateToNumber(taxConfig.default_vat_rate);
  // VAT_UNIFIED (VAT-U1): no official/unofficial invoice; every line carries the company VAT inside its price,
  // a user with can_change_vat may set it to 0 with a reason (never for a legal-entity buyer).
  const vatUnified = useVatUnified(defaultVatRate);
  const unifiedVat = vatUnified.on;
  const isOfficial = !unifiedVat && isOfficialChoice;
  /** Why lines go without VAT (sales.vat_override_reason). */
  const [vatReason, setVatReason] = useState<string | null>(null);
  /** VAT-U5: the invoice's one VAT rate (null = the company rate) and whether prices include VAT (null = company default). */
  const [invoiceVatChoice, setInvoiceVatChoice] = useState<number | null>(null);
  const [pricesIncludeChoice, setPricesIncludeChoice] = useState<boolean | null>(null);
  const invoiceVatRate = invoiceVatChoice ?? vatUnified.rate;
  const pricesIncludeVat = pricesIncludeChoice ?? vatUnified.priceIncludesVat;
  // VAT-INCL-1: with "prices include VAT" on the lines hold net prices; off, the entered ones. Adjusted while
  // rendering (both directions return the same array when there is nothing to do), so every way a price gets
  // on a line ends up right.
  /** The same for a discount on the whole invoice in AZN. */
  const [globalVatIn, setGlobalVatIn] = useState<VatInMark | null>(null);
  // MULTI_CURRENCY (CUR-4): one currency and rate in the header, carried by every line.
  const doc = useDocumentCurrency(docDate, (factor, change) => {
    setItems((prev) => prev.map((row) => saleLineWithTotal(convertLinePrice(row, factor, change))));
    if (globalDiscountMode === "amount") {
      const next = convertLinePrice({ unit_price: globalDiscountValue, vat_in: globalVatIn }, factor, change);
      setGlobalDiscountValue(next.unit_price);
      setGlobalVatIn(next.vat_in ?? null);
    }
  });
  if (doc.on) {
    const nextItems = withDocumentCurrency(items, doc.currency, doc.factor);
    if (nextItems !== items) setItems(nextItems);
  }
  if (unifiedVat) {
    const nextItems = linesForVatSwitch(items, pricesIncludeVat, invoiceVatRate, saleLineWithTotal);
    if (nextItems !== items) setItems(nextItems);
    if (globalDiscountMode === "amount") {
      const discount = { quantity: 1, unit_price: globalDiscountValue, vat_in: globalVatIn };
      const next = pricesIncludeVat ? settleVatInLine(discount, invoiceVatRate) : unsettleVatInLine(discount);
      if (next !== discount) {
        setGlobalDiscountValue(Number(next.unit_price) || 0);
        setGlobalVatIn(next.vat_in ?? null);
      }
    }
  }
  /** A discount typed while the prices include VAT is net, like the prices. */
  const changeGlobalDiscount = (mode: GlobalDiscountMode, value: number) => {
    setGlobalDiscountMode(mode);
    setGlobalDiscountValue(value);
    setGlobalVatIn(
      unifiedVat && pricesIncludeVat && mode === "amount"
        ? { net: value, entered: null, disc: 0, discEntered: null, rate: invoiceVatRate }
        : null
    );
  };
  // An old invoice with a currency per line is read only (CUR-4).
  const canEditPosted = mayEditPosted && !doc.mixed;
  /** The reason dialog is open; apply runs once a reason is given. */
  const [vatReasonPrompt, setVatReasonPrompt] = useState<{ apply: () => void } | null>(null);
  const canSaveInvoice = can("can_create_invoice");
  const polywoodOnly = invoiceMode === "polywood";
  // INVOICE_TOOLS (INV-1): "New product" in the items header and in the product selector.
  const newProductAllowed = useInvoiceNewProductAllowed({ polywoodOnly });
  const {
    containerRef: gridContainerRef,
    tableProps: gridTableProps,
    columnProps: gridColumnProps,
  } = useTableResize(SALES_GRID_COLUMNS, {
    storageKey: "sales-invoice-grid-columns-v2",
    // VAT-U5: no per-line VAT column; the invoice rate sits in the totals box.
    hiddenKeys: polywoodOnly ? SALES_GRID_POLYWOOD_NO_VAT : SALES_GRID_NO_VAT,
  });

  const customerOptions = useMemo(
    () => (isOfficial ? filterLegalCustomers(customers) : customers),
    [customers, isOfficial]
  );

  useEffect(() => {
    // VAT-U1: each line keeps its own VAT; nothing to reset.
    if (!isOpen || unifiedVat) return;
    const nextRate = isOfficial && vatMode !== "none" ? defaultVatRate : 0;
    setItems((prev) =>
      prev.map((row) => (row.vat_rate === nextRate ? row : { ...row, vat_rate: nextRate }))
    );
  }, [isOpen, isOfficial, vatMode, defaultVatRate, unifiedVat]);

  // VAT-U1/U5: a legal-entity buyer always pays VAT: an invoice rate below the company rate goes back to it.
  const legalBuyer = unifiedVat && Boolean(selectedCustomer && isLegalEntity(selectedCustomer));
  // Adjusted while rendering (not in an effect) when the buyer turns legal or the rate arrives.
  const legalKey = legalBuyer ? `legal:${vatUnified.rate}` : "";
  const [legalSeen, setLegalSeen] = useState("");
  if (legalKey !== legalSeen) {
    setLegalSeen(legalKey);
    if (legalBuyer && vatUnified.rate > 0 && invoiceVatRate < vatUnified.rate) {
      setInvoiceVatChoice(null);
      setVatReason(null);
    }
  }

  useEffect(() => {
    if (!isOfficial || !selectedCustomerId) return;
    const current = customers.find((c) => c.id === selectedCustomerId);
    if (current && !isLegalEntityWithVoen(current)) {
      setSelectedCustomerId("");
      setSelectedCustomer(null);
      setContractId(null);
      setVoenVerification("");
    }
  }, [isOfficial, selectedCustomerId, customers]);

  const defaultWarehouse = warehouses[0];

  async function fetchInitialData() {
    if (polywoodOnly) {
      await ensurePolywoodWarehouseAction();
    }

    const [{ data: cust }, { data: emp }, { data: wh }, { data: acc }, { data: prod }, { data: prof }] =
      await Promise.all([
        supabase.from("customers").select("*").order("created_at", { ascending: false }),
        supabase.from("employees").select("*"),
        supabase.from("warehouses").select("*").order("created_at", { ascending: true }),
        supabase.from("accounts").select("*").order("created_at", { ascending: true }),
        supabase.from("products").select("*").order("name", { ascending: true }),
        supabase
          .from("profiles")
          .select("id, employee_id, is_active")
          .eq("is_active", true)
          .order("full_name"),
      ]);

    if (cust) setCustomers(cust as Customer[]);
    if (emp) setEmployees(emp);
    if (prof) setIssuerProfiles(prof);

    const allWarehouses = ((wh as Warehouse[]) || []).filter(Boolean);
    const warehouseRows = polywoodOnly
      ? allWarehouses.filter(
          (w) => (w.warehouse_type ?? "general") === POLYWOOD_WAREHOUSE_TYPE
        )
      : allWarehouses;
    // PIECES_GENERAL: the Polywood warehouse is an ordinary one.
    setWarehouses(piecesGeneral && !polywoodOnly ? warehouseRows.map((w) => ({ ...w, warehouse_type: "general" })) : warehouseRows);
    const firstWh = polywoodOnly
      ? warehouseRows[0]
      : warehouseRows.find(
          (w) => (w.warehouse_type ?? "general") !== POLYWOOD_WAREHOUSE_TYPE
        ) || warehouseRows[0];
    setItems(createEmptySaleItems(5, firstWh?.id || "", firstWh?.name || ""));
    setSelectedRowIds(new Set());

    const accountRows = payableAccounts(acc) as unknown as Account[];
    setAccounts(accountRows);
    if (accountRows[0]) {
      setPayments([
        {
          id: "1",
          account_id: accountRows[0].id,
          method: accountRows[0].name,
          amount: 0,
        },
      ]);
    }

    if (prod) {
      const productRows = prod as Product[];
      setProducts(
        polywoodOnly
          ? productRows.filter((item) => item.inventory_mode === POLYWOOD_INVENTORY_MODE)
          : productRows
      );
    }
  }

  async function assignPreviewDocNo() {
    const prefix = polywoodOnly ? "SPW" : "SS";
    const { data, error } = await supabase.rpc("peek_next_sales_doc_no", { p_prefix: prefix });
    if (!error && typeof data === "string" && data.trim()) {
      setDocNo(data);
      return;
    }
    setDocNo(`${prefix}-${new Date().getFullYear()}-.....`);
  }

  /** Loads a saved sale into the form; true when it is posted. */
  async function hydrateDraft(saleId: string): Promise<boolean> {
    const sale = await fetchSaleById(saleId);
    if (!sale) {
      showToastError(t("invoice.draftNotFound"));
      return false;
    }
    applySaleRecordToForm(sale);
    if (sale.customer_id) {
      const { data: customerRow } = await supabase
        .from("customers")
        .select("*")
        .eq("id", sale.customer_id)
        .maybeSingle();
      if (customerRow) setSelectedCustomer(customerRow as Customer);
      void loadCustomerCredit(sale.customer_id);
    }
    return isSalesPosted(sale.status);
  }

  const applySaleRecordToForm = (sale: SaleRecord) => {
    setSavedSaleId(sale.id);
    setDocNo(sale.doc_no || docNo);
    setDocDate(sale.doc_date || companyToday());
    setSelectedCustomerId(sale.customer_id || "");
    setDeliveryAddress(sale.delivery_address || "");
    setDeliveryType(sale.delivery_type === "paid" ? "paid" : "free");
    setDeliveryFee(Number(sale.delivery_fee) || 0);
    setNotes(sale.note || "");
    setDocumentStatus(isSalesDraft(sale.status) ? "draft" : isSalesPosted(sale.status) ? "posted" : "draft");
    {
      const dims = sale as unknown as { department_id?: string | null; project_id?: string | null };
      setCcDims({ departmentId: dims.department_id ?? null, projectId: dims.project_id ?? null, touched: Boolean(dims.department_id) });
    }
    setPaymentType(
      sale.payment_type === "credit" || sale.payment_type === "bank_transfer"
        ? sale.payment_type
        : "cash"
    );
    setDueDate(sale.due_date ? sale.due_date.slice(0, 10) : "");
    setAdditionalExpenses(parseDocumentAdditionalExpenses(sale.additional_expenses));
    doc.load(sale.items, sale.doc_date || companyToday());
    if (sale.items.length > 0) {
      setItems(unifiedVat ? linesFromSavedVatInclusive(sale.items, sale.vat_inclusive, Number(sale.vat_rate) || 0) : sale.items);
      setSelectedRowIds(new Set());
    }
    if (unifiedVat) {
      // VAT-U4: the invoice's contract (plain field, no official section).
      setContractId(sale.contract_id ?? null);
      setContractRef(null);
      setVatReason(sale.vat_override_reason ?? null);
      // VAT-U5: one rate per invoice. An invoice saved under VAT_UNIFIED (inclusive / exclusive) keeps its rate
      // (the header, else its highest line) and its price mode; one saved before it gets the company rate and
      // the company default.
      const unifiedBefore = sale.vat_mode === "inclusive" || sale.vat_mode === "exclusive" || Boolean(sale.vat_override_reason) || Boolean(sale.vat_inclusive);
      setInvoiceVatChoice(
        unifiedBefore
          ? savedInvoiceVatRate({
              headerRate: sale.vat_rate,
              lineRates: sale.items.filter((i) => i.product_id).map((i) => i.vat_rate),
              reason: sale.vat_override_reason,
            })
          : null
      );
      setPricesIncludeChoice(sale.vat_inclusive ? true : unifiedBefore ? savedPricesIncludeVat(sale.vat_mode) : null);
    }
    if (sale.payments.length > 0) {
      setPayments(sale.payments);
    }
    if (sale.seller_id) {
      setSelectedSellerId(sale.seller_id);
      setSellerName(sale.seller_name || "");
    }
  };

  const loadCustomerCredit = async (customerId: string) => {
    const { data: partner } = await supabase
      .from("partners")
      .select("id, credit_limit")
      .eq("customer_id", customerId)
      .eq("is_deleted", false)
      .maybeSingle();

    const limit = Number((partner as { credit_limit?: number } | null)?.credit_limit) || 0;
    setCreditLimit(limit);
    const partnerId = (partner as { id?: string } | null)?.id;
    if (partnerId) {
      const balance = await fetchPartnerNetBalance(partnerId);
      setOpenReceivables(balance.receivables);
      return;
    }
    const customer = customers.find((c) => c.id === customerId);
    setOpenReceivables(Number(customer?.balance) || 0);
  };

  useEffect(() => {
    if (!isOpen) return;

    const prefix = polywoodOnly ? "SPW" : "SS";
    const year = new Date().getFullYear();
    setDocNo(`${prefix}-${year}-.....`);
    setDocDate(companyToday());
    setSelectedCustomerId("");
    setSelectedCustomer(null);
    setSelectedSellerId("");
    setSellerName("");
    setDeliveryAddress("");
    setDeliveryType("free");
    setDeliveryFee(0);
    setNotes("");
    setSavedSaleId(draftId || null);
    setDocumentStatus("draft");
    setCcDims({ departmentId: null, projectId: null, touched: false });
    setPaymentType("cash");
    setDueDate("");
    setCreditLimit(0);
    setOpenReceivables(0);
    setBottomTab("delivery");
    setAdditionalExpenses([]);
    setShowAddCustomer(false);
    setNewCustomerData({
      full_name: "",
      phone: "",
      company_name: "",
      address: "",
      voen: "",
    });
    setItems(createEmptySaleItems(5));
    setSelectedRowIds(new Set());
    setPayments([{ id: "1", account_id: "", method: "Nəğd", amount: 0 }]);
    setNewKits([]);
    setKitBuilder(null);
    setGlobalDiscountMode("percent");
    setGlobalDiscountValue(0);
    setGlobalVatIn(null);
    setVatMode(defaultVatMode(taxConfig.default_vat_rate));
    doc.reset();
    setInvoiceVatChoice(null);
    setPricesIncludeChoice(null);
    setVatReason(null);
    void (async () => {
      await fetchInitialData();
      if (draftId) {
        const posted = await hydrateDraft(draftId);
        if (amendOnOpen && posted) setAmendDialogOpen(true);
      } else {
        await assignPreviewDocNo();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset form when the modal opens
  }, [isOpen, polywoodOnly, draftId]);

  /** `record`: a customer picked or just created in the lookup (not in `customers` yet). */
  const handleCustomerChange = (id: string, record?: Customer | null) => {
    setSelectedCustomerId(id);
    const found = record ?? (customers.find((c) => c.id === id) || null);
    setSelectedCustomer(found);
    if (found?.address) setDeliveryAddress(found.address);
    if (isOfficial && found?.voen) setVoenVerification(found.voen);
    if (id) {
      void loadCustomerCredit(id);
    } else {
      setCreditLimit(0);
      setOpenReceivables(0);
    }
    if (!id) {
      setContractId(null);
      setVoenVerification("");
    }
  };

  // DUP-1 (DUPLICATE_WARNING): customers that look like the one typed in the classic quick form;
  // "Use this one" picks the existing customer for the invoice.
  const customerDuplicates = useDuplicateCandidates(
    "customer",
    {
      name: newCustomerData.company_name.trim() || newCustomerData.full_name,
      voen: newCustomerData.voen,
      phone: newCustomerData.phone,
    },
    { active: showAddCustomer && !uiStandard }
  );
  const pickExistingCustomer = async (candidate: DuplicateCandidate) => {
    let record = customers.find((c) => c.id === candidate.id) ?? null;
    if (!record) {
      const { data } = await supabase.from("customers").select("*").eq("id", candidate.id).maybeSingle();
      record = (data as Customer | null) ?? null;
      if (record) {
        const found = record;
        setCustomers((prev) => [found, ...prev]);
      }
    }
    if (!record) {
      showToastError(t("duplicates.useFailed"));
      return;
    }
    handleCustomerChange(record.id, record);
    setShowAddCustomer(false);
  };

  const handleSaveQuickCustomer = async () => {
    if (!newCustomerData.full_name.trim()) {
      showToastError(t("invoice.enterCustomerName"));
      return;
    }

    setSavingCustomer(true);
    const payload = {
      code: `CUST-${Math.floor(1000 + Math.random() * 9000)}`,
      full_name: newCustomerData.full_name.trim(),
      name: newCustomerData.full_name.trim(),
      phone: newCustomerData.phone.trim(),
      company_name: newCustomerData.company_name.trim(),
      address: newCustomerData.address.trim(),
      voen: newCustomerData.voen.trim(),
      balance: 0,
    };

    const { data, error } = await supabase.from("customers").insert([payload]).select().single();
    setSavingCustomer(false);

    if (error) {
      showToastError(t("common.errorOccurred", { message: error.message }));
      return;
    }

    setCustomers((prev) => [data as Customer, ...prev]);
    handleCustomerChange(data.id);
    setShowAddCustomer(false);
    setNewCustomerData({
      full_name: "",
      phone: "",
      company_name: "",
      address: "",
      voen: "",
    });
  };

  const handleItemChange = (id: string, patch: Partial<SaleItem>) => {
    setItems((prev) =>
      // GRID-2: the same rule for the old table and the LineGrid (saleLineEdits).
      prev.map((row) => (row.id === id ? applySaleLinePatch(row, patch) : row))
    );
  };

  /** A line edited by hand: a price typed while the prices include VAT is the net price (VAT-INCL-1). */
  const handleLineEdit = (id: string, patch: Partial<SaleItem>) => {
    const row = unifiedVat && pricesIncludeVat ? items.find((item) => item.id === id) : undefined;
    handleItemChange(id, row ? typedNetPricePatch(row, patch, invoiceVatRate) : patch);
  };

  // GRID-2: line edits shared by the old table and SalesLinesGrid (rules in saleLineEdits).
  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const productOfRow = (row: SaleItem) => productById.get(row.product_id);
  /** PRODUCT-UNITS: how many of the product's unit one of the line's is; null when it is not sold in that unit. */
  const lineFactor = useCallback(
    (row: SaleItem): number | null => {
      const product = productById.get(row.product_id);
      const units = unitsOf(product, unitsMap);
      return product && units ? unitFactor(product, units, row.unit, "sale") : 1;
    },
    [productById, unitsMap]
  );
  /** The line's quantity in the product's unit, when the line is in another one: what stock and lots count. */
  const lineStockQuantity = useCallback(
    (row: SaleItem): number | null => {
      const product = productById.get(row.product_id);
      const units = unitsOf(product, unitsMap);
      return product && units ? unitStockQuantity(product, units, row, "sale") : null;
    },
    [productById, unitsMap]
  );
  const unitError = (row: SaleItem): string | null =>
    row.product_id && lineFactor(row) === null ? t("rpcErrors.unitNotAllowed", { product: row.product_name, unit: row.unit }) : null;
  /** CUR-4: a price from the catalogue (AZN) in the document currency. */
  const cataloguePrice = (patch: Partial<SaleItem>): Partial<SaleItem> =>
    patch.unit_price === undefined ? patch : { ...patch, unit_price: doc.price(patch.unit_price) };
  const handleQuantityChange = (row: SaleItem, nextQuantity: number) =>
    handleItemChange(row.id, { ...cataloguePrice(saleQuantityPatch(row, productOfRow(row), nextQuantity)), ...(row.actual_quantity ? { actual_quantity: null } : {}) });
  /** PIECES_GENERAL: a line in an approximate unit (500 nails): what it weighs in the product's unit, and whether that is far off. */
  const gridWeighed = (row: SaleItem) => {
    const product = productOfRow(row);
    const units = unitsOf(product, unitsMap);
    if (!piecesGeneral || !product || !units || !extraUnit(units, row.unit)?.approx) return null;
    const expected = unitStockQuantity(product, units, { unit: row.unit, quantity: row.quantity }, "sale") ?? 0;
    const value = lineStockQuantity(row) ?? expected;
    return { unit: baseUnit(product), value, expected, far: weightFarOff(value, expected, product.weight_tolerance_pct), tolerance: weightTolerance(product.weight_tolerance_pct) };
  };
  /** "≈3 000 ədəd" next to a stock kept in kg. */
  const gridApproxStock = (row: SaleItem, available: number) => {
    const product = productOfRow(row);
    const units = unitsOf(product, unitsMap);
    return piecesGeneral && product && units ? approxQuantity(product, units, row.unit, available) : null;
  };
  const handleQuantityBlur = (row: SaleItem) => {
    const patch = saleQuantityBlurPatch(row, productOfRow(row));
    if (!patch) return;
    handleItemChange(row.id, cataloguePrice(patch));
    void handlePolywoodQuantityBlur(row.id);
  };
  const handlePriceTierChange = (row: SaleItem, nextTier: PriceTier) =>
    handleItemChange(row.id, cataloguePrice(salePriceTierPatch(row, productOfRow(row), nextTier)));
  const handleCurrencyChange = (row: SaleItem, nextCurrency: InvoiceCurrency) =>
    handleItemChange(row.id, saleCurrencyPatch(row, nextCurrency));

  const handleUnitChange = (rowId: string, nextUnit: string) => {
    const row = items.find((item) => item.id === rowId);
    if (!row) return;
    const prod = products.find((product) => product.id === row.product_id);
    const fullSheetLengthM =
      row.polywood_full_sheet_length_m || Number(prod?.full_sheet_length_m) || 4;
    if (prod && !unitsOf(prod, unitsMap) && isPolywoodProductRow(prod)) {
      const sheet = saleSheetUnitPatch(row, prod, nextUnit);
      if (!sheet) {
        // m²: the width is not known, so the cut window asks for it.
        gridOpenCut(row, "area");
        return;
      }
      const next = { ...row, ...sheet };
      sheet.unit_price = resolveInvoiceLineUnitPrice(prod, {
        unit: nextUnit,
        quantity: next.quantity,
        polywood_sale_mode: next.polywood_sale_mode,
        polywood_length_m: next.polywood_length_m,
        polywood_full_sheet_length_m: fullSheetLengthM,
        priceTier: row.price_tier,
      });
      handleItemChange(rowId, cataloguePrice(sheet));
      if (next.polywood_sale_mode === "linear_m") void handlePolywoodQuantityBlur(rowId, next);
      return;
    }
    const patch: Partial<SaleItem> = {
      unit: nextUnit,
      polywood_cut_confirmed: false,
    };
    if (prod && unitsOf(prod, unitsMap)) {
      // PRODUCT-UNITS: not a metre / sheet product, whatever the unit is called.
      patch.polywood_sale_mode = null;
      patch.polywood_length_m = null;
      // Chosen lots are in the product's unit, for the old quantity.
      if (row.lots?.length) patch.lots = null;
      if (row.actual_quantity) patch.actual_quantity = null;
    } else if (nextUnit === "Metr") {
      patch.polywood_sale_mode = "linear_m";
      patch.polywood_length_m = row.quantity;
    } else if (nextUnit === "Vərəq" || nextUnit === "Şət") {
      patch.polywood_sale_mode = "full_sheet";
      patch.polywood_length_m = null;
    } else {
      patch.polywood_sale_mode = null;
      patch.polywood_length_m = null;
    }
    patch.unit_price = resolveInvoiceLineUnitPrice(prod, {
      unit: nextUnit,
      quantity: row.quantity,
      polywood_sale_mode: patch.polywood_sale_mode ?? row.polywood_sale_mode,
      polywood_length_m: patch.polywood_length_m ?? row.polywood_length_m,
      polywood_full_sheet_length_m: fullSheetLengthM,
      priceTier: row.price_tier,
    });
    handleItemChange(rowId, cataloguePrice(patch));
  };

  /** DRAFT-CUTS: the cut applied is the one the line already had (same pieces, same length). */
  const sameCut = (row: SaleItem, result: InvoiceCutPieceResult) => {
    const before = cutPieceInitial(row);
    return Boolean(before) && before!.pieces === result.pieces && Math.abs(before!.lengthM - result.lengthM) < 0.0005;
  };

  /** DRAFT-CUTS: the cut window of a line that already has one (a reopened draft) opens with it. */
  const cutPieceInitial = (row: SaleItem | undefined): CutPieceInitial | null => {
    if (!row || row.polywood_sale_mode !== "linear_m") return null;
    const pieces = Math.max(1, Math.round(Number(row.polywood_pieces) || 1));
    const metres = saleLineMetres(row);
    if (!(metres > 0)) return null;
    return { lengthM: metres / pieces, widthM: row.polywood_width_m, pieces, pieceId: row.cut_piece_id ?? null, area: row.unit === "m²" };
  };

  const handleCutPieceApply = (result: InvoiceCutPieceResult) => {
    if (!cutPieceModal) return;
    const row = items.find((item) => item.id === cutPieceModal.rowId);
    const prod = products.find((product) => product.id === cutPieceModal.productId);
    if (!row || !prod) return;

    const fullSheetLengthM =
      row.polywood_full_sheet_length_m || Number(prod.full_sheet_length_m) || 4;
    // The whole length the cut takes out of stock: an m² cut takes its length over the full sheet width.
    const meterLengthForPricing = Math.round(result.lengthM * result.pieces * 1000) / 1000;
    const unitPrice = resolveInvoiceLineUnitPrice(prod, {
      unit: result.unit,
      quantity: result.quantity,
      polywood_sale_mode: "linear_m",
      polywood_length_m: meterLengthForPricing,
      polywood_full_sheet_length_m: fullSheetLengthM,
      priceTier: row.price_tier,
    });

    handleItemChange(cutPieceModal.rowId, {
      unit: result.unit,
      quantity: result.quantity,
      unit_price: doc.price(unitPrice),
      polywood_length_m: meterLengthForPricing,
      polywood_width_m: result.widthM > 0 ? result.widthM : null,
      polywood_pieces: result.pieces,
      polywood_total_area_m2: result.areaM2,
      polywood_sale_mode: "linear_m",
      polywood_cut_confirmed: true,
      // DRAFT-CUTS: measures typed again unchanged keep the piece picked on the line.
      ...(piecesGeneral ? { cut_piece_id: result.pieceId ?? (sameCut(row, result) ? row.cut_piece_id ?? null : null) } : {}),
    });
    setCutPieceModal(null);
  };

  const handlePolywoodQuantityBlur = useCallback(
    async (rowId: string, current?: SaleItem) => {
      const row = current ?? items.find((item) => item.id === rowId);
      if (!row?.product_id) return;
      // PIECES_GENERAL: the line shows where it is cut from, and all lines are checked together.
      if (piecesGeneral) return;
      // Several equal pieces were chosen in the cut window: nothing to ask.
      if (Number(row.polywood_pieces) > 1) return;

      const product = products.find((item) => item.id === row.product_id);
      if (!isPolywoodMeterLine(row, product)) return;

      const byArea = row.unit === "m²";
      const requestedM = saleLineMetres(row);
      if (!Number.isFinite(requestedM) || requestedM <= 0) return;

      const warehouseId = row.warehouse_id || findPolywoodWarehouse(warehouses)?.id;
      if (!warehouseId) {
        showToastError(t("polywood.invoice.usePolywoodWarehouse"));
        return;
      }

      const fullSheetLengthM =
        row.polywood_full_sheet_length_m || Number(product?.full_sheet_length_m) || 4;

      try {
        const pieces = await fetchAvailablePolywoodPieces(row.product_id, warehouseId);
        const evaluation = evaluateSmartCut(requestedM, pieces, fullSheetLengthM);

        if (evaluation.kind === "insufficient") {
          showToastError(t("invoice.pieces.short"));
          handleItemChange(rowId, { polywood_cut_confirmed: false });
          return;
        }

        if (evaluation.kind === "exact") {
          handleItemChange(rowId, {
            polywood_length_m: requestedM,
            polywood_cut_confirmed: true,
            polywood_sale_mode: "linear_m",
            ...(byArea ? {} : { unit_price: doc.price(
              resolvePolywoodRowUnitPrice(product, {
                polywood_sale_mode: "linear_m",
                polywood_length_m: requestedM,
                quantity: requestedM,
                polywood_full_sheet_length_m: fullSheetLengthM,
              })
            ) }),
          });
          return;
        }

        setCutConfirmState({
          rowId,
          productName: row.product_name,
          requestedM: evaluation.requestedM,
          sourceLengthM: evaluation.sourceLengthM,
          remainderM: evaluation.remainderM,
        });
      } catch (error) {
        showToastError(error instanceof Error ? error.message : t("common.error"));
      }
    },
    [handleItemChange, items, piecesGeneral, products, showToastError, t, warehouses, doc]
  );

  const resolveProductAvailableStock = async (
    prod: Product,
    polywoodRow: boolean,
    warehouseId?: string,
    fullSheetLengthM = 4
  ): Promise<{ availableStock: number; polywoodSummary?: { total: number; fullSheets: number } }> => {
    if (polywoodRow && warehouseId) {
      try {
        const summary = await fetchPolywoodInventorySummary(prod.id, warehouseId, fullSheetLengthM);
        return {
          availableStock: summary.total_length_m,
          polywoodSummary: {
            total: summary.total_length_m,
            fullSheets: summary.full_sheet_count,
          },
        };
      } catch {
        return { availableStock: Number(prod.stock) || 0 };
      }
    }

    // KIT-3: the stock of the line's warehouse (a kit: of its components) comes from useSaleStock.
    return { availableStock: Number(prod.stock) || 0 };
  };

  const resolveLineVatRate = (): number => {
    // Products carry no VAT rate of their own (no vat_rate / tax_rate column): the default applies.
    if (unifiedVat) return invoiceVatRate;
    if (!isOfficial || vatMode === "none") return 0;
    return defaultVatRate;
  };

  /** VAT-U1/U5: a rate below the company rate needs the permission and a reason (asked once), never for a legal buyer. */
  const requestVatChange = (apply: () => void) => {
    if (legalBuyer) {
      showToastError(t("invoice.vatUnified.errors.vat_required_legal"));
      return;
    }
    if (!vatUnified.canChangeVat) {
      showToastError(t("invoice.vatUnified.errors.vat_change_forbidden"));
      return;
    }
    if (vatReason?.trim()) {
      apply();
      return;
    }
    setVatReasonPrompt({ apply });
  };

  /** VAT-U5: the rate typed in the totals box applies to every line. */
  const handleInvoiceVatRateChange = (rate: number) => {
    if (rate >= vatUnified.rate) {
      setInvoiceVatChoice(rate === vatUnified.rate ? null : rate);
      setVatReason(null);
      return;
    }
    requestVatChange(() => setInvoiceVatChoice(rate));
  };

  const handleProductSelect = async (
    rowId: string,
    prod: Product | null,
    quantityOverride?: number
  ) => {
    if (!prod) {
      handleItemChange(rowId, {
        product_id: "",
        product_code: "",
        product_name: "",
        unit_price: 0,
        discount_percent: 0,
        vat_rate: 0,
        available_stock: 0,
        polywood_total_length_m: 0,
        polywood_full_sheet_count: 0,
      });
      return;
    }

    const row = items.find((item) => item.id === rowId);
    const isPolywoodProd = isPolywoodProductRow(prod);
    const polywoodWarehouse = findPolywoodWarehouse(warehouses);
    const polywoodRow =
      isPolywoodProd || (row ? isPolywoodWarehouseRow(row.warehouse_id, warehouses) : false);
    // PIECES_GENERAL: where its pieces are.
    const pieceWarehouseId = piecesGeneral && isPolywoodProd ? await findPieceWarehouse(prod.id, row?.warehouse_id || defaultWarehouse?.id || null) : null;
    const pieceWarehouse = warehouses.find((w) => w.id === pieceWarehouseId) ?? (isPolywoodProd ? polywoodWarehouse : undefined);
    const warehouseId = pieceWarehouse?.id ?? (row?.warehouse_id || defaultWarehouse?.id || "");
    const warehouseName = pieceWarehouse?.name ?? (row?.warehouse_name || defaultWarehouse?.name || "");

    if (polywoodRow && !isPolywoodProd) {
      showToastError(t("polywood.invoice.onlyPolywoodProducts"));
      return;
    }

    const fullSheetLengthM = Number(prod.full_sheet_length_m) || 4;
    const stockResult = await resolveProductAvailableStock(
      prod,
      polywoodRow,
      warehouseId,
      fullSheetLengthM
    );
    const polywoodSummary = stockResult.polywoodSummary || {
      total: stockResult.availableStock,
      fullSheets: 0,
    };

    const nextQuantity = quantityOverride ?? row?.quantity ?? 1;
    const nextMode = (piecesGeneral ? (cutModeOf(prod) === "area" ? "full_sheet" : "linear_m") : row?.polywood_sale_mode || "linear_m") as "linear_m" | "full_sheet";
    const nextUnit = polywoodRow ? (piecesGeneral && nextMode === "full_sheet" ? fullUnitName(prod) : "Metr") : prod.unit || "Ədəd";
    const polywoodDraftRow = {
      polywood_sale_mode: nextMode,
      polywood_length_m: polywoodRow ? nextQuantity : null,
      quantity: nextQuantity,
      polywood_full_sheet_length_m: fullSheetLengthM,
    };

    const rowPriceTier = row?.price_tier || selectedCustomer?.default_price_tier || "retail";
    handleItemChange(rowId, {
      product_id: prod.id,
      product_code: productCode(prod),
      product_name: prod.name,
      warehouse_id: warehouseId,
      warehouse_name: warehouseName,
      quantity: nextQuantity,
      unit: nextUnit,
      price_tier: rowPriceTier,
      unit_price: doc.price(
        polywoodRow
          ? piecesGeneral
            ? resolveInvoiceLineUnitPrice(prod, { ...polywoodDraftRow, unit: nextUnit, priceTier: rowPriceTier })
            : resolvePolywoodRowUnitPrice(prod, polywoodDraftRow)
          : productPrice(prod, rowPriceTier)
      ),
      discount_percent: 0,
      vat_rate: resolveLineVatRate(),
      available_stock: stockResult.availableStock,
      polywood_sale_mode: polywoodRow ? nextMode : null,
      polywood_length_m: polywoodRow && (!piecesGeneral || nextMode === "linear_m") ? quantityOverride ?? row?.quantity ?? 1 : null,
      ...(piecesGeneral ? { cut_piece_id: null, actual_quantity: null, polywood_width_m: null, polywood_pieces: null } : {}),
      polywood_full_sheet_length_m: fullSheetLengthM,
      polywood_total_length_m: polywoodSummary.total,
      polywood_full_sheet_count: polywoodSummary.fullSheets,
      polywood_cut_confirmed: false,
    });

    if (polywoodRow && !polywoodOnly) {
      window.setTimeout(() => {
        void handlePolywoodQuantityBlur(rowId);
      }, 0);
    }
  };

  /** A product chosen on a line (or created with "New product") joins the list and fills the line. */
  const applyPickedProduct = async (rowId: string, product: Product, quantity?: number) => {
    setProducts((prev) => [product, ...prev.filter((p) => p.id !== product.id)]);
    await handleProductSelect(rowId, product, quantity);
    if (isPolywoodProductRow(product)) {
      window.setTimeout(() => {
        void handlePolywoodQuantityBlur(rowId);
      }, 0);
    }
  };

  // INV-1: a product created with "New product" goes on the first empty line, or a new line.
  const handleNewProductCreated = (record: LookupRecord) => {
    const product = record as unknown as Product;
    const target = createdProductTarget(items, isEmptySaleLine, (row) => row.id);
    let rowId: string;
    if (target.kind === "line") {
      rowId = target.id;
    } else {
      const newRow = createEmptySaleItem(defaultWarehouse?.id || "", defaultWarehouse?.name || "");
      rowId = newRow.id;
      setItems((prev) => [...prev, newRow]);
    }
    void applyPickedProduct(rowId, product);
  };

  // KIT-UI: "Build a kit" under a line's product list, or a new kit's "Change the kit".
  const openKitBuilder = (row: SaleItem) =>
    setKitBuilder({ rowId: row.id, kit: newKits.find((kit) => kit.id === row.product_id) ?? null });
  const handleKitBuilt = (kit: PendingKit, components: Product[]) => {
    if (!kitBuilder) return;
    const changed = kitBuilder.kit;
    setKitBuilder(null);
    setNewKits((prev) => [...prev.filter((k) => k.id !== kit.id), kit]);
    const product = newKitProduct(kit, components);
    if (!changed) {
      void applyPickedProduct(kitBuilder.rowId, product);
      return;
    }
    // Every line of the changed kit takes its name, and its price where the price was the kit's own.
    setProducts((prev) => [product, ...prev.filter((p) => p.id !== kit.id)]);
    for (const row of items.filter((item) => item.product_id === kit.id)) {
      handleItemChange(row.id, {
        product_name: kit.name,
        ...(Math.abs(row.unit_price - doc.price(changed.sellPrice)) < 0.005 ? { unit_price: doc.price(kit.sellPrice) } : {}),
      });
    }
  };
  const handleExistingKit = (product: Product) => {
    if (!kitBuilder) return;
    const { rowId } = kitBuilder;
    setKitBuilder(null);
    void applyPickedProduct(rowId, product);
  };

  const applyProductToSaleRow = (
    row: SaleItem,
    prod: Product,
    quantity?: number,
    availableStock?: number,
    pieceWarehouse?: Warehouse
  ): SaleItem => {
    const isPolywoodProd = isPolywoodProductRow(prod);
    const polywoodWarehouse = pieceWarehouse ?? findPolywoodWarehouse(warehouses);
    const polywoodRow = isPolywoodProd || isPolywoodWarehouseRow(row.warehouse_id, warehouses);
    const fullSheetLengthM = Number(prod.full_sheet_length_m) || 4;
    const mode = polywoodRow ? (piecesGeneral ? (row.product_id === prod.id && row.polywood_sale_mode) || (cutModeOf(prod) === "area" ? "full_sheet" : "linear_m") : row.polywood_sale_mode || "linear_m") : null;
    const nextQuantity = quantity ?? row.quantity;
    const defaultUnit = polywoodRow
      ? mode === "full_sheet"
        ? fullUnitName(prod)
        : measureUnit(prod)
      : defaultInvoiceUnitForProduct({ ...prod, units: unitsOf(prod, unitsMap) });
    const priceTier = row.price_tier || selectedCustomer?.default_price_tier || "retail";
    const updated: SaleItem = {
      ...row,
      product_id: prod.id,
      product_code: productCode(prod),
      product_name: prod.name,
      warehouse_id: isPolywoodProd && polywoodWarehouse ? polywoodWarehouse.id : row.warehouse_id,
      warehouse_name:
        isPolywoodProd && polywoodWarehouse ? polywoodWarehouse.name : row.warehouse_name,
      unit: defaultUnit,
      price_tier: priceTier,
      unit_price: doc.price(
        resolveInvoiceLineUnitPrice({ ...prod, units: unitsOf(prod, unitsMap) }, {
          unit: defaultUnit,
          quantity: nextQuantity,
          polywood_sale_mode: mode,
          polywood_length_m: mode === "linear_m" ? nextQuantity : null,
          polywood_full_sheet_length_m: fullSheetLengthM,
          priceTier,
        })
      ),
      discount_percent: 0,
      vat_rate: resolveLineVatRate(),
      available_stock: availableStock ?? (Number(prod.stock) || 0),
      quantity: nextQuantity,
      polywood_sale_mode: mode,
      polywood_length_m: polywoodRow && mode === "linear_m" ? nextQuantity : null,
      polywood_full_sheet_length_m: polywoodRow ? fullSheetLengthM : undefined,
      polywood_cut_confirmed: false,
    };
    updated.total = calcLineTotal(
      updated.quantity,
      updated.unit_price,
      updated.discount_percent,
      updated.discount_type
    );
    return updated;
  };

  const handleBarcodeScan = async (barcode: string) => {
    let product = findProductByBarcodeInList(products, barcode) as Product | null;
    if (!product) {
      const fetched = await fetchProductByBarcode(barcode);
      if (fetched) {
        product = fetched as Product;
        setProducts((prev) => [product!, ...prev.filter((p) => p.id !== product!.id)]);
      }
    }
    if (!product) {
      showToastError(t("invoice.barcodeNotFound", { barcode }));
      return;
    }
    await addScannedProduct(product);
  };

  // A scanned product: one more on the line that already has it, else the first empty line, else
  // a new line (the scan bar and, GRID-2, a barcode scanned into a grid product cell).
  const addScannedProduct = async (product: Product, intoRowId?: string) => {
    if (polywoodOnly && !isPolywoodProductRow(product)) {
      showToastError(t("polywood.invoice.onlyPolywoodProducts"));
      return;
    }

    const isPolywoodProd = isPolywoodProductRow(product);
    const polywoodWarehouse = findPolywoodWarehouse(warehouses);
    const pieceWarehouseId = piecesGeneral && isPolywoodProd ? await findPieceWarehouse(product.id, defaultWarehouse?.id ?? null) : null;
    const pieceWarehouse = warehouses.find((w) => w.id === pieceWarehouseId);
    const stockResult = await resolveProductAvailableStock(
      product,
      isPolywoodProd || polywoodOnly,
      pieceWarehouse?.id ?? (isPolywoodProd && polywoodWarehouse ? polywoodWarehouse.id : defaultWarehouse?.id),
      Number(product.full_sheet_length_m) || 4
    );

    setItems((prev) =>
      addScannedLine(
        prev,
        product.id,
        (row, quantity) => applyProductToSaleRow(row, product, quantity, stockResult.availableStock, pieceWarehouse),
        () => createEmptySaleItem(defaultWarehouse?.id || "", defaultWarehouse?.name || ""),
        intoRowId,
        // A line in another unit (packs) is not raised: the scanned one is in the product's unit.
        (row) => lineStockQuantity(row) === null
      )
    );
  };

  const handleWarehouseSelect = (rowId: string, warehouseId: string) => {
    if (polywoodOnly) return;
    const wh = warehouses.find((w) => w.id === warehouseId);
    const row = items.find((item) => item.id === rowId);
    const prod = row?.product_id
      ? products.find((product) => product.id === row.product_id)
      : undefined;
    const incompatible =
      prod && !filterProductsForWarehouse([prod], warehouseId, warehouses).length;

    handleItemChange(rowId, {
      warehouse_id: warehouseId,
      warehouse_name: wh?.name || "",
      ...(incompatible
        ? {
            product_id: "",
            product_code: "",
            product_name: "",
            unit: "Ədəd",
            quantity: 1,
            available_stock: 0,
            unit_price: 0,
            polywood_sale_mode: null,
            polywood_length_m: null,
            polywood_full_sheet_length_m: 4,
            polywood_total_length_m: 0,
            polywood_full_sheet_count: 0,
          }
        : {}),
    });
  };

  // GRID-2 (UI_STANDARD): what SalesLinesGrid needs besides the shared line edits.
  const handleGridProduct = (rowId: string, record: LookupRecord | null) => {
    if (!record) {
      void handleProductSelect(rowId, null);
      return;
    }
    const product = products.find((p) => p.id === record.id) ?? (record as unknown as Product);
    void applyPickedProduct(rowId, product);
  };
  const handleGridBarcodeHit = (rowId: string, record: LookupRecord) => {
    const product = productById.get(record.id) ?? (record as unknown as Product);
    if (!productById.has(product.id)) setProducts((prev) => [product, ...prev]);
    void addScannedProduct(product, rowId);
  };
  const duplicateRow = (id: string) =>
    setItems((prev) => duplicateSaleLine(prev, id, createEmptySaleItem().id));
  const reorderRows = (ids: string[]) => setItems((prev) => reorderByKeys(prev, ids, (row) => row.id));
  const gridStockWarning = (row: SaleItem) => {
    const shortage = stockShortages.find((s) => s.lineIds.includes(row.id));
    const warning = getSaleLineStockWarning(row, resolveItemAvailableStock(row));
    // A kit, or stock shared with other lines: the message names the product that is short.
    if (shortage && (!warning || shortage.productId !== row.product_id)) return saleShortageMessage(t, shortage);
    return warning ? preflightMessage(t, warning) : null;
  };
  // KIT-3: the product list says what the line's warehouse has (a kit: how many it can give).
  const gridProductHints = async (row: SaleItem, records: LookupRecord[]) => {
    const result = await fetchSaleStockAction(records.map((record) => record.id), amending ? savedSaleId : null);
    if (!result.success) return {};
    const hints: Record<string, LookupHint> = {};
    for (const record of records) {
      if (record.inventory_mode === POLYWOOD_INVENTORY_MODE) continue;
      const available = saleAvailable(result.data, record.id, row.warehouse_id || defaultWarehouse?.id);
      if (available === null) continue;
      const isKit = result.data.products[record.id]?.isKit === true;
      const amount = isKit ? t("invoice.kit.count", { count: formatStockQty(available) }) : `${formatStockQty(available)} ${record.unit ?? ""}`.trim();
      hints[record.id] = { hint: [String(record.code ?? ""), amount].filter(Boolean).join(" · "), badge: isKit ? t("invoice.kit.badge") : undefined };
    }
    return hints;
  };
  const gridAvailableStock = (row: SaleItem) => {
    const available = resolveItemAvailableStock(row);
    return Number.isFinite(available) ? available : null;
  };
  const gridCanCut = (row: SaleItem) => {
    const rowProduct = productOfRow(row);
    return !polywoodOnly && !!rowProduct && isDimensionalInvoiceProduct(rowProduct) && !!row.warehouse_id;
  };
  // The pieces in the warehouse, and where this line's metres come from.
  const gridPieceInfo = (row: SaleItem) => {
    const pieces = piecesOfRow(row);
    if (!pieces || documentLocked) return null;
    const rowProduct = productOfRow(row);
    if (piecesGeneral && rowProduct) {
      const plan = cutPlans?.get(row.id);
      // Pieces the other lines are cut from are not a choice.
      const used = new Set([...(cutPlans ?? [])].flatMap(([id, other]) => (id === row.id ? [] : other.steps.map((step) => step.piece.id))));
      const choices = cutChoices(row, rowProduct, pieces.filter((piece) => !used.has(piece.id)), formatStockQty);
      return {
        stock: pieceSizes(pieces, rowProduct, formatStockQty),
        source: [plan ? cutPlanText(plan, rowProduct, t, formatStockQty) : t("invoice.pieces.inStock"), offStep(row, rowProduct) ? t("invoice.pieces.offStep", { step: formatStockQty(Number(rowProduct.cut_step)) }) : ""].filter(Boolean).join(". "),
        bad: plan?.short === true,
        choices: choices.length > 1 ? choices : undefined,
        chosen: choices.find((c) => c.id === row.cut_piece_id)?.label,
      };
    }
    const length = row.polywood_full_sheet_length_m || Number(productOfRow(row)?.full_sheet_length_m) || 4;
    const summary = buildInventorySummary(row.product_id, row.warehouse_id || "", pieces, length);
    const stock = formatPieceBreakdown(summary.full_sheet_count, length, summary.cut_pieces);
    const metres = saleLineMetres(row);
    if (row.polywood_sale_mode !== "linear_m" || metres <= 0) return { stock, source: t("invoice.pieces.inStock"), bad: false };
    if (Number(row.polywood_pieces) > 1) return { stock, source: t("invoice.pieces.several", { count: Number(row.polywood_pieces), length: formatStockQty(metres / Number(row.polywood_pieces)) }), bad: false };
    const from = cutSource(metres, pieces, length);
    const source =
      from.kind === "ready"
        ? t("invoice.pieces.ready", { length: formatStockQty(from.lengthM) })
        : from.kind === "short"
          ? t("invoice.pieces.short")
          : from.kind === "sheets"
            ? t("invoice.pieces.inStock")
            : t(from.kind === "sheet" ? "invoice.pieces.fromSheet" : "invoice.pieces.fromOffcut", { source: formatStockQty(from.sourceM), rest: formatStockQty(from.restM) });
    return { stock, source, bad: from.kind === "short" };
  };
  const gridOpenCut = (row: SaleItem, mode?: "area") => {
    const rowProduct = productOfRow(row);
    if (!rowProduct) return;
    setCutPieceModal({
      rowId: row.id,
      productId: row.product_id,
      warehouseId: row.warehouse_id,
      productName: row.product_name,
      defaultWidthM: Number(rowProduct.base_width) || 0,
      mode: cutModeOf(rowProduct) === "area" ? "area" : mode,
      areaOnly: cutModeOf(rowProduct) === "area",
    });
  };
  const gridMetricHint = (row: SaleItem) => saleMetricHint(row, productOfRow(row));
  // The old list narrowed a Polywood warehouse row to Polywood products (filterProductsForWarehouse).
  const POLYWOOD_ONLY_WHERE = { inventory_mode: POLYWOOD_INVENTORY_MODE } as const;
  const gridProductWhere = (row: SaleItem) =>
    isPolywoodWarehouseRow(row.warehouse_id, warehouses) ? POLYWOOD_ONLY_WHERE : undefined;
  const gridUnitOptions = (row: SaleItem): readonly string[] => {
    const rowProduct = productOfRow(row);
    if (!rowProduct) return [];
    const options = getProductSaleUnitOptions(rowProduct);
    // A unit that is not allowed (any more) stays visible, with its error.
    return unitError(row) ? [row.unit, ...options] : options;
  };
  const kitRow = kitBuilder ? items.find((row) => row.id === kitBuilder.rowId) : undefined;
  // invoiceMode "polywood" (no page uses it today) keeps the old editor with its sheet fields.
  const salesGrid = uiStandard && !polywoodOnly;

  const addRow = () => {
    setItems((prev) => [
      ...prev,
      createEmptySaleItem(defaultWarehouse?.id || "", defaultWarehouse?.name || ""),
    ]);
  };

  const removeRow = (id: string) => {
    if (items.length === 1) return;
    setItems((prev) => prev.filter((row) => row.id !== id));
    setSelectedRowIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const toggleRowSelected = (id: string) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllRows = () => {
    setSelectedRowIds((prev) =>
      prev.size === items.length ? new Set() : new Set(items.map((row) => row.id))
    );
  };

  const removeSelectedRows = () => {
    if (selectedRowIds.size === 0) return;
    setItems((prev) => {
      const remaining = prev.filter((row) => !selectedRowIds.has(row.id));
      return remaining.length > 0 ? remaining : prev;
    });
    setSelectedRowIds(new Set());
  };

  const addPaymentRow = () => {
    const acc = accounts[0];
    setPayments((prev) => [
      ...prev,
      {
        id: `${Date.now()}`,
        account_id: acc?.id || "",
        method: acc?.name || "Nəğd",
        amount: 0,
        date: docDate,
      },
    ]);
  };

  const updatePayment = (id: string, patch: Partial<SalePayment>) => {
    setPayments((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const removePaymentRow = (id: string) => {
    if (payments.length === 1) return;
    setPayments((prev) => prev.filter((p) => p.id !== id));
  };

  const additionalExpensesTotal = useMemo(
    () => sumDocumentAdditionalExpenses(additionalExpenses),
    [additionalExpenses]
  );

  const totals = useMemo(
    () => calcSaleTotals(items, payments, deliveryType, deliveryFee, additionalExpensesTotal),
    [items, payments, deliveryType, deliveryFee, additionalExpensesTotal]
  );

  const lineDiscountTotal = useMemo(() => calcDiscountTotal(items), [items]);
  const currencyBreakdown = useMemo(() => calcCurrencyBreakdown(items), [items]);
  const hasMixedCurrency = Object.keys(currencyBreakdown).length > 1;

  // Official/VAT invoices must stay single-currency AZN - force it the moment
  // the document is marked official, not just disable the selectors going
  // forward, in case a row was already set to a foreign currency/tier before.
  const handleIsOfficialChange = (next: boolean) => {
    setIsOfficial(next);
    if (!next) return;
    if (doc.on) doc.setCurrency("AZN");
    setItems((prev) =>
      prev.map((row) =>
        (row.currency && row.currency !== "AZN") || (row.price_tier && row.price_tier !== "retail")
          ? { ...row, currency: "AZN", exchange_rate: 1, price_tier: "retail" }
          : row
      )
    );
  };

  const globalDiscountAmount = useMemo(
    () =>
      calcGlobalDiscountAmount(
        totals.subtotal - lineDiscountTotal,
        globalDiscountMode,
        // CUR-4: a fixed discount is typed in the document currency.
        globalDiscountMode === "amount" ? globalDiscountValue * doc.factor : globalDiscountValue
      ),
    [totals.subtotal, lineDiscountTotal, globalDiscountMode, globalDiscountValue, doc.factor]
  );

  const totalDiscountAmount = lineDiscountTotal + globalDiscountAmount;
  const itemsNetTotal = totals.subtotal - totalDiscountAmount;

  const deliveryCost = totals.delivery_cost;
  const officialAmounts = useMemo(
    () =>
      calcOfficialTransactionTotals(itemsNetTotal, {
        isOfficial,
        vatMode,
        vatRate: defaultVatRate,
        deliveryCost,
        additionalExpensesTotal,
      }),
    [itemsNetTotal, isOfficial, vatMode, defaultVatRate, deliveryCost, additionalExpensesTotal]
  );

  // VAT-U1: VAT on top of the line prices, on each line's share after discounts. VAT-INCL-1: with "prices
  // include VAT" the lines are net already and the total stays what the entered prices come to.
  const { unifiedTotals, fcUnifiedTotals } = useMemo(() => {
    const lines = withInvoiceVatRate(items.filter((i) => i.product_id || i.product_name.trim()), invoiceVatRate);
    /** `factor`: what one unit of the line currency is worth in the currency of these sums. */
    const sums = (rows: SaleItem[], globalDiscount: number, extras: number, factor: number) => {
      if (!pricesIncludeVat) {
        return calcVatUnifiedTotals(rows, { globalDiscount, extras, inclusive: false });
      }
      const discountWithVat =
        globalDiscountMode === "percent"
          ? globalDiscountValue
          : (globalVatIn?.entered ?? globalDiscountValue * (1 + invoiceVatRate / 100)) * factor;
      return calcVatInclusiveTotals(rows, {
        globalDiscount,
        globalDiscountWithVat: (sum) => calcGlobalDiscountAmount(sum, globalDiscountMode, discountWithVat),
        extras,
      });
    };
    const extras = deliveryCost + additionalExpensesTotal;
    return {
      unifiedTotals: sums(lines, globalDiscountAmount, extras, doc.factor),
      // CUR-4: the same sums in the document currency.
      fcUnifiedTotals: doc.active
        ? sums(inDocumentCurrency(lines), globalDiscountAmount / doc.factor, extras / doc.factor, 1)
        : null,
    };
  }, [items, invoiceVatRate, globalDiscountAmount, globalDiscountMode, globalDiscountValue, globalVatIn, deliveryCost, additionalExpensesTotal, pricesIncludeVat, doc.active, doc.factor]);
  const vatReduced = unifiedVat && hasReducedVat(withInvoiceVatRate(items, invoiceVatRate), vatUnified.rate);

  const displayTotals = useMemo(() => {
    if (unifiedVat) {
      return {
        ...totals,
        // VAT-INCL-1: net lines count in cents, so the shown sums add up.
        subtotal: pricesIncludeVat ? unifiedTotals.subtotal : totals.subtotal,
        discount_total: pricesIncludeVat ? unifiedTotals.discount_total : totalDiscountAmount,
        line_discount_total: lineDiscountTotal,
        global_discount_total: globalDiscountAmount,
        vat_total: unifiedTotals.vat_total,
        grand_total: unifiedTotals.total,
        remaining_balance: unifiedTotals.total - totals.paid_amount,
      };
    }
    const baseGrand = isOfficial
      ? officialAmounts.grand_total
      : totals.subtotal - totalDiscountAmount + totals.delivery_cost + additionalExpensesTotal;

    return {
      ...totals,
      discount_total: totalDiscountAmount,
      line_discount_total: lineDiscountTotal,
      global_discount_total: globalDiscountAmount,
      vat_total: isOfficial ? officialAmounts.vat_amount : totals.vat_total,
      grand_total: baseGrand,
      remaining_balance: baseGrand - totals.paid_amount,
    };
  }, [
    unifiedVat,
    pricesIncludeVat,
    unifiedTotals,
    isOfficial,
    totals,
    officialAmounts,
    totalDiscountAmount,
    lineDiscountTotal,
    globalDiscountAmount,
    additionalExpensesTotal,
  ]);

  /** CUR-4: the totals box is in the document currency; everything saved and paid stays in AZN. */
  const shownTotals = useMemo(() => {
    if (!doc.active) return displayTotals;
    const fcLines = inDocumentCurrency(items);
    const subtotal = fcUnifiedTotals && unifiedVat && pricesIncludeVat ? fcUnifiedTotals.subtotal : calcSubtotal(fcLines);
    const lineDiscount = calcDiscountTotal(fcLines);
    const globalDiscount = globalDiscountAmount / doc.factor;
    const extras = (totals.delivery_cost + additionalExpensesTotal) / doc.factor;
    return {
      ...displayTotals,
      subtotal,
      line_discount_total: lineDiscount,
      global_discount_total: globalDiscount,
      discount_total: fcUnifiedTotals && unifiedVat && pricesIncludeVat ? fcUnifiedTotals.discount_total : lineDiscount + globalDiscount,
      grand_total: fcUnifiedTotals && unifiedVat ? fcUnifiedTotals.total : subtotal - lineDiscount - globalDiscount + extras,
    };
  }, [doc.active, doc.factor, displayTotals, items, fcUnifiedTotals, unifiedVat, pricesIncludeVat, globalDiscountAmount, totals.delivery_cost, additionalExpensesTotal]);
  const shownCurrency = doc.active ? doc.currency : t("common.currency");

  const handleAccountChange = (paymentId: string, accountId: string) => {
    const patch = buildOfficialPaymentAccountPatch(
      accountId,
      paymentId,
      accounts,
      officialAmounts,
      payments,
      isOfficial
    );
    updatePayment(paymentId, patch);
  };

  const amending = amendReason !== null;
  // KIT-3: stock of the lines' warehouses, kits through their components, as posting checks it.
  const stockLines = useMemo(() => items.map((row) => ({ ...row, quantity: lineStockQuantity(row) ?? row.quantity })), [items, lineStockQuantity]);
  const { stock: saleStock, shortages: stockShortages } = useSaleStock(
    stockLines,
    amending ? savedSaleId : null,
    isOpen && !polywoodOnly,
    `${savedSaleId ?? ""}:${documentStatus}:${amending}`,
    newKits
  );

  // A sheet product's pieces in the line's warehouse (whole sheets and off-cuts), by product:warehouse.
  const [sheetPieces, setSheetPieces] = useState<ReadonlyMap<string, PolywoodPiece[]>>(new Map());
  const sheetKeys = [
    ...new Set(items.filter((row) => row.warehouse_id && isPolywoodProductRow(productById.get(row.product_id))).map((row) => `${row.product_id}:${row.warehouse_id}`)),
  ].sort().join("|");
  useEffect(() => {
    if (!isOpen || !sheetKeys) return;
    let alive = true;
    void Promise.all(
      sheetKeys.split("|").map(async (key) => {
        const [productId, warehouseId] = key.split(":");
        return [key, await fetchAvailablePolywoodPieces(productId, warehouseId)] as const;
      })
    )
      .then((rows) => alive && setSheetPieces(new Map(rows)))
      .catch(() => undefined); // Not known: the line shows no pieces, posting checks them.
    return () => {
      alive = false;
    };
  }, [isOpen, sheetKeys, documentStatus]);
  const piecesOfRow = (row: SaleItem) => (row.polywood_sale_mode ? sheetPieces.get(`${row.product_id}:${row.warehouse_id}`) : undefined);

  // PIECES_GENERAL: which pieces every line is cut from.
  const cutPlans = piecesGeneral ? planSaleCuts(items, (row) => productById.get(row.product_id), piecesOfRow) : null;

  /** How many the line's warehouse can give: Infinity when there is no limit, or while it is not known (posting checks it). */
  const resolveItemAvailableStock = useCallback(
    (item: SaleItem) => {
      if (!polywoodOnly && !item.polywood_sale_mode) {
        return (saleAvailable(saleStock, item.product_id, item.warehouse_id) ?? Infinity) / (lineFactor(item) || 1);
      }
      const product = (products ?? []).find((p) => p.id === item.product_id);
      const pieces = polywoodOnly ? undefined : sheetPieces.get(`${item.product_id}:${item.warehouse_id}`);
      if (pieces) {
        const length = item.polywood_full_sheet_length_m || Number(product?.full_sheet_length_m) || 4;
        const summary = buildInventorySummary(item.product_id, item.warehouse_id || "", pieces, length);
        return saleSheetAvailable(item, product, summary.total_length_m, summary.full_sheet_count);
      }
      if (item.available_stock != null && Number.isFinite(Number(item.available_stock))) {
        return Number(item.available_stock);
      }
      return Number(product?.stock) || 0;
    },
    [lineFactor, products, polywoodOnly, saleStock, sheetPieces]
  );

  const salePreflightIssue = useMemo(() => {
    if (!isOpen) return null;

    return collectSaleSubmitPreflightIssues({
      canSave: canSaveInvoice,
      customerId: selectedCustomerId,
      items,
      payments,
      paidAmount: totals.paid_amount,
      grandTotal: displayTotals.grand_total,
      resolveAvailableStock: resolveItemAvailableStock,
      stockShortages,
    });
  }, [
    isOpen,
    canSaveInvoice,
    items,
    payments,
    resolveItemAvailableStock,
    stockShortages,
    selectedCustomerId,
    totals.grand_total,
    totals.paid_amount,
    displayTotals.grand_total,
  ]);
  const salePreflightHint = salePreflightIssue ? preflightMessage(t, salePreflightIssue) : undefined;
  // AST-5: the assistant watches this invoice while it is filled in (only with the assistant on; the form stays the source of truth).
  const watchDraft = draftFromForm({
    docType: "sale",
    date: docDate,
    partnerId: selectedCustomerId || null,
    // The assistant compares prices with AZN ones.
    lines: doc.active ? items.map((row) => ({ ...row, unit_price: row.unit_price * doc.factor })) : items,
    total: displayTotals.grand_total,
    paid: totals.paid_amount,
    payments,
    availableStock: (line) => gridAvailableStock(line as SaleItem),
    // DELI-PRICE: each line in the product's stock unit, by the same helpers stock and cuts use, so the
    // assistant compares a metre price with a metre cost (not with a sheet's).
    base: (_line, index) => {
      const row = items[index];
      const product = row ? productById.get(row.product_id) : undefined;
      if (!row || !product) return null;
      return {
        baseQuantity: saleLineBaseQuantity(row, product, unitsOf(product, unitsMap)),
        baseUnit: saleLineBaseUnit(product),
        listPrice: resolveInvoiceLineUnitPrice(product, {
          unit: row.unit,
          quantity: row.quantity,
          polywood_sale_mode: row.polywood_sale_mode,
          polywood_length_m: row.polywood_length_m,
          polywood_full_sheet_length_m: row.polywood_full_sheet_length_m,
          priceTier: row.price_tier,
        }),
        costProduct: isPolywoodProductRow(product) ? product : null,
      };
    },
    creditLimit,
    openReceivables,
  });
  useAssistantWatch({
    formId: "sales.invoice",
    enabled: isOpen && documentStatus !== "posted",
    draft: watchDraft,
    applyPatch: (patch) => {
      if (patch.target === "header") {
        setDocDate(String(patch.value));
        return;
      }
      const row = items[patch.index];
      if (row) handleLineEdit(row.id, cataloguePrice(formLinePatch(patch) as Partial<SaleItem>));
    },
  });
  useSavedDocumentWatch({ entityType: "sale", entityId: justPostedId, docNo, href: justPostedId ? `/sales/${justPostedId}` : "/sales" });
  const { locked: sellerLocked, lockedEmployeeId, lockedName } =
    useResponsiblePerson(employees);
  const effectiveSellerId = sellerLocked ? lockedEmployeeId : selectedSellerId;
  const seller = employees.find((e) => e.id === effectiveSellerId);
  const effectiveSellerName = sellerLocked
    ? lockedName
    : seller
      ? employeeLabel(seller, t)
      : sellerName;

  useEffect(() => {
    if (sellerLocked || selectedSellerId || !profile?.employee_id) return;
    const ownEmployee = employees.find((employee) => employee.id === profile.employee_id);
    if (!ownEmployee) return;
    setSelectedSellerId(ownEmployee.id);
    setSellerName(employeeLabel(ownEmployee, t));
  }, [employees, profile?.employee_id, selectedSellerId, sellerLocked, t]);

  const handleSellerChange = (employeeId: string, displayName: string) => {
    setSelectedSellerId(employeeId);
    setSellerName(displayName);
  };

  const handleClose = () => {
    onClose?.();
  };

  const documentLocked = (Boolean(savedSaleId) && documentStatus === "posted" && !amending) || doc.mixed;
  const ccWarehouseId = items.find((i) => i.warehouse_id)?.warehouse_id || defaultWarehouse?.id || "";
  const ccDepartmentId = ccDims.touched ? ccDims.departmentId : (ccDims.departmentId ?? ccPicker?.warehouseDepartments[ccWarehouseId] ?? null);
  // A posted invoice keeps the dimensions it was posted with (an amendment re-posts with them).
  const ccLocked = documentLocked || (Boolean(savedSaleId) && documentStatus === "posted");
  // DATE-1 (DOC_DATE_CHANGE, admins): an amendment that changes only the date is a date change in
  // place (the rows move, nothing is reversed or posted again). The fingerprint is everything the
  // amendment saves except the date (the values persistDocument builds the payload from).
  const dateChange = useDocumentDateChange(() => {
    setAmendReason(null);
    setAmendBaseline(null);
    onSuccess?.();
  });
  const amendFingerprint = JSON.stringify({
    items, payments, selectedCustomerId, effectiveSellerId, effectiveSellerName, totals, displayTotals, officialAmounts,
    deliveryAddress, deliveryType, notes, additionalExpenses, paymentType, dueDate, isOfficial, vatMode, contractId, voenVerification,
    vatReason, invoiceVatRate, pricesIncludeVat, docCurrency: doc.currency, docRate: doc.rate,
  });
  const dateOnlyAmend =
    amending && dateChange.allowed && amendBaseline !== null &&
    onlyDateChanged({ fp: amendBaseline.fp, date: amendBaseline.date }, { fp: amendFingerprint, date: docDate }, "date");
  // Payments already booked stay as they are during an admin change.
  const paymentsLocked = documentLocked || amending;
  const today = todayLocalDate();

  const persistDocument = async (mode: "draft" | "post" | "amend") => {
    if (documentLocked) {
      showToastError(t("invoice.postedLocked"));
      return;
    }
    if (!canSaveInvoice) {
      showToastError(t("invoice.noPermission"));
      return;
    }
    if (!selectedCustomerId) {
      showToastError(t("invoice.selectCustomerAlert"));
      return;
    }
    if (doc.rateMissing) {
      showToastError(t("rpcErrors.fcRateRequired"));
      return;
    }

    const filledItems = items.filter((i) => i.product_id || i.product_name.trim());
    // VAT-U5: every line carries the invoice rate (the database writes it again on save).
    const saleItems = (unifiedVat ? withInvoiceVatRate(filledItems, invoiceVatRate) : filledItems)
      .map((item) => normalizeSaleItemProductId(item, products ?? []))
      .map((item): SaleItem => ({ ...item, stock_quantity: lineStockQuantity(item) }));

    const badUnit = saleItems.map(unitError).find(Boolean);
    if (badUnit) {
      showToastError(badUnit);
      return;
    }

    const productIdError = validateSaleItemsHaveProductIds(saleItems, products ?? []);
    if (productIdError) {
      showToastError(productIdError);
      return;
    }

    const lineIssue = validateSaleInvoiceLines(saleItems, resolveItemAvailableStock, saleStockShortages(saleStock, saleItems.map((item) => ({ ...item, quantity: item.stock_quantity ?? item.quantity }))));
    if (mode !== "draft" && lineIssue) {
      showToastError(preflightMessage(t, lineIssue));
      return;
    }

    const paymentAccountIssue = validatePaymentRowsRequireAccount(payments);
    if (mode === "post" && paymentType !== "credit" && paymentAccountIssue) {
      showToastError(preflightMessage(t, paymentAccountIssue));
      return;
    }

    if (unifiedVat) {
      const vatProblem = vatUnifiedProblem({
        reduced: vatReduced,
        legalBuyer,
        canChangeVat: vatUnified.canChangeVat,
        reason: vatReason,
      });
      if (vatProblem) {
        showToastError(t(`invoice.vatUnified.errors.${vatProblem}`));
        if (vatProblem === "vat_reason_required") setVatReasonPrompt({ apply: () => undefined });
        return;
      }
    }

    if (isOfficial && !contractId) {
      showToastError(t("official.contractRequired"));
      return;
    }
    if (isOfficial && selectedCustomer && !isLegalEntityWithVoen(selectedCustomer)) {
      showToastError(t("official.noLegalCustomers"));
      return;
    }

    const paymentTotalIssue = validatePaymentsNotExceedTotal(
      totals.paid_amount,
      displayTotals.grand_total
    );
    if (mode === "post" && paymentTotalIssue) {
      showToastError(preflightMessage(t, paymentTotalIssue));
      return;
    }

    const additionalExpenseError = validateDocumentAdditionalExpenses(additionalExpenses);
    if (additionalExpenseError) {
      showToastError(additionalExpenseError);
      return;
    }

    const ccError =
      ccPicker && !ccLocked ? ccRequiredError("sale", ccPicker.required, { departmentId: ccDepartmentId, splitRuleId: null }, mode === "post") : null;
    if (ccError) {
      showToastError(t(ccError));
      return;
    }

    if (mode === "post" && cutPlans) {
      const short = saleItems.find((item) => cutPlans.get(item.id)?.short);
      if (short) {
        showToastError(t("invoice.pieces.shortLine", { product: short.product_name }));
        return;
      }
    }
    if (mode === "post" && !piecesGeneral) {
      for (const item of saleItems) {
        const product = products.find((row) => row.id === item.product_id);
        if (!isPolywoodMeterLine(item, product)) continue;
        if (!item.polywood_cut_confirmed) {
          showToastError(
            t("polywood.smartCut.pending", { product: item.product_name || t("invoice.productName") })
          );
          return;
        }
      }
    }

    setSaving(true);
    const primaryWarehouse =
      items.find((i) => i.warehouse_name)?.warehouse_name || defaultWarehouse?.name || "";

    const officialState: OfficialTransactionState = {
      isOfficial,
      contractId,
      vatMode: isOfficial ? vatMode : "none",
      voenVerification,
    };
    const officialFields = buildOfficialDocumentFields(officialState, officialAmounts);

    const issuedBy = resolveIssuedByProfileId({
      selectedEmployeeId: effectiveSellerId,
      profiles: issuerProfiles,
      currentProfileId: profile?.id,
      role: profile?.role,
    });

    const salesPayload: SaleInsert = {
      doc_no: savedSaleId && !docNo.includes(".....") ? docNo : "",
      doc_date: docDate,
      customer_id: selectedCustomerId,
      customer_name: selectedCustomer ? customerLabel(selectedCustomer, t) : "",
      seller_id: effectiveSellerId || null,
      seller_name: effectiveSellerName,
      issued_by: issuedBy,
      warehouse_name: primaryWarehouse,
      subtotal: displayTotals.subtotal,
      discount_total: displayTotals.discount_total,
      vat_total: isOfficial ? officialAmounts.vat_amount : displayTotals.vat_total,
      total_amount: displayTotals.grand_total,
      paid_amount: totals.paid_amount,
      remaining_balance: displayTotals.grand_total - totals.paid_amount,
      delivery_address: deliveryAddress,
      delivery_type: deliveryType,
      delivery_fee: totals.delivery_cost,
      note: notes,
      created_at: new Date().toISOString(),
      // VAT-U1: the database recomputes the totals from the lines; the reason travels with the header.
      // VAT-U4: the contract travels with the draft; '' / null clears it (the database checks it is this customer's).
      // VAT-U5: one rate for the invoice; the database applies it to every line.
      ...(unifiedVat
        ? {
            vat_rate: invoiceVatRate,
            // VAT-INCL-1: the lines are net either way; vat_inclusive carries the exact total of the entered prices.
            prices_include_vat: false,
            vat_inclusive: pricesIncludeVat ? vatInclusiveForSave(saleItems, unifiedTotals.total) : null,
            vat_override_reason: vatReduced ? vatReason : null,
            contract_id: contractId,
          }
        : {}),
    };

    const projectedReceivable =
      openReceivables + Math.max(0, displayTotals.grand_total - totals.paid_amount);
    if (mode === "post" && creditLimit > 0 && projectedReceivable > creditLimit) {
      setSaving(false);
      showToastError(
        t("invoice.creditLimitExceeded", {
          limit: creditLimit.toFixed(2),
          used: projectedReceivable.toFixed(2),
        })
      );
      return;
    }

    // KIT-UI: the products of the kits built here come first, and go again when the invoice is not saved.
    const kitsToMake = newKits.filter((kit) => saleItems.some((item) => item.product_id === kit.id));
    let madeKits: string[] = [];
    let savedItems = saleItems;
    if (kitsToMake.length > 0) {
      const made = await createSaleKitsAction(kitsToMake);
      if (!made.success) {
        setSaving(false);
        showToastError(made.error);
        return;
      }
      madeKits = made.created;
      const productOfKit = new Map(made.products.map((product) => [product.id, product]));
      const withCode = (item: SaleItem): SaleItem => ({ ...item, product_code: productOfKit.get(item.product_id)?.code || item.product_code });
      savedItems = saleItems.map(withCode);
      setItems((prev) => prev.map(withCode));
      setProducts((prev) => [...made.products, ...prev.filter((product) => !productOfKit.has(product.id))]);
    }

    const result = await submitSale({
      header: salesPayload,
      items: savedItems,
      payments,
      docNo: salesPayload.doc_no ?? "",
      additionalExpenses,
      // VAT-U1: no official fields at all.
      officialFields: unifiedVat ? undefined : officialFields,
      mode,
      saleId: savedSaleId,
      amendReason: amendReason ?? undefined,
      paymentType,
      dueDate: dueDate || null,
      currencyBreakdown: calcCurrencyBreakdown(saleItems),
      ...(doc.active ? { currency: doc.currency, exchangeRate: doc.factor, totalFc: Math.round(shownTotals.grand_total * 100) / 100 } : {}),
      afterSave: afterSaleSaved,
      ...(costCenters && !ccLocked ? { costCenter: { departmentId: ccDepartmentId, projectId: ccDims.projectId } } : {}),
    });

    if (!result.success) {
      // One that a saved draft already uses stays.
      if (madeKits.length > 0) {
        const taken = await discardSaleKitsAction(madeKits);
        const removed = new Set(taken.success ? taken.removed : []);
        setNewKits((prev) => prev.filter((kit) => removed.has(kit.id) || !madeKits.includes(kit.id)));
      }
      setSaving(false);
      showToastError(formatRpcError(result.error ?? t("common.error"), t));
      return;
    }

    setSaving(false);
    setNewKits([]);
    if (result.saleId) setSavedSaleId(result.saleId);
    if (result.saleId && result.status === "posted") setJustPostedId(result.saleId);
    if (result.docNo) setDocNo(result.docNo);
    setDocumentStatus(result.status === "posted" ? "posted" : "draft");

    if (mode === "amend") {
      setAmendReason(null);
      showToastSuccess(t("invoice.amend.saved"));
      onSuccess?.();
      return;
    }

    if (mode === "draft") {
      showToastSuccess(t("invoice.draftSaveSuccess"));
      if (result.saleId) onDraftSaved?.(result.saleId, result.docNo || docNo);
      return;
    }

    showToastSuccess(t("invoice.postSuccess"));
    onSuccess?.();
    if (layoutMode === "modal") handleClose();
  };

  const handlePrint = () => {
    const filledItems = items.filter((i) => i.product_id || i.product_name.trim());
    const saleItems = unifiedVat ? withInvoiceVatRate(filledItems, invoiceVatRate) : filledItems;
    invoicePrint.requestPrint({
      ...mapSaleToInvoicePrint({
        id: savedSaleId || "draft",
        doc_no: docNo,
        doc_date: docDate,
        customer_id: selectedCustomerId || null,
        customer_name: selectedCustomer ? customerLabel(selectedCustomer, t) : t("invoice.anonymousCustomer"),
        seller_name: sellerName || null,
        warehouse_name: items.find((i) => i.warehouse_name)?.warehouse_name || defaultWarehouse?.name || "",
        subtotal: displayTotals.subtotal,
        discount_total: displayTotals.discount_total,
        vat_total: isOfficial ? officialAmounts.vat_amount : displayTotals.vat_total,
        total_amount: displayTotals.grand_total,
        paid_amount: totals.paid_amount,
        remaining_balance: displayTotals.grand_total - totals.paid_amount,
        delivery_address: deliveryAddress,
        delivery_type: deliveryType,
        delivery_fee: totals.delivery_cost,
        note: notes,
        created_at: null,
        warehouse_sent: false,
        warehouse_slip_status: null,
        status: documentStatus,
        is_official: isOfficial,
        // VAT-U3: the print shows "ƏDV (rate%)" and why VAT is lower.
        ...(unifiedVat ? { vat_rate: invoiceVatRate, vat_mode: "exclusive", vat_override_reason: vatReduced ? vatReason : null, contract_id: contractId } : {}),
        // KIT-UI: a kit's components are printed under its line.
        items: saleItems.map((item) => ({ ...item, kit_parts: kitParts(saleStock, item.product_id, item.warehouse_id)?.map((p) => ({ ...p, total: p.quantity * item.quantity })) })),
        payments,
        ...(doc.active ? { currency: doc.currency, exchange_rate: doc.factor, total_fc: Math.round(shownTotals.grand_total * 100) / 100 } : {}),
      }),
      // VAT-U4: the contract picked here prints as is; a loaded one is looked up by the print.
      ...(unifiedVat && contractId && contractRef ? { contractRef } : {}),
    });
  };

  if (!isOpen) return null;

  const isPageLayout = layoutMode === "page";
  const formShellClass = isPageLayout
    ? "w-full space-y-6"
    : "my-6 w-full max-w-6xl space-y-4 rounded-2xl border border-app bg-app-card-hover p-5 shadow-sm";
  const sectionCardClass = isPageLayout ? "" : "app-card space-y-2 p-4 text-xs";
  const tableColClass = "whitespace-nowrap";

  const summaryRowClass =
    "flex items-baseline justify-between gap-4 text-sm text-[color:var(--gt-text-primary)]";
  const summaryValueClass = "shrink-0 font-mono tabular-nums text-[color:var(--gt-text-dark)]";

  // UI_UNIFIED: a missing customer is said under the customer field, every other reason stays with the buttons.
  const customerMissing = unified && !documentLocked && salePreflightIssue?.key === "invoice.selectCustomerAlert";

  const actionButtons = unified ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {amending ? (
        <p role="status" className="me-auto text-xs font-medium text-[color:var(--ds-warning)]">
          {dateOnlyAmend ? t("dateChange.formRoute") : t("invoice.amend.inProgress", { reason: amendReason ?? "" })}
        </p>
      ) : null}
      <DsButton size="sm" disabled={amending && saving} onClick={amending ? () => setAmendReason(null) : handleClose}>
        {t("common.cancel")}
      </DsButton>
      {amending ? (
        <DsButton
          variant="primary"
          size="sm"
          icon={CheckCircle2}
          disabled={Boolean(salePreflightIssue)}
          title={salePreflightHint}
          loading={saving}
          onClick={() =>
            dateOnlyAmend && savedSaleId && amendBaseline
              ? dateChange.open({ type: "sale", id: savedSaleId, label: docNo, date: amendBaseline.date, initialDate: docDate })
              : void persistDocument("amend")
          }
          data-date-only-amend={dateOnlyAmend ? "" : undefined}
        >
          {saving ? t("common.saving") : dateOnlyAmend ? t("dateChange.action") : t("invoice.amend.save")}
        </DsButton>
      ) : (
        <>
          <DeliveryActButton saleId={savedSaleId} size="sm" />
          {documentLocked && canEditPosted ? (
            <DsButton size="sm" icon={FileText} onClick={() => setAmendDialogOpen(true)}>
              {t("invoice.amend.edit")}
            </DsButton>
          ) : null}
          <DsButton size="sm" icon={FileText} disabled={documentLocked} loading={saving} onClick={() => void persistDocument("draft")}>
            {saving ? t("common.saving") : t("invoice.saveDraft")}
          </DsButton>
          <DsButton size="sm" icon={Printer} onClick={handlePrint}>
            {t("common.print")}
          </DsButton>
          <DsButton
            variant="primary"
            size="sm"
            icon={CheckCircle2}
            disabled={documentLocked || Boolean(salePreflightIssue)}
            title={salePreflightHint}
            loading={saving}
            onClick={() => void persistDocument("post")}
          >
            {saving ? t("common.saving") : t("tradeUi.post")}
          </DsButton>
          {salePreflightHint && !documentLocked && !customerMissing ? (
            <p role="status" className="w-0 min-w-full text-right text-xs font-medium text-[color:var(--ds-warning)]">
              {salePreflightHint}
            </p>
          ) : null}
        </>
      )}
    </div>
  ) : amending ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p role="status" className="me-auto text-xs font-medium text-amber-600">
        {dateOnlyAmend ? t("dateChange.formRoute") : t("invoice.amend.inProgress", { reason: amendReason ?? "" })}
      </p>
      <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => setAmendReason(null)}>
        {t("common.cancel")}
      </Button>
      <Button
        type="button"
        variant="default"
        size="sm"
        disabled={saving || Boolean(salePreflightIssue)}
        title={salePreflightHint}
        loading={saving}
        onClick={() =>
          dateOnlyAmend && savedSaleId && amendBaseline
            ? dateChange.open({ type: "sale", id: savedSaleId, label: docNo, date: amendBaseline.date, initialDate: docDate })
            : void persistDocument("amend")
        }
        data-date-only-amend={dateOnlyAmend ? "" : undefined}
      >
        <CheckCircle2 className="h-4 w-4" />
        {saving ? t("common.saving") : dateOnlyAmend ? t("dateChange.action") : t("invoice.amend.save")}
      </Button>
    </div>
  ) : (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button type="button" variant="outline" size="sm" onClick={handleClose}>
        {t("common.cancel")}
      </Button>
      {/* DELIVERY_ACT: the delivery act of the saved invoice (renders nothing while off or unsaved). */}
      <DeliveryActButton saleId={savedSaleId} size="sm" />
      {documentLocked && canEditPosted ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setAmendDialogOpen(true)}>
          <FileText className="h-4 w-4" />
          {t("invoice.amend.edit")}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={saving || documentLocked}
        loading={saving}
        onClick={() => void persistDocument("draft")}
      >
        <FileText className="h-4 w-4" />
        {saving ? t("common.saving") : t("invoice.saveDraft")}
      </Button>
      <Button
        type="button"
        variant="default"
        size="sm"
        disabled={saving || documentLocked || Boolean(salePreflightIssue)}
        title={salePreflightHint}
        loading={saving}
        onClick={() => void persistDocument("post")}
      >
        <CheckCircle2 className="h-4 w-4" />
        {saving ? t("common.saving") : t("invoice.postDocument")}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={handlePrint}>
        <Printer className="h-4 w-4" />
        {t("common.print")}
      </Button>
      {/* Say why posting is blocked; a tooltip on a disabled button is easy to miss. */}
      {salePreflightHint && !documentLocked ? (
        <p role="status" className="w-0 min-w-full text-right text-xs font-medium text-amber-500">
          {salePreflightHint}
        </p>
      ) : null}
    </div>
  );

  const pageHeader = Boolean(renderPage) && isPageLayout;
  const form = (
    <>
    <div className={layoutMode === "page" ? "w-full" : "fixed inset-0 z-50 flex items-start justify-center overflow-y-auto app-scrim p-4"}>
      <div className={formShellClass}>
        {pageHeader ? null : isPageLayout ? (
          <Card padding={false}>
            <CardHeader className="flex-row items-center justify-between gap-3 space-y-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-lg">
                    {polywoodOnly ? t("sales.polywoodInvoice") : t("invoice.newSaleTitle")}
                  </CardTitle>
                  <SalesDocumentStatusBadge status={documentStatus} />
                </div>
                <p className="mt-1 text-sm text-slate-500">
                  {t("invoice.docNoLabel")}:{" "}
                  <span className="font-mono font-semibold text-[color:var(--gt-navy)]">{docNo}</span>
                </p>
              </div>
              <label className="text-sm font-medium text-slate-600" data-assistant-anchor="date">
                {t("invoice.docDate")}
                <input
                  type="date"
                  value={docDate}
                  disabled={documentLocked}
                  onChange={(e) => setDocDate(e.target.value)}
                  className={`${INVOICE_INPUT} ml-2 mt-1 w-auto`}
                />
              {isBackdatedDocument(docDate, today) && !documentLocked ? (
                <span className="mt-1 block text-[11px] font-normal text-amber-600">{t("invoice.pastDateNote")}</span>
              ) : null}
              </label>
            </CardHeader>
          </Card>
        ) : (
          <div className="app-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-app">
                  {polywoodOnly ? t("sales.polywoodInvoice") : t("invoice.newSaleTitle")}
                </h2>
                <SalesDocumentStatusBadge status={documentStatus} />
              </div>
              <p className="text-[11px] text-app-muted">
                {t("invoice.docNoLabel")}: <span className="font-mono font-semibold text-app-accent">{docNo}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="font-semibold text-app-muted" data-assistant-anchor="date">
                {t("invoice.docDate")}
                <input
                  type="date"
                  value={docDate}
                  disabled={documentLocked}
                  onChange={(e) => setDocDate(e.target.value)}
                  className="ml-2 rounded-lg border border-app px-2 py-1 font-semibold text-app disabled:opacity-60"
                />
              {isBackdatedDocument(docDate, today) && !documentLocked ? (
                <span className="mt-1 block text-[11px] font-normal text-amber-600">{t("invoice.pastDateNote")}</span>
              ) : null}
              </label>
              <button
                type="button"
                onClick={handleClose}
                className="rounded-lg p-1 text-app-muted hover:bg-app-card-hover hover:text-app"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>
        )}
        {!pageHeader && (layoutMode === "modal" || layoutMode === "page") ? (
          <FormActionsBar fullWidth={layoutMode === "page"} className="mb-6">
            {actionButtons}
          </FormActionsBar>
        ) : null}

        <div
          className={cn(
            isPageLayout ? "w-full space-y-6" : "grid grid-cols-1 gap-4 lg:grid-cols-12"
          )}
        >
          <div className={cn(isPageLayout ? "w-full space-y-6" : "space-y-4 lg:col-span-8")}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <InvoiceDetailCard isPageLayout={isPageLayout}>
            <h3 className="flex items-center gap-1.5 border-b border-app pb-2 font-bold text-app">
              <User className="h-4 w-4 text-app-accent" />
              {t("invoice.issuedBy")}
            </h3>
            <ResponsiblePersonField
              employees={employees}
              value={effectiveSellerId}
              onChange={handleSellerChange}
            />
          </InvoiceDetailCard>

          <InvoiceDetailCard isPageLayout={isPageLayout}>
            <div className="flex items-center justify-between border-b border-[color:var(--gt-border-color)] pb-2 dark:border-slate-700">
              <h3 className="flex items-center gap-1.5 font-bold text-[color:var(--gt-text-dark)] dark:text-slate-100">
                <Building2 className="h-4 w-4 text-emerald-600" />
                {t("invoice.customerInfo")}
              </h3>
              {uiStandard ? null : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowAddCustomer((v) => !v)}
                className="h-auto px-2 py-1 text-xs font-semibold text-[color:var(--gt-navy)]"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {t("invoice.newCustomer")}
              </Button>
              )}
            </div>

            {!uiStandard && showAddCustomer && (
              <div className="space-y-2 rounded-lg border border-[color:var(--app-accent-ring)] bg-[color:var(--app-accent-soft)] p-3">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder={t("invoice.fullNamePlaceholder")}
                    value={newCustomerData.full_name}
                    onChange={(e) =>
                      setNewCustomerData((prev) => ({ ...prev, full_name: e.target.value }))
                    }
                    className="col-span-2 rounded border border-app p-1.5"
                  />
                  <input
                    type="text"
                    placeholder={t("common.phone")}
                    value={newCustomerData.phone}
                    onChange={(e) =>
                      setNewCustomerData((prev) => ({ ...prev, phone: e.target.value }))
                    }
                    className="rounded border border-app p-1.5"
                  />
                  <input
                    type="text"
                    placeholder={t("invoice.voen")}
                    value={newCustomerData.voen}
                    onChange={(e) =>
                      setNewCustomerData((prev) => ({ ...prev, voen: e.target.value }))
                    }
                    className="rounded border border-app p-1.5"
                  />
                  <input
                    type="text"
                    placeholder={t("common.company")}
                    value={newCustomerData.company_name}
                    onChange={(e) =>
                      setNewCustomerData((prev) => ({ ...prev, company_name: e.target.value }))
                    }
                    className="rounded border border-app p-1.5"
                  />
                  <input
                    type="text"
                    placeholder={t("invoice.addressLabel")}
                    value={newCustomerData.address}
                    onChange={(e) =>
                      setNewCustomerData((prev) => ({ ...prev, address: e.target.value }))
                    }
                    className="rounded border border-app p-1.5"
                  />
                </div>
                <DuplicateCandidatesPanel
                  entity="customer"
                  check={customerDuplicates}
                  onUse={(candidate) => void pickExistingCustomer(candidate)}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowAddCustomer(false)}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingCustomer}
                    loading={savingCustomer}
                    onClick={handleSaveQuickCustomer}
                  >
                    {savingCustomer ? t("common.saving") : t("common.save")}
                  </Button>
                </div>
              </div>
            )}

            {uiStandard ? (
              <EntityLookup
                entity="customer"
                value={selectedCustomerId}
                selectedLabel={selectedCustomer ? customerLabel(selectedCustomer, t) : undefined}
                where={isOfficial ? { entity_type: "legal" } : undefined}
                createDefaults={{ legal: isOfficial }}
                placeholder={placeholder(t("invoice.selectCustomer"))}
                aria-label={t("invoice.customerInfo")}
                aria-describedby={customerMissing ? "invoice-customer-missing" : undefined}
                onChange={(id, row) => {
                  const customer = (row as unknown as Customer | null) ?? null;
                  if (customer) setCustomers((prev) => mergeRecord(prev, customer));
                  handleCustomerChange(id ?? "", customer);
                }}
              />
            ) : (
            <select
              value={selectedCustomerId}
              onChange={(e) => handleCustomerChange(e.target.value)}
              className="w-full rounded-lg border border-app bg-app-card-hover p-2 font-semibold"
            >
              <option value="">{t("invoice.selectCustomer")}</option>
              {customerOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {customerLabel(c, t)}
                  {c.company_name ? ` (${c.company_name})` : ""}
                </option>
              ))}
            </select>
            )}
            {customerMissing ? (
              <p id="invoice-customer-missing" role="status" className="text-xs font-medium text-[color:var(--ds-warning)]">
                {salePreflightHint}
              </p>
            ) : null}
            {isOfficial && customerOptions.length === 0 && (
              <p className="mt-1 text-[11px] text-amber-600">{t("official.noLegalCustomers")}</p>
            )}

            {selectedCustomer && (
              <div className="space-y-0.5 border-t border-app pt-2 text-[11px] text-app-muted">
                <p>
                  <strong>{t("invoice.tel")}:</strong> {selectedCustomer.phone || "-"}
                </p>
                <p>
                  <strong>{t("invoice.voen")}:</strong> {selectedCustomer.voen || "-"}
                </p>
                {creditLimit > 0 ? (
                  <p className={openReceivables + Math.max(0, displayTotals.grand_total - totals.paid_amount) > creditLimit ? "font-semibold text-rose-600" : ""}>
                    <strong>{t("invoice.creditLimit")}:</strong>{" "}
                    {creditLimit.toFixed(2)} {t("common.currency")} · {t("invoice.openReceivables")}:{" "}
                    {openReceivables.toFixed(2)}
                  </p>
                ) : null}
              </div>
            )}
          </InvoiceDetailCard>
        </div>

        <InvoiceDetailCard
          isPageLayout={isPageLayout}
          className={cn("grid grid-cols-1 gap-3", pageHeader && unifiedVat ? "md:grid-cols-5" : "md:grid-cols-4")}
        >
          {unified ? (
            <>
              <div className="min-w-0">
                <label htmlFor="invoice-payment-type" className={INVOICE_LABEL}>{t("invoice.paymentTerms")}</label>
                <Combobox
                  id="invoice-payment-type"
                  value={paymentType}
                  disabled={documentLocked}
                  clearable={false}
                  onChange={(next) => next && setPaymentType(next as SalesPaymentType)}
                  options={[
                    { value: "cash", label: t("invoice.paymentTypeCash") },
                    { value: "credit", label: t("invoice.paymentTypeCredit") },
                    { value: "bank_transfer", label: t("invoice.paymentTypeBank") },
                  ]}
                  labels={comboboxLabels(t)}
                  locale={locale}
                  width="full"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="invoice-due-date" className={INVOICE_LABEL}>{t("invoice.dueDate")}</label>
                <DateField
                  id="invoice-due-date"
                  value={dueDate || null}
                  disabled={documentLocked}
                  onChange={(next) => setDueDate(next ?? "")}
                  locale={locale}
                  labels={dateFieldLabels(t)}
                  width="full"
                />
              </div>
            </>
          ) : (
          <>
          <label className="min-w-0">
            <span className={INVOICE_LABEL}>{t("invoice.paymentTerms")}</span>
            <select
              value={paymentType}
              disabled={documentLocked}
              onChange={(e) => setPaymentType(e.target.value as SalesPaymentType)}
              className={INVOICE_INPUT}
            >
              <option value="cash">{t("invoice.paymentTypeCash")}</option>
              <option value="credit">{t("invoice.paymentTypeCredit")}</option>
              <option value="bank_transfer">{t("invoice.paymentTypeBank")}</option>
            </select>
          </label>
          <label className="min-w-0">
            <span className={INVOICE_LABEL}>{t("invoice.dueDate")}</span>
            <input
              type="date"
              value={dueDate}
              disabled={documentLocked}
              onChange={(e) => setDueDate(e.target.value)}
              className={INVOICE_INPUT}
            />
          </label>
          </>
          )}
          {unifiedVat ? (
            <div className="min-w-0 md:col-span-2">
              <InvoiceContractField
                transactionType="sale"
                party={selectedCustomer ? { id: selectedCustomer.id, entity_type: selectedCustomer.entity_type, voen: selectedCustomer.voen } : null}
                partyName={selectedCustomer ? customerLabel(selectedCustomer, t) : undefined}
                value={contractId}
                onChange={handleContractChange}
                disabled={documentLocked}
                labelClassName={INVOICE_LABEL}
              />
            </div>
          ) : null}
          {pageHeader ? (
            <div className="min-w-0" data-assistant-anchor="date">
              <label htmlFor="invoice-doc-date" className={INVOICE_LABEL}>{t("invoice.docDate")}</label>
                <DateField
                  id="invoice-doc-date"
                  value={docDate || null}
                  disabled={documentLocked}
                  onChange={(next) => setDocDate(next ?? "")}
                  locale={locale}
                  labels={dateFieldLabels(t)}
                  width="full"
                />
              {isBackdatedDocument(docDate, today) && !documentLocked ? (
                <span className="mt-1 block text-xs text-[color:var(--ds-warning)]">{t("invoice.pastDateNote")}</span>
              ) : null}
            </div>
          ) : null}
          <DocumentCurrencyFields doc={doc} disabled={documentLocked || isOfficial} labelClassName={INVOICE_LABEL} />
          <DocumentCostCenterFields
            labelClassName={INVOICE_LABEL}
            disabled={ccLocked}
            required={Boolean(ccPicker?.required.sale)}
            value={{ departmentId: ccDepartmentId, splitRuleId: null, projectId: ccDims.projectId }}
            onChange={(next) => setCcDims({ departmentId: next.departmentId, projectId: next.projectId, touched: true })}
          />
        </InvoiceDetailCard>

        {unifiedVat ? (
          legalBuyer && selectedCustomer && !hasValidVoen(selectedCustomer) ? (
            <p className="px-1 text-xs text-[color:var(--ds-warning)]" role="status">
              {t("invoice.vatUnified.voenMissing")}
            </p>
          ) : null
        ) : (
        <div className="px-0">
          <OfficialTransactionSection
            transactionType="sale"
            partyId={selectedCustomerId || null}
            partyName={selectedCustomer ? customerLabel(selectedCustomer, t) : undefined}
            partyVoen={selectedCustomer?.voen}
            isOfficial={isOfficial}
            onIsOfficialChange={handleIsOfficialChange}
            vatMode={vatMode}
            onVatModeChange={setVatMode}
            contractId={contractId}
            onContractIdChange={setContractId}
            voenVerification={voenVerification}
            onVoenVerificationChange={setVoenVerification}
          />
        </div>
        )}

        <ItemsSectionWrap isPageLayout={isPageLayout}>
          {isPageLayout ? (
            // Wraps on a phone, and the buttons may shrink (their labels ellipsize): the header was
            // 409 px wide on a 390 px screen and the whole page scrolled sideways (UI-7 live check).
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 border-b border-[color:var(--gt-border-color)]">
              <CardTitle className="text-base">{t("invoice.invoiceItems")}</CardTitle>
              <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
                {newProductAllowed ? (
                  <InvoiceNewProductButton outlined={unified} onCreated={handleNewProductCreated} disabled={saving || documentLocked} />
                ) : null}
                {salesGrid ? null : (
                <Button type="button" variant="secondary" size="sm" className="min-w-0 max-w-full" onClick={addRow}>
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t("forms.addRow")}</span>
                </Button>
                )}
              </div>
            </CardHeader>
          ) : (
            <div className="app-table-section-bar flex-wrap px-4 py-3 text-xs font-bold">
              <span className="min-w-0 truncate">{t("invoice.invoiceItems")}</span>
              <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
                {newProductAllowed ? (
                  <InvoiceNewProductButton
                    className="h-9 px-3 text-xs"
                    onCreated={handleNewProductCreated}
                    disabled={saving || documentLocked}
                  />
                ) : null}
                {salesGrid ? null : (
                <button
                  type="button"
                  onClick={addRow}
                  className="inline-flex h-9 items-center gap-1 rounded-lg border border-app bg-app-card px-3 text-xs font-semibold text-app hover:bg-app-card-hover"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t("forms.addRow")}</span>
                </button>
                )}
              </div>
            </div>
          )}

          {polywoodOnly && defaultWarehouse ? (
            <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
              <strong>{t("common.warehouse")}:</strong> {defaultWarehouse.name}
              <span className="ml-2 text-emerald-700">({t("polywood.invoice.onlyPolywoodProducts")})</span>
            </div>
          ) : null}

          {!salesGrid && selectedRowIds.size > 0 ? (
            <div className="flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2">
              <span className="text-xs font-semibold text-rose-800">
                {t("invoice.rowsSelectedCount", { count: selectedRowIds.size })}
              </span>
              <button
                type="button"
                onClick={removeSelectedRows}
                disabled={documentLocked}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-bold text-white shadow-sm hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {t("invoice.deleteSelected", { count: selectedRowIds.size })}
                </span>
              </button>
            </div>
          ) : null}

          {/* GRID-2: with the grid a barcode is scanned into a line's product cell (same rule). */}
          {salesGrid ? null : (
          <div className="relative z-0 overflow-visible border-b border-amber-200 bg-amber-50 px-4 py-3">
            <BarcodeScanField onScan={handleBarcodeScan} disabled={saving} />
          </div>
          )}

          {salesGrid ? (
            <div className="p-2">
              <SalesLinesGrid
                items={items}
                warehouses={warehouses}
                locked={documentLocked}
                saving={saving}
                isOfficial={isOfficial}
                hideVat={unifiedVat}
                hideCurrency={doc.on}
                stockWarning={gridStockWarning}
                availableStock={gridAvailableStock}
                productHints={gridProductHints}
                stock={saleStock}
                shortages={documentLocked ? NO_SHORTAGES : stockShortages}
                onBuildKit={openKitBuilder}
                isNewKit={(row) => newKits.some((kit) => kit.id === row.product_id)}
                productWhere={gridProductWhere}
                unitOptions={gridUnitOptions}
                unitOwner={productOfRow}
                unitError={unitError}
                stockQuantity={(row) => lineStockQuantity(row) ?? row.quantity}
                stockUnit={(row) => productOfRow(row)?.unit || row.unit}
                canCut={gridCanCut}
                pieceInfo={gridPieceInfo}
                weighed={gridWeighed}
                approxStock={gridApproxStock}
                metricHint={gridMetricHint}
                onUpdate={handleLineEdit}
                onProduct={handleGridProduct}
                onBarcodeHit={handleGridBarcodeHit}
                onBarcodeMiss={(barcode) => showToastError(t("invoice.barcodeNotFound", { barcode }))}
                onQuantity={handleQuantityChange}
                onQuantityCommit={handleQuantityBlur}
                onPriceTier={handlePriceTierChange}
                onCurrency={handleCurrencyChange}
                onWarehouse={handleWarehouseSelect}
                onUnit={handleUnitChange}
                onCut={(row) => gridOpenCut(row)}
                onAdd={addRow}
                onRemove={removeRow}
                onDuplicate={duplicateRow}
                onReorder={reorderRows}
              />
              {documentLocked ? null : <SaleShortageBox stock={saleStock} shortages={stockShortages} />}
            </div>
          ) : (
          <div
            ref={gridContainerRef}
            className={cn(
              "w-full overflow-x-auto overflow-y-visible",
              isPageLayout && "border-t border-[color:var(--gt-border-color)]"
            )}
          >
            <table {...gridTableProps} className="app-table w-full text-left text-sm">
              <thead>
                <tr>
                  <ResizableTh
                    {...gridColumnProps("select")}
                    className={tableColClass}
                  >
                    <input
                      type="checkbox"
                      checked={items.length > 0 && selectedRowIds.size === items.length}
                      ref={(el) => {
                        if (el) {
                          el.indeterminate =
                            selectedRowIds.size > 0 && selectedRowIds.size < items.length;
                        }
                      }}
                      onChange={toggleSelectAllRows}
                      disabled={documentLocked}
                      aria-label={t("invoice.selectAllRows")}
                      className="h-4 w-4 cursor-pointer accent-rose-600 disabled:cursor-not-allowed"
                    />
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("idx")}
                    className={tableColClass}
                  >
                    №
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("product")}
                  >
                    {t("invoice.productName")}
                  </ResizableTh>
                  {!polywoodOnly ? (
                    <ResizableTh
                      {...gridColumnProps("warehouse")}
                      className={tableColClass}
                    >
                      {t("common.warehouse")}
                    </ResizableTh>
                  ) : null}
                  <ResizableTh
                    {...gridColumnProps("quantity")}
                    className={tableColClass}
                  >
                    {t("forms.quantity")}
                  </ResizableTh>
                  {!polywoodOnly ? (
                    <ResizableTh
                      {...gridColumnProps("unit")}
                      className={tableColClass}
                    >
                      {t("invoice.unit")}
                    </ResizableTh>
                  ) : null}
                  <ResizableTh
                    {...gridColumnProps("price")}
                    className={tableColClass}
                  >
                    {t("forms.price")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("discount")}
                    className={tableColClass}
                  >
                    {t("invoice.lineDiscount")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("info")}
                  >
                    {t("invoice.info")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("total")}
                    className={cn(tableColClass, "text-right")}
                  >
                    {t("forms.lineTotal")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("actions")}
                    className={cn(tableColClass, "text-right")}
                    aria-label={t("common.actions")}
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 overflow-visible">
                {items.map((row, idx) => (
                  <tr
                    key={row.id}
                    data-line-index={idx}
                    className={cn(
                      "overflow-visible",
                      selectedRowIds.has(row.id) && "bg-rose-50/60"
                    )}
                  >
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedRowIds.has(row.id)}
                        onChange={() => toggleRowSelected(row.id)}
                        disabled={documentLocked}
                        aria-label={t("invoice.selectRow")}
                        className="h-4 w-4 cursor-pointer accent-rose-600 disabled:cursor-not-allowed"
                      />
                    </td>
                    <td className="font-mono text-app-muted">{idx + 1}</td>
                    <td className="relative overflow-visible">
                      <div className="w-full min-w-[220px]">
                        <ProductCombobox
                          instanceId={row.id}
                          products={
                            polywoodOnly
                              ? products
                              : filterProductsForWarehouse(products, row.warehouse_id, warehouses)
                          }
                          selectedId={row.product_id}
                          selectedName={row.product_name}
                          polywoodWarehouseId={
                            isPolywoodWarehouseRow(row.warehouse_id, warehouses)
                              ? row.warehouse_id
                              : polywoodOnly
                                ? defaultWarehouse?.id || null
                                : null
                          }
                          onSelect={(prod) => void handleProductSelect(row.id, prod)}
                        />
                      </div>
                    </td>
                    {!polywoodOnly ? (
                      <td>
                        <select
                          value={row.warehouse_id}
                          onChange={(e) => handleWarehouseSelect(row.id, e.target.value)}
                          className={INVOICE_TABLE_INPUT}
                        >
                          <option value="">{t("invoice.warehouseOption")}</option>
                          {warehouses.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                        </select>
                        {row.product_id && gridAvailableStock(row) !== null ? (
                          <div className="mt-1 text-[10px] text-app-muted">
                            {t("products.stock")}: {gridAvailableStock(row)} {row.unit}
                          </div>
                        ) : null}
                      </td>
                    ) : null}
                    <td className="align-top">
                      {polywoodOnly && row.product_id ? (
                        <div className="mb-2 space-y-1 text-[10px] text-app-muted">
                          <p>
                            {t("polywood.invoice.totalLength")}: {row.polywood_total_length_m ?? row.available_stock} m
                          </p>
                          <p>
                            {t("polywood.invoice.fullSheets")}: {row.polywood_full_sheet_count ?? 0} ×{" "}
                            {row.polywood_full_sheet_length_m ?? 4}m
                          </p>
                          <select
                            value={row.polywood_sale_mode || "linear_m"}
                            onChange={(e) => {
                              const nextMode = e.target.value as "linear_m" | "full_sheet";
                              const rowProduct = products.find(
                                (product) => product.id === row.product_id
                              );
                              handleItemChange(row.id, {
                                polywood_sale_mode: nextMode,
                                unit: nextMode === "full_sheet" ? "Vərəq" : "Metr",
                                unit_price: resolvePolywoodRowUnitPrice(rowProduct, {
                                  polywood_sale_mode: nextMode,
                                  polywood_length_m: row.polywood_length_m,
                                  quantity: row.quantity,
                                  polywood_full_sheet_length_m: row.polywood_full_sheet_length_m,
                                }),
                              });
                            }}
                            className="mt-1 w-full rounded border border-app p-1 text-[10px]"
                          >
                            <option value="linear_m">{t("polywood.invoice.modeLinear")}</option>
                            <option value="full_sheet">{t("polywood.invoice.modeFullSheet")}</option>
                          </select>
                          <div className="mt-2 grid grid-cols-2 gap-1">
                            <label className="text-[10px]">
                              {t("polywood.invoice.lengthM")}
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                className="mt-0.5 w-full rounded border border-app p-1"
                                value={row.polywood_length_m ?? row.quantity ?? ""}
                                onChange={(e) => {
                                  const length = Number(e.target.value) || 0;
                                  const width = Number(row.polywood_width_m) || 0;
                                  const pieces = Number(row.polywood_pieces) || 1;
                                  handleItemChange(row.id, {
                                    polywood_length_m: length,
                                    quantity: length,
                                    polywood_total_area_m2:
                                      width > 0 ? length * width * pieces : null,
                                  });
                                }}
                                onBlur={() => {
                                  const rowProduct = products.find(
                                    (product) => product.id === row.product_id
                                  );
                                  if (!rowProduct) return;
                                  handleItemChange(row.id, {
                                    unit_price: resolvePolywoodRowUnitPrice(rowProduct, row),
                                    polywood_cut_confirmed: false,
                                  });
                                  void handlePolywoodQuantityBlur(row.id);
                                }}
                              />
                            </label>
                            <label className="text-[10px]">
                              {t("polywood.invoice.widthM")}
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                className="mt-0.5 w-full rounded border border-app p-1"
                                value={row.polywood_width_m ?? ""}
                                onChange={(e) => {
                                  const width = Number(e.target.value) || 0;
                                  const length =
                                    Number(row.polywood_length_m ?? row.quantity) || 0;
                                  const pieces = Number(row.polywood_pieces) || 1;
                                  handleItemChange(row.id, {
                                    polywood_width_m: width,
                                    polywood_total_area_m2:
                                      width > 0 ? length * width * pieces : null,
                                  });
                                }}
                              />
                            </label>
                            <label className="text-[10px]">
                              {t("polywood.invoice.pieces")}
                              <input
                                type="number"
                                min="1"
                                step="1"
                                className="mt-0.5 w-full rounded border border-app p-1"
                                value={row.polywood_pieces ?? 1}
                                onChange={(e) => {
                                  const pieces = Math.max(1, Number(e.target.value) || 1);
                                  const length =
                                    Number(row.polywood_length_m ?? row.quantity) || 0;
                                  const width = Number(row.polywood_width_m) || 0;
                                  handleItemChange(row.id, {
                                    polywood_pieces: pieces,
                                    polywood_total_area_m2:
                                      width > 0 ? length * width * pieces : null,
                                  });
                                }}
                              />
                            </label>
                            <label className="text-[10px]">
                              {t("polywood.invoice.totalAreaM2")}
                              <input
                                type="number"
                                readOnly
                                className="mt-0.5 w-full rounded border border-app bg-app-surface p-1"
                                value={row.polywood_total_area_m2 ?? ""}
                              />
                            </label>
                            <label className="col-span-2 text-[10px]">
                              {t("polywood.invoice.cuttingOption")}
                              <select
                                className="mt-0.5 w-full rounded border border-app p-1"
                                value={row.polywood_cutting_option || ""}
                                onChange={(e) =>
                                  handleItemChange(row.id, {
                                    polywood_cutting_option: e.target.value || null,
                                  })
                                }
                              >
                                <option value="">{t("common.select")}</option>
                                <option value="straight">{t("polywood.invoice.cutStraight")}</option>
                                <option value="custom">{t("polywood.invoice.cutCustom")}</option>
                              </select>
                            </label>
                            <label className="col-span-2 text-[10px]">
                              {t("polywood.invoice.edgeOption")}
                              <select
                                className="mt-0.5 w-full rounded border border-app p-1"
                                value={row.polywood_edge_option || ""}
                                onChange={(e) =>
                                  handleItemChange(row.id, {
                                    polywood_edge_option: e.target.value || null,
                                  })
                                }
                              >
                                <option value="">{t("common.select")}</option>
                                <option value="none">{t("polywood.invoice.edgeNone")}</option>
                                <option value="banded">{t("polywood.invoice.edgeBanded")}</option>
                              </select>
                            </label>
                          </div>
                        </div>
                      ) : null}
                      <input
                        type="number"
                        min="0"
                        step={
                          row.unit === "m²" ||
                          (polywoodOnly && row.polywood_sale_mode === "linear_m") ||
                          isPolywoodMeterLine(
                            row,
                            products.find((product) => product.id === row.product_id)
                          )
                            ? "0.001"
                            : "1"
                        }
                        value={row.quantity}
                        onChange={(e) => handleQuantityChange(row, Number(e.target.value) || 0)}
                        onBlur={() => handleQuantityBlur(row)}
                        className={`${INVOICE_TABLE_INPUT} text-center font-mono`}
                      />
                      {(polywoodOnly && row.polywood_sale_mode) ||
                      isPolywoodMeterLine(
                        row,
                        products.find((product) => product.id === row.product_id)
                      ) ? (
                        <p className="mt-0.5 text-center text-[10px] text-app-muted">
                          {row.polywood_sale_mode === "full_sheet"
                            ? t("polywood.invoice.qtySheets")
                            : t("polywood.invoice.qtyMeters")}
                        </p>
                      ) : null}
                      {(() => {
                        const stockWarning = getSaleLineStockWarning(
                          row,
                          resolveItemAvailableStock(row)
                        );
                        if (!stockWarning) return null;
                        return (
                          <p
                            role="alert"
                            className="mt-1 flex items-start gap-1 rounded bg-amber-50 px-1.5 py-1 text-[10px] font-medium text-amber-800"
                          >
                            <AlertTriangle className="mt-px h-3 w-3 shrink-0" aria-hidden />
                            <span>{preflightMessage(t, stockWarning)}</span>
                          </p>
                        );
                      })()}
                      {!polywoodOnly && row.unit === "m²" && row.polywood_total_area_m2 ? (
                        <p className="mt-0.5 text-center text-[10px] text-app-muted">
                          {row.polywood_total_area_m2.toFixed(3)} m²
                        </p>
                      ) : null}
                    </td>
                    {!polywoodOnly ? (
                      <td className="align-top">
                        <select
                          value={row.unit}
                          onChange={(e) => handleUnitChange(row.id, e.target.value)}
                          disabled={!row.product_id}
                          className={INVOICE_TABLE_INPUT}
                        >
                          {(row.product_id
                            ? getProductSaleUnitOptions(
                                products.find((product) => product.id === row.product_id)
                              )
                            : (["Ədəd", "Metr", "m²", "Şət"] as const)
                          ).map((unit) => (
                            <option key={unit} value={unit}>
                              {unit}
                            </option>
                          ))}
                        </select>
                        {(() => {
                          const rowProduct = products.find(
                            (product) => product.id === row.product_id
                          );
                          if (!rowProduct || !isDimensionalInvoiceProduct(rowProduct)) return null;
                          return (
                            <button
                              type="button"
                              disabled={!row.warehouse_id}
                              onClick={() =>
                                setCutPieceModal({
                                  rowId: row.id,
                                  productId: row.product_id,
                                  warehouseId: row.warehouse_id,
                                  productName: row.product_name,
                                  defaultWidthM: Number(rowProduct.base_width) || 0,
                                })
                              }
                              className="mt-1 flex w-full items-center justify-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Scissors className="h-3 w-3 shrink-0" />
                              <span className="truncate">{t("invoice.selectCut")}</span>
                            </button>
                          );
                        })()}
                      </td>
                    ) : null}
                    <td>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          step={row.vat_in ? "any" : "0.01"}
                          value={row.unit_price}
                          onChange={(e) =>
                            handleLineEdit(row.id, { unit_price: Number(e.target.value) || 0 })
                          }
                          className={cn(formTableCompactControlClass, "w-24 min-w-[96px] shrink-0 font-mono")}
                        />
                        <select
                          value={row.price_tier || "retail"}
                          disabled={documentLocked || isOfficial || !row.product_id}
                          onChange={(e) => handlePriceTierChange(row, e.target.value as PriceTier)}
                          className={cn(formTableCompactSelectClass, "w-[110px] min-w-[110px] shrink-0")}
                          title={t("invoice.priceTier")}
                        >
                          <option value="retail">{t("invoice.priceTierRetail")}</option>
                          <option value="wholesale">{t("invoice.priceTierWholesale")}</option>
                          <option value="distributor">{t("invoice.priceTierDistributor")}</option>
                        </select>
                        {doc.on ? null : (
                        <select
                          value={row.currency || "AZN"}
                          disabled={documentLocked || isOfficial || !row.product_id}
                          onChange={(e) => handleCurrencyChange(row, e.target.value as InvoiceCurrency)}
                          className={cn(formTableCompactSelectClass, "w-[70px] min-w-[70px] shrink-0")}
                          title={t("invoice.lineCurrency")}
                        >
                          <option value="AZN">AZN</option>
                          <option value="USD">USD</option>
                          <option value="EUR">EUR</option>
                        </select>
                        )}
                      </div>
                      {!doc.on && row.currency && row.currency !== "AZN" ? (
                        <input
                          type="number"
                          min="0"
                          step="0.0001"
                          value={row.exchange_rate || 1}
                          disabled={documentLocked}
                          onChange={(e) =>
                            handleItemChange(row.id, {
                              exchange_rate: Number(e.target.value) || 1,
                            })
                          }
                          className={cn(formTableCompactControlClass, "mt-1 font-mono")}
                          placeholder={t("invoice.exchangeRate")}
                          title={t("invoice.exchangeRate")}
                        />
                      ) : null}
                      {(() => {
                        const rowProduct = products.find((product) => product.id === row.product_id);
                        const metricLine =
                          isPolywoodMeterLine(row, rowProduct) ||
                          (row.unit === "Metr" &&
                            rowProduct &&
                            isDimensionalInvoiceProduct(rowProduct)) ||
                          (row.polywood_sale_mode && rowProduct && isPolywoodProductRow(rowProduct));
                        if (!metricLine || !row.unit_price) return null;
                        const barLengthM =
                          row.polywood_full_sheet_length_m ||
                          Number(rowProduct?.base_length ?? rowProduct?.full_sheet_length_m) ||
                          4;
                        return (
                          <MetricLinePriceHint
                            unitPrice={row.unit_price}
                            barLengthM={barLengthM}
                            mode={row.polywood_sale_mode || "linear_m"}
                          />
                        );
                      })()}
                    </td>
                    <td>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          step={row.discount_type === "fixed" ? "0.01" : "0.1"}
                          min="0"
                          value={row.discount_percent}
                          onChange={(e) =>
                            handleItemChange(row.id, {
                              discount_percent: Number(e.target.value) || 0,
                            })
                          }
                          className={cn(
                            formTableCompactControlClass,
                            "min-w-0 flex-1 text-center font-mono text-amber-700"
                          )}
                        />
                        <select
                          value={row.discount_type || "percentage"}
                          onChange={(e) =>
                            handleItemChange(row.id, {
                              discount_type: e.target.value as DiscountType,
                            })
                          }
                          className={cn(formTableCompactSelectClass, "w-[64px] min-w-[64px] shrink-0")}
                          title={t("invoice.discountType")}
                        >
                          <option value="percentage">{t("invoice.discountPercentOption")}</option>
                          <option value="fixed">{t("invoice.discountFixedOption")}</option>
                        </select>
                      </div>
                    </td>
                    <td>
                      <input
                        type="text"
                        placeholder={t("invoice.notePlaceholder")}
                        value={row.extra_info}
                        onChange={(e) => handleItemChange(row.id, { extra_info: e.target.value })}
                        className={INVOICE_TABLE_INPUT}
                      />
                    </td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {row.total.toFixed(2)}
                    </td>
                    <td className="text-right">
                      <div className="flex items-center justify-end gap-2">
                        {(() => {
                          const rowProduct = products.find(
                            (product) => product.id === row.product_id
                          );
                          if (
                            polywoodOnly ||
                            !rowProduct ||
                            !isDimensionalInvoiceProduct(rowProduct) ||
                            !row.warehouse_id
                          ) {
                            return null;
                          }
                          return (
                            <button
                              type="button"
                              onClick={() =>
                                setCutPieceModal({
                                  rowId: row.id,
                                  productId: row.product_id,
                                  warehouseId: row.warehouse_id,
                                  productName: row.product_name,
                                  defaultWidthM: Number(rowProduct.base_width) || 0,
                                })
                              }
                              disabled={documentLocked}
                              title={t("invoice.selectCut")}
                              className="text-app-muted hover:text-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Scissors className="h-4 w-4" />
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => removeRow(row.id)}
                          disabled={documentLocked}
                          title={t("forms.remove")}
                          className="text-app-muted hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </ItemsSectionWrap>

        <DocumentFooter>
        {isPageLayout ? (
          <DocumentFooterTotals>
              <Card className="text-sm" data-assistant-anchor="total">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{t("common.total")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 pt-0">
                  <div className="space-y-2">
                    <div className={summaryRowClass}>
                      <span className="min-w-0 truncate">{t("invoice.subtotal")}</span>
                      <span className={summaryValueClass}>{shownTotals.subtotal.toFixed(2)}</span>
                    </div>
                    <div className={cn(summaryRowClass, "text-rose-600")}>
                      <span className="min-w-0 truncate">{t("invoice.lineDiscountTotal")}</span>
                      <span className={cn(summaryValueClass, "text-rose-600")}>
                        -{shownTotals.line_discount_total.toFixed(2)}
                      </span>
                    </div>
                    <div className="space-y-2 rounded-lg border border-[color:var(--gt-border-color)] bg-[color:var(--gt-bg-main)] p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-[color:var(--gt-text-primary)]">
                        {t("invoice.globalDiscount", { currency: shownCurrency })}
                      </p>
                      <div className="flex gap-2">
                        {unified ? (
                          <SegmentedControl
                            size="sm"
                            label={t("invoice.globalDiscount", { currency: shownCurrency })}
                            value={globalDiscountMode}
                            onValueChange={(next) => changeGlobalDiscount(next as GlobalDiscountMode, globalDiscountValue)}
                            options={[
                              { id: "percent", label: "%" },
                              { id: "amount", label: shownCurrency },
                            ]}
                          />
                        ) : (
                        <select
                          value={globalDiscountMode}
                          onChange={(e) =>
                            changeGlobalDiscount(e.target.value as GlobalDiscountMode, globalDiscountValue)
                          }
                          className="w-1/3 rounded-lg border border-[color:var(--gt-border-color)] bg-[color:var(--gt-panel-bg)] px-2 py-1.5 text-xs text-[color:var(--gt-text-dark)]"
                        >
                          <option value="percent">%</option>
                          <option value="amount">{shownCurrency}</option>
                        </select>
                        )}
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={globalDiscountValue}
                          onChange={(e) => changeGlobalDiscount(globalDiscountMode, Number(e.target.value) || 0)}
                          className="w-2/3 rounded-lg border border-[color:var(--gt-border-color)] bg-[color:var(--gt-panel-bg)] px-2 py-1.5 text-right font-mono text-sm text-[color:var(--gt-text-dark)]"
                        />
                      </div>
                      {shownTotals.global_discount_total > 0 ? (
                        <div className={cn(summaryRowClass, "text-rose-600")}>
                          <span className="min-w-0 truncate">{t("invoice.globalDiscountApplied")}</span>
                          <span className={cn(summaryValueClass, "text-rose-600")}>
                            -{shownTotals.global_discount_total.toFixed(2)}
                          </span>
                        </div>
                      ) : null}
                    </div>
                    <div className={cn(summaryRowClass, "text-rose-600")}>
                      <span className="min-w-0 truncate">{t("invoice.discountTotal")}</span>
                      <span className={cn(summaryValueClass, "text-rose-600")}>
                        -{shownTotals.discount_total.toFixed(2)}
                      </span>
                    </div>
                    {isOfficial ? (
                      <div className="space-y-2 rounded-lg border border-[color:var(--gt-border-color)] bg-[color:var(--gt-bg-main)] p-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-[color:var(--gt-text-primary)]">
                          {t("invoice.vatToggleLabel")}
                        </p>
                        <div className="inline-flex overflow-hidden rounded-lg border border-[color:var(--gt-border-color)]">
                          <button
                            type="button"
                            onClick={() => setVatMode("none")}
                            className={cn(
                              "px-3 py-1.5 text-xs font-semibold",
                              vatMode === "none"
                                ? "bg-[color:var(--gt-text-dark)] text-white"
                                : "bg-[color:var(--gt-panel-bg)] text-[color:var(--gt-text-primary)]"
                            )}
                          >
                            {t("invoice.vatOff")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setVatMode("exclusive")}
                            className={cn(
                              "px-3 py-1.5 text-xs font-semibold",
                              vatMode !== "none"
                                ? "bg-[color:var(--gt-accent-green)] text-[color:var(--app-primary-foreground)]"
                                : "bg-[color:var(--gt-panel-bg)] text-[color:var(--gt-text-primary)]"
                            )}
                          >
                            {t("invoice.vatOn", { rate: defaultVatRate })}
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {totals.delivery_cost > 0 && (
                      <div className={summaryRowClass}>
                        <span className="min-w-0 truncate">{t("invoice.deliveryCost")}</span>
                        <span className={summaryValueClass}>+{(totals.delivery_cost / doc.factor).toFixed(2)}</span>
                      </div>
                    )}
                    <div className={summaryRowClass}>
                      <span className="min-w-0 truncate">{t("forms.additionalExpenses")}</span>
                      <span className={summaryValueClass}>+{(additionalExpensesTotal / doc.factor).toFixed(2)}</span>
                    </div>
                  </div>
                  {hasMixedCurrency ? (
                    <div className="border-t border-[color:var(--gt-border-color)] pt-2 pb-2 text-xs">
                      <span className="text-app-muted">{t("invoice.currencyBreakdown")}: </span>
                      {Object.entries(currencyBreakdown)
                        .map(([cur, amount]) => `${amount.toFixed(2)} ${cur}`)
                        .join(" · ")}
                    </div>
                  ) : null}
                  <div className="border-t border-[color:var(--gt-border-color)] pt-4">
                    {unifiedVat ? (
                      <VatUnifiedSummary
                        totals={fcUnifiedTotals ?? unifiedTotals}
                        currency={doc.active ? doc.currency : undefined}
                        companyRate={vatUnified.rate}
                    rate={invoiceVatRate}
                    onRateChange={handleInvoiceVatRateChange}
                    priceIncludesVat={pricesIncludeVat}
                    onPriceIncludesVatChange={setPricesIncludeChoice}
                    reduced={vatReduced}
                    legalBuyer={legalBuyer}
                    reason={vatReason}
                    locked={documentLocked}
                    onEditReason={() => setVatReasonPrompt({ apply: () => undefined })}
                      />
                    ) : isOfficial ? (
                      <OfficialTotalsBreakdown amounts={officialAmounts} isOfficial={isOfficial} />
                    ) : (
                      <div className="flex items-baseline justify-between gap-4">
                        <span className="text-base font-bold text-[color:var(--gt-text-dark)]">
                          {t("invoice.grandTotal")}
                        </span>
                        <span className="shrink-0 font-mono text-2xl font-bold tabular-nums text-[color:var(--gt-accent-green)]">
                          {shownTotals.grand_total.toFixed(2)} {shownCurrency}
                        </span>
                      </div>
                    )}
                    <AznEquivalent doc={doc} azn={displayTotals.grand_total} />
                  </div>
                </CardContent>
              </Card>
          </DocumentFooterTotals>
        ) : null}

        <DocumentFooterMain>
        <BottomTabsWrap isPageLayout={isPageLayout}>
            <div
              className={cn(
                "flex flex-wrap gap-1 p-1",
                isPageLayout
                  ? "rounded-lg border border-[color:var(--gt-border-color)] bg-[color:var(--gt-bg-main)]"
                  : "rounded-xl border border-app bg-app-card"
              )}
            >
              {(
                [
                  ["delivery", t("invoice.delivery"), Truck],
                  ["expenses", t("forms.additionalExpenses"), ClipboardList],
                  ["notes", t("invoice.operationNotes"), FileText],
                  ["payments", t("invoice.multiPayment"), CreditCard],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setBottomTab(id)}
                  className={cn(
                    "inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold",
                    bottomTab === id
                      ? isPageLayout
                        ? "bg-[color:var(--gt-accent-green)] text-[color:var(--app-primary-foreground)]"
                        : "bg-[image:var(--app-gradient)] text-white"
                      : isPageLayout
                        ? "text-[color:var(--gt-text-primary)] hover:bg-white"
                        : "text-app-muted hover:bg-app-card-hover"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>

            {bottomTab === "delivery" ? (
          <div className={`${INVOICE_CARD} space-y-3`}>
            <h4 className="flex items-center gap-1.5 border-b border-app pb-2 text-sm font-bold text-app">
              <Truck className="h-4 w-4 shrink-0 text-app-accent" />
              <span className="truncate">{t("invoice.delivery")}</span>
            </h4>
            <label className="block min-w-0">
              <span className={INVOICE_LABEL}>{t("invoice.deliveryAddress")}</span>
              <input
                type="text"
                value={deliveryAddress}
                disabled={documentLocked}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder={t("invoice.addressPlaceholder")}
                className={INVOICE_INPUT}
              />
            </label>
            <label className="block min-w-0">
              <span className={INVOICE_LABEL}>{t("invoice.deliveryType")}</span>
              {unified ? (
                <Combobox
                  value={deliveryType}
                  disabled={documentLocked}
                  clearable={false}
                  onChange={(next) => next && setDeliveryType(next as "paid" | "free")}
                  options={[
                    { value: "free", label: t("invoice.deliveryFree") },
                    { value: "paid", label: t("invoice.deliveryPaid") },
                  ]}
                  labels={comboboxLabels(t)}
                  locale={locale}
                  width="full"
                  aria-label={t("invoice.deliveryType")}
                />
              ) : (
              <select
                value={deliveryType}
                disabled={documentLocked}
                onChange={(e) => setDeliveryType(e.target.value as "paid" | "free")}
                className={INVOICE_INPUT}
              >
                <option value="free">{t("invoice.deliveryFree")}</option>
                <option value="paid">{t("invoice.deliveryPaid")}</option>
              </select>
              )}
            </label>
            {deliveryType === "paid" && (
              <label className="block min-w-0">
                <span className={INVOICE_LABEL}>{t("invoice.deliveryFee")}</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={deliveryFee}
                  disabled={documentLocked}
                  onChange={(e) => setDeliveryFee(Number(e.target.value) || 0)}
                  className={`${INVOICE_INPUT} font-mono`}
                />
              </label>
            )}
          </div>
            ) : null}

            {bottomTab === "expenses" ? (
          <DocumentAdditionalExpensesSection
            expenses={additionalExpenses}
            onChange={setAdditionalExpenses}
            accounts={accounts}
            disabled={saving || documentLocked}
            className="text-xs"
          />
            ) : null}

            {bottomTab === "notes" ? (
              <div className={`${INVOICE_CARD} space-y-3`}>
                <h4 className="flex items-center gap-1.5 border-b border-app pb-2 text-sm font-bold text-app">
                  <FileText className="h-4 w-4 shrink-0 text-app-accent" />
                  <span className="truncate">{t("invoice.operationNotes")}</span>
                </h4>
                <textarea
                  rows={6}
                  value={notes}
                  disabled={documentLocked}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t("invoice.notePlaceholder")}
                  className={INVOICE_TEXTAREA}
                />
              </div>
            ) : null}

            {bottomTab === "payments" ? (
          <div className={`${INVOICE_CARD} space-y-3`} data-assistant-anchor="payments">
            <div className="flex items-center justify-between gap-2 border-b border-app pb-2">
              <h4 className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-app">
                <CreditCard className="h-4 w-4 shrink-0 text-emerald-600" />
                <span className="truncate">{t("invoice.multiPayment")}</span>
              </h4>
              <button
                type="button"
                onClick={addPaymentRow}
                disabled={paymentsLocked}
                className="btn-secondary flex shrink-0 items-center gap-1 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("invoice.addAccount")}
              </button>
            </div>
            <OfficialPaymentSplitBanner amounts={officialAmounts} isOfficial={isOfficial} />
            <div className="space-y-2">
              {payments.map((p) => (
                <div
                  key={p.id}
                  className="grid grid-cols-1 gap-2 rounded-xl border border-app bg-app-card-hover p-2 sm:grid-cols-[minmax(0,1fr)_9rem_8rem_auto]"
                >
                  {uiStandard ? (
                    <EntityLookup
                      entity="account"
                      value={p.account_id}
                      selectedLabel={(() => {
                        const acc = accounts.find((a) => a.id === p.account_id);
                        return acc ? formatTreasuryAccountLabel(acc, t) : undefined;
                      })()}
                      placeholder={placeholder(t("invoice.accountOption"))}
                      disabled={paymentsLocked}
                      aria-label={placeholder(t("invoice.accountOption"))}
                      onChange={(id, row) => {
                        if (row) setAccounts((prev) => mergeRecord(prev, row as unknown as Account));
                        handleAccountChange(p.id, id ?? "");
                      }}
                    />
                  ) : (
                  <select
                    value={p.account_id}
                    disabled={paymentsLocked}
                    onChange={(e) => handleAccountChange(p.id, e.target.value)}
                    className={INVOICE_INPUT}
                  >
                    <option value="">{t("invoice.accountOption")}</option>
                    {accounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {formatTreasuryAccountLabel(acc, t)}
                      </option>
                    ))}
                  </select>
                  )}
                  {unified ? (
                    <DateField
                      aria-label={t("invoice.paymentDate")}
                      value={p.date || docDate || null}
                      invalid={Boolean(p.date && (p.date < docDate || p.date > today))}
                      disabled={paymentsLocked}
                      onChange={(next) => updatePayment(p.id, { date: next ?? undefined })}
                      locale={locale}
                      labels={dateFieldLabels(t)}
                      width="full"
                    />
                  ) : (
                  <input
                    type="date"
                    aria-label={t("invoice.paymentDate")}
                    min={docDate}
                    max={today}
                    value={p.date || docDate}
                    disabled={paymentsLocked}
                    onChange={(e) => updatePayment(p.id, { date: e.target.value || undefined })}
                    className={INVOICE_INPUT}
                  />
                  )}
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder={t("invoice.amountPlaceholder")}
                    value={p.amount}
                    disabled={paymentsLocked}
                    onChange={(e) =>
                      updatePayment(p.id, { amount: Number(e.target.value) || 0 })
                    }
                    className={`${INVOICE_INPUT} text-right font-mono font-bold`}
                  />
                  <button
                    type="button"
                    disabled={paymentsLocked}
                    onClick={() => removePaymentRow(p.id)}
                    className="flex h-10 w-10 items-center justify-center rounded-lg text-app-muted hover:bg-rose-500/10 hover:text-rose-600"
                    aria-label={t("common.delete")}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-auto space-y-1 border-t border-app pt-2">
              <div className="flex items-center justify-between gap-3 text-xs font-semibold">
                <span className="text-app-muted">{t("invoice.paidTotal")}</span>
                <span className="font-mono tabular-nums text-emerald-600">
                  {totals.paid_amount.toFixed(2)} {t("common.currency")}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 text-xs font-semibold">
                <span className="text-app-muted">{t("invoice.remainingDebt")}</span>
                <span className="font-mono tabular-nums text-rose-600">
                  {totals.remaining_balance.toFixed(2)} {t("common.currency")}
                </span>
              </div>
            </div>
          </div>
            ) : null}
        </BottomTabsWrap>
        </DocumentFooterMain>
        </DocumentFooter>
          </div>

          {!isPageLayout ? (
          <div className="lg:col-span-4">
          <div className="sticky top-4 h-fit w-full self-start">
            <div className="flex h-fit flex-col rounded-xl app-toolbar p-4 text-xs shadow-lg">
              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-4 text-slate-100">
                  <span className="min-w-0 truncate">{t("invoice.subtotal")}</span>
                  <span className="shrink-0 font-mono text-sm tabular-nums">
                    {shownTotals.subtotal.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-4 text-rose-200">
                  <span className="min-w-0 truncate">{t("invoice.lineDiscountTotal")}</span>
                  <span className="shrink-0 font-mono text-sm tabular-nums">
                    -{shownTotals.line_discount_total.toFixed(2)}
                  </span>
                </div>
                <div className="space-y-1 rounded-lg border border-white/10 bg-white/5 p-2">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-300">
                    {t("invoice.globalDiscount", { currency: shownCurrency })}
                  </p>
                  <div className="flex gap-2">
                    <select
                      value={globalDiscountMode}
                      onChange={(e) =>
                        changeGlobalDiscount(e.target.value as GlobalDiscountMode, globalDiscountValue)
                      }
                      className="w-1/3 rounded-md border border-white/30 bg-white/20 px-2 py-1 text-[11px] text-white focus:bg-white focus:text-slate-900"
                    >
                      <option value="percent" className="bg-white font-medium text-slate-900">
                        %
                      </option>
                      <option value="amount" className="bg-white font-medium text-slate-900">
                        {shownCurrency}
                      </option>
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={globalDiscountValue}
                      onChange={(e) => changeGlobalDiscount(globalDiscountMode, Number(e.target.value) || 0)}
                      className="w-2/3 rounded-md border border-white/30 bg-white/20 px-2 py-1 text-right font-mono text-white placeholder:text-white/70 focus:bg-white focus:text-slate-900"
                    />
                  </div>
                  {shownTotals.global_discount_total > 0 ? (
                    <div className="flex items-baseline justify-between gap-4 text-rose-200">
                      <span className="min-w-0 truncate">{t("invoice.globalDiscountApplied")}</span>
                      <span className="shrink-0 font-mono tabular-nums">
                        -{shownTotals.global_discount_total.toFixed(2)}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="flex items-baseline justify-between gap-4 text-rose-200">
                  <span className="min-w-0 truncate">{t("invoice.discountTotal")}</span>
                  <span className="shrink-0 font-mono text-sm tabular-nums">
                    -{shownTotals.discount_total.toFixed(2)}
                  </span>
                </div>
                {isOfficial ? (
                  <div className="space-y-1 rounded-lg border border-white/10 bg-white/5 p-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-300">
                      {t("invoice.vatToggleLabel")}
                    </p>
                    <div className="inline-flex overflow-hidden rounded-lg border border-white/20">
                      <button
                        type="button"
                        onClick={() => setVatMode("none")}
                        className={`px-3 py-1.5 text-[11px] font-semibold ${
                          vatMode === "none" ? "bg-slate-600 text-white" : "text-slate-300"
                        }`}
                      >
                        {t("invoice.vatOff")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setVatMode("exclusive")}
                        className={`px-3 py-1.5 text-[11px] font-semibold ${
                          vatMode !== "none" ? "bg-emerald-600 text-white" : "text-slate-300"
                        }`}
                      >
                        {t("invoice.vatOn", { rate: defaultVatRate })}
                      </button>
                    </div>
                  </div>
                ) : null}
                {totals.delivery_cost > 0 && (
                  <div className="flex items-baseline justify-between gap-4 text-blue-200">
                    <span className="min-w-0 truncate">{t("invoice.deliveryCost")}</span>
                    <span className="shrink-0 font-mono text-sm tabular-nums">
                      +{(totals.delivery_cost / doc.factor).toFixed(2)}
                    </span>
                  </div>
                )}
                <div className="flex items-baseline justify-between gap-4 text-amber-200">
                  <span className="min-w-0 truncate">{t("forms.additionalExpenses")}</span>
                  <span className="shrink-0 font-mono text-sm tabular-nums">
                    +{(additionalExpensesTotal / doc.factor).toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="my-4 border-y border-white/20 py-4">
                {hasMixedCurrency ? (
                  <div className="mb-2 text-xs text-white/70">
                    <span>{t("invoice.currencyBreakdown")}: </span>
                    {Object.entries(currencyBreakdown)
                      .map(([cur, amount]) => `${amount.toFixed(2)} ${cur}`)
                      .join(" · ")}
                  </div>
                ) : null}
                {unifiedVat ? (
                  <VatUnifiedSummary
                    totals={fcUnifiedTotals ?? unifiedTotals}
                    currency={doc.active ? doc.currency : undefined}
                    companyRate={vatUnified.rate}
                    rate={invoiceVatRate}
                    onRateChange={handleInvoiceVatRateChange}
                    priceIncludesVat={pricesIncludeVat}
                    onPriceIncludesVatChange={setPricesIncludeChoice}
                    reduced={vatReduced}
                    legalBuyer={legalBuyer}
                    reason={vatReason}
                    locked={documentLocked}
                    onEditReason={() => setVatReasonPrompt({ apply: () => undefined })}
                    dark
                  />
                ) : isOfficial ? (
                  <OfficialTotalsBreakdown
                    amounts={officialAmounts}
                    isOfficial={isOfficial}
                    dark
                  />
                ) : (
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-base font-bold text-white">{t("invoice.grandTotal")}</span>
                    <span className="shrink-0 font-mono text-2xl font-bold tabular-nums text-emerald-300">
                      {shownTotals.grand_total.toFixed(2)} {shownCurrency}
                    </span>
                  </div>
                )}
                <AznEquivalent doc={doc} azn={displayTotals.grand_total} dark />
              </div>
            </div>
          </div>
          </div>
          ) : null}
        </div>
      </div>
    </div>

    {kitBuilder ? (
      <KitBuilderDrawer
        kit={kitBuilder.kit}
        knownProducts={productById}
        warehouseId={kitRow?.warehouse_id || defaultWarehouse?.id || ""}
        warehouseName={kitRow?.warehouse_name || defaultWarehouse?.name || ""}
        saleId={amending ? savedSaleId : null}
        canCreate={can("can_manage_products")}
        showCost={canDelegateInvoiceIssuer(profile?.role)}
        onClose={() => setKitBuilder(null)}
        onBuild={handleKitBuilt}
        onUseExisting={handleExistingKit}
      />
    ) : null}

    {cutPieceModal ? (
      <InvoiceCutPieceModal
        open
        productId={cutPieceModal.productId}
        productName={cutPieceModal.productName}
        warehouseId={cutPieceModal.warehouseId}
        defaultWidthM={cutPieceModal.defaultWidthM}
        initialMode={cutPieceModal.mode}
        areaOnly={cutPieceModal.areaOnly}
        initial={cutPieceInitial(items.find((item) => item.id === cutPieceModal.rowId))}
        onClose={() => setCutPieceModal(null)}
        onApply={handleCutPieceApply}
      />
    ) : null}

    {cutConfirmState ? (
      <PolywoodCutConfirmModal
        state={cutConfirmState}
        onCancel={() => setCutConfirmState(null)}
        onConfirm={() => {
          const row = items.find((item) => item.id === cutConfirmState.rowId);
          const rowProduct = row
            ? products.find((product) => product.id === row.product_id)
            : undefined;
          handleItemChange(cutConfirmState.rowId, {
            polywood_length_m: cutConfirmState.requestedM,
            ...(row?.unit === "m²" ? {} : { quantity: cutConfirmState.requestedM }),
            polywood_sale_mode: "linear_m",
            polywood_cut_confirmed: true,
            ...(row?.unit === "m²" ? {} : { unit_price: doc.price(
              resolvePolywoodRowUnitPrice(rowProduct, {
                polywood_sale_mode: "linear_m",
                polywood_length_m: cutConfirmState.requestedM,
                quantity: cutConfirmState.requestedM,
                polywood_full_sheet_length_m: row?.polywood_full_sheet_length_m,
              })
            ) }),
          });
          setCutConfirmState(null);
        }}
      />
    ) : null}

    {amendDialogOpen && canEditPosted ? (
      <AmendPostedDialog
        documentNumber={docNo}
        onCancel={() => setAmendDialogOpen(false)}
        onConfirm={(reason) => {
          setAmendDialogOpen(false);
          setAmendReason(reason);
          setAmendBaseline({ fp: amendFingerprint, date: docDate });
        }}
      />
    ) : null}
    {vatReasonPrompt ? (
      <VatReasonDialog
        initialReason={vatReason}
        onCancel={() => setVatReasonPrompt(null)}
        onConfirm={(reason) => {
          const { apply } = vatReasonPrompt;
          setVatReasonPrompt(null);
          setVatReason(reason);
          apply();
        }}
      />
    ) : null}
    {dateChange.dialog}
    <ToastMessage message={toastMessage} variant={toastVariant} />
    <InvoicePrintSystem
      branding={invoicePrint.branding}
      modalOpen={invoicePrint.modalOpen}
      pendingData={invoicePrint.pendingData}
      printPayload={invoicePrint.printPayload}
      closeModal={invoicePrint.closeModal}
      confirmPrint={invoicePrint.confirmPrint}
    />
    </>
  );
  if (!renderPage || !isPageLayout) return form;
  return renderPage(
    {
      title: polywoodOnly ? t("sales.polywoodInvoice") : t("invoice.newSaleTitle"),
      docNo,
      status: <SalesDocumentStatusBadge status={documentStatus} />,
      actions: actionButtons,
    },
    form
  );
}
