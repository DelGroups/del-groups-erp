"use client";

import { companyToday } from "@/lib/dates/today";
import { lotLineColumns } from "./LotFields";
import { useLotTracking } from "./LotTrackingFlag";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, FileText, Layers, Plus, Save, Trash2 } from "lucide-react";
import { useUnifiedText } from "@/components/ui/UnifiedText";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import ProductCombobox from "@/components/products/ProductCombobox";
import { withoutKits } from "@/lib/products/kitStock";
import BarcodeScanField from "@/components/documents/BarcodeScanField";
import CategoryBulkSelectModal from "./CategoryBulkSelectModal";
import { findProductByBarcodeInList } from "@/lib/products/barcode";
import { resolveStandardBarLengthM } from "@/lib/polywood/metricReceive";
import MetricLinePriceHint from "@/components/polywood/MetricLinePriceHint";
import {
  applyProductToInitialBalanceLine,
  calcInitialBalanceLineTotal,
  createEmptyInitialBalanceLine,
  formatPieceLengthsInput,
  storedPieces,
  syncMetricLineFromPieces,
} from "../lib/initialBalanceHelpers";
import {
  peekInitialBalanceDocNoAction,
  postInitialBalanceDocumentAction,
  saveInitialBalanceDraftAction,
} from "../actions/initialBalance";
import { fetchWarehouseStockForProductsAction } from "../lib/warehouseStockLookup";
import type {
  InitialBalanceDocument,
  InitialBalanceEntryType,
  InitialBalanceLineItem,
} from "../lib/initialBalanceTypes";
import type { Product, Warehouse } from "@/types/database.types";
import { useI18n } from "@/i18n/I18nProvider";
import { useToast } from "@/hooks/useToast";
import ToastMessage from "@/components/ui/ToastMessage";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { cn } from "@/lib/cn";
import { FormActionsBar } from "@/components/ui/form-sticky-actions";
import { numberToFieldValue, parseFieldNumber } from "@/lib/forms/numericField";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { EntityLookup, mergeRecord } from "@/components/lookups";
import { Button as DsButton, useUiStandard } from "@/design-system/components";
import { LineProductQuantityCell } from "@/components/products/NewUnit";
import { LineGrid, LineNumberCell, LineText, LineTextCell } from "@/components/line-grid";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatFigure, formatQuantity } from "@/lib/dates/localeDate";

interface InitialBalanceFormProps {
  products: Product[];
  warehouses: Warehouse[];
  initialDocument?: InitialBalanceDocument | null;
  defaultEntryType?: InitialBalanceEntryType;
  onSuccess?: (documentId: string) => void;
  /** Cancel in the page header (UI_UNIFIED). */
  onCancel?: () => void;
  /** The page draws the header with the form's number, status and buttons (UI_UNIFIED). */
  renderPage?: (header: { docNo: string; status: React.ReactNode; actions: React.ReactNode }, form: React.ReactNode) => React.ReactNode;
}

export default function InitialBalanceForm({
  products: catalogProducts,
  warehouses,
  initialDocument = null,
  defaultEntryType = "opening_balance",
  onSuccess,
  onCancel,
  renderPage,
}: InitialBalanceFormProps) {
  const { t, locale } = useI18n();
  const tt = useUnifiedText();
  const unified = useUiUnified();
  // KIT-2: a combined product (kit) has no stock of its own; its components get the opening balance.
  const products = useMemo(() => withoutKits(catalogProducts), [catalogProducts]);
  // UI_STANDARD (UI-2 lookups): the warehouse through EntityLookup; one created here joins the list.
  const uiStandard = useUiStandard();
  const [createdWarehouses, setCreatedWarehouses] = useState<Warehouse[]>([]);
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();
  const isPosted = initialDocument?.status === "posted";
  const isLocked = isPosted || initialDocument?.status === "cancelled";

  const [entryType, setEntryType] = useState<InitialBalanceEntryType>(
    initialDocument?.entry_type || defaultEntryType
  );
  const [docNo, setDocNo] = useState(initialDocument?.document_number || "");
  const [docDate, setDocDate] = useState(
    initialDocument?.doc_date || companyToday()
  );
  const [warehouseId, setWarehouseId] = useState(initialDocument?.warehouse_id || warehouses[0]?.id || "");
  const [notes, setNotes] = useState(initialDocument?.notes || "");
  // LOT_TRACKING (LOT-2): optional lot fields per line.
  const lotOn = useLotTracking();
  const [items, setItems] = useState<InitialBalanceLineItem[]>(
    initialDocument?.items?.length
      ? initialDocument.items
      : [createEmptyInitialBalanceLine()]
  );
  const [saving, setSaving] = useState(false);
  const [posting, setPosting] = useState(false);
  const [documentId, setDocumentId] = useState(initialDocument?.id || "");
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [warehouseStock, setWarehouseStock] = useState<Record<string, number>>({});

  useEffect(() => {
    if (initialDocument?.document_number) return;
    void peekInitialBalanceDocNoAction(entryType).then((result) => {
      if (result.success && result.data) setDocNo(result.data);
    });
  }, [initialDocument?.document_number, entryType]);

  const productIds = useMemo(
    () => items.map((row) => row.product_id).filter(Boolean),
    [items]
  );

  const productsById = useMemo(() => new Map(products.map((product) => [product.id, product])), [
    products,
  ]);

  useEffect(() => {
    if (!warehouseId || productIds.length === 0) {
      setWarehouseStock({});
      return;
    }
    let cancelled = false;
    void fetchWarehouseStockForProductsAction(productIds, warehouseId).then((result) => {
      if (!cancelled && result.success) setWarehouseStock(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [warehouseId, productIds]);

  const warehouseName =
    [...warehouses, ...createdWarehouses].find((warehouse) => warehouse.id === warehouseId)?.name || "";

  const totalAmount = useMemo(
    () => items.reduce((sum, row) => sum + (Number(row.line_total) || 0), 0),
    [items]
  );

  const updateItem = (id: string, patch: Partial<InitialBalanceLineItem>) => {
    setItems((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...patch };
        next.line_total = calcInitialBalanceLineTotal(next);
        return next;
      })
    );
  };

  const handleProductSelect = (rowId: string, product: Product | null) => {
    if (!product) {
      updateItem(rowId, {
        product_id: "",
        product_code: "",
        product_name: "",
        unit: "Ədəd",
        is_metric: false,
        quantity: 0,
        metric_total_meters: 0,
        piece_lengths_input: "",
        unit_cost: 0,
        line_total: 0,
      });
      return;
    }
    const row = items.find((item) => item.id === rowId);
    if (!row) return;
    updateItem(rowId, applyProductToInitialBalanceLine(row, product));
  };

  const addOrIncrementProduct = useCallback(
    (product: Product) => {
      setItems((prev) => {
        const existingIndex = prev.findIndex((row) => row.product_id === product.id);
        if (existingIndex >= 0) {
          const existing = prev[existingIndex];
          let next: InitialBalanceLineItem;
          if (existing.is_metric) {
            const barLengthM = resolveStandardBarLengthM(product);
            const more = existing.unit === "m²" ? `${product.base_length}x${product.base_width}` : String(barLengthM);
            next = syncMetricLineFromPieces({
              ...existing,
              piece_lengths_input: existing.piece_lengths_input.trim() ? `${existing.piece_lengths_input}, ${more}` : more,
            });
          } else {
            next = { ...existing, quantity: (existing.quantity || 0) + 1 };
            next.line_total = calcInitialBalanceLineTotal(next);
          }
          return prev.map((row, index) => (index === existingIndex ? next : row));
        }

        const emptyIndex = prev.findIndex((row) => !row.product_id);
        const filled = applyProductToInitialBalanceLine(createEmptyInitialBalanceLine(), product);
        if (filled.is_metric) {
          const barLengthM = resolveStandardBarLengthM(product);
          Object.assign(filled, syncMetricLineFromPieces({
            ...filled,
            piece_lengths_input: filled.unit === "m²" ? `${product.base_length}x${product.base_width}` : formatPieceLengthsInput([barLengthM]),
          }));
        } else {
          filled.quantity = 1;
          filled.line_total = calcInitialBalanceLineTotal(filled);
        }

        if (emptyIndex >= 0) {
          return prev.map((row, index) => (index === emptyIndex ? filled : row));
        }
        return [...prev, filled];
      });
    },
    []
  );

  const handleScan = useCallback(
    async (code: string) => {
      const trimmed = code.trim();
      if (!trimmed) return;
      const byCode = findProductByBarcodeInList(products, trimmed);
      const byName =
        byCode ||
        products.find((product) => product.name.trim().toLowerCase() === trimmed.toLowerCase()) ||
        null;
      if (!byName) {
        showError(t("initialBalance.scanNotFound", { code: trimmed }));
        return;
      }
      addOrIncrementProduct(byName);
    },
    [products, addOrIncrementProduct, showError, t]
  );

  const existingProductIds = useMemo(
    () => new Set(items.map((row) => row.product_id).filter(Boolean)),
    [items]
  );

  const handleCategorySelectConfirm = (selected: Product[]) => {
    selected.forEach((product) => addOrIncrementProduct(product));
  };

  const buildPayload = () => ({
    id: documentId || null,
    doc_date: docDate,
    warehouse_id: warehouseId,
    warehouse_name: warehouseName,
    entry_type: entryType,
    notes,
    items: items
      .filter((row) => row.product_id)
      .map((row) => ({
        product_id: row.product_id,
        product_code: row.product_code,
        product_name: row.product_name,
        unit: row.unit,
        quantity: row.quantity,
        unit_cost: row.unit_cost,
        line_total: row.line_total,
        is_metric: row.is_metric,
        metric_total_meters: row.is_metric ? row.metric_total_meters : null,
        piece_lengths: row.is_metric ? storedPieces(row) : null,
        lot: row.lot,
      })),
  });

  const handleSaveDraft = async () => {
    const payload = buildPayload();
    if (!payload.items.length) {
      showError(t("initialBalance.noLines"));
      return;
    }
    setSaving(true);
    const result = await saveInitialBalanceDraftAction(payload);
    setSaving(false);
    if (!result.success || !result.data) {
      showError(formatRpcError(result.success ? null : result.error, t) || t("common.error"));
      return;
    }
    setDocumentId(result.data.id);
    setDocNo(result.data.document_number);
    showSuccess(t("initialBalance.draftSaved"));
    onSuccess?.(result.data.id);
  };

  const handlePost = async () => {
    setPosting(true);
    const saveResult = await saveInitialBalanceDraftAction(buildPayload());
    if (!saveResult.success || !saveResult.data) {
      setPosting(false);
      showError(formatRpcError(saveResult.success ? null : saveResult.error, t) || t("common.error"));
      return;
    }
    setDocumentId(saveResult.data.id);
    setDocNo(saveResult.data.document_number);

    const postResult = await postInitialBalanceDocumentAction(saveResult.data.id);
    setPosting(false);
    if (!postResult.success) {
      showError(formatRpcError(postResult.error, t) || t("common.error"));
      return;
    }
    showSuccess(t("initialBalance.posted", { docNo: saveResult.data.document_number }));
    onSuccess?.(saveResult.data.id);
  };

  const statusChip = isPosted ? (
    <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-700">{t("initialBalance.statusPosted")}</span>
  ) : (
    <span className="rounded-full bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-700">{t("initialBalance.statusDraft")}</span>
  );
  // UI_UNIFIED: title, status and buttons once, in the page header (as on a new sale or purchase).
  const pageHeader = unified && Boolean(renderPage);
  const inputClass = unified ? "app-input mt-1 text-sm" : "mt-1 w-full rounded-lg border px-3 py-2 text-sm";
  const headerActions = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {onCancel ? (
        <DsButton size="sm" disabled={saving || posting} onClick={onCancel}>
          {t("common.cancel")}
        </DsButton>
      ) : null}
      {!isLocked ? (
        <>
          <DsButton size="sm" icon={Save} disabled={saving || posting} onClick={() => void handleSaveDraft()}>
            {t("initialBalance.saveDraft")}
          </DsButton>
          <DsButton size="sm" variant="primary" icon={CheckCircle2} disabled={saving || posting} onClick={() => void handlePost()}>
            {posting ? t("common.saving") : t("initialBalance.postDocument")}
          </DsButton>
        </>
      ) : null}
    </div>
  );

  const form = (
    <>
      {!isLocked && !pageHeader ? (
        <FormActionsBar className="mb-4">
          <button
            type="button"
            disabled={saving || posting}
            onClick={() => void handleSaveDraft()}
            className="btn-secondary inline-flex items-center gap-1 text-xs"
          >
            <Save className="h-3.5 w-3.5" />
            {t("initialBalance.saveDraft")}
          </button>
          <button
            type="button"
            disabled={saving || posting}
            onClick={() => void handlePost()}
            className="btn-primary inline-flex items-center gap-1 text-xs"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {posting ? t("common.saving") : t("initialBalance.postDocument")}
          </button>
        </FormActionsBar>
      ) : null}

      <div className="app-card space-y-6 rounded-xl p-4">
        {pageHeader ? null : (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-app pb-3">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-app-accent" />
            <h2 className="text-sm font-bold text-app">{tt("initialBalance.formTitle")}</h2>
          </div>
          {statusChip}
        </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
          <label className="block text-xs font-semibold text-app">
            {t("initialBalance.docNo")}
            <input value={docNo} readOnly className={inputClass} />
          </label>
          <label className="block text-xs font-semibold text-app">
            {t("common.date")}
            <UnifiedControl className="mt-1">
              <input
                type="date"
                value={docDate}
                disabled={isLocked}
                onChange={(event) => setDocDate(event.target.value)}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </UnifiedControl>
          </label>
          <label className="block text-xs font-semibold text-app">
            {t("common.warehouse")}
            {uiStandard ? (
              <div className="mt-1">
                <EntityLookup
                  entity="warehouse"
                  value={warehouseId}
                  selectedLabel={warehouseName || undefined}
                  allowedIds={[...warehouses, ...createdWarehouses].map((w) => w.id)}
                  disabled={isLocked}
                  clearable={false}
                  aria-label={t("common.warehouse")}
                  onCreated={(row) => setCreatedWarehouses((prev) => mergeRecord(prev, row as unknown as Warehouse))}
                  onChange={(id) => setWarehouseId(id ?? "")}
                />
              </div>
            ) : (
            <select
              value={warehouseId}
              disabled={isLocked}
              onChange={(event) => setWarehouseId(event.target.value)}
              className="app-input mt-1 text-sm"
            >
              {warehouses.map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.name}
                </option>
              ))}
            </select>
            )}
          </label>
          <label className="block text-xs font-semibold text-app">
            {tt("initialBalance.entryType")}
            <UnifiedControl className="mt-1">
              <select
                value={entryType}
                disabled={isLocked || Boolean(initialDocument)}
                onChange={(event) => setEntryType(event.target.value as InitialBalanceEntryType)}
                className="app-input mt-1 text-sm"
              >
                <option value="opening_balance">{tt("initialBalance.entryTypeOpeningBalance")}</option>
                <option value="receipt">{t("initialBalance.entryTypeReceipt")}</option>
              </select>
            </UnifiedControl>
          </label>
          <label className="block text-xs font-semibold text-app md:col-span-1">
            {t("initialBalance.totalValue")}
            <input
              value={`${totalAmount.toFixed(2)} AZN`}
              readOnly
              className={cn(inputClass, "font-mono")}
            />
          </label>
          <label className="block text-xs font-semibold text-app md:col-span-5">
            {t("common.notes")}
            <textarea
              rows={2}
              value={notes}
              disabled={isLocked}
              onChange={(event) => setNotes(event.target.value)}
              className={inputClass}
            />
          </label>
        </div>

        {!isLocked ? (
          <div className={unified ? "flex flex-col gap-3 sm:flex-row sm:items-end" : "flex flex-col gap-3 rounded-xl border-2 border-dashed border-amber-500/40 bg-amber-50/40 p-3 sm:flex-row sm:items-end"}>
            <div className="flex-1">
              <BarcodeScanField
                onScan={handleScan}
                autoFocus
                plain={unified}
                disabled={!warehouseId}
                label={t("initialBalance.scanPlaceholder")}
                placeholder={t("initialBalance.scanPlaceholder")}
              />
            </div>
            <button
              type="button"
              onClick={() => setCategoryModalOpen(true)}
              className="btn-secondary inline-flex shrink-0 items-center gap-1.5 text-xs"
            >
              <Layers className="h-3.5 w-3.5" />
              {t("initialBalance.categoryButton")}
            </button>
          </div>
        ) : null}

        {uiStandard ? (
          <LineGrid<InitialBalanceLineItem>
            id="initial-balance-lines"
            label={t("initialBalance.addLine")}
            lines={items}
            lineKey={(row) => row.id}
            lineLabel={(row, index) => row.product_name || `#${index + 1}`}
            labels={lineGridLabels(t)}
            editable={!isLocked}
            onAddLine={() => setItems((prev) => [...prev, createEmptyInitialBalanceLine()])}
            onRemove={(index) => setItems((prev) => (prev.length === 1 ? prev : prev.filter((_, i) => i !== index)))}
            forceShown={items.some((row) => row.is_metric) ? ["pieces"] : []}
            columns={[
              {
                key: "product",
                header: t("forms.productName"),
                width: 260,
                cell: (row) => (
                  <ProductCombobox products={products} selectedId={row.product_id} selectedName={row.product_name} disabled={isLocked} onSelect={(product) => handleProductSelect(row.id, product)} />
                ),
              },
              { key: "barcode", header: t("products.bulkImport.colBarcode"), type: "code", optional: true, cell: (row) => <LineText muted>{productsById.get(row.product_id)?.barcode || "—"}</LineText> },
              { key: "unit", header: t("forms.unitMeasure"), type: "code", width: 88, cell: (row) => <LineText muted>{row.unit || "—"}</LineText> },
              {
                key: "available",
                header: tt("initialBalance.availableStock"),
                type: "number",
                cell: (row) => <LineText muted suffix={row.product_id ? row.unit || null : null}>{row.product_id ? formatQuantity(warehouseStock[row.product_id] ?? 0, locale) : "—"}</LineText>,
              },
              {
                key: "quantity",
                header: tt("initialBalance.qtyOrBreakdown"),
                type: "number",
                width: 128,
                cell: (row, ctx) =>
                  row.is_metric ? (
                    <LineNumberCell ctx={ctx} value={row.metric_total_meters || null} placeholder={t("initialBalance.totalMeters")} onChange={(meters) => updateItem(row.id, { metric_total_meters: meters ?? 0, quantity: meters ?? 0 })} />
                  ) : (
                    <LineProductQuantityCell ctx={ctx} product={productsById.get(row.product_id)} value={row.quantity || null} placeholder="0" onChange={(value) => updateItem(row.id, { quantity: value ?? 0 })} />
                  ),
              },
              {
                key: "pieces",
                header: t("initialBalance.pieceBreakdownPlaceholder"),
                width: 200,
                optional: true,
                cell: (row, ctx) =>
                  row.is_metric ? (
                    <LineTextCell
                      ctx={ctx}
                      mono
                      value={row.piece_lengths_input}
                      placeholder={t("initialBalance.pieceBreakdownPlaceholder")}
                      onChange={(value) => {
                        const synced = syncMetricLineFromPieces({ ...row, piece_lengths_input: value ?? "" });
                        updateItem(row.id, { piece_lengths_input: synced.piece_lengths_input, metric_total_meters: synced.metric_total_meters, quantity: synced.quantity, line_total: synced.line_total });
                      }}
                    />
                  ) : (
                    <LineText muted>—</LineText>
                  ),
              },
              {
                key: "unitCost",
                header: tt("initialBalance.unitCost"),
                type: "money",
                width: 120,
                hint: t("forms.pricePerMeterShort"),
                cell: (row, ctx) => <LineNumberCell ctx={ctx} value={row.unit_cost || null} placeholder="0.00" onChange={(value) => updateItem(row.id, { unit_cost: value ?? 0 })} />,
              },
              { key: "lineTotal", header: tt("initialBalance.lineTotal"), type: "money", cell: (row) => <LineText className="font-semibold">{formatFigure(row.line_total, 2, locale)}</LineText> },
              ...(lotOn ? lotLineColumns<InitialBalanceLineItem>({ t, get: (row) => row.lot, set: (row, lot) => updateItem(row.id, { lot }), optional: true }) : []),
            ]}
            details={(row) =>
              row.is_metric && row.unit_cost > 0 ? (
                <MetricLinePriceHint unitPrice={row.unit_cost} barLengthM={resolveStandardBarLengthM(productsById.get(row.product_id) ?? null)} mode="linear_m" />
              ) : null
            }
          />
        ) : (
        <div className="overflow-x-auto rounded-xl border border-app">
          <table className="min-w-full text-xs">
            <thead className="bg-app-card-hover text-app-muted">
              <tr>
                <th className="px-3 py-2 text-left">{t("initialBalance.colNumber")}</th>
                <th className="px-3 py-2 text-left">{t("products.bulkImport.colBarcode")}</th>
                <th className="px-3 py-2 text-left">{t("forms.productName")}</th>
                <th className="px-3 py-2 text-left">{t("forms.unitMeasure")}</th>
                <th className="px-3 py-2 text-right">{tt("initialBalance.availableStock")}</th>
                <th className="px-3 py-2 text-left">{tt("initialBalance.qtyOrBreakdown")}</th>
                <th className="px-3 py-2 text-left">{tt("initialBalance.unitCost")}</th>
                <th className="px-3 py-2 text-right">{tt("initialBalance.lineTotal")}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {items.map((row, rowIndex) => (
                <tr key={row.id} className="border-t border-app align-top">
                  <td className="px-3 py-2 text-app-muted">{rowIndex + 1}</td>
                  <td className="px-3 py-2 font-mono text-app-muted">
                    {productsById.get(row.product_id)?.barcode || "—"}
                  </td>
                  <td className="px-3 py-2 min-w-[220px]">
                    <ProductCombobox
                      products={products}
                      selectedId={row.product_id}
                      selectedName={row.product_name}
                      disabled={isLocked}
                      onSelect={(product) => handleProductSelect(row.id, product)}
                    />
                  </td>
                  <td className="px-3 py-2">{row.unit || "—"}</td>
                  <td className="px-3 py-2 text-right font-mono text-app-muted">
                    {row.product_id
                      ? `${numberToFieldValue(warehouseStock[row.product_id] ?? 0)} ${row.unit || ""}`
                      : "—"}
                  </td>
                  <td className="px-3 py-2 min-w-[220px]">
                    {row.is_metric ? (
                      <div className="space-y-2">
                        <input
                          type="number"
                          step="0.001"
                          min="0"
                          disabled={isLocked}
                          value={numberToFieldValue(row.metric_total_meters)}
                          onChange={(event) => {
                            const meters = parseFieldNumber(event.target.value, 0);
                            updateItem(row.id, {
                              metric_total_meters: meters,
                              quantity: meters,
                            });
                          }}
                          placeholder={t("initialBalance.totalMeters")}
                          className="w-full rounded border px-2 py-1"
                        />
                        <input
                          type="text"
                          disabled={isLocked}
                          value={row.piece_lengths_input}
                          onChange={(event) => {
                            const synced = syncMetricLineFromPieces({
                              ...row,
                              piece_lengths_input: event.target.value,
                            });
                            updateItem(row.id, {
                              piece_lengths_input: synced.piece_lengths_input,
                              metric_total_meters: synced.metric_total_meters,
                              quantity: synced.quantity,
                              line_total: synced.line_total,
                            });
                          }}
                          placeholder={t("initialBalance.pieceBreakdownPlaceholder")}
                          className="w-full rounded border px-2 py-1 font-mono"
                        />
                      </div>
                    ) : (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={isLocked}
                        value={numberToFieldValue(row.quantity)}
                        onChange={(event) =>
                          updateItem(row.id, { quantity: parseFieldNumber(event.target.value, 0) })
                        }
                        placeholder="0"
                        className="w-full rounded border px-2 py-1"
                      />
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      disabled={isLocked}
                      value={numberToFieldValue(row.unit_cost)}
                      onChange={(event) =>
                        updateItem(row.id, { unit_cost: parseFieldNumber(event.target.value, 0) })
                      }
                      placeholder="0.00"
                      className="w-full rounded border px-2 py-1 font-mono"
                    />
                    {row.is_metric ? (
                      row.unit_cost > 0 ? (
                        <MetricLinePriceHint
                          unitPrice={row.unit_cost}
                          barLengthM={resolveStandardBarLengthM(productsById.get(row.product_id) ?? null)}
                          mode="linear_m"
                        />
                      ) : (
                        <p className="mt-0.5 text-[10px] text-app-muted">{t("forms.pricePerMeterShort")}</p>
                      )
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-semibold">
                    {row.line_total.toFixed(2)}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {!isLocked ? (
                      <button
                        type="button"
                        onClick={() =>
                          setItems((prev) =>
                            prev.length === 1 ? prev : prev.filter((item) => item.id !== row.id)
                          )
                        }
                        className="text-app-muted hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}

        {!isLocked && !uiStandard ? (
          <button
            type="button"
            onClick={() => setItems((prev) => [...prev, createEmptyInitialBalanceLine()])}
            className="btn-secondary inline-flex items-center gap-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("initialBalance.addLine")}
          </button>
        ) : null}

      </div>
      <CategoryBulkSelectModal
        open={categoryModalOpen}
        products={products}
        existingProductIds={existingProductIds}
        onClose={() => setCategoryModalOpen(false)}
        onConfirm={handleCategorySelectConfirm}
      />
      <ToastMessage message={toastMessage} variant={toastVariant} />
    </>
  );

  return pageHeader && renderPage ? <>{renderPage({ docNo, status: statusChip, actions: headerActions }, form)}</> : form;
}
