"use client";

import { companyToday } from "@/lib/dates/today";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { payableAccounts } from "@/lib/currency/rates";
import { CheckCircle2, CreditCard, FileText, Plus, Trash2, User, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { supabase } from "@/lib/supabase";
import type {
  InvoiceCurrency,
  Product,
  PurchaseLineItem,
  PurchaseRecord,
  Supplier,
  Warehouse,
} from "@/types/database.types";
import {
  calcPurchaseCurrencyBreakdown,
  calcPurchaseGrandTotal,
  calcPurchaseLineTotal,
  calcPurchasePaymentsTotal,
  createEmptyPurchaseLineItem,
  createEmptyPurchasePayment,
  generatePurchaseInvoiceNumber,
  type PurchasePaymentRow,
} from "@/lib/purchases/helpers";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { useDocumentDateChange } from "@/components/documents/DocumentDateChange";
import { onlyDateChanged } from "@/lib/documents/dateChange";
import { amendPurchase, submitPurchase } from "../lib/submitPurchase";
import AmendPostedDialog from "@/components/documents/AmendPostedDialog";
import { isBackdatedDocument, todayLocalDate } from "@/lib/forms/paymentDate";
import {
  isPurchaseDraft,
  isPurchasePosted,
  type PurchaseDocumentStatus,
} from "@/lib/invoices/invoiceStatus";
import PurchaseDocumentStatusBadge from "./PurchaseDocumentStatusBadge";
import Button from "@/components/ui/button";
import Input from "@/components/ui/input";
import Select from "@/components/ui/select";
import { FormActionsBar } from "@/components/ui/form-sticky-actions";
import { ResizableTh } from "@/components/ui/table";
import { useTableResize, type TableColumnSpecs } from "@/hooks/useTableResize";
import {
  formTableCompactControlClass,
  formTableCompactSelectClass,
  formTableInputClass,
} from "@/components/ui/form-field-styles";
import {
  collectPurchaseSubmitPreflightIssues,
  preflightMessage,
  validatePaymentRowsRequireAccount,
  validatePaymentsNotExceedTotal,
  validatePurchaseInvoiceLines,
} from "@/lib/forms/documentPreflight";
import DocumentAdditionalExpensesSection from "@/components/documents/DocumentAdditionalExpensesSection";
import {
  DocumentFooter,
  DocumentFooterMain,
  DocumentFooterTotals,
} from "@/components/documents/DocumentFooter";
import {
  sumDocumentAdditionalExpenses,
  validateDocumentAdditionalExpenses,
  type DocumentAdditionalExpense,
} from "@/lib/forms/documentExpenses";
import QuickAddSupplierModal from "./QuickAddSupplierModal";
import QuickAddProductModal from "./QuickAddProductModal";
import BarcodeScanField from "@/components/documents/BarcodeScanField";
import ResponsiblePersonField from "@/components/documents/ResponsiblePersonField";
import { useResponsiblePerson } from "@/hooks/useResponsiblePerson";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { fetchProductByBarcode, findProductByBarcodeInList } from "@/lib/products/barcode";
import OfficialTransactionSection from "@/components/finance/OfficialTransactionSection";
import InvoiceContractField from "@/components/finance/InvoiceContractField";
import OfficialTotalsBreakdown from "@/components/finance/OfficialTotalsBreakdown";
import OfficialPaymentSplitBanner from "@/components/finance/OfficialPaymentSplitBanner";
import { buildOfficialPaymentAccountPatch, formatTreasuryAccountLabel } from "@/lib/finance/officialPaymentAutoFill";
import {
  buildOfficialDocumentFields,
  type OfficialTransactionState,
} from "@/lib/finance/officialTransaction";
import { calcOfficialTransactionTotals, type VatMode } from "@/lib/finance/vatEngine";
import { useTaxPayrollConfig } from "@/hooks/useTaxPayrollConfig";
import { defaultVatMode, vatRateToNumber } from "@/lib/tax/payrollConfig";
import { DEFAULT_INVOICE_ROW_COUNT, createEmptyPurchaseLineItems } from "@/lib/forms/invoiceDefaults";
import ProductCombobox from "@/components/products/ProductCombobox";
import { isKitProduct, withoutKits } from "@/lib/products/kitStock";
import { LookupScope } from "@/components/lookups/LookupScope";
import { unitChoices } from "@/lib/products/unitChoices";
import { fromStockUnit, inStockUnit, lineUnitPatch, stockQuantityMissing, stockUnit } from "@/lib/purchases/lineUnit";
import { usePurchaseLineUnits } from "../lib/useLineUnits";
import { formatQuantity } from "@/lib/dates/localeDate";
import { allowedUnits, unitFactor, unitStockQuantity, unitsOf, extraUnit, weighedLine } from "@/lib/products/productUnits";
import { useProductUnits } from "@/lib/products/productUnitsData";
import { EntityLookup, mergeRecord, type LookupRecord } from "@/components/lookups";
import { InvoiceNewProductButton, useInvoiceNewProductAllowed } from "@/components/invoices/InvoiceNewProductButton";
import { createdProductTarget, isEmptyPurchaseLine } from "@/lib/invoices/newProduct";
import { LineSelectCell, reorderByKeys } from "@/components/line-grid";
import { PurchaseLinesGrid } from "./PurchaseLinesGrid";
import { useAssistantWatch, useSavedDocumentWatch } from "@/components/assistant/useAssistantWatch";
import { draftFromForm, formLinePatch } from "@/lib/assistant/watch/formDraft";
import { Button as DsButton, DateField, useUiStandard } from "@/design-system/components";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { dateFieldLabels } from "@/i18n/uiStandardLabels";
import { useVatUnified } from "@/components/invoices/VatUnifiedFlag";
import VatUnifiedSummary from "@/components/invoices/VatUnifiedSummary";
import { AznEquivalent, DocumentCurrencyFields } from "@/components/invoices/DocumentCurrencyFields";
import { DocumentCostCenterFields, useCostCenterPicker, useCostCentersFlag } from "@/modules/accounting";
import { ccRequiredError } from "@/lib/accounting/costCenters";
import { useDocumentCurrency } from "@/components/invoices/useDocumentCurrency";
import { convertLinePrice, inDocumentCurrency, withDocumentCurrency } from "@/lib/currency/documentCurrency";
import VatReasonDialog from "@/components/invoices/VatReasonDialog";
import {
  calcVatInclusiveTotals,
  calcVatUnifiedTotals,
  hasReducedVat,
  savedInvoiceVatRate,
  linesForVatSwitch,
  linesFromSavedVatInclusive,
  savedPricesIncludeVat,
  typedNetPricePatch,
  roundLineTotal,
  vatInclusiveForSave,
  vatUnifiedProblem,
} from "@/lib/finance/vatUnified";
import {
  filterLegalSuppliers,
  isLegalEntityWithVoen,
} from "@/lib/customers/entityType";
import SupplierRatingModal from "./SupplierRatingModal";
import { rateSupplierDeliveryAction } from "../actions/supplierRating";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { formatSupplierOptionLabel, supplierDisplayName } from "@/lib/purchases/supplierScore";
import { useProcurementConfig } from "@/hooks/useProcurementConfig";
import MetricLinePriceHint from "@/components/polywood/MetricLinePriceHint";
import MetricStockIntakeFields, {
  type MetricIntakeValue,
} from "@/components/polywood/MetricStockIntakeFields";
import {
  buildMetricLengths,
  isMetricProduct,
  resolveStandardBarLengthM,
  totalMetricMeters,
  buildMetricPieces,
} from "@/lib/polywood/metricReceive";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { cutBuyPrice } from "@/lib/pieces/buyPrice";
import { formatPieces, measureUnit, totalMeasure } from "@/lib/pieces/cutProduct";
import { resolveMetricPurchaseUnitPrice } from "@/lib/polywood/metricPricing";

interface Account {
  id: string;
  name: string;
  type: string;
  is_vat_account?: boolean | null;
}

interface EmployeeOption {
  id: string;
  full_name: string | null;
}

/**
 * Column layout for the Purchase line-item grid — user-resizable via
 * `useTableResize`. Product name is the fluid column and absorbs all spare
 * width; the rest are sized to fit their inline controls.
 */
const PURCHASE_GRID_COLUMNS: TableColumnSpecs = {
  select: { width: 40, minWidth: 36, maxWidth: 60 },
  idx: { width: 44, minWidth: 36, maxWidth: 70 },
  product: { width: 320, minWidth: 272, maxWidth: 1400, grow: 1 },
  quantity: { width: 90, minWidth: 70, maxWidth: 180 },
  unit: { width: 144, minWidth: 120, maxWidth: 240 },
  price: { width: 220, minWidth: 204, maxWidth: 420 },
  total: { width: 110, minWidth: 80, maxWidth: 240 },
  actions: { width: 90, minWidth: 60, maxWidth: 120 },
};

export interface PurchasePageHeader {
  docNo: string;
  status: React.ReactNode;
  actions: React.ReactNode;
}

interface PurchaseFormProps {
  /** UI_UNIFIED: the page draws the one header (title, number, status, buttons) around the form. */
  renderPage?: (header: PurchasePageHeader, form: React.ReactNode) => React.ReactNode;
  suppliers: Supplier[];
  products: Product[];
  warehouses: Warehouse[];
  mode?: "create" | "edit";
  initialPurchase?: PurchaseRecord | null;
  layoutMode?: "modal" | "page";
  draftId?: string | null;
  onSuccess?: () => void;
  onCancel?: () => void;
  onDraftSaved?: (purchaseId: string) => void;
}

/** A line with its total redone (VAT-INCL-1). */
const purchaseLineWithTotal = (row: PurchaseLineItem): PurchaseLineItem => ({
  ...row,
  // A net price has 4 decimals, the line total is in cents.
  total: row.vat_in ? roundLineTotal(calcPurchaseLineTotal(row.quantity, row.unit_price)) : calcPurchaseLineTotal(row.quantity, row.unit_price),
});

/** The lines of a saved purchase, with the entered prices when they included VAT (VAT-INCL-1). */
const savedPurchaseLines = (purchase: PurchaseRecord): PurchaseLineItem[] =>
  linesFromSavedVatInclusive(purchase.items, purchase.vat_inclusive, Number(purchase.vat_rate) || 0).map((row) =>
    // A draft's sheet line gets its piece lengths back, so posting it makes the pieces.
    row.piece_lengths && !isPurchasePosted(purchase.status)
      ? { ...row, metric_receive_mode: "custom_pieces" as const, metric_custom_lengths: row.piece_lengths }
      : row
  );

export default function PurchaseForm({
  renderPage,
  suppliers: suppliersProp,
  products: productsProp,
  warehouses,
  mode = "create",
  initialPurchase = null,
  layoutMode = "modal",
  draftId = null,
  onSuccess,
  onCancel,
  onDraftSaved,
}: PurchaseFormProps) {
  const isEdit = mode === "edit" && !!initialPurchase;
  const isPostedDocument = isEdit && isPurchasePosted(initialPurchase?.status);
  const existingPaid = isEdit && isPostedDocument ? Number(initialPurchase?.paid_amount ?? 0) : 0;

  const [supplierList, setSupplierList] = useState(suppliersProp);
  const [productList, setProductList] = useState(productsProp);
  // KIT-2: a combined product (kit) has no stock of its own; a purchase brings in its components.
  const stockProductList = useMemo(() => withoutKits(productList), [productList]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [quickAddProductRowId, setQuickAddProductRowId] = useState<string | null>(null);

  const [invoiceNumber, setInvoiceNumber] = useState(
    () => initialPurchase?.invoice_number || generatePurchaseInvoiceNumber()
  );
  const [savedPurchaseId, setSavedPurchaseId] = useState<string | null>(
    initialPurchase?.id || draftId || null
  );
  const [documentStatus, setDocumentStatus] = useState<PurchaseDocumentStatus>(
    initialPurchase ? (isPurchaseDraft(initialPurchase.status) ? "draft" : "posted") : "draft"
  );
  // Fix F1: a posted purchase is changed only by admins (or a role granted it), after a reason.
  /** AST-5: the purchase just posted from this form (the assistant checks it for guard findings for a while). */
  const [justPostedId, setJustPostedId] = useState<string | null>(null);
  const [amendDialogOpen, setAmendDialogOpen] = useState(false);
  const [amendReason, setAmendReason] = useState<string | null>(null);
  const amending = amendReason !== null;
  const postedLocked = documentStatus === "posted" && !amending;
  /** DATE-1: what the invoice was when the amendment started (fingerprint and date). */
  const [amendBaseline, setAmendBaseline] = useState<{ fp: string; date: string } | null>(null);
  // Payments already booked stay as they are; nothing new is paid while amending.
  const paymentsLocked = documentStatus === "posted";
  const today = todayLocalDate();
  const [docDate, setDocDate] = useState(
    initialPurchase?.doc_date ||
      initialPurchase?.created_at?.slice(0, 10) ||
      companyToday()
  );
  const [dueDate, setDueDate] = useState(
    (initialPurchase as PurchaseRecord & { due_date?: string | null })?.due_date?.slice(0, 10) ||
      ""
  );
  const [supplierId, setSupplierId] = useState(initialPurchase?.supplier_id || "");
  const [warehouseId, setWarehouseId] = useState(
    initialPurchase?.warehouse_id || warehouses[0]?.id || ""
  );
  const [responsibleId, setResponsibleId] = useState(
    initialPurchase?.responsible_id || ""
  );
  const [responsibleName, setResponsibleName] = useState(
    initialPurchase?.responsible_name || ""
  );
  const [notes, setNotes] = useState(initialPurchase?.notes || "");
  const [additionalExpenses, setAdditionalExpenses] = useState<DocumentAdditionalExpense[]>([]);
  const [items, setItems] = useState<PurchaseLineItem[]>(
    initialPurchase?.items?.length
      ? savedPurchaseLines(initialPurchase)
      : createEmptyPurchaseLineItems(DEFAULT_INVOICE_ROW_COUNT)
  );
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [payments, setPayments] = useState<PurchasePaymentRow[]>([
    createEmptyPurchasePayment(),
  ]);
  const [saving, setSaving] = useState(false);
  const [isOfficialChoice, setIsOfficial] = useState(Boolean(initialPurchase?.is_official));
  const [vatMode, setVatMode] = useState<VatMode>(
    (initialPurchase?.vat_mode as VatMode) || "none"
  );
  const [contractId, setContractId] = useState<string | null>(initialPurchase?.contract_id || null);
  // VAT-U4: the plain contract field (no official section); header contract_id carries it as before.
  const handleContractChange = useCallback((id: string | null) => setContractId(id), [setContractId]);
  const [voenVerification, setVoenVerification] = useState("");
  const [ratingTarget, setRatingTarget] = useState<{
    purchaseId: string;
    supplierId: string;
  } | null>(null);
  const [ratingSaving, setRatingSaving] = useState(false);
  const {
    message: toastMessage,
    variant: toastVariant,
    showError: showToastError,
    showSuccess: showToastSuccess,
  } = useToast();
  const { can } = useAuth();
  const mayEditPosted = can("can_edit_posted_purchases");
  const { t, locale } = useI18n();
  // UI_UNIFIED: one header, one primary button, no native date inputs.
  const unified = useUiUnified();
  // UI_STANDARD (UI-2 lookups): supplier, warehouse and payment account through EntityLookup.
  const uiStandard = useUiStandard();
  // INVOICE_TOOLS (INV-1): "New product" in the items header.
  const newProductAllowed = useInvoiceNewProductAllowed();
  const { config: taxConfig, loading: taxConfigLoading } = useTaxPayrollConfig();
  const { config: procurementConfig } = useProcurementConfig();
  const defaultVatRate = vatRateToNumber(taxConfig.default_vat_rate);
  // VAT_UNIFIED (VAT-U2): no official/unofficial switch; input VAT per line at the company rate.
  const vatUnified = useVatUnified(defaultVatRate);
  const unifiedVat = vatUnified.on;
  const isOfficial = !unifiedVat && isOfficialChoice;
  const [vatReason, setVatReason] = useState<string | null>(initialPurchase?.vat_override_reason ?? null);
  const [vatReasonPrompt, setVatReasonPrompt] = useState<{ apply: () => void } | null>(null);
  // VAT-U5: one input VAT rate per invoice (null = the company rate) and "prices include VAT" (null = the
  // company default). A saved invoice keeps its rate (header, else its highest line) and its price mode.
  const savedUnified =
    initialPurchase != null &&
    (initialPurchase.vat_mode === "inclusive" || initialPurchase.vat_mode === "exclusive" || Boolean(initialPurchase.vat_override_reason) || Boolean(initialPurchase.vat_inclusive));
  const [invoiceVatChoice, setInvoiceVatChoice] = useState<number | null>(() =>
    savedUnified && initialPurchase
      ? savedInvoiceVatRate({
          headerRate: initialPurchase.vat_rate,
          lineRates: initialPurchase.items.filter((i) => i.product_id).map((i) => i.vat_rate),
          reason: initialPurchase.vat_override_reason,
        })
      : null
  );
  const [pricesIncludeChoice, setPricesIncludeChoice] = useState<boolean | null>(
    initialPurchase?.vat_inclusive ? true : savedUnified ? savedPricesIncludeVat(initialPurchase?.vat_mode) : null
  );
  const invoiceVatRate = invoiceVatChoice ?? vatUnified.rate;
  const pricesIncludeVat = pricesIncludeChoice ?? vatUnified.purchasePriceIncludesVat;
  // MULTI_CURRENCY (CUR-4): one currency and rate in the header, carried by every line.
  const doc = useDocumentCurrency(docDate, (factor, change) =>
    setItems((prev) => prev.map((row) => purchaseLineWithTotal(convertLinePrice(row, factor, change))))
  );
  const piecesGeneral = usePiecesGeneral();
  // An old invoice with a currency per line is read only.
  const documentLocked = postedLocked || doc.mixed;
  // CC-2 (COST_CENTERS): header Şöbə (default: the warehouse's, editable) and Layihə. A posted purchase keeps them.
  const costCenters = useCostCentersFlag();
  const ccPicker = useCostCenterPicker();
  const [ccDims, setCcDims] = useState<{ departmentId: string | null; projectId: string | null; touched: boolean }>(() => {
    const saved = initialPurchase as unknown as { department_id?: string | null; project_id?: string | null } | null | undefined;
    return { departmentId: saved?.department_id ?? null, projectId: saved?.project_id ?? null, touched: Boolean(saved?.department_id) };
  });
  const ccDepartmentId = ccDims.touched ? ccDims.departmentId : (ccDims.departmentId ?? ccPicker?.warehouseDepartments[warehouseId] ?? null);
  const ccLocked = documentLocked || (Boolean(savedPurchaseId) && documentStatus === "posted");
  const canEditPosted = mayEditPosted && !doc.mixed;
  if (doc.on) {
    const nextItems = withDocumentCurrency(items, doc.currency, doc.factor);
    if (nextItems !== items) setItems(nextItems);
  }
  // VAT-INCL-1: with "prices include VAT" on the lines hold net prices; off, the entered ones. Adjusted while
  // rendering (the same array comes back when there is nothing to do).
  if (unifiedVat) {
    const nextItems = linesForVatSwitch(items, pricesIncludeVat, invoiceVatRate, purchaseLineWithTotal);
    if (nextItems !== items) setItems(nextItems);
  }
  const {
    containerRef: gridContainerRef,
    tableProps: gridTableProps,
    columnProps: gridColumnProps,
  } = useTableResize(PURCHASE_GRID_COLUMNS, { storageKey: "purchase-invoice-grid-columns-v2" });
  const appliedDefaultVat = useRef(Boolean(initialPurchase));
  const canSavePurchase =
    can("can_create_purchase") ||
    can("can_edit_purchases") ||
    can("can_view_purchases") ||
    can("can_manage_finance");

  useEffect(() => {
    setSupplierList(suppliersProp);
  }, [suppliersProp]);

  useEffect(() => {
    setProductList(productsProp);
  }, [productsProp]);

  useEffect(() => {
    if (initialPurchase?.invoice_number) return;
    void supabase.rpc("peek_next_purchase_doc_no", { p_prefix: "AS" }).then(({ data }) => {
      if (typeof data === "string" && data.trim()) {
        setInvoiceNumber(data);
      }
    });
  }, [initialPurchase?.invoice_number]);

  useEffect(() => {
    if (!initialPurchase) return;
    setSavedPurchaseId(initialPurchase.id);
    setDocumentStatus(isPurchaseDraft(initialPurchase.status) ? "draft" : "posted");
    setInvoiceNumber(initialPurchase.invoice_number);
    setDocDate(
      initialPurchase.doc_date ||
        initialPurchase.created_at?.slice(0, 10) ||
        companyToday()
    );
    setDueDate(
      (initialPurchase as PurchaseRecord & { due_date?: string | null }).due_date?.slice(0, 10) ||
        ""
    );
    setSupplierId(initialPurchase.supplier_id || "");
    setWarehouseId(initialPurchase.warehouse_id || warehouses[0]?.id || "");
    setNotes(initialPurchase.notes || "");
    doc.load(
      initialPurchase.items ?? [],
      initialPurchase.doc_date || initialPurchase.created_at?.slice(0, 10) || companyToday()
    );
    if (initialPurchase.items?.length) {
      setItems(savedPurchaseLines(initialPurchase));
      setSelectedRowIds(new Set());
    }
    const rawExpenses = (initialPurchase as PurchaseRecord & { additional_expenses?: unknown })
      .additional_expenses;
    if (Array.isArray(rawExpenses)) {
      setAdditionalExpenses(rawExpenses as DocumentAdditionalExpense[]);
    }
    // `doc` is a new object on every render; the purchase is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPurchase, warehouses]);

  useEffect(() => {
    if (appliedDefaultVat.current || taxConfigLoading) return;
    appliedDefaultVat.current = true;
    setVatMode(defaultVatMode(taxConfig.default_vat_rate));
  }, [taxConfig.default_vat_rate, taxConfigLoading]);

  useEffect(() => {
    if (warehouses[0] && !warehouseId) setWarehouseId(warehouses[0].id);
  }, [warehouses, warehouseId]);

  useEffect(() => {
    void supabase
      .from("accounts")
      .select("*")
      .order("name")
      .then(({ data }) => {
        const rows = payableAccounts(data) as unknown as Account[];
        setAccounts(rows);
        if (rows[0]) {
          setPayments((prev) =>
            prev.map((p, idx) =>
              idx === 0 && !p.account_id ? { ...p, account_id: rows[0].id } : p
            )
          );
        }
      });
  }, []);

  useEffect(() => {
    void supabase
      .from("employees")
      .select("id, full_name")
      .order("full_name")
      .then(({ data }) => setEmployees((data as EmployeeOption[]) || []));
  }, []);

  const { locked: responsibleLocked, lockedEmployeeId, lockedName } =
    useResponsiblePerson(employees);
  const effectiveResponsibleId = responsibleLocked ? lockedEmployeeId : responsibleId;
  const effectiveResponsibleName = responsibleLocked ? lockedName : responsibleName;

  const handleResponsibleChange = (employeeId: string, displayName: string) => {
    setResponsibleId(employeeId);
    setResponsibleName(displayName);
  };

  const additionalExpensesTotal = useMemo(
    () => sumDocumentAdditionalExpenses(additionalExpenses),
    [additionalExpenses]
  );
  const itemsSubtotal = useMemo(() => calcPurchaseGrandTotal(items), [items]);
  const currencyBreakdown = useMemo(() => calcPurchaseCurrencyBreakdown(items), [items]);
  const hasMixedCurrency = Object.keys(currencyBreakdown).length > 1;

  // Official/VAT invoices must stay single-currency AZN - force it the moment
  // the document is marked official, in case a row was already set to a
  // foreign currency before.
  const handleIsOfficialChange = (next: boolean) => {
    setIsOfficial(next);
    if (!next) return;
    if (doc.on) doc.setCurrency("AZN");
    setItems((prev) =>
      prev.map((row) =>
        row.currency && row.currency !== "AZN" ? { ...row, currency: "AZN", exchange_rate: 1 } : row
      )
    );
  };
  const officialAmounts = useMemo(
    () =>
      calcOfficialTransactionTotals(itemsSubtotal, {
        isOfficial,
        vatMode,
        vatRate: defaultVatRate,
        additionalExpensesTotal,
      }),
    [itemsSubtotal, isOfficial, vatMode, defaultVatRate, additionalExpensesTotal]
  );
  // VAT-U5: every line carries the invoice's input VAT rate.
  const unifiedLines = useMemo(
    () =>
      items
        .filter((row) => row.product_id && Number(row.quantity) > 0)
        .map((row) => ({
          product_id: row.product_id,
          quantity: row.quantity,
          unit_price: row.unit_price,
          currency: row.currency,
          exchange_rate: row.exchange_rate,
          vat_rate: invoiceVatRate,
          vat_in: row.vat_in,
        })),
    [items, invoiceVatRate]
  );
  const unifiedTotals = useMemo(
    () =>
      pricesIncludeVat
        ? calcVatInclusiveTotals(unifiedLines, { extras: additionalExpensesTotal, extrasVat: false })
        : calcVatUnifiedTotals(unifiedLines, { extras: additionalExpensesTotal, inclusive: false, extrasVat: false }),
    [unifiedLines, additionalExpensesTotal, pricesIncludeVat]
  );
  // CUR-4: the same sums in the document currency; everything saved and paid stays in AZN.
  const fcTotals = useMemo(() => {
    if (!doc.active) return null;
    const extras = additionalExpensesTotal / doc.factor;
    const lines = inDocumentCurrency(unifiedLines);
    const vat = pricesIncludeVat
      ? calcVatInclusiveTotals(lines, { extras, extrasVat: false })
      : calcVatUnifiedTotals(lines, { extras, inclusive: false, extrasVat: false });
    const total = unifiedVat ? vat.total : calcPurchaseGrandTotal(inDocumentCurrency(items)) + extras;
    return { vat, total: Math.round(total * 100) / 100 };
  }, [doc.active, doc.factor, additionalExpensesTotal, unifiedLines, pricesIncludeVat, unifiedVat, items]);
  const vatReduced = unifiedVat && hasReducedVat(unifiedLines, vatUnified.rate);
  const grandTotal = useMemo(
    () =>
      unifiedVat
        ? unifiedTotals.total
        : isOfficial
          ? officialAmounts.grand_total
          : itemsSubtotal + additionalExpensesTotal,
    [unifiedVat, unifiedTotals.total, isOfficial, officialAmounts.grand_total, itemsSubtotal, additionalExpensesTotal]
  );
  const newPaymentsTotal = useMemo(() => calcPurchasePaymentsTotal(payments), [payments]);
  const totalPaid = existingPaid + newPaymentsTotal;
  const debt = Math.max(0, grandTotal - totalPaid);
  // AST-5: the assistant watches this purchase while it is filled in (only with the assistant on; the form stays the source of truth).
  useAssistantWatch({
    formId: "purchases.invoice",
    enabled: documentStatus !== "posted",
    draft: draftFromForm({ docType: "purchase", date: docDate, partnerId: supplierId || null, lines: items.map((row) => {
      const line = inStockUnit(row, productList.find((p) => p.id === row.product_id));
      return doc.active ? { ...line, unit_price: line.unit_price * doc.factor } : line;
    }), total: grandTotal, paid: totalPaid, payments }),
    applyPatch: (patch) => {
      if (patch.target === "header") {
        setDocDate(String(patch.value));
        return;
      }
      const row = items[patch.index];
      if (!row) return;
      const edit = formLinePatch(patch) as Partial<PurchaseLineItem>;
      handleLineEdit(row.id, fromStockUnit(row, edit.unit_price === undefined ? edit : { ...edit, unit_price: doc.price(edit.unit_price) }));
    },
  });
  useSavedDocumentWatch({ entityType: "purchase", entityId: justPostedId, docNo: invoiceNumber, href: "/purchases" });
  // DATE-1 (DOC_DATE_CHANGE, admins): an amendment that changes only the date is a date change in
  // place. The fingerprint is everything the amendment saves except the date (persistDocument's
  // header and payload values).
  const dateChange = useDocumentDateChange(() => {
    setAmendReason(null);
    setAmendBaseline(null);
    onSuccess?.();
  });
  const amendFingerprint = JSON.stringify({
    invoiceNumber, supplierId, warehouseId, dueDate, effectiveResponsibleId, effectiveResponsibleName, grandTotal, totalPaid, debt, notes,
    isOfficial, contractId, vatMode, voenVerification, officialAmounts, defaultVatRate, additionalExpensesTotal, items, payments, additionalExpenses,
    vatReason, pricesIncludeVat, docCurrency: doc.currency, docRate: doc.rate,
  });
  const dateOnlyAmend =
    amending && dateChange.allowed && amendBaseline !== null &&
    onlyDateChanged({ fp: amendBaseline.fp, date: amendBaseline.date }, { fp: amendFingerprint, date: docDate }, "date");
  const purchasePreflightIssue = useMemo(
    () =>
      collectPurchaseSubmitPreflightIssues({
        canSave: canSavePurchase,
        supplierId,
        warehouseId,
        items,
        payments,
        totalPaid,
        grandTotal,
      }),
    [canSavePurchase, grandTotal, items, payments, supplierId, totalPaid, warehouseId]
  );
  const purchasePreflightHint = purchasePreflightIssue
    ? preflightMessage(t, purchasePreflightIssue)
    : undefined;
  const selectedSupplier = useMemo(
    () => supplierList.find((s) => s.id === supplierId),
    [supplierList, supplierId]
  );
  const supplierOptions = useMemo(
    () => (isOfficial ? filterLegalSuppliers(supplierList) : supplierList),
    [supplierList, isOfficial]
  );

  useEffect(() => {
    if (!isOfficial || !supplierId) return;
    const current = supplierList.find((s) => s.id === supplierId);
    if (current && !isLegalEntityWithVoen(current)) {
      setSupplierId("");
      setContractId(null);
      setVoenVerification("");
    }
  }, [isOfficial, supplierId, supplierList]);
  const status = debt > 0 ? t("forms.statusDebtor") : t("forms.statusPaid");

  /** VAT-U2: lower input VAT needs can_change_vat and a reason (asked once). */
  const requestVatChange = (apply: () => void) => {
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
  /** VAT-U5: the rate typed in the totals box applies to every line; below the company rate needs a reason. */
  const handleInvoiceVatRateChange = (rate: number) => {
    if (rate >= vatUnified.rate) {
      setInvoiceVatChoice(rate === vatUnified.rate ? null : rate);
      setVatReason(null);
      return;
    }
    requestVatChange(() => setInvoiceVatChoice(rate));
  };

  // PURCHASE-UNIT: the unit of a line can be another one than its product's.
  const lineUnits = usePurchaseLineUnits();
  // PRODUCT-UNITS: the units each product is bought in.
  const productUnits = useProductUnits();
  /** The line with its stock quantity from the factor of its unit. */
  const withStockQuantity = (row: PurchaseLineItem): PurchaseLineItem => {
    const product = productList.find((p) => p.id === row.product_id);
    const units = unitsOf(product, productUnits);
    return product && units ? { ...row, stock_quantity: unitStockQuantity(product, units, row, "purchase") } : row;
  };

  /** WEIGHT-PURCHASE: a line in an approximate unit (3000 nails) and its weight. */
  const weighOf = (row: PurchaseLineItem) => {
    const product = productList.find((p) => p.id === row.product_id);
    const units = unitsOf(product, productUnits);
    return piecesGeneral && product && units ? weighedLine(product, units, row, "purchase") : null;
  };
  const weighable = (row: PurchaseLineItem) => Boolean(weighOf(row));

  const updateItem = (id: string, patch: Partial<PurchaseLineItem>) => {
    setItems((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        // WEIGHT-PURCHASE: another quantity or unit is weighed again.
        const reweigh = row.actual_quantity && !("actual_quantity" in patch) && ((patch.quantity !== undefined && patch.quantity !== row.quantity) || (patch.unit !== undefined && patch.unit !== row.unit));
        const updated = withStockQuantity({ ...row, ...patch, ...(reweigh ? { actual_quantity: null } : {}) });
        updated.total = purchaseLineWithTotal(updated).total;
        return updated;
      })
    );
  };

  /** PIECES_GENERAL: another unit has another price: its own, else the line's price for as many as the new unit is. */
  const withUnitPrice = (id: string, patch: Partial<PurchaseLineItem>): Partial<PurchaseLineItem> => {
    const row = items.find((item) => item.id === id);
    const product = productList.find((p) => p.id === row?.product_id);
    const units = unitsOf(product, productUnits);
    if (!piecesGeneral || !row || !product || !units || !patch.unit || patch.unit === row.unit || patch.unit_price !== undefined) return patch;
    const own = extraUnit(units, patch.unit)?.purchasePrice;
    const wasOwn = Number(extraUnit(units, row.unit)?.purchasePrice) > 0;
    const before = unitFactor(product, units, row.unit, "purchase") ?? 1;
    const factor = unitFactor(product, units, patch.unit, "purchase") ?? 1;
    const price = Number(own) > 0 ? doc.price(Number(own)) : wasOwn ? doc.price((Number(product.buy_price) || 0) * factor) : (Number(row.unit_price) * factor) / before;
    return { ...patch, unit_price: Math.round(price * 10000) / 10000 };
  };

  /** A line edited by hand: a price typed while the prices include VAT is the net price (VAT-INCL-1). */
  const handleLineEdit = (id: string, edit: Partial<PurchaseLineItem>) => {
    const patch = withUnitPrice(id, edit);
    const row = unifiedVat && pricesIncludeVat ? items.find((item) => item.id === id) : undefined;
    updateItem(id, row ? typedNetPricePatch(row, patch, invoiceVatRate) : patch);
  };

  const handleMetricIntakeChange = (
    rowId: string,
    product: Product,
    intake: MetricIntakeValue
  ) => {
    if (piecesGeneral) {
      const pieces = buildMetricPieces(intake.mode, intake.fullBarCount, intake.customLengths, product);
      const row = items.find((item) => item.id === rowId);
      const price = doc.price(cutBuyPrice(product, intake.mode === "full_bars"));
      const newPrice = row && (row.metric_receive_mode !== intake.mode || !row.unit_price) ? { unit_price: price } : {};
      updateItem(rowId, {
        metric_receive_mode: intake.mode,
        metric_full_bar_count: intake.fullBarCount,
        metric_custom_lengths: intake.customLengths,
        piece_lengths: formatPieces(pieces) || null,
        quantity: totalMeasure(pieces),
        unit: measureUnit(product),
        ...newPrice,
      });
      return;
    }
    const standardLengthM = resolveStandardBarLengthM(product);
    const lengths = buildMetricLengths(
      intake.mode,
      intake.fullBarCount,
      intake.customLengths,
      standardLengthM
    );
    const quantity = totalMetricMeters(lengths);
    const unitPrice = resolveMetricPurchaseUnitPrice(product, lengths);
    updateItem(rowId, {
      metric_receive_mode: intake.mode,
      metric_full_bar_count: intake.fullBarCount,
      metric_custom_lengths: intake.customLengths,
      piece_lengths: lengths.join(",") || null,
      quantity,
      unit: "Metr",
      total: calcPurchaseLineTotal(quantity, unitPrice),
    });
  };

  const handleProductSelect = (rowId: string, productId: string) =>
    applyProductToRow(rowId, productList.find((p) => p.id === productId));

  // UI-3 line grid: a product picked or created in a line's cell joins the list, then fills the row.
  const handleProductRecord = (rowId: string, record: LookupRecord | null) => {
    if (!record) {
      applyProductToRow(rowId, undefined);
      return;
    }
    const product = productList.find((p) => p.id === record.id) ?? (record as unknown as Product);
    if (!productList.some((p) => p.id === product.id)) setProductList((prev) => mergeRecord(prev, product));
    applyProductToRow(rowId, product);
  };

  // INV-1: a product created with "New product" goes on the first empty line (or a new one) and
  // through the same handler as a product picked in a line.
  const handleNewProductCreated = (record: LookupRecord) => {
    const target = createdProductTarget(items, isEmptyPurchaseLine, (row) => row.id);
    let rowId: string;
    if (target.kind === "line") {
      rowId = target.id;
    } else {
      const row = createEmptyPurchaseLineItem();
      rowId = row.id;
      setItems((prev) => [...prev, row]);
    }
    handleProductRecord(rowId, record);
  };

  const duplicateRow = (id: string) =>
    setItems((prev) => prev.flatMap((row) => (row.id === id ? [row, { ...row, id: createEmptyPurchaseLineItem().id }] : [row])));
  const reorderRows = (ids: string[]) => setItems((prev) => reorderByKeys(prev, ids, (row) => row.id));

  const applyProductToRow = (rowId: string, product: Product | undefined) => {
    if (!product) {
      updateItem(rowId, {
        product_id: "",
        product_code: "",
        product_name: "",
        stock_quantity: null,
        unit_price: 0,
        total: 0,
        metric_receive_mode: null,
        metric_full_bar_count: 0,
        metric_custom_lengths: "",
        piece_lengths: null,
      });
      return;
    }
    if (isKitProduct(product)) {
      showToastError(t("rpcErrors.kitNotStocked", { name: product.name }));
      return;
    }
    const existingRow = items.find((r) => r.id === rowId);
    const qty = existingRow?.quantity || 1;
    const metric = isMetricProduct(product);
    const unitPrice = metric ? (piecesGeneral ? doc.price(cutBuyPrice(product, true)) : 0) : doc.price(Number(product.buy_price) || 0);
    updateItem(rowId, {
      product_id: product.id,
      product_code: product.code,
      product_name: product.name,
      unit: metric ? (piecesGeneral ? measureUnit(product) : "Metr") : product.unit || "Ədəd",
      stock_quantity: null,
      unit_price: unitPrice,
      quantity: metric ? 0 : qty,
      total: metric ? 0 : calcPurchaseLineTotal(qty, unitPrice),
      metric_receive_mode: metric ? "full_bars" : null,
      metric_full_bar_count: 0,
      metric_custom_lengths: "",
      piece_lengths: null,
    });
  };

  const handleProductCreated = (product: Product, rowId: string) => {
    setProductList((prev) => [product, ...prev]);
    handleProductSelect(rowId, product.id);
  };

  const applyProductToPurchaseRow = (
    row: PurchaseLineItem,
    product: Product,
    quantity: number
  ): PurchaseLineItem => {
    const unitPrice = doc.price(Number(product.buy_price) || 0);
    return {
      ...row,
      product_id: product.id,
      product_code: product.code,
      product_name: product.name,
      unit: product.unit || "Ədəd",
      stock_quantity: null,
      unit_price: unitPrice,
      quantity,
      total: calcPurchaseLineTotal(quantity, unitPrice),
    };
  };

  const handleBarcodeScan = async (barcode: string) => {
    let product = findProductByBarcodeInList(productList, barcode);
    if (!product) {
      const fetched = await fetchProductByBarcode(barcode);
      if (fetched) {
        product = fetched;
        setProductList((prev) => [fetched, ...prev.filter((p) => p.id !== fetched.id)]);
      }
    }
    if (!product) {
      showToastError(t("invoice.barcodeNotFound", { barcode }));
      return;
    }
    if (isKitProduct(product)) {
      showToastError(t("rpcErrors.kitNotStocked", { name: product.name }));
      return;
    }

    setItems((prev) => {
      // A line in another unit (packs) is not raised: the scanned one is in the product's unit.
      const existing = prev.find((r) => r.product_id === product!.id && r.stock_quantity == null);
      if (existing) {
        return prev.map((row) => {
          if (row.id !== existing.id) return row;
          const quantity = row.quantity + 1;
          return {
            ...row,
            quantity,
            total: purchaseLineWithTotal({ ...row, quantity }).total,
          };
        });
      }

      const emptyRow = prev.find((r) => !r.product_id && !r.product_name.trim());
      if (emptyRow) {
        return prev.map((row) =>
          row.id === emptyRow.id ? applyProductToPurchaseRow(row, product!, 1) : row
        );
      }

      return [...prev, applyProductToPurchaseRow(createEmptyPurchaseLineItem(), product!, 1)];
    });
  };

  const handleSupplierCreated = (supplier: Supplier) => {
    setSupplierList((prev) => [supplier, ...prev]);
    setSupplierId(supplier.id);
  };

  const addRow = () => setItems((prev) => [...prev, createEmptyPurchaseLineItem()]);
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
    setPayments((prev) => [
      ...prev,
      {
        ...createEmptyPurchasePayment(),
        account_id: accounts[0]?.id || "",
      },
    ]);
  };

  const updatePayment = (id: string, patch: Partial<PurchasePaymentRow>) => {
    setPayments((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleAccountChange = (id: string, accountId: string) => {
    const patch = buildOfficialPaymentAccountPatch(
      accountId,
      id,
      accounts,
      officialAmounts,
      payments,
      isOfficial
    );
    updatePayment(id, patch);
  };

  const removePaymentRow = (id: string) => {
    if (payments.length === 1) return;
    setPayments((prev) => prev.filter((p) => p.id !== id));
  };

  const persistDocument = async (mode: "draft" | "post" | "amend") => {
    if (!canSavePurchase) {
      showToastError(t("forms.noPurchasePermission"));
      return;
    }
    if (!supplierId) {
      showToastError(t("forms.selectSupplier"));
      return;
    }
    if (!warehouseId) {
      showToastError(t("forms.selectWarehouse"));
      return;
    }
    const ccError =
      ccPicker && !ccLocked ? ccRequiredError("purchase", ccPicker.required, { departmentId: ccDepartmentId, splitRuleId: null }, mode === "post") : null;
    if (ccError) {
      showToastError(t(ccError));
      return;
    }
    if (isOfficial && !contractId) {
      showToastError(t("official.contractRequired"));
      return;
    }
    if (isOfficial && selectedSupplier && !isLegalEntityWithVoen(selectedSupplier)) {
      showToastError(t("official.noLegalSuppliers"));
      return;
    }

    if (doc.mixed) {
      showToastError(t("currency.document.mixed"));
      return;
    }
    if (doc.rateMissing) {
      showToastError(t("rpcErrors.fcRateRequired"));
      return;
    }

    const lineIssue = validatePurchaseInvoiceLines(items);
    if (lineIssue) {
      showToastError(preflightMessage(t, lineIssue));
      return;
    }
    const badUnit = items.find((row) => {
      const product = productList.find((p) => p.id === row.product_id);
      const units = unitsOf(product, productUnits);
      return product && units && unitFactor(product, units, row.unit, "purchase") === null;
    });
    if (badUnit) {
      showToastError(t("rpcErrors.unitNotAllowed", { product: badUnit.product_name, unit: badUnit.unit }));
      return;
    }
    const noStockQuantity = items.find(stockQuantityMissing);
    if (noStockQuantity) {
      const product = productList.find((p) => p.id === noStockQuantity.product_id);
      showToastError(`${noStockQuantity.product_name}: ${t("imports.stockUnitHint", { unit: noStockQuantity.unit, stock: product ? stockUnit(product) : "" })}`);
      return;
    }

    if (unifiedVat) {
      const vatProblem = vatUnifiedProblem({
        reduced: vatReduced,
        legalBuyer: false,
        canChangeVat: vatUnified.canChangeVat,
        reason: vatReason,
      });
      if (vatProblem === "vat_reason_required") {
        showToastError(t("invoice.vatUnified.purchase.reasonRequired"));
        setVatReasonPrompt({ apply: () => undefined });
        return;
      }
      if (vatProblem) {
        showToastError(t(`invoice.vatUnified.errors.${vatProblem}`));
        return;
      }
    }

    if (mode === "post") {
      const paymentAccountIssue = validatePaymentRowsRequireAccount(payments);
      if (paymentAccountIssue) {
        showToastError(preflightMessage(t, paymentAccountIssue));
        return;
      }

      const paymentTotalIssue = validatePaymentsNotExceedTotal(totalPaid, grandTotal);
      if (paymentTotalIssue) {
        showToastError(preflightMessage(t, paymentTotalIssue));
        return;
      }
    }

    const additionalExpenseError = validateDocumentAdditionalExpenses(additionalExpenses);
    if (additionalExpenseError) {
      showToastError(additionalExpenseError);
      return;
    }

    const paymentsToProcess = payments.filter((p) => p.account_id && p.amount > 0);
    const officialState: OfficialTransactionState = {
      isOfficial,
      contractId,
      vatMode: isOfficial ? vatMode : "none",
      voenVerification,
    };
    // VAT-U2: the database computes the VAT header from the lines; nothing official is stored.
    const officialFields = unifiedVat ? undefined : buildOfficialDocumentFields(officialState, officialAmounts);

    setSaving(true);
    const header = {
      invoice_number: invoiceNumber,
      supplier_id: supplierId,
      warehouse_id: warehouseId,
      doc_date: docDate,
      due_date: dueDate || null,
      responsible_id: effectiveResponsibleId || null,
      responsible_name: effectiveResponsibleName || null,
      total_amount: grandTotal,
      paid_amount: totalPaid,
      debt_amount: debt,
      status: mode === "draft" ? "draft" : "posted",
      notes: notes.trim() || null,
      is_official: isOfficial,
      contract_id: contractId,
      vat_mode: isOfficial ? vatMode : "none",
      subtotal_amount: officialAmounts.subtotal_amount,
      vat_rate: defaultVatRate,
      vat_amount: officialAmounts.vat_amount,
      grand_total: officialAmounts.grand_total,
      additional_expenses_total: additionalExpensesTotal,
      ...(doc.on ? { currency: doc.currency, exchange_rate: doc.factor } : {}),
      ...(fcTotals ? { total_fc: fcTotals.total } : {}),
      // VAT-U2: the server recomputes these (_vat_unified_purchase_apply); sent for the same picture.
      ...(unifiedVat
        ? {
            vat_mode: unifiedTotals.vat_total > 0 ? "exclusive" : "none",
            subtotal_amount: unifiedTotals.net_total - additionalExpensesTotal,
            vat_rate: invoiceVatRate,
            vat_amount: unifiedTotals.vat_total,
            grand_total: unifiedTotals.total,
            // VAT-INCL-1: the lines are net either way; vat_inclusive carries the exact total of the entered prices.
            prices_include_vat: false,
            vat_inclusive: pricesIncludeVat ? vatInclusiveForSave(items, unifiedTotals.total) : null,
            vat_override_reason: vatReduced ? vatReason : null,
          }
        : {}),
    };
    const itemsForSave = unifiedVat
      ? items.map((row) => (row.product_id ? { ...row, vat_rate: invoiceVatRate } : row))
      : items;

    const payload = {
      header,
      items: itemsForSave,
      invoiceNumber,
      payments: paymentsToProcess,
      additionalExpenses,
      officialFields,
      mode: mode === "amend" ? ("post" as const) : mode,
      purchaseId: savedPurchaseId,
      ...(costCenters && !ccLocked ? { costCenter: { departmentId: ccDepartmentId, projectId: ccDims.projectId } } : {}),
    };

    // A posted purchase is reversed and posted again in the database (admins, fix F1).
    const result =
      mode === "amend" && savedPurchaseId
        ? await amendPurchase(savedPurchaseId, { ...payload, mode: "post", payments: [] }, amendReason ?? "")
        : await submitPurchase(payload);

    setSaving(false);
    if (!result.success) {
      showToastError(formatRpcError(result.error ?? t("common.error"), t));
      return;
    }

    if (result.purchaseId) {
      setSavedPurchaseId(result.purchaseId);
      if (result.status === "posted") setJustPostedId(result.purchaseId);
    }
    if (result.invoiceNumber) {
      setInvoiceNumber(result.invoiceNumber);
    }
    setDocumentStatus(result.status === "posted" ? "posted" : "draft");

    if (mode === "amend") {
      setAmendReason(null);
      showToastSuccess(t("invoice.amend.saved"));
      onSuccess?.();
      return;
    }

    if (mode === "draft") {
      showToastSuccess(t("invoice.draftSaveSuccess"));
      if (result.purchaseId) {
        onDraftSaved?.(result.purchaseId);
      }
      return;
    }

    if (result.purchaseId && supplierId) {
      setRatingTarget({ purchaseId: result.purchaseId, supplierId });
      return;
    }
    onSuccess?.();
  };

  const finishAfterRating = () => {
    setRatingTarget(null);
    onSuccess?.();
  };

  const handleRateSupplier = async (scores: {
    qualityScore: number;
    deliverySpeedScore: number;
  }) => {
    if (!ratingTarget) return;
    setRatingSaving(true);
    const rated = await rateSupplierDeliveryAction({
      purchaseId: ratingTarget.purchaseId,
      qualityScore: scores.qualityScore,
      deliverySpeedScore: scores.deliverySpeedScore,
    });
    setRatingSaving(false);
    if (!rated.success) {
      showToastError(rated.error || t("common.error"));
      return;
    }
    finishAfterRating();
  };

  const formShellClass = cn(
    unified && "ds-sentence-case",
    layoutMode === "page"
      ? "w-full space-y-4"
      : "space-y-4 rounded-2xl border border-app bg-app-card-hover p-5"
  );

  const pastDate = isBackdatedDocument(docDate, today) && !documentLocked;
  // UI_UNIFIED: a missing supplier is said under the supplier field, every other reason with the buttons.
  const supplierMissing = unified && !documentLocked && purchasePreflightIssue?.key === "forms.selectSupplier";

  const actionButtons = unified ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {amending ? (
        <p role="status" className="me-auto text-xs font-medium text-[color:var(--ds-warning)]">
          {dateOnlyAmend ? t("dateChange.formRoute") : t("invoice.amend.inProgress", { reason: amendReason ?? "" })}
        </p>
      ) : null}
      {onCancel ? (
        <DsButton size="sm" onClick={onCancel}>
          {t("common.cancel")}
        </DsButton>
      ) : null}
      {amending ? (
        <DsButton
          variant="primary"
          size="sm"
          icon={CheckCircle2}
          disabled={Boolean(purchasePreflightIssue)}
          title={purchasePreflightHint}
          loading={saving}
          onClick={() =>
            dateOnlyAmend && savedPurchaseId && amendBaseline
              ? dateChange.open({ type: "purchase", id: savedPurchaseId, label: invoiceNumber, date: amendBaseline.date, initialDate: docDate })
              : void persistDocument("amend")
          }
          data-date-only-amend={dateOnlyAmend ? "" : undefined}
        >
          {saving ? t("common.saving") : dateOnlyAmend ? t("dateChange.action") : t("invoice.amend.save")}
        </DsButton>
      ) : documentLocked ? (
        savedPurchaseId && canEditPosted ? (
          <DsButton size="sm" icon={FileText} onClick={() => setAmendDialogOpen(true)}>
            {t("invoice.amend.edit")}
          </DsButton>
        ) : null
      ) : (
        <>
          <DsButton size="sm" icon={FileText} loading={saving} onClick={() => void persistDocument("draft")}>
            {saving ? t("common.saving") : t("invoice.saveDraft")}
          </DsButton>
          <DsButton
            variant="primary"
            size="sm"
            icon={CheckCircle2}
            disabled={Boolean(purchasePreflightIssue)}
            title={purchasePreflightHint}
            loading={saving}
            onClick={() => void persistDocument("post")}
          >
            {saving ? t("common.saving") : t("tradeUi.post")}
          </DsButton>
        </>
      )}
      {purchasePreflightHint && !documentLocked && !supplierMissing ? (
        <p role="status" className="w-0 min-w-full text-right text-xs font-medium text-[color:var(--ds-warning)]">
          {purchasePreflightHint}
        </p>
      ) : null}
    </div>
  ) : (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {onCancel ? (
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      ) : null}
      {!documentLocked && !amending ? (
        <Button
          type="button"
          variant="secondary"
          disabled={saving}
          onClick={() => void persistDocument("draft")}
          className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
        >
          <FileText className="h-4 w-4" />
          {saving ? t("common.saving") : t("invoice.saveDraft")}
        </Button>
      ) : null}
      {!documentLocked && !amending ? (
        <Button
          type="button"
          disabled={saving || Boolean(purchasePreflightIssue)}
          title={purchasePreflightHint}
          onClick={() => void persistDocument("post")}
        >
          <CheckCircle2 className="h-4 w-4" />
          {saving ? t("common.saving") : t("invoice.postDocument")}
        </Button>
      ) : null}
      {amending ? (
        <>
          <p role="status" className="me-auto text-xs font-medium text-amber-600">
            {dateOnlyAmend ? t("dateChange.formRoute") : t("invoice.amend.inProgress", { reason: amendReason ?? "" })}
          </p>
          <Button
            type="button"
            disabled={saving || Boolean(purchasePreflightIssue)}
            title={purchasePreflightHint}
            onClick={() =>
              dateOnlyAmend && savedPurchaseId && amendBaseline
                ? dateChange.open({ type: "purchase", id: savedPurchaseId, label: invoiceNumber, date: amendBaseline.date, initialDate: docDate })
                : void persistDocument("amend")
            }
            data-date-only-amend={dateOnlyAmend ? "" : undefined}
          >
            <CheckCircle2 className="h-4 w-4" />
            {saving ? t("common.saving") : dateOnlyAmend ? t("dateChange.action") : t("invoice.amend.save")}
          </Button>
        </>
      ) : documentLocked && savedPurchaseId && canEditPosted ? (
        <Button type="button" variant="outline" onClick={() => setAmendDialogOpen(true)}>
          <FileText className="h-4 w-4" />
          {t("invoice.amend.edit")}
        </Button>
      ) : null}
    </div>
  );

  const pageHeader = Boolean(renderPage) && layoutMode === "page";
  const form = (
    <>
      <div className={formShellClass}>
        {pageHeader ? null : (
        <div className="app-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-app">
                {isEdit ? t("forms.purchaseEditTitle") : t("forms.purchaseNewTitle")}
              </h2>
              <PurchaseDocumentStatusBadge status={documentStatus} />
            </div>
            <p className="text-[11px] text-app-muted">
              {t("forms.invoiceNoLabel")}:{" "}
              <span className="font-mono font-semibold text-emerald-600">{invoiceNumber}</span>
            </p>
          </div>
          {unified ? null : (
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="font-semibold text-app-muted" data-assistant-anchor="date">
              {t("common.date")}
              <Input
                type="date"
                value={docDate}
                disabled={documentLocked}
                onChange={(e) => setDocDate(e.target.value)}
                className="ml-2 w-auto"
              />
              {isBackdatedDocument(docDate, today) && !documentLocked ? (
                <span className="mt-1 block text-[11px] font-normal text-amber-600">{t("invoice.pastDateNote")}</span>
              ) : null}
            </label>
            {layoutMode === "page" && onCancel ? (
              <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                <X className="h-5 w-5" />
              </Button>
            ) : null}
          </div>
          )}
        </div>
        )}
        {!pageHeader && (layoutMode === "modal" || layoutMode === "page") ? (
          <FormActionsBar fullWidth={layoutMode === "page"} className="mb-6">
            {actionButtons}
          </FormActionsBar>
        ) : null}

        <div className={cn("app-card grid grid-cols-1 gap-4 p-4 md:grid-cols-2", unified ? "xl:grid-cols-3 2xl:grid-cols-5" : "xl:grid-cols-4")}>
          {unified ? (
            <>
              <div className="min-w-0" data-assistant-anchor="date">
                <label htmlFor="purchase-doc-date" className="mb-1 block text-xs font-semibold text-app">{t("invoice.docDate")}</label>
                <DateField
                  id="purchase-doc-date"
                  value={docDate || null}
                  disabled={documentLocked}
                  aria-describedby={pastDate ? "purchase-past-date" : undefined}
                  onChange={(next) => setDocDate(next ?? "")}
                  locale={locale}
                  labels={dateFieldLabels(t)}
                  width="full"
                />
                {pastDate ? (
                  <span id="purchase-past-date" className="mt-1 block text-xs text-[color:var(--ds-warning)]">{t("invoice.pastDateNote")}</span>
                ) : null}
              </div>
              <div className="min-w-0">
                <label htmlFor="purchase-due-date" className="mb-1 block text-xs font-semibold text-app">{t("invoice.dueDate")}</label>
                <DateField
                  id="purchase-due-date"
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
          <label className="block text-xs font-semibold text-app">
            {t("invoice.dueDate")}
            <Input
              type="date"
              value={dueDate}
              disabled={documentLocked}
              onChange={(e) => setDueDate(e.target.value)}
              className="mt-1"
            />
          </label>
          )}
          <label className="block text-xs font-semibold text-app">
            {t("forms.supplier")}
            {uiStandard ? (
              <div className="mt-1">
                <EntityLookup
                  entity="supplier"
                  value={supplierId}
                  selectedLabel={selectedSupplier ? supplierDisplayName(selectedSupplier) : undefined}
                  where={isOfficial ? { entity_type: "legal" } : undefined}
                  createDefaults={{ legal: isOfficial }}
                  disabled={documentLocked}
                  aria-label={t("forms.supplier")}
                  aria-describedby={supplierMissing ? "purchase-supplier-missing" : undefined}
                  onChange={(nextId, row) => {
                    const id = nextId ?? "";
                    if (row) setSupplierList((prev) => mergeRecord(prev, row as unknown as Supplier));
                    setSupplierId(id);
                    const voen = (row?.voen as string | null | undefined) ?? null;
                    if (isOfficial && voen) setVoenVerification(voen);
                    if (!id) {
                      setContractId(null);
                      setVoenVerification("");
                    }
                  }}
                />
              </div>
            ) : (
            <div className="mt-1 flex gap-1">
              <Select
                value={supplierId}
                disabled={documentLocked}
                onChange={(e) => {
                  const id = e.target.value;
                  setSupplierId(id);
                  const supplier = supplierList.find((s) => s.id === id);
                  if (isOfficial && supplier?.voen) setVoenVerification(supplier.voen);
                  if (!id) {
                    setContractId(null);
                    setVoenVerification("");
                  }
                }}
                className="min-w-0 flex-1"
              >
                <option value="">{t("common.select")}</option>
                {supplierOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatSupplierOptionLabel(s, procurementConfig)}
                  </option>
                ))}
              </Select>
              {isOfficial && supplierOptions.length === 0 && (
                <p className="mt-1 text-[11px] text-amber-600">{t("official.noLegalSuppliers")}</p>
              )}
              <button
                type="button"
                onClick={() => setShowSupplierModal(true)}
                title={t("forms.addSupplier")}
                className="flex shrink-0 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-emerald-700 hover:bg-emerald-100"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
            )}
            {supplierMissing ? (
              <p id="purchase-supplier-missing" role="status" className="mt-1 text-xs font-medium text-[color:var(--ds-warning)]">
                {purchasePreflightHint}
              </p>
            ) : null}
          </label>
          <label className="block text-xs font-semibold text-app">
            {t("forms.targetWarehouse")}
            {uiStandard ? (
              <div className="mt-1">
                <EntityLookup
                  entity="warehouse"
                  value={warehouseId}
                  selectedLabel={warehouses.find((w) => w.id === warehouseId)?.name}
                  disabled={documentLocked}
                  clearable={false}
                  aria-label={t("forms.targetWarehouse")}
                  onChange={(id) => setWarehouseId(id ?? "")}
                />
              </div>
            ) : (
            <Select
              value={warehouseId}
              disabled={documentLocked}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="mt-1"
            >
              <option value="">{t("common.select")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
            )}
          </label>
          <div className="block text-xs font-semibold text-app">
            <span className="flex items-center gap-1.5">
              <User className="h-3.5 w-3.5 text-emerald-600" />
              {t("forms.responsiblePerson")}
            </span>
            <div className="mt-1">
              <ResponsiblePersonField
                employees={employees}
                value={effectiveResponsibleId}
                onChange={handleResponsibleChange}
                className={unified ? undefined : "app-input text-sm"}
              />
            </div>
          </div>
          <DocumentCurrencyFields doc={doc} disabled={documentLocked || saving || isOfficial} labelClassName="mb-1 block text-xs font-semibold text-app" />
          <DocumentCostCenterFields
            labelClassName="mb-1 block text-xs font-semibold text-app"
            disabled={ccLocked || saving}
            required={Boolean(ccPicker?.required.purchase)}
            value={{ departmentId: ccDepartmentId, splitRuleId: null, projectId: ccDims.projectId }}
            onChange={(next) => setCcDims({ departmentId: next.departmentId, projectId: next.projectId, touched: true })}
          />
        </div>

        {unifiedVat ? (
          <div className="app-table-wrap grid grid-cols-1 gap-3 p-3 md:grid-cols-2" data-testid="purchase-vat-mode">
            <InvoiceContractField
              transactionType="purchase"
              party={selectedSupplier ? { id: selectedSupplier.id, entity_type: selectedSupplier.entity_type, voen: selectedSupplier.voen } : null}
              partyName={selectedSupplier?.company_name || selectedSupplier?.full_name || undefined}
              value={contractId}
              onChange={handleContractChange}
              disabled={documentLocked || saving}
              labelClassName="block text-xs font-semibold text-app"
            />
          </div>
        ) : (
        <OfficialTransactionSection
          transactionType="purchase"
          partyId={supplierId || null}
          partyName={selectedSupplier?.full_name || selectedSupplier?.company_name || undefined}
          partyVoen={selectedSupplier?.voen}
          isOfficial={isOfficial}
          onIsOfficialChange={handleIsOfficialChange}
          vatMode={vatMode}
          onVatModeChange={setVatMode}
          contractId={contractId}
          onContractIdChange={setContractId}
          voenVerification={voenVerification}
          onVoenVerificationChange={setVoenVerification}
        />
        )}

        <div className="app-table-wrap">
          <div className="app-table-section-bar text-xs font-bold">
            <span>{t("forms.receivedProducts")}</span>
            {/* INV-1: pushed right, next to "Add row" (the bar spreads its children apart). */}
            {newProductAllowed ? (
              <InvoiceNewProductButton
                className="ms-auto"
                outlined={unified}
                onCreated={handleNewProductCreated}
                disabled={saving || documentLocked}
              />
            ) : null}
            {/* UI-3: lines are added from the grid's own "+ Add a line" row. */}
            {uiStandard ? null : (
            <button
              type="button"
              onClick={addRow}
              className="btn-primary flex items-center gap-1 px-2.5 py-1.5 text-[11px]"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("forms.addRow")}
            </button>
            )}
          </div>

          {!uiStandard && selectedRowIds.size > 0 ? (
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

          <div className="border-b border-amber-200 bg-amber-50 px-4 py-3">
            <BarcodeScanField
              onScan={handleBarcodeScan}
              disabled={saving}
              autoFocus
            />
          </div>

          {uiStandard ? (
            <div className="p-2">
              <PurchaseLinesGrid
                items={items}
                productList={productList}
                locked={documentLocked}
                isOfficial={isOfficial}
                hideCurrency={doc.on}
                units={lineUnits}
                productUnits={productUnits}
                saving={saving}
                onUpdate={handleLineEdit}
                onProduct={handleProductRecord}
                onMetricChange={handleMetricIntakeChange}
                onAdd={addRow}
                onRemove={removeRow}
                onDuplicate={duplicateRow}
                onReorder={reorderRows}
                onBarcodeMiss={(barcode) => showToastError(t("invoice.barcodeNotFound", { barcode }))}
              />
            </div>
          ) : (
          <div ref={gridContainerRef} className="w-full overflow-x-auto overflow-y-visible">
            <table {...gridTableProps} className="app-table w-full text-left text-sm">
              <thead>
                <tr>
                  <ResizableTh
                    {...gridColumnProps("select")}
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
                  >
                    №
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("product")}
                  >
                    {t("dashboard.product")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("quantity")}
                  >
                    {t("forms.quantity")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("unit")}
                  >
                    {t("imports.fields.purchaseUnit")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("price")}
                  >
                    {t("forms.buyPrice")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("total")}
                    className="text-right"
                  >
                    {t("forms.lineTotal")}
                  </ResizableTh>
                  <ResizableTh
                    {...gridColumnProps("actions")}
                    className="text-center"
                  >
                    {t("forms.remove")}
                  </ResizableTh>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((row, idx) => (
                  <tr key={row.id} data-line-index={idx} className={cn(selectedRowIds.has(row.id) && "bg-rose-50/60")}>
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
                      <div className="flex w-full min-w-[240px] gap-1">
                        <div className="min-w-0 flex-1">
                          <ProductCombobox
                            instanceId={row.id}
                            products={stockProductList}
                            selectedId={row.product_id}
                            selectedName={row.product_name}
                            onSelect={(product) => {
                              if (!product) {
                                handleProductSelect(row.id, "");
                                return;
                              }
                              handleProductSelect(row.id, product.id);
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setQuickAddProductRowId(row.id)}
                          title={t("forms.createProduct")}
                          className="flex shrink-0 items-center justify-center rounded border border-emerald-200 bg-emerald-50 px-2 text-emerald-700 hover:bg-emerald-100"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {(() => {
                        const product = productList.find((item) => item.id === row.product_id);
                        if (!product || !isMetricProduct(product)) return null;
                        return (
                          <MetricStockIntakeFields
                            value={{
                              mode: row.metric_receive_mode || "full_bars",
                              fullBarCount: row.metric_full_bar_count || 0,
                              customLengths: row.metric_custom_lengths || "",
                            }}
                            standardLengthM={resolveStandardBarLengthM(product)}
                            product={product}
                            disabled={saving}
                            onChange={(value) => handleMetricIntakeChange(row.id, product, value)}
                          />
                        );
                      })()}
                    </td>
                    <td>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.quantity}
                        readOnly={Boolean(
                          row.metric_receive_mode &&
                            productList.find((item) => item.id === row.product_id) &&
                            isMetricProduct(productList.find((item) => item.id === row.product_id)!)
                        )}
                        onChange={(e) =>
                          updateItem(row.id, { quantity: Number(e.target.value) || 0 })
                        }
                        className={`${formTableInputClass} text-center font-mono`}
                      />
                      {row.unit === "Metr" ? (
                        <p className="mt-0.5 text-center text-[10px] text-app-muted">m</p>
                      ) : null}
                    </td>
                    <td>
                      {(() => {
                        const product = productList.find((item) => item.id === row.product_id);
                        const editable = lineUnits && !documentLocked && Boolean(product) && !isMetricProduct(product!);
                        const label = t("imports.fields.purchaseUnit");
                        const extra = unitsOf(product, productUnits);
                        const allowed = product && extra ? allowedUnits(product, extra, "purchase") : null;
                        return (
                          <>
                            <LookupScope>
                              <LineSelectCell
                                ctx={{ index: idx, label, invalid: false, editable, inDrawer: false }}
                                value={row.unit}
                                options={(allowed ? [...(allowed.includes(row.unit) ? [] : [row.unit]), ...allowed] : unitChoices(product?.unit, row.unit)).map((u) => ({ value: u, label: u }))}
                                typedLabel={allowed ? undefined : (unit) => t("imports.useUnit", { unit })}
                                onChange={(unit) => product && updateItem(row.id, lineUnitPatch(row, unit, product))}
                              />
                            </LookupScope>
                            {row.stock_quantity != null && product ? (
                              <label
                                className="mt-1 flex items-center gap-1 text-xs text-app-muted"
                                title={t("imports.stockUnitHint", { unit: row.unit, stock: stockUnit(product) })}
                              >
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={row.stock_quantity || ""}
                                  readOnly={documentLocked || (!weighable(row) && (!editable || Boolean(extra)))}
                                  placeholder={t("imports.fields.qtyStockShort")}
                                  aria-label={weighable(row) ? t("invoice.weight.label") : t("imports.fields.qtyStockShort")}
                                  title={weighable(row) ? t("invoice.weight.label") : undefined}
                                  onChange={(e) =>
                                    // WEIGHT-PURCHASE: a line in an approximate unit takes what it weighed.
                                    weighable(row)
                                      ? updateItem(row.id, { actual_quantity: Number(e.target.value) > 0 ? Number(e.target.value) : null })
                                      : updateItem(row.id, { stock_quantity: Number(e.target.value) || 0 })
                                  }
                                  className={cn(formTableCompactControlClass, "min-w-0 flex-1 text-center font-mono", stockQuantityMissing(row))}
                                />
                                <span className="shrink-0">{stockUnit(product)}</span>
                              </label>
                            ) : null}
                            {(() => {
                              const weighed = weighOf(row);
                              return weighed?.far ? (
                                <p className="mt-0.5 text-xs" style={{ color: "var(--ds-warning, var(--ds-danger))" }}>
                                  {t("invoice.weight.far", { expected: `${formatQuantity(weighed.expected, locale)} ${weighed.unit}`, percent: formatQuantity(weighed.tolerance, locale) })}
                                </p>
                              ) : null;
                            })()}
                          </>
                        );
                      })()}
                    </td>
                    <td>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          step={row.vat_in ? "any" : "0.01"}
                          min="0"
                          value={row.unit_price}
                          onChange={(e) =>
                            handleLineEdit(row.id, { unit_price: Number(e.target.value) || 0 })
                          }
                          className={cn(formTableCompactControlClass, "w-24 min-w-[96px] shrink-0 font-mono")}
                        />
                        {doc.on ? null : (
                        <select
                          value={row.currency || "AZN"}
                          disabled={documentLocked || isOfficial || !row.product_id}
                          onChange={(e) => {
                            const nextCurrency = e.target.value as InvoiceCurrency;
                            updateItem(row.id, {
                              currency: nextCurrency,
                              exchange_rate: nextCurrency === "AZN" ? 1 : row.exchange_rate || 1,
                            });
                          }}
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
                            updateItem(row.id, {
                              exchange_rate: Number(e.target.value) || 1,
                            })
                          }
                          className={cn(formTableCompactControlClass, "mt-1 font-mono")}
                          placeholder={t("invoice.exchangeRate")}
                          title={t("invoice.exchangeRate")}
                        />
                      ) : null}
                      {(() => {
                        const product = productList.find((item) => item.id === row.product_id);
                        if (!product || !isMetricProduct(product) || !row.unit_price) return null;
                        const barLengthM = resolveStandardBarLengthM(product);
                        return (
                          <MetricLinePriceHint
                            unitPrice={row.unit_price}
                            barLengthM={barLengthM}
                            mode="linear_m"
                          />
                        );
                      })()}
                    </td>
                    <td className="text-right font-mono font-bold tabular-nums">
                      {row.total.toFixed(2)}
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        onClick={() => removeRow(row.id)}
                        disabled={documentLocked}
                        title={t("forms.remove")}
                        className="text-app-muted hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </div>

        <DocumentFooter>
        {layoutMode === "page" ? (
          <DocumentFooterTotals>
            <div data-assistant-anchor="total" className="w-full rounded-xl border border-app bg-app-card p-4 shadow-sm">
              <h4 className="mb-3 text-sm font-bold text-app">{t("common.total")}</h4>
              <div className="space-y-2 text-xs">
                {hasMixedCurrency ? (
                  <div className="flex justify-between text-app-muted">
                    <span>{t("invoice.currencyBreakdown")}</span>
                    <span>
                      {Object.entries(currencyBreakdown)
                        .map(([cur, amount]) => `${amount.toFixed(2)} ${cur}`)
                        .join(" · ")}
                    </span>
                  </div>
                ) : null}
                {unifiedVat ? (
                  <VatUnifiedSummary
                    kind="purchase"
                    totals={fcTotals?.vat ?? unifiedTotals}
                    currency={doc.active ? doc.currency : undefined}
                    companyRate={vatUnified.rate}
                    rate={invoiceVatRate}
                    onRateChange={handleInvoiceVatRateChange}
                    priceIncludesVat={pricesIncludeVat}
                    onPriceIncludesVatChange={setPricesIncludeChoice}
                    reduced={vatReduced}
                    legalBuyer={false}
                    reason={vatReason}
                    locked={documentLocked || saving}
                    onEditReason={() => setVatReasonPrompt({ apply: () => undefined })}
                  />
                ) : isOfficial ? (
                  <OfficialTotalsBreakdown amounts={officialAmounts} isOfficial={isOfficial} />
                ) : (
                  <div className="flex justify-between">
                    <span className="text-app-muted">{t("forms.purchaseTotal")}</span>
                    <span className="font-mono font-bold">{(fcTotals?.total ?? grandTotal).toFixed(2)} {doc.currency}</span>
                  </div>
                )}
                <AznEquivalent doc={doc} azn={grandTotal} />
                <div className="flex justify-between">
                  <span className="text-app-muted">{t("forms.totalPaid")}</span>
                  <span className="font-mono font-bold text-emerald-600">{totalPaid.toFixed(2)} AZN</span>
                </div>
                <div className="flex justify-between border-t border-app pt-2">
                  <span className="text-app-muted">{t("invoice.remainingDebt")}</span>
                  <span className="font-mono font-bold text-rose-600">{debt.toFixed(2)} AZN</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-app-muted">{t("common.status")}</span>
                  <span className="font-semibold">{status}</span>
                </div>
              </div>
            </div>
          </DocumentFooterTotals>
        ) : null}

        <DocumentFooterMain>
        <DocumentAdditionalExpensesSection
          expenses={additionalExpenses}
          onChange={setAdditionalExpenses}
          accounts={accounts}
          disabled={saving}
        />

        <div className="app-table-wrap" data-assistant-anchor="payments">
          <div className="app-table-section-bar">
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-app">
              <CreditCard className="h-4 w-4 text-emerald-600" />
              {t("forms.paymentsSection")}
            </h4>
            <button
              type="button"
              onClick={addPaymentRow}
              disabled={paymentsLocked && amending}
              hidden={paymentsLocked && amending}
              className="flex items-center gap-1 text-[11px] font-bold text-emerald-600 hover:text-emerald-700"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("forms.addPayment")}
            </button>
          </div>
          <div className="space-y-2 p-4">
            <OfficialPaymentSplitBanner amounts={officialAmounts} isOfficial={isOfficial} />
            {isEdit && existingPaid > 0 && (
              <p className="rounded-lg bg-[color:var(--app-accent-soft)] px-3 py-2 text-[11px] text-app-accent">
                {t("forms.existingPaymentsHint", {
                  amount: `${existingPaid.toFixed(2)} ${t("common.currency")}`,
                })}
              </p>
            )}
            {(paymentsLocked && amending ? [] : payments).map((pay) => (
              <div key={pay.id} className="grid grid-cols-1 gap-2 md:grid-cols-12 md:items-end">
                <label className="md:col-span-4 block text-[11px] font-semibold text-app-muted">
                  {t("forms.paymentAccount")}
                  {uiStandard ? (
                    <div className="mt-1">
                      <EntityLookup
                        entity="account"
                        value={pay.account_id}
                        selectedLabel={(() => {
                          const acc = accounts.find((a) => a.id === pay.account_id);
                          return acc ? formatTreasuryAccountLabel(acc, t) : undefined;
                        })()}
                        aria-label={t("forms.paymentAccount")}
                        onChange={(id, row) => {
                          if (row) setAccounts((prev) => mergeRecord(prev, row as unknown as Account));
                          handleAccountChange(pay.id, id ?? "");
                        }}
                      />
                    </div>
                  ) : (
                  <select
                    value={pay.account_id}
                    onChange={(e) => handleAccountChange(pay.id, e.target.value)}
                    className="mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  >
                    <option value="">{t("common.select")}</option>
                    {accounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {formatTreasuryAccountLabel(acc, t)}
                      </option>
                    ))}
                  </select>
                  )}
                </label>
                <label className="md:col-span-2 block text-[11px] font-semibold text-app-muted">
                  {t("forms.paymentAmount")}
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={pay.amount || ""}
                    onChange={(e) =>
                      updatePayment(pay.id, { amount: Number(e.target.value) || 0 })
                    }
                    className="mt-1 w-full rounded-lg border px-2 py-1.5 font-mono text-sm"
                  />
                </label>
                {unified ? (
                  <div className="md:col-span-3">
                    <label htmlFor={`purchase-pay-date-${pay.id}`} className="block text-xs font-semibold text-app-muted">{t("common.date")}</label>
                    <div className="mt-1">
                      <DateField
                        id={`purchase-pay-date-${pay.id}`}
                        value={pay.payment_date || null}
                        invalid={Boolean(pay.payment_date && (pay.payment_date < docDate || pay.payment_date > today))}
                        onChange={(next) => updatePayment(pay.id, { payment_date: next ?? "" })}
                        locale={locale}
                        labels={dateFieldLabels(t)}
                        width="full"
                      />
                    </div>
                  </div>
                ) : (
                <label className="md:col-span-2 block text-[11px] font-semibold text-app-muted">
                  {t("common.date")}
                  <input
                    type="date"
                    min={docDate}
                    max={today}
                    value={pay.payment_date}
                    onChange={(e) => updatePayment(pay.id, { payment_date: e.target.value })}
                    className="mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  />
                </label>
                )}
                <label className={cn("block text-[11px] font-semibold text-app-muted", unified ? "md:col-span-2" : "md:col-span-3")}>
                  {t("common.notes")}
                  <input
                    type="text"
                    value={pay.note}
                    onChange={(e) => updatePayment(pay.id, { note: e.target.value })}
                    className="mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                  />
                </label>
                <div className="md:col-span-1 flex justify-end pb-0.5">
                  <button
                    type="button"
                    onClick={() => removePaymentRow(pay.id)}
                    className="rounded-lg p-1.5 text-app-muted hover:bg-rose-500/10 hover:text-rose-600"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
            <div className="space-y-1 border-t border-app pt-2 text-xs">
              <div className="flex justify-between font-semibold">
                <span className="text-app-muted">{t("forms.totalPaid")}</span>
                <span className="font-mono text-emerald-600">{totalPaid.toFixed(2)} AZN</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span className="text-app-muted">{t("invoice.remainingDebt")}</span>
                <span className="font-mono text-rose-600">{debt.toFixed(2)} AZN</span>
              </div>
            </div>
          </div>
        </div>

        {layoutMode !== "page" ? (
          <div className="app-card grid grid-cols-1 gap-4 p-4 md:grid-cols-2">
            <div className="space-y-2 text-xs">
              {hasMixedCurrency ? (
                <div className="flex justify-between text-app-muted">
                  <span>{t("invoice.currencyBreakdown")}</span>
                  <span>
                    {Object.entries(currencyBreakdown)
                      .map(([cur, amount]) => `${amount.toFixed(2)} ${cur}`)
                      .join(" · ")}
                  </span>
                </div>
              ) : null}
              {unifiedVat ? (
                  <VatUnifiedSummary
                    kind="purchase"
                    totals={fcTotals?.vat ?? unifiedTotals}
                    currency={doc.active ? doc.currency : undefined}
                    companyRate={vatUnified.rate}
                    rate={invoiceVatRate}
                    onRateChange={handleInvoiceVatRateChange}
                    priceIncludesVat={pricesIncludeVat}
                    onPriceIncludesVatChange={setPricesIncludeChoice}
                    reduced={vatReduced}
                    legalBuyer={false}
                    reason={vatReason}
                    locked={documentLocked || saving}
                    onEditReason={() => setVatReasonPrompt({ apply: () => undefined })}
                  />
                ) : isOfficial ? (
                <OfficialTotalsBreakdown amounts={officialAmounts} isOfficial={isOfficial} />
              ) : (
                <div className="flex justify-between">
                  <span className="text-app-muted">{t("forms.purchaseTotal")}</span>
                  <span className="font-mono font-bold">{(fcTotals?.total ?? grandTotal).toFixed(2)} {doc.currency}</span>
                </div>
              )}
              <AznEquivalent doc={doc} azn={grandTotal} />
              <div className="flex justify-between">
                <span className="text-app-muted">{t("forms.totalPaid")}</span>
                <span className="font-mono font-bold text-emerald-600">{totalPaid.toFixed(2)} AZN</span>
              </div>
              <div className="flex justify-between">
                <span className="text-app-muted">{t("invoice.remainingDebt")}</span>
                <span className="font-mono font-bold text-rose-600">{debt.toFixed(2)} AZN</span>
              </div>
              <div className="flex justify-between">
                <span className="text-app-muted">{t("common.status")}</span>
                <span className="font-semibold">{status}</span>
              </div>
            </div>
          </div>
        ) : null}

        <label className="app-card block p-4 text-xs font-semibold text-app">
          {t("common.notes")}
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal"
          />
        </label>
        </DocumentFooterMain>
        </DocumentFooter>

      </div>

      {showSupplierModal && (
        <QuickAddSupplierModal
          onClose={() => setShowSupplierModal(false)}
          onCreated={handleSupplierCreated}
        />
      )}

      {quickAddProductRowId && (
        <QuickAddProductModal
          onClose={() => setQuickAddProductRowId(null)}
          onCreated={(product) => {
            handleProductCreated(product, quickAddProductRowId);
            setQuickAddProductRowId(null);
          }}
        />
      )}

      {amendDialogOpen && canEditPosted ? (
        <AmendPostedDialog
          documentNumber={invoiceNumber}
          onCancel={() => setAmendDialogOpen(false)}
          onConfirm={(reason) => {
            setAmendDialogOpen(false);
            setAmendReason(reason);
            setAmendBaseline({ fp: amendFingerprint, date: docDate });
          }}
        />
      ) : null}
      {dateChange.dialog}
      <ToastMessage message={toastMessage} variant={toastVariant} />
      {vatReasonPrompt ? (
        <VatReasonDialog
          kind="purchase"
          initialReason={vatReason}
          onCancel={() => setVatReasonPrompt(null)}
          onConfirm={(reason) => {
            const apply = vatReasonPrompt.apply;
            setVatReason(reason);
            setVatReasonPrompt(null);
            apply();
          }}
        />
      ) : null}

      {ratingTarget ? (
        <SupplierRatingModal
          supplierName={supplierDisplayName(
            supplierList.find((s) => s.id === ratingTarget.supplierId) || {
              id: ratingTarget.supplierId,
              full_name: t("forms.supplier"),
            }
          )}
          saving={ratingSaving}
          onSkip={finishAfterRating}
          onSubmit={handleRateSupplier}
        />
      ) : null}
    </>
  );
  if (!pageHeader || !renderPage) return form;
  return renderPage({ docNo: invoiceNumber, status: <PurchaseDocumentStatusBadge status={documentStatus} />, actions: actionButtons }, form);
}
