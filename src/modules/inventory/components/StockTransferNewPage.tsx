"use client";

import { companyToday } from "@/lib/dates/today";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Barcode, CheckCircle2, Plus, Trash2 } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import { ERPPage } from "@/components/layout/ERPLayout";
import { FormLayout } from "@/components/ui/form-layout";
import Panel from "@/components/ui/panel";
import Button from "@/components/ui/button";
import Input from "@/components/ui/input";
import Select from "@/components/ui/select";
import ToastMessage from "@/components/ui/ToastMessage";
import StockTransferPrintTemplate from "./StockTransferPrintTemplate";
import { useDocumentPrint } from "@/hooks/useDocumentPrint";
import { useToast } from "@/hooks/useToast";
import { useI18n } from "@/i18n/I18nProvider";
import {
  loadWarehousesForTransfer,
  resolveTransferBarcode,
  searchProductsInWarehouse,
  type StockTransferLineInput,
  type StockTransferPrintData,
} from "../lib/stockTransfer";
import { fetchTransferSourceStock } from "../actions/stockTransfer";
import { supabase } from "@/lib/supabase";
import type { Warehouse } from "@/types/database.types";
import { generateStockTransferDocumentNumber } from "@/types/database.types";
import { EntityLookup, mergeRecord } from "@/components/lookups";
import { Button as DsButton, useUiStandard } from "@/design-system/components";
import { LineProductQuantityCell } from "@/components/products/NewUnit";
import { LineGrid, LineProductCell, LineText, type LineCellContext } from "@/components/line-grid";
import { applyPickedProduct, isLineMissingProduct, pickedFromRecord, searchOutcome, TRANSFERABLE_PRODUCT_WHERE } from "../lib/stockTransferLines";
import type { Product } from "@/types/database.types";
import { PiecePicker } from "@/components/pieces/PiecePicker";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import type { StockPiece } from "@/lib/pieces/planCuts";
import { LotAutoText, LotPicker } from "./LotPicker";
import { useLotTracking } from "./LotTrackingFlag";
import { useStockTransfersV2 } from "./stockTransfers/StockTransfersV2Flag";
import { stockTransferHref } from "../lib/stockTransferList";
import { useRouter } from "next/navigation";
import { UnifiedScope } from "@/components/ui/UnifiedText";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useUnifiedText } from "@/components/ui/UnifiedText";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import { followQuantity, lotsPayload } from "../lib/lotPicker";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { codeName } from "@/components/lists/standardGridLogic";
import { formatQuantity } from "@/lib/dates/localeDate";

function createLineId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createEmptyLine(): StockTransferLineInput {
  return {
    id: createLineId(),
    product_id: "",
    product_code: "",
    product_name: "",
    unit: "Ədəd",
    barcode: "",
    offcut_id: null,
    quantity: 1,
    available_stock: 0,
  };
}

export default function StockTransferNewPage() {
  const { t, locale } = useI18n();
  const tt = useUnifiedText();
  // UI_UNIFIED: what is wrong with the warehouses is said under the second one.
  const unified = useUiUnified();
  // UI_STANDARD (UI-2 lookups): both warehouses through EntityLookup.
  const uiStandard = useUiStandard();
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();
  const { printData, setPrintData } = useDocumentPrint<StockTransferPrintData>();

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [fromWarehouseId, setFromWarehouseId] = useState("");
  // LOT-3: lots per line (LOT_TRACKING); off = no column and no "lots" key.
  const lotsOn = useLotTracking();
  const piecesGeneral = usePiecesGeneral();
  const [toWarehouseId, setToWarehouseId] = useState("");
  const [transferDate, setTransferDate] = useState(() => companyToday());
  const [notes, setNotes] = useState("");
  const [referenceNumber] = useState(() => generateStockTransferDocumentNumber());
  // STK-1 (STOCK_TRANSFERS_V2): the database numbers the document; one key per form (double-click safe);
  // after saving, the document page opens.
  const v2 = useStockTransfersV2();
  const router = useRouter();
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`
  );
  const [lines, setLines] = useState<StockTransferLineInput[]>([]);
  const [barcodeInput, setBarcodeInput] = useState("");
  // STK-2: a name / code typed in the search box: several matches are listed to choose from; none = a visible message.
  const [searchMatches, setSearchMatches] = useState<Product[]>([]);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [warehouseChecked, setWarehouseChecked] = useState(false);
  const warehouseError = !unified || !warehouseChecked ? null : !fromWarehouseId || !toWarehouseId ? t("stockTransfer.selectWarehouses") : fromWarehouseId === toWarehouseId ? t("stockTransfer.sameWarehouseError") : null;
  const barcodeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadWarehousesForTransfer().then((rows) => {
      setWarehouses(rows);
      const defaultWh = rows.find((w) => w.is_default) ?? rows[0];
      if (defaultWh) {
        setFromWarehouseId(defaultWh.id);
        setToWarehouseId(rows.find((w) => w.id !== defaultWh.id)?.id ?? defaultWh.id);
      }
    });
  }, []);

  const warehouseOptions = useMemo(
    () => warehouses.map((w) => ({ value: w.id, label: w.name })),
    [warehouses]
  );

  // A new source warehouse: chosen lots belong to the old one (LOT-3).
  const changeFromWarehouse = (id: string) => {
    setFromWarehouseId(id);
    // PIECES_GENERAL: chosen pieces are in the old warehouse.
    if (piecesGeneral) setLines((prev) => prev.map((l) => (l.offcut_id ? { ...l, offcut_id: null } : l)));
    setLines((prev) => (prev.some((l) => l.lots) ? prev.map((l) => (l.lots ? { ...l, lots: undefined } : l)) : prev));
  };

  const updateLine = (id: string, patch: Partial<StockTransferLineInput>) => {
    setLines((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeLine = (id: string) => {
    setLines((prev) => prev.filter((row) => row.id !== id));
  };

  const addResolvedLine = useCallback(
    (resolved: Omit<StockTransferLineInput, "id">) => {
      const duplicate = lines.find(
        (row) =>
          row.product_id === resolved.product_id &&
          (row.offcut_id || null) === (resolved.offcut_id || null)
      );
      if (duplicate) {
        const nextQty = Math.min(
          duplicate.available_stock,
          duplicate.quantity + (resolved.quantity || 1)
        );
        updateLine(duplicate.id, { quantity: nextQty });
        return;
      }
      setLines((prev) => [...prev, { ...resolved, id: createLineId() }]);
    },
    [lines]
  );

  // STK-2: a product chosen in a line's product cell (search by name, code or barcode).
  const pickOnLine = async (lineId: string, record: Record<string, unknown> | null) => {
    if (!record) return;
    const stock = fromWarehouseId && typeof record.id === "string" ? await fetchTransferSourceStock(record.id, fromWarehouseId) : 0;
    const picked = pickedFromRecord(record, stock);
    if (!picked) return;
    setLines((prev) => applyPickedProduct(prev, lineId, picked));
  };

  /** PIECES_GENERAL: each chosen piece is a line of its own; the first one fills the line it was chosen on. */
  const pickPieces = (line: StockTransferLineInput, pieces: StockPiece[], unit: string) => {
    const of = (piece: StockPiece | undefined, id: string): StockTransferLineInput => ({
      ...line,
      id,
      unit,
      lots: undefined,
      barcode: null,
      offcut_id: piece?.id ?? null,
      quantity: piece ? Number(piece.length_m) : 1,
      available_stock: piece ? Number(piece.length_m) : line.available_stock,
    });
    setLines((prev) =>
      prev.flatMap((row) => {
        if (row.id !== line.id) return [row];
        return [of(pieces[0], line.id), ...pieces.slice(1).map((piece) => of(piece, createLineId()))];
      })
    );
  };

  const addFromSearch = async (product: Product) => {
    const stock = fromWarehouseId ? await fetchTransferSourceStock(product.id, fromWarehouseId) : 0;
    addResolvedLine({
      product_id: product.id,
      product_code: product.code || "",
      product_name: product.name,
      unit: product.unit || "Ədəd",
      barcode: product.barcode || null,
      offcut_id: null,
      quantity: 1,
      available_stock: stock,
    });
    setSearchMatches([]);
    setSearchMessage(null);
    setBarcodeInput("");
    barcodeRef.current?.focus();
  };

  const handleBarcodeSubmit = async () => {
    setSearchMessage(null);
    setSearchMatches([]);
    if (!fromWarehouseId) {
      showError(t("stockTransfer.selectSourceWarehouse"));
      setSearchMessage(t("stockTransfer.selectSourceWarehouse"));
      return;
    }
    const text = barcodeInput.trim();
    if (!text) return;
    const result = await resolveTransferBarcode(text, fromWarehouseId);
    if (!result.ok || !result.line) {
      // STK-2: no exact barcode: search the source warehouse's products by name or code.
      const found = (await searchProductsInWarehouse(fromWarehouseId, text)).filter((p) => !p.is_composite);
      const outcome = searchOutcome(found);
      if (outcome.kind === "one") {
        await addFromSearch(outcome.match);
        return;
      }
      if (outcome.kind === "many") {
        setSearchMatches([...outcome.matches]);
        return;
      }
      const message = t("stockTransfer.searchNotFound", { text });
      setSearchMessage(message);
      showError(message);
      return;
    }
    addResolvedLine({
      product_id: result.line.product_id,
      product_code: result.line.product_code,
      product_name: result.line.product_name,
      unit: result.line.unit,
      barcode: result.line.barcode,
      offcut_id: result.line.offcut_id,
      quantity: result.line.quantity ?? 1,
      available_stock: result.line.available_stock,
    });
    setBarcodeInput("");
    barcodeRef.current?.focus();
  };

  const refreshLineStock = async (line: StockTransferLineInput) => {
    if (!line.product_id || !fromWarehouseId || line.offcut_id) return;
    const stock = await fetchTransferSourceStock(line.product_id, fromWarehouseId);
    updateLine(line.id, { available_stock: stock });
  };

  useEffect(() => {
    if (!fromWarehouseId) return;
    void Promise.all(lines.map((line) => refreshLineStock(line)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromWarehouseId]);

  const handleConfirm = async () => {
    setWarehouseChecked(true);
    if (!fromWarehouseId || !toWarehouseId) {
      if (!unified) showError(t("stockTransfer.selectWarehouses"));
      return;
    }
    if (fromWarehouseId === toWarehouseId) {
      if (!unified) showError(t("stockTransfer.sameWarehouseError"));
      return;
    }

    const validLines = lines.filter((row) => row.product_id && row.quantity > 0);
    if (validLines.length === 0) {
      showError(t("stockTransfer.noLines"));
      return;
    }

    if (piecesGeneral) {
      const bare = [...new Set(validLines.filter((line) => !line.offcut_id).map((line) => line.product_id))];
      const { data } = bare.length ? await supabase.from("products").select("name").in("id", bare).eq("inventory_mode", "polywood") : { data: [] };
      if (data?.length) {
        showError(t("pieces.required", { product: data[0].name ?? "" }));
        return;
      }
    }

    for (const line of validLines) {
      if (line.quantity > line.available_stock) {
        showError(t("stockTransfer.qtyExceedsStock", { name: line.product_name }));
        return;
      }
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/inventory/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reference_number: v2 ? undefined : referenceNumber,
          ...(v2 ? { idempotency_key: idempotencyKey } : {}),
          from_warehouse_id: fromWarehouseId,
          to_warehouse_id: toWarehouseId,
          transfer_date: transferDate,
          notes,
          items: validLines.map((line) => {
            // A single chosen lot takes the whole line; automatic lines send no "lots" key.
            if (!line.lots) return line;
            const { lots: chosen, ...rest } = line;
            const lots = line.offcut_id ? undefined : lotsPayload(followQuantity(chosen.map((l) => ({ lotId: l.lot_id, qty: l.qty })), line.quantity));
            return lots ? { ...rest, lots } : rest;
          }),
        }),
      });

      const payload = (await response.json()) as {
        success?: boolean;
        error?: string;
        transferId?: string;
        print?: StockTransferPrintData;
      };

      if (!response.ok || !payload.success) {
        showError(payload.error || t("common.error"));
        return;
      }

      showSuccess(t("stockTransfer.success"));
      if (v2 && payload.transferId) {
        router.push(stockTransferHref(payload.transferId));
        return;
      }
      if (v2) setIdempotencyKey(`${Date.now()}-${Math.random()}`);
      setLines([]);
      setNotes("");
      if (payload.print) setPrintData(payload.print);
    } catch {
      showError(t("common.error"));
    } finally {
      setSubmitting(false);
    }
  };

  const confirmButton = (
    <Button type="button" onClick={() => void handleConfirm()} loading={submitting}>
      {tt("stockTransfer.confirm")}
    </Button>
  );
  // UI_UNIFIED: title, Cancel and Confirm in the header, as on a new sale or purchase.
  const frame = (body: React.ReactNode) =>
    unified ? (
      <FormLayout
        fullWidth
        title={t("stockTransfer.pageTitle")}
        subtitle={t("stockTransfer.pageDescription")}
        actions={
          <>
            <DsButton size="sm" disabled={submitting} onClick={() => router.push(v2 ? "/inventory/transfers" : "/inventory")}>
              {t("common.cancel")}
            </DsButton>
            <DsButton size="sm" variant="primary" icon={CheckCircle2} disabled={submitting} onClick={() => void handleConfirm()}>
              {tt("stockTransfer.confirm")}
            </DsButton>
          </>
        }
      >
        {body}
      </FormLayout>
    ) : (
      <ERPPage pageTitle={t("stockTransfer.pageTitle")} subtitle={t("stockTransfer.pageDescription")}>
        {body}
      </ERPPage>
    );

  return (
    <PageLayout>
      <UnifiedScope>
      {frame(
        <>
        <div className="space-y-4">
          <Panel title={t("stockTransfer.headerPanel")}>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <label className="erp-label">{t("stockTransfer.sourceWarehouse")}</label>
                {uiStandard ? (
                  <EntityLookup
                    entity="warehouse"
                    value={fromWarehouseId}
                    selectedLabel={warehouses.find((w) => w.id === fromWarehouseId)?.name}
                    allowedIds={warehouses.map((w) => w.id)}
                    clearable={false}
                    aria-label={t("stockTransfer.sourceWarehouse")}
                    onCreated={(row) => setWarehouses((prev) => mergeRecord(prev, row as unknown as Warehouse))}
                    onChange={(id) => changeFromWarehouse(id ?? "")}
                  />
                ) : (
                <Select
                  value={fromWarehouseId}
                  onChange={(event) => changeFromWarehouse(event.target.value)}
                >
                  {warehouseOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                )}
              </div>
              <div className="space-y-3">
                <label className="erp-label">{t("stockTransfer.destinationWarehouse")}</label>
                {uiStandard ? (
                  <EntityLookup
                    entity="warehouse"
                    value={toWarehouseId}
                    selectedLabel={warehouses.find((w) => w.id === toWarehouseId)?.name}
                    allowedIds={warehouses.map((w) => w.id)}
                    clearable={false}
                    aria-label={t("stockTransfer.destinationWarehouse")}
                    invalid={warehouseError !== null}
                    onCreated={(row) => setWarehouses((prev) => mergeRecord(prev, row as unknown as Warehouse))}
                    onChange={(id) => setToWarehouseId(id ?? "")}
                  />
                ) : (
                <Select
                  value={toWarehouseId}
                  onChange={(event) => setToWarehouseId(event.target.value)}
                >
                  {warehouseOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                )}
                {warehouseError ? (
                  <p role="alert" className="text-sm text-[color:var(--erp-color-danger)]">
                    {warehouseError}
                  </p>
                ) : null}
              </div>
              <div className="space-y-3">
                <label className="erp-label">{t("stockTransfer.date")}</label>
                <UnifiedControl>
                  <Input
                    type="date"
                    value={transferDate}
                    onChange={(event) => setTransferDate(event.target.value)}
                  />
                </UnifiedControl>
              </div>
              <div className="space-y-3 lg:col-span-2">
                <label className="erp-label">{t("stockTransfer.notes")}</label>
                <textarea
                  className="min-h-[72px] w-full rounded-[var(--erp-radius-md)] border border-[color:var(--erp-border-default)] bg-[color:var(--erp-bg-input)] px-3 py-2 text-sm"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder={t("stockTransfer.notesPlaceholder")}
                />
              </div>
            </div>
          </Panel>

          <Panel title={t("stockTransfer.linesPanel")}>
            <div className="mb-4 flex flex-wrap items-end gap-2">
              <div className="min-w-[240px] flex-1">
                <label className="erp-label">{t("stockTransfer.scanBarcode")}</label>
                <Input
                  ref={barcodeRef}
                  value={barcodeInput}
                  onChange={(event) => setBarcodeInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleBarcodeSubmit();
                    }
                  }}
                  placeholder={t("stockTransfer.scanPlaceholder")}
                />
              </div>
              {unified ? (
                <DsButton icon={Barcode} onClick={() => void handleBarcodeSubmit()}>
                  {t("stockTransfer.addByBarcode")}
                </DsButton>
              ) : (
              <Button type="button" variant="outline" onClick={() => void handleBarcodeSubmit()}>
                <Barcode className="h-4 w-4" />
                {t("stockTransfer.addByBarcode")}
              </Button>
              )}
              {uiStandard ? null : (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setLines((prev) => [...prev, createEmptyLine()])}
              >
                <Plus className="h-4 w-4" />
                {t("stockTransfer.addRow")}
              </Button>
              )}
            </div>

            {searchMessage ? (
              <p role="alert" className="mb-3 text-sm font-medium text-[color:var(--erp-color-danger)]">
                {searchMessage}
              </p>
            ) : null}
            {searchMatches.length > 0 ? (
              <div className="mb-4 rounded-[var(--erp-radius-md)] border border-[color:var(--erp-border-default)]">
                <div className="flex items-center justify-between border-b border-[color:var(--erp-border-default)] px-3 py-2 text-xs text-app-muted">
                  <span id="stock-transfer-search-choose">{t("stockTransfer.searchChoose")}</span>
                  <Button type="button" appearance="text" size="sm" onClick={() => setSearchMatches([])}>
                    {t("common.close")}
                  </Button>
                </div>
                <ul aria-labelledby="stock-transfer-search-choose" className="max-h-64 overflow-auto">
                  {searchMatches.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-app-card-hover focus:bg-app-card-hover focus:outline-none"
                        onClick={() => void addFromSearch(p)}
                      >
                        <span>{codeName(p.code || "", p.name)}</span>
                        <span className="font-mono text-xs text-app-muted">
                          {formatQuantity(Number((p as Product & { stock?: number }).stock ?? 0), locale)} {p.unit || ""}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {uiStandard ? (
              <LineGrid<StockTransferLineInput>
                id="stock-transfer-lines"
                label={tt("stockTransfer.colProduct")}
                lines={lines}
                lineKey={(line) => line.id}
                lineLabel={(line, index) => line.product_name || `#${index + 1}`}
                labels={{ ...lineGridLabels(t), empty: t("stockTransfer.emptyLines") }}
                onAddLine={() => setLines((prev) => [...prev, createEmptyLine()])}
                onRemove={(index) => removeLine(lines[index].id)}
                columns={[
                  {
                    key: "product",
                    header: tt("stockTransfer.colProduct"),
                    width: 280,
                    // STK-2: an empty line gets a product search; a filled line can change its product (offcut lines keep theirs).
                    error: (line) => (isLineMissingProduct(line) ? t("stockTransfer.lineNeedsProduct") : null),
                    cell: (line, ctx) =>
                      line.offcut_id ? (
                        <LineText>{codeName(line.product_code, line.product_name)}</LineText>
                      ) : (
                        <LineProductCell
                          value={line.product_id || null}
                          selectedLabel={line.product_id ? codeName(line.product_code, line.product_name) : undefined}
                          placeholder={t("stockTransfer.pickProduct")}
                          ctx={ctx}
                          where={TRANSFERABLE_PRODUCT_WHERE}
                          autoOpen={!line.product_id}
                          onChange={(_id, record) => void pickOnLine(line.id, record as Record<string, unknown> | null)}
                        />
                      ),
                  },
                  { key: "barcode", header: t("stockTransfer.colBarcode"), type: "code", cell: (line) => <LineText muted>{line.barcode || "—"}</LineText> },
                  { key: "unit", header: t("stockTransfer.colUnit"), type: "code", width: 88, cell: (line) => <LineText muted>{line.unit}</LineText> },
                  { key: "available", header: t("stockTransfer.colAvailable"), type: "number", cell: (line) => <LineText>{formatQuantity(line.available_stock, locale)}</LineText> },
                  {
                    key: "quantity",
                    header: t("stockTransfer.colTransferQty"),
                    type: "number",
                    width: 128,
                    error: (line) => (line.quantity > line.available_stock ? t("stockTransfer.qtyExceedsStock", { name: line.product_name }) : null),
                    cell: (line, ctx) => piecesGeneral && line.offcut_id ? <LineText>{formatQuantity(line.quantity, locale)}</LineText> : <LineProductQuantityCell ctx={ctx} product={line.offcut_id ? null : { id: line.product_id, name: line.product_name, unit: line.unit }} value={line.quantity} max={line.available_stock} onChange={(value) => updateLine(line.id, { quantity: value ?? 0 })} />,
                  },
                  ...(piecesGeneral
                    ? [
                        {
                          key: "pieces",
                          header: t("pieces.column"),
                          width: 170,
                          cell: (line: StockTransferLineInput, ctx: LineCellContext) =>
                            line.product_id && fromWarehouseId ? (
                              <PiecePicker
                                productId={line.product_id}
                                warehouseId={fromWarehouseId}
                                value={line.offcut_id ? [line.offcut_id] : []}
                                taken={new Set(lines.flatMap((other) => (other.id !== line.id && other.offcut_id ? [other.offcut_id] : [])))}
                                onChange={(pieces, unit) => pickPieces(line, pieces, unit)}
                                label={ctx.label}
                              />
                            ) : (
                              <LineText muted>—</LineText>
                            ),
                        },
                      ]
                    : []),
                  ...(lotsOn
                    ? [
                        {
                          key: "lots",
                          header: t("lots.picker.column"),
                          width: 220,
                          cell: (line: StockTransferLineInput, ctx: LineCellContext) =>
                            line.product_id && fromWarehouseId && !line.offcut_id ? (
                              <LotPicker
                                productId={line.product_id}
                                warehouseId={fromWarehouseId}
                                quantity={Number(line.quantity) || 0}
                                unit={line.unit}
                                value={(line.lots ?? []).map((l) => ({ lotId: l.lot_id, qty: Number(l.qty) || 0 }))}
                                onChange={(next) => updateLine(line.id, { lots: next ? next.map((c) => ({ lot_id: c.lotId, qty: c.qty })) : undefined })}
                                label={ctx.label}
                                invalid={ctx.invalid}
                              />
                            ) : (
                              <LotAutoText />
                            ),
                        },
                      ]
                    : []),
                ]}
              />
            ) : (
            <div className="overflow-x-auto rounded-[var(--erp-radius-md)] border border-[color:var(--erp-border-default)]">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-[color:var(--erp-bg-table-header)]">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">{tt("stockTransfer.colProduct")}</th>
                    <th className="px-3 py-2">{t("stockTransfer.colBarcode")}</th>
                    <th className="px-3 py-2">{t("stockTransfer.colUnit")}</th>
                    <th className="px-3 py-2 text-right">{t("stockTransfer.colAvailable")}</th>
                    <th className="px-3 py-2 text-right">{t("stockTransfer.colTransferQty")}</th>
                    <th className="px-3 py-2 text-right">{t("inventory.columns.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-app-muted">
                        {t("stockTransfer.emptyLines")}
                      </td>
                    </tr>
                  ) : (
                    lines.map((line, index) => (
                      <tr key={line.id} className="border-t border-[color:var(--erp-border-default)]">
                        <td className="px-3 py-2">{index + 1}</td>
                        <td className="px-3 py-2">
                          {line.product_id ? (
                            <>
                              <div className="font-medium">{line.product_name}</div>
                              <div className="text-xs text-app-muted font-mono">{line.product_code}</div>
                            </>
                          ) : (
                            <EntityLookup
                              entity="product"
                              value={null}
                              where={TRANSFERABLE_PRODUCT_WHERE}
                              placeholder={t("stockTransfer.pickProduct")}
                              aria-label={tt("stockTransfer.colProduct")}
                              invalid
                              onChange={(_id, record) => void pickOnLine(line.id, record as Record<string, unknown> | null)}
                            />
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{line.barcode || "—"}</td>
                        <td className="px-3 py-2">{line.unit}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {line.available_stock}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            min={0}
                            max={line.available_stock}
                            step={line.unit === "Metr" ? 0.001 : 1}
                            className="ml-auto w-28 text-right font-mono tabular-nums"
                            value={line.quantity}
                            onChange={(event) => {
                              const qty = Number(event.target.value) || 0;
                              updateLine(line.id, { quantity: qty });
                            }}
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Button
                            type="button"
                            appearance="text"
                            color="danger"
                            size="sm"
                            onClick={() => removeLine(line.id)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            )}
          </Panel>

          {unified ? null : <div className="flex justify-end">{confirmButton}</div>}
        </div>

        {printData ? (
          <div className="fixed inset-0 z-[var(--erp-z-modal)] overflow-auto bg-[color:var(--erp-bg-overlay)] p-4 print:static print:bg-white print:p-0">
            <div className="mx-auto mb-4 flex max-w-4xl justify-end gap-2 print:hidden">
              <Button type="button" variant="secondary" onClick={() => setPrintData(null)}>
                {t("common.close")}
              </Button>
              <Button type="button" onClick={() => window.print()}>
                {t("common.print")}
              </Button>
            </div>
            <StockTransferPrintTemplate transfer={printData} />
          </div>
        ) : null}

        <ToastMessage message={toastMessage} variant={toastVariant} />
        </>
      )}
      </UnifiedScope>
    </PageLayout>
  );
}
