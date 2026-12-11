"use client";

import { companyToday } from "@/lib/dates/today";
import React, { useEffect, useMemo, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import {
  calcQuotationLine,
  calcQuotationTotals,
  type CrmDeal,
  type CrmQuotation,
  type QuotationItem,
} from "@/types/database.types";
import { numberToFieldValue, parseFieldNumber } from "@/lib/forms/numericField";
import { useI18n } from "@/i18n/I18nProvider";
import { AznEquivalent, DocumentCurrencyFields } from "@/components/invoices/DocumentCurrencyFields";
import { useDocumentCurrency } from "@/components/invoices/useDocumentCurrency";
import { convertLineCost, fromAzn, type CostLine } from "@/lib/currency/documentCurrency";
import { fcToAzn } from "@/lib/currency/fx";
import { todayLocalDate } from "@/lib/forms/paymentDate";
import { quotationAmounts } from "../lib/quotationCurrency";
import type { LookupRecord } from "@/components/lookups";
import { Button, Chip, DateField, Dialog, Field, useUiStandard } from "@/design-system/components";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useNewUnit } from "@/components/products/NewUnit";
import { useProductUnits } from "@/lib/products/productUnitsData";
import { allowedUnits, unitFactor, unitsOf } from "@/lib/products/productUnits";
import { LineGrid, LineNumberCell, LineProductCell, LineSelectCell, LineText, LineTextCell, duplicateLineAt } from "@/components/line-grid";
import { dateFieldLabels, lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatFigure } from "@/lib/dates/localeDate";

type CatalogProduct = {
  id: string;
  code: string;
  name: string;
  unit: string;
  buy_price: number;
  sell_price: number;
};

interface QuotationBuilderModalProps {
  isOpen: boolean;
  deal: CrmDeal | null;
  quotation?: CrmQuotation | null;
  products: CatalogProduct[];
  saving?: boolean;
  defaultValidityDays?: number;
  onClose: () => void;
  onSubmit: (payload: {
    items: QuotationItem[];
    discount: number;
    taxRate: number;
    validUntil: string;
    notes: string;
    status: "DRAFT" | "SENT" | "WON";
    /** CUR-6 (MULTI_CURRENCY): what the prices are in, and AZN per unit. */
    currency?: string;
    exchangeRate?: number;
  }) => void | Promise<void>;
}

/** A line of the form: with the AZN cost it had before the currency changed (CUR-6). */
type FormItem = QuotationItem & CostLine;

function emptyItem(): FormItem {
  return {
    product_id: null,
    product_code: "",
    product_name: "",
    unit: "Ədəd",
    quantity: 1,
    cost_price: 0,
    margin_percent: 20,
    unit_price: 0,
    line_total: 0,
  };
}

function withPricing(item: FormItem): FormItem {
  const priced = calcQuotationLine(item.quantity, item.cost_price, item.margin_percent);
  return { ...item, unit_price: priced.unitPrice, line_total: priced.lineTotal };
}

export default function QuotationBuilderModal({
  isOpen,
  deal,
  quotation,
  products,
  saving,
  defaultValidityDays = 14,
  onClose,
  onSubmit,
}: QuotationBuilderModalProps) {
  const { t, locale } = useI18n();
  // UI_STANDARD (UI-6): the quotation lines on LineGrid (a custom item's name in its own column); old table with the flag off.
  const uiStandard = useUiStandard();
  // UI_UNIFIED: the form on the standard dialog, with the totals and the VAT rate under the lines (like an invoice).
  const unified = useUiUnified();
  const [items, setItems] = useState<FormItem[]>([emptyItem()]);
  const [discount, setDiscount] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [notes, setNotes] = useState("");

  // CUR-6 (MULTI_CURRENCY): the prices and the discount are in the quotation's currency, at the rate of its day.
  const quoteDate = quotation?.created_at ? quotation.created_at.slice(0, 10) : todayLocalDate();
  const doc = useDocumentCurrency(quoteDate, (factor, change) => {
    setItems((prev) => prev.map((item) => withPricing(convertLineCost(item, factor, change))));
    setDiscount((prev) => (parseFieldNumber(prev, 0) ? numberToFieldValue(fromAzn(parseFieldNumber(prev, 0) * factor, 1)) : prev));
  });

  useEffect(() => {
    if (!isOpen) return;
    if (quotation) {
      const own = quotationAmounts(quotation);
      doc.loadDocument(quotation, quoteDate);
      setItems(quotation.items_json.length ? quotation.items_json.map(withPricing) : [emptyItem()]);
      setDiscount(numberToFieldValue(own.discount));
      const subtotal = quotation.items_json.reduce((s, i) => s + i.line_total, 0);
      const taxable = Math.max(0, subtotal - own.discount);
      setTaxRate(
        taxable > 0 ? numberToFieldValue((own.tax / taxable) * 100) : ""
      );
      setValidUntil(quotation.valid_until || "");
      setNotes(quotation.notes || "");
      return;
    }
    doc.reset();
    setItems([emptyItem()]);
    setDiscount("");
    setTaxRate("");
    setValidUntil(companyToday(new Date(), Math.max(1, defaultValidityDays)));
    setNotes("");
    // The form loads when it opens or gets another quotation, not when its currency changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultValidityDays, isOpen, quotation]);

  const totals = useMemo(
    () => calcQuotationTotals(items, parseFieldNumber(discount, 0), parseFieldNumber(taxRate, 0)),
    [items, discount, taxRate]
  );

  // The unit of a line: the product's own one or another it is sold in; the cost follows the unit.
  const unitsMap = useProductUnits();
  const [pickedProducts, setPickedProducts] = useState<Record<string, CatalogProduct>>({});
  const productOfItem = (item: FormItem) => (item.product_id ? pickedProducts[item.product_id] ?? products.find((p) => p.id === item.product_id) : undefined);
  const changeUnit = (index: number, unit: string) =>
    setItems((prev) =>
      prev.map((item, i) => {
        const product = productOfItem(item);
        const units = unitsOf(product, unitsMap);
        if (i !== index || !product || !units) return item;
        const from = unitFactor(product, units, item.unit, "sale") || 1;
        const ratio = (unitFactor(product, units, unit, "sale") || 1) / from;
        const money = (value: number) => Math.round(value * ratio * 10000) / 10000;
        return withPricing({
          ...item,
          unit,
          cost_price: money(item.cost_price),
          azn_cost: item.azn_cost ? { cost: money(item.azn_cost.cost), converted: money(item.azn_cost.converted) } : item.azn_cost,
        });
      })
    );
  const newUnit = useNewUnit((index, unit) => changeUnit(Number(index), unit));
  const unitPicker = (item: FormItem, index: number) => {
    const product = productOfItem(item);
    const units = unitsOf(product, unitsMap);
    if (!product || !units) return undefined;
    const options = allowedUnits(product, units, "sale");
    return {
      options: options.includes(item.unit) ? options : [item.unit, ...options],
      label: t("products.units.unit"),
      onChange: (unit: string) => changeUnit(index, unit),
      newUnit: newUnit.newUnit(String(index), product),
    };
  };

  if (!isOpen || !deal) return null;

  const currencyFields = doc.on ? { currency: doc.currency, exchangeRate: doc.factor } : {};

  const submit = (status: "DRAFT" | "SENT" | "WON") =>
    void onSubmit({ items, discount: parseFieldNumber(discount, 0), taxRate: parseFieldNumber(taxRate, 0), validUntil, notes, ...currencyFields, status });

  const updateItem = (index: number, patch: Partial<FormItem>) => {
    setItems((prev) =>
      prev.map((item, i) => (i === index ? withPricing({ ...item, ...patch }) : item))
    );
  };

  const applyProduct = (index: number, productId: string) => setProduct(index, products.find((p) => p.id === productId) ?? null);

  /** A product found or created in a line's cell; null: a line without a product. */
  const applyRecord = (index: number, record: LookupRecord | null) =>
    setProduct(
      index,
      record && {
        id: String(record.id),
        code: String(record.code ?? ""),
        name: String(record.name ?? ""),
        unit: String(record.unit || "Ədəd"),
        buy_price: Number(record.buy_price) || 0,
        sell_price: Number(record.sell_price) || 0,
      }
    );

  const setProduct = (index: number, product: CatalogProduct | null) => {
    if (!product) {
      updateItem(index, { product_id: null });
      return;
    }
    setPickedProducts((prev) => ({ ...prev, [product.id]: product }));
    const cost = product.buy_price || product.sell_price;
    const sell = product.sell_price || cost;
    const margin = cost > 0 ? ((sell - cost) / cost) * 100 : 20;
    updateItem(index, {
      product_id: product.id,
      product_code: product.code,
      product_name: product.name,
      unit: product.unit,
      cost_price: doc.price(cost),
      azn_cost: doc.active ? { cost, converted: doc.price(cost) } : null,
      margin_percent: Number(margin.toFixed(1)),
    });
  };

  const linesGrid = (
    <>
    {newUnit.dialog}
    <LineGrid<QuotationItem>
      id="crm-quotation-lines"
      label={t("crm.quote.title")}
      lines={items}
      lineKey={(item) => String(items.indexOf(item))}
      lineLabel={(item, index) => item.product_name || `#${index + 1}`}
      labels={lineGridLabels(t)}
      onAddLine={() => setItems((prev) => [...prev, emptyItem()])}
      onRemove={(index) => setItems((prev) => prev.filter((_, i) => i !== index))}
      onDuplicate={unified ? (index) => setItems((prev) => duplicateLineAt(prev, index, (item) => ({ ...item }))) : undefined}
      card={
        unified
          ? (item) => (
              <span className="flex w-full items-baseline justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{item.product_name || t("crm.quote.customItem")}</span>
                  <span className="ds-muted block text-[length:var(--ds-text-xs)]">
                    {item.quantity} {item.unit} × {formatFigure(item.unit_price, 2, locale)}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">{formatFigure(item.line_total, 2, locale)}</span>
              </span>
            )
          : undefined
      }
      columns={[
        {
          key: "product",
          header: t("crm.quote.product"),
          width: 240,
          cell: (item, ctx) =>
            unified ? (
              <LineProductCell
                ctx={ctx}
                value={item.product_id}
                selectedLabel={item.product_id ? `${item.product_code} · ${item.product_name}` : undefined}
                placeholder={t("crm.quote.customItem")}
                clearable
                onChange={(_id, record) => applyRecord(ctx.index, record)}
              />
            ) : (
              <LineSelectCell
                ctx={ctx}
                value={item.product_id || ""}
                onChange={(value) => applyProduct(ctx.index, value)}
                options={[{ value: "", label: t("crm.quote.customItem") }, ...products.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))]}
              />
            ),
        },
        {
          key: "name",
          header: t("crm.quote.itemName"),
          width: 200,
          cell: (item, ctx) =>
            item.product_id ? (
              <LineText muted>{item.product_name}</LineText>
            ) : (
              <LineTextCell ctx={ctx} value={item.product_name} placeholder={t("crm.quote.itemName")} onChange={(value) => updateItem(ctx.index, { product_name: value ?? "" })} />
            ),
        },
        { key: "qty", header: t("crm.quote.qty"), type: "number", width: 128, cell: (item, ctx) => <LineNumberCell ctx={ctx} value={item.quantity} suffix={item.product_id ? item.unit : null} units={unitPicker(item, ctx.index)} min={0.01} onChange={(value) => updateItem(ctx.index, { quantity: value ?? 1 })} /> },
        { key: "cost", header: t("crm.quote.cost"), type: "money", width: 112, cell: (item, ctx) => <LineNumberCell ctx={ctx} value={item.cost_price || null} placeholder="0.00" onChange={(value) => updateItem(ctx.index, { cost_price: value ?? 0 })} /> },
        { key: "margin", header: t("crm.quote.margin"), type: "number", width: 96, cell: (item, ctx) => <LineNumberCell ctx={ctx} value={item.margin_percent} min={-100} placeholder="0" onChange={(value) => updateItem(ctx.index, { margin_percent: value ?? 0 })} /> },
        { key: "unitPrice", header: t("crm.quote.unitPrice"), type: "money", cell: (item) => <LineText>{formatFigure(item.unit_price, 2, locale)}</LineText> },
        {
          key: "lineTotal",
          header: t("crm.quote.lineTotal"),
          type: "money",
          cell: (item) => <LineText className="font-semibold">{formatFigure(item.line_total, 2, locale)}</LineText>,
        },
      ]}
    />
    </>
  );

  if (unified) {
    const money = (value: number) => formatFigure(value, 2, locale);
    const figure = (label: string, value: string) => (
      <div className="flex items-baseline justify-between gap-4">
        <span className="ds-muted">{label}</span>
        <span className="ds-mono tabular-nums">{value}</span>
      </div>
    );
    const blocked = saving || doc.rateMissing;
    return (
      <Dialog
        open
        onOpenChange={(next) => (next ? undefined : onClose())}
        size="xl"
        dismissOutside={false}
        title={`${t("crm.quote.title")}${quotation ? ` ${quotation.quote_number}` : ""}`}
        description={deal.title}
        labels={{ close: t("common.close") }}
        busy={saving}
        footer={
          <>
            <Button size="sm" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
            <Button size="sm" disabled={blocked} onClick={() => submit("DRAFT")}>{t("crm.quote.saveDraft")}</Button>
            <Button size="sm" disabled={blocked} onClick={() => submit("WON")}>{t("crm.quote.markWon")}</Button>
            <Button size="sm" variant="primary" disabled={blocked} onClick={() => submit("SENT")}>{t("crm.quote.markSent")}</Button>
          </>
        }
      >
        <div className="ds-sentence-case flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label={t("crm.engine.fields.status")}>
              {() => (
                <span className="flex min-h-10 items-center">
                  <Chip tone={quotation?.status === "WON" ? "success" : "neutral"}>{t(`crm.quoteStatus.${quotation?.status ?? "DRAFT"}`)}</Chip>
                </span>
              )}
            </Field>
            <Field label={t("crm.quote.validUntil")}>
              {({ id }) => <DateField id={id} value={validUntil || null} onChange={(v) => setValidUntil(v ?? "")} locale={locale} labels={dateFieldLabels(t)} width="full" />}
            </Field>
            <DocumentCurrencyFields doc={doc} labelClassName="ds-field-label mb-1" />
          </div>
          {linesGrid}
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            <Field label={t("common.notes")}>
              {({ id }) => <textarea id={id} rows={4} className="ds-input w-full py-2" value={notes} onChange={(e) => setNotes(e.target.value)} />}
            </Field>
            <div className="ds-card ds-card-pad flex flex-col gap-2" data-testid="quotation-totals">
              {figure(t("crm.print.subtotal"), money(totals.subtotal))}
              <label className="flex items-center justify-between gap-4">
                <span className="ds-muted">{t("crm.quote.discount")}</span>
                <input type="number" inputMode="decimal" min="0" step="0.01" className="ds-input ds-mono w-28 text-right tabular-nums" value={discount} placeholder="0.00" onChange={(e) => setDiscount(e.target.value)} />
              </label>
              <label className="flex items-center justify-between gap-4">
                <span className="ds-muted">{t("crm.quote.taxRate")}</span>
                <input type="number" inputMode="decimal" min="0" step="0.01" className="ds-input ds-mono w-28 text-right tabular-nums" value={taxRate} placeholder="0" onChange={(e) => setTaxRate(e.target.value)} />
              </label>
              {figure(t("crm.print.tax"), money(totals.tax))}
              <div className="flex items-baseline justify-between gap-4 border-t border-[color:var(--ds-border)] pt-2 font-semibold">
                <span>{t("crm.quote.total")}</span>
                <span className="ds-mono text-[length:var(--ds-text-lg)] tabular-nums">
                  {money(totals.total)} {doc.active ? doc.currency : t("common.currency")}
                </span>
              </div>
              <AznEquivalent doc={doc} azn={fcToAzn(fromAzn(totals.total, 1), doc.rate)} />
            </div>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto app-scrim p-4">
      <div className="app-modal my-6 w-full max-w-4xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-app px-5 py-4">
          <div>
            <h3 className="font-bold text-app">{t("crm.quote.title")}</h3>
            <p className="text-[11px] text-app-muted">{deal.title}</p>
          </div>
          <button type="button" onClick={onClose} className="text-app-muted" aria-label={t("common.close")}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {uiStandard ? (
            linesGrid
          ) : (
          <div className="overflow-x-auto rounded-xl border border-app">
            <table className="w-full text-left text-xs">
              <thead className="bg-app-card-hover font-bold uppercase text-app-muted">
                <tr>
                  <th className="px-3 py-2">{t("crm.quote.product")}</th>
                  <th className="px-3 py-2">{t("crm.quote.qty")}</th>
                  <th className="px-3 py-2">{t("crm.quote.cost")}</th>
                  <th className="px-3 py-2">{t("crm.quote.margin")}</th>
                  <th className="px-3 py-2">{t("crm.quote.unitPrice")}</th>
                  <th className="px-3 py-2">{t("crm.quote.lineTotal")}</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item, index) => (
                  <tr key={index}>
                    <td className="px-3 py-2">
                      <select
                        value={item.product_id || ""}
                        onChange={(e) => applyProduct(index, e.target.value)}
                        className="app-input text-xs"
                      >
                        <option value="">{t("crm.quote.customItem")}</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} — {p.name}
                          </option>
                        ))}
                      </select>
                      {!item.product_id && (
                        <input
                          value={item.product_name}
                          onChange={(e) => updateItem(index, { product_name: e.target.value })}
                          placeholder={t("crm.quote.itemName")}
                          className="mt-1 w-full rounded border px-2 py-1 text-xs"
                        />
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={numberToFieldValue(item.quantity, { treatZeroAsEmpty: false })}
                        onChange={(e) =>
                          updateItem(index, { quantity: parseFieldNumber(e.target.value, 1) })
                        }
                        className="w-20 rounded border px-2 py-1 font-mono text-xs"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={numberToFieldValue(item.cost_price)}
                        onChange={(e) =>
                          updateItem(index, { cost_price: parseFieldNumber(e.target.value, 0) })
                        }
                        placeholder="0.00"
                        className="w-24 rounded border px-2 py-1 font-mono text-xs"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        step="0.1"
                        value={numberToFieldValue(item.margin_percent, { treatZeroAsEmpty: false })}
                        onChange={(e) =>
                          updateItem(index, { margin_percent: parseFieldNumber(e.target.value, 0) })
                        }
                        placeholder="0"
                        className="w-20 rounded border px-2 py-1 font-mono text-xs"
                      />
                    </td>
                    <td className="px-3 py-2 font-mono">{item.unit_price.toFixed(2)}</td>
                    <td className="px-3 py-2 font-mono font-bold">{item.line_total.toFixed(2)}</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
                        className="rounded p-1 text-rose-600 hover:bg-rose-500/10"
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

          {uiStandard ? null : (
          <button
            type="button"
            onClick={() => setItems((prev) => [...prev, emptyItem()])}
            className="flex items-center gap-1 text-xs font-bold text-app-accent"
          >
            <Plus className="h-4 w-4" />
            {t("crm.quote.addLine")}
          </button>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="text-xs font-semibold">
              {t("crm.quote.discount")}
              <input
                type="number"
                min="0"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                placeholder="0.00"
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="text-xs font-semibold">
              {t("crm.quote.taxRate")}
              <input
                type="number"
                min="0"
                value={taxRate}
                onChange={(e) => setTaxRate(e.target.value)}
                placeholder="0"
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="text-xs font-semibold">
              {t("crm.quote.validUntil")}
              <input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <DocumentCurrencyFields doc={doc} labelClassName="mb-1 block text-xs font-semibold" />
          </div>

          <label className="block text-xs font-semibold">
            {t("common.notes")}
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>

          <div className="rounded-xl border border-app bg-app-card-hover p-4 text-right">
            <p className="text-[11px] text-app-muted">{t("crm.quote.total")}</p>
            <p className="font-mono text-xl font-bold text-app">
              {totals.total.toFixed(2)} {doc.active ? doc.currency : t("common.currency")}
            </p>
            <AznEquivalent doc={doc} azn={fcToAzn(fromAzn(totals.total, 1), doc.rate)} />
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-app pt-4">
            <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2 text-xs font-semibold">
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={saving || doc.rateMissing}
              onClick={() => submit("DRAFT")}
              className="rounded-lg border px-4 py-2 text-xs font-semibold"
            >
              {t("crm.quote.saveDraft")}
            </button>
            <button
              type="button"
              disabled={saving || doc.rateMissing}
              onClick={() => submit("SENT")}
              className="rounded-lg bg-[image:var(--app-gradient)] px-4 py-2 text-xs font-bold text-white"
            >
              {t("crm.quote.markSent")}
            </button>
            <button
              type="button"
              disabled={saving || doc.rateMissing}
              onClick={() => submit("WON")}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white"
            >
              {t("crm.quote.markWon")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
