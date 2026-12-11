"use client";

import { companyToday } from "@/lib/dates/today";
import React, { useEffect, useMemo, useState } from "react";
import { Plus, Save, Trash2, X } from "lucide-react";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import type { DamagedGoodsItem, Product, Warehouse } from "@/types/database.types";
import {
  createEmptyDamagedGoodsItem,
  generateWriteoffDocumentNumber,
} from "@/types/database.types";
import type { WriteoffRecord } from "../lib/writeoff";
import {
  fetchProductsByWarehouse,
  submitDamagedGoodsWriteoff,
  updateInventoryWriteoff,
} from "../lib/writeoff";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import ToastMessage from "@/components/ui/ToastMessage";
import { FormActionsBar } from "@/components/ui/form-sticky-actions";
import Button from "@/components/ui/button";
import { EntityLookup, mergeRecord } from "@/components/lookups";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { Button as DsButton, useUiStandard } from "@/design-system/components";
import { LineProductQuantityCell } from "@/components/products/NewUnit";
import { LineGrid, LineSelectCell, LineText, LineTextCell, type LineCellContext } from "@/components/line-grid";
import { PiecePicker } from "@/components/pieces/PiecePicker";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { LotAutoText, LotPicker } from "./LotPicker";
import { useLotTracking } from "./LotTrackingFlag";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatQuantity } from "@/lib/dates/localeDate";
import { totalMeasure } from "@/lib/pieces/cutProduct";
import { useToast } from "@/hooks/useToast";
import { formatRpcError } from "@/lib/forms/rpcErrors";

interface DamagedGoodsFormProps {
  warehouses: Warehouse[];
  mode?: "create" | "edit";
  initialWriteoff?: WriteoffRecord | null;
  onSuccess?: () => void;
  onCancel?: () => void;
}

export default function DamagedGoodsForm({
  warehouses,
  mode = "create",
  initialWriteoff = null,
  onSuccess,
  onCancel,
}: DamagedGoodsFormProps) {
  const isEdit = mode === "edit" && !!initialWriteoff;
  const { displayName, isAdmin, loading: authLoading } = useAuth();
  const { t, locale } = useI18n();
  // UI_UNIFIED: Cancel is in the button bar and the panel has its own close button.
  const unified = useUiUnified();
  // UI_STANDARD (UI-2 lookups): the warehouse through EntityLookup (role scope + any created here).
  const uiStandard = useUiStandard();
  const lotsOn = useLotTracking();
  const piecesGeneral = usePiecesGeneral();
  const [createdWarehouses, setCreatedWarehouses] = useState<Warehouse[]>([]);
  const { message: toastMessage, variant: toastVariant, showError: showToastError } = useToast();
  const lockChecker = !authLoading && !isAdmin;

  const [documentNumber] = useState(
    () => initialWriteoff?.document_number || generateWriteoffDocumentNumber()
  );
  const [writeoffDate, setWriteoffDate] = useState(
    initialWriteoff?.writeoff_date || companyToday()
  );
  const [warehouseId, setWarehouseId] = useState(
    initialWriteoff?.warehouse_id || warehouses[0]?.id || ""
  );
  const [checkerName, setCheckerName] = useState(initialWriteoff?.checker_name || "");
  const [notes, setNotes] = useState(initialWriteoff?.notes || "");
  const [items, setItems] = useState<DamagedGoodsItem[]>(
    initialWriteoff?.items?.length
      ? initialWriteoff.items
      : [createEmptyDamagedGoodsItem()]
  );
  const [products, setProducts] = useState<Product[]>([]);
  const [saving, setSaving] = useState(false);

  const effectiveCheckerName = lockChecker ? displayName : checkerName;

  useEffect(() => {
    if (warehouses[0] && !warehouseId) setWarehouseId(warehouses[0].id);
  }, [warehouses, warehouseId]);

  useEffect(() => {
    if (!warehouseId) return;
    // Stock of the chosen warehouse (fix F3): rows already filled in show the new warehouse's stock.
    void fetchProductsByWarehouse(warehouseId, piecesGeneral).then((list) => {
      setProducts(list);
      setItems((prev) =>
        prev.map((row) =>
          row.product_id
            ? { ...row, available_stock: Number(list.find((p) => p.id === row.product_id)?.stock) || 0, lots: null, ...(row.piece_ids && warehouseId !== initialWriteoff?.warehouse_id ? { piece_ids: null } : {}) }
            : row
        )
      );
    });
  }, [warehouseId, piecesGeneral, initialWriteoff?.warehouse_id]);

  /** PIECES_GENERAL: a product with pieces is written off by the pieces chosen. */
  const isPieceLine = (row: DamagedGoodsItem) => Boolean(row.piece_ids?.length) || products.find((p) => p.id === row.product_id)?.inventory_mode === "polywood";

  const updateItem = (id: string, patch: Partial<DamagedGoodsItem>) => {
    setItems((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row))
    );
  };

  const handleProductSelect = (rowId: string, productId: string) => {
    const product = products.find((p) => p.id === productId);
    if (!product) {
      updateItem(rowId, {
        product_id: "",
        product_code: "",
        product_name: "",
        unit: "Ədəd",
        available_stock: 0,
        lots: null,
      });
      return;
    }

    updateItem(rowId, {
      product_id: product.id,
      product_code: product.code,
      product_name: product.name,
      unit: product.unit || "Ədəd",
      available_stock: Number(product.stock) || 0,
      lots: null,
      piece_ids: null,
      ...(product.inventory_mode === "polywood" ? { quantity: 0 } : {}),
    });
  };

  const addRow = () => setItems((prev) => [...prev, createEmptyDamagedGoodsItem()]);
  const removeRow = (id: string) => {
    if (items.length === 1) return;
    setItems((prev) => prev.filter((row) => row.id !== id));
  };

  const submitPreflightIssue = useMemo(() => {
    if (!warehouseId) return "forms.selectWarehouse";
    if (!effectiveCheckerName.trim()) return "forms.enterCheckerName";
    const validLines = items.filter((row) => row.product_id && row.quantity > 0);
    if (validLines.length === 0) return "forms.selectProduct";
    return null;
  }, [effectiveCheckerName, items, warehouseId]);
  const submitPreflightHint = submitPreflightIssue ? t(submitPreflightIssue) : undefined;

  const handleSubmit = async () => {
    if (submitPreflightIssue) {
      showToastError(submitPreflightHint || t("common.error"));
      return;
    }

    setSaving(true);

    const payload = {
      document_number: documentNumber,
      writeoff_date: writeoffDate,
      warehouse_id: warehouseId,
      checker_name: effectiveCheckerName,
      items,
      notes,
    };

    const result = isEdit
      ? await updateInventoryWriteoff(initialWriteoff!.id, payload)
      : await submitDamagedGoodsWriteoff(payload);

    setSaving(false);

    if (!result.success) {
      showToastError(formatRpcError(result.error ?? t("common.error"), t));
      return;
    }

    onSuccess?.();
  };

  const inputClass = unified ? "app-input mt-1 text-sm" : "mt-1 w-full rounded-lg border px-3 py-2 text-sm";

  return (
    <div className={unified ? "ds-sentence-case space-y-4" : "space-y-4"}>
      {unified ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onCancel ? (
            <DsButton size="sm" onClick={onCancel}>
              {t("common.cancel")}
            </DsButton>
          ) : null}
          <DsButton size="sm" variant="primary" icon={Save} disabled={saving || Boolean(submitPreflightIssue)} title={submitPreflightHint} loading={saving} onClick={() => void handleSubmit()}>
            {saving ? t("common.saving") : isEdit ? t("forms.saveChanges") : t("forms.confirmAndSave")}
          </DsButton>
        </div>
      ) : (
      <FormActionsBar>
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        ) : null}
        <Button
          type="button"
          disabled={saving || Boolean(submitPreflightIssue)}
          title={submitPreflightHint}
          loading={saving}
          onClick={handleSubmit}
        >
          <Save className="h-4 w-4" />
          {saving ? t("common.saving") : isEdit ? t("forms.saveChanges") : t("forms.confirmAndSave")}
        </Button>
      </FormActionsBar>
      )}

      <div className="app-card app-card-elevated p-5">
        <div className="mb-4 flex items-center justify-between border-b border-app pb-3">
          <div>
            <h2 className="text-sm font-bold text-app">
              {isEdit ? t("forms.editDoc") : t("forms.newDamagedDoc")}
            </h2>
            <p className="text-[11px] text-app-muted">
              {t("forms.docNoLabel")}:{" "}
              <span className="font-mono font-semibold text-app-accent">{documentNumber}</span>
            </p>
          </div>
          {onCancel && !unified && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg p-1 text-app-muted hover:bg-app-card-hover hover:text-app"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block text-xs font-semibold text-app">
            {t("common.date")}
            <UnifiedControl className="mt-1">
              <input
                type="date"
                value={writeoffDate}
                onChange={(e) => setWriteoffDate(e.target.value)}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </UnifiedControl>
          </label>

          <label className="block text-xs font-semibold text-app">
            {t("common.warehouse")} *
            {uiStandard ? (
              <div className="mt-1">
                <EntityLookup
                  entity="warehouse"
                  value={warehouseId}
                  selectedLabel={[...warehouses, ...createdWarehouses].find((w) => w.id === warehouseId)?.name}
                  allowedIds={[...warehouses, ...createdWarehouses].map((w) => w.id)}
                  required
                  aria-label={t("common.warehouse")}
                  onCreated={(row) => setCreatedWarehouses((prev) => mergeRecord(prev, row as unknown as Warehouse))}
                  onChange={(id) => setWarehouseId(id ?? "")}
                />
              </div>
            ) : (
            <select
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="app-input mt-1 text-sm"
            >
              <option value="">{t("common.select")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            )}
          </label>

          <label className="block text-xs font-semibold text-app">
            {t("common.checker")} *
            <input
              type="text"
              value={effectiveCheckerName}
              onChange={(e) => setCheckerName(e.target.value)}
              readOnly={lockChecker}
              placeholder={t("forms.nameSurnamePlaceholder")}
              className={`${inputClass} ${
                lockChecker ? "bg-app-card-hover text-app-muted" : ""
              }`}
            />
            {lockChecker && (
              <span className="mt-1 block text-[10px] font-semibold text-app-muted">
                {t("forms.ownNameOnly")}
              </span>
            )}
          </label>
        </div>
      </div>

      <div className={unified ? undefined : "app-table-wrap"}>
        {uiStandard ? (
          <LineGrid<DamagedGoodsItem>
            id="damaged-goods-lines"
            label={t("forms.damagedProducts")}
            lines={items}
            lineKey={(row) => row.id}
            lineLabel={(row, index) => row.product_name || `#${index + 1}`}
            labels={lineGridLabels(t)}
            onAddLine={addRow}
            onRemove={(index) => removeRow(items[index].id)}
            columns={[
              {
                key: "product",
                header: t("dashboard.product"),
                width: 280,
                cell: (row, ctx) => (
                  <LineSelectCell
                    ctx={ctx}
                    value={row.product_id || null}
                    onChange={(value) => handleProductSelect(row.id, value)}
                    options={products.map((p) => ({ value: p.id, label: t("forms.stockOption", { name: p.name, code: p.code, stock: String(p.stock) }) }))}
                  />
                ),
              },
              { key: "quantity", header: t("forms.quantity"), type: "number", width: 112, cell: (row, ctx) => isPieceLine(row) ? <LineText suffix={row.unit}>{formatQuantity(row.quantity, locale)}</LineText> : <LineProductQuantityCell ctx={ctx} product={{ id: row.product_id, name: row.product_name, unit: row.unit }} value={row.quantity} onChange={(value) => updateItem(row.id, { quantity: value ?? 0 })} /> },
              ...(piecesGeneral
                ? [
                    {
                      key: "pieces",
                      header: t("pieces.column"),
                      width: 170,
                      cell: (row: DamagedGoodsItem, ctx: LineCellContext) =>
                        row.product_id && warehouseId && isPieceLine(row) ? (
                          <PiecePicker
                            productId={row.product_id}
                            warehouseId={warehouseId}
                            documentId={initialWriteoff?.id}
                            value={row.piece_ids ?? []}
                            taken={new Set(items.flatMap((other) => (other.id === row.id ? [] : other.piece_ids ?? [])))}
                            onChange={(pieces, unit) => updateItem(row.id, { piece_ids: pieces.map((p) => p.id), quantity: totalMeasure(pieces), unit })}
                            label={ctx.label}
                          />
                        ) : (
                          <LineText muted>—</LineText>
                        ),
                    },
                  ]
                : []),
              // LOT-3: the line's lots (LOT_TRACKING); with the flag off the column is not there.
              ...(lotsOn
                ? [
                    {
                      key: "lots",
                      header: t("lots.picker.column"),
                      width: 220,
                      cell: (row: DamagedGoodsItem, ctx: LineCellContext) =>
                        row.product_id && warehouseId && !(piecesGeneral && isPieceLine(row)) ? (
                          <LotPicker
                            productId={row.product_id}
                            warehouseId={warehouseId}
                            quantity={Number(row.quantity) || 0}
                            unit={row.unit}
                            value={(row.lots ?? []).map((l) => ({ lotId: l.lot_id, qty: Number(l.qty) || 0 }))}
                            onChange={(next) => updateItem(row.id, { lots: next ? next.map((c) => ({ lot_id: c.lotId, qty: c.qty })) : null })}
                            label={ctx.label}
                            invalid={ctx.invalid}
                          />
                        ) : (
                          <LotAutoText />
                        ),
                    },
                  ]
                : []),
              { key: "stock", header: t("forms.stockCol"), type: "number", cell: (row) => <LineText muted suffix={row.unit}>{formatQuantity(row.available_stock, locale)}</LineText> },
              {
                key: "reason",
                header: t("forms.issueReason"),
                width: 220,
                cell: (row, ctx) => <LineTextCell ctx={ctx} value={row.issue_description} placeholder={t("forms.issueReasonPlaceholder")} onChange={(value) => updateItem(row.id, { issue_description: value ?? "" })} />,
              },
            ]}
          />
        ) : (
        <>
        <div className="app-table-section-bar text-xs font-bold">
          <span>{t("forms.damagedProducts")}</span>
          <button
            type="button"
            onClick={addRow}
            className="flex items-center gap-1 rounded bg-[image:var(--app-gradient)] px-2.5 py-1 text-[11px] hover:brightness-110"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("forms.addRow")}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="app-table w-full text-left text-sm">
            <thead>
              <tr>
                <th className="w-10">{t("print.rowNo")}</th>
                <th className="min-w-[220px]">{t("dashboard.product")}</th>
                <th className="min-w-[7rem] w-28">{t("forms.quantity")}</th>
                <th className="min-w-[7rem] w-28">{t("forms.stockCol")}</th>
                <th className="min-w-[12rem]">{t("forms.issueReason")}</th>
                <th className="w-12">{t("forms.remove")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row, idx) => (
                <tr key={row.id}>
                  <td className="font-mono text-app-muted">{idx + 1}</td>
                  <td>
                    <select
                      value={row.product_id}
                      onChange={(e) => handleProductSelect(row.id, e.target.value)}
                      className="app-table-input min-w-[220px]"
                    >
                      <option value="">{t("forms.selectProduct")}</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {t("forms.stockOption", {
                            name: p.name,
                            code: p.code,
                            stock: String(p.stock),
                          })}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.quantity}
                      onChange={(e) =>
                        updateItem(row.id, { quantity: Number(e.target.value) || 0 })
                      }
                      className="app-table-input text-center font-mono"
                    />
                  </td>
                  <td className="text-app-muted">
                    {row.available_stock} {row.unit}
                  </td>
                  <td>
                    <input
                      type="text"
                      value={row.issue_description}
                      onChange={(e) =>
                        updateItem(row.id, { issue_description: e.target.value })
                      }
                      placeholder={t("forms.issueReasonPlaceholder")}
                      className="app-table-input min-w-[180px]"
                    />
                  </td>
                  <td className="text-center">
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      className="text-app-muted hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
        )}
      </div>

      <label className="app-card block p-4 text-xs font-semibold text-app shadow-sm">
        {t("common.notes")}
        <textarea
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className={`${inputClass} font-normal`}
        />
      </label>

      <ToastMessage message={toastMessage} variant={toastVariant} />
    </div>
  );
}
