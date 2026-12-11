"use client";

import React, { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Plus, Trash2, X } from "lucide-react";
import { Button, IconButton, Truncate, useDesignScope } from "@/design-system/components";
import { EntityLookup, type LookupRecord } from "@/components/lookups";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useI18n } from "@/i18n/I18nProvider";
import { findSameKitAction } from "@/lib/actions/saleKits";
import { fetchSaleStockAction } from "@/lib/actions/saleStock";
import { formatMoney, formatQuantity } from "@/lib/dates/localeDate";
import { cleanKitComponents, kitBuildable, kitSignature, kitSum, type KitComponent, type PendingKit } from "@/lib/sales/saleKits";
import { saleAvailable, type SaleStockData } from "@/lib/sales/saleStock";
import type { Product } from "@/types/database.types";

interface Row extends KitComponent {
  key: string;
  name: string;
}

const COMPONENT_WHERE = { is_composite: false, is_service: false } as const;

const newKey = () => crypto.randomUUID();
const emptyRow = (): Row => ({ key: newKey(), productId: "", quantity: 1, name: "" });

export interface KitBuilderDrawerProps {
  /** The kit being changed; null for a new one. */
  kit: PendingKit | null;
  /** Products the form knows (names and prices of the components of a kit being changed). */
  knownProducts: ReadonlyMap<string, Product>;
  warehouseId: string;
  warehouseName: string;
  /** An amended invoice: what it already took counts as available. */
  saleId: string | null;
  /** May create products: without it the panel only says why it cannot be used. */
  canCreate: boolean;
  showCost: boolean;
  onClose: () => void;
  onBuild: (kit: PendingKit, components: Product[]) => void;
  /** A kit with these components exists: take it instead. */
  onUseExisting: (kit: Product) => void;
}

/**
 * KIT-UI: "Build a kit" beside the sales invoice (the line drawer's look, OVL-1): name, components with quantities,
 * their stock in the invoice's warehouse, cost and price. The kit is only data until the invoice is saved.
 */
export function KitBuilderDrawer(props: KitBuilderDrawerProps) {
  return (
    <LookupScope>
      <KitBuilder {...props} />
    </LookupScope>
  );
}

function KitBuilder({ kit, knownProducts, warehouseId, warehouseName, saleId, canCreate, showCost, onClose, onBuild, onUseExisting }: KitBuilderDrawerProps) {
  const { t, locale } = useI18n();
  const k = (key: string, params?: Record<string, string | number>) => t(`invoice.kit.${key}`, params);
  const { portalContainer } = useDesignScope();
  const [rows, setRows] = useState<Row[]>(() =>
    kit ? kit.components.map((c) => ({ ...c, key: newKey(), name: knownProducts.get(c.productId)?.name ?? "" })) : [emptyRow(), emptyRow()]
  );
  const [picked, setPicked] = useState<ReadonlyMap<string, Product>>(knownProducts);
  // null: follows the components until the user types.
  const [name, setName] = useState<string | null>(kit?.name ?? null);
  const [price, setPrice] = useState<string | null>(kit ? String(kit.sellPrice) : null);
  const [stock, setStock] = useState<SaleStockData | null>(null);
  const [same, setSame] = useState<{ signature: string; kit: Product } | null>(null);

  const components = useMemo(() => cleanKitComponents(rows), [rows]);
  const signature = kitSignature(components);
  const idsKey = components.map((c) => c.productId).sort().join(",");
  const complete = components.length > 1 || (components.length === 1 && components[0].quantity > 1);

  useEffect(() => {
    if (!idsKey) return;
    let active = true;
    void fetchSaleStockAction(idsKey.split(","), saleId).then((result) => {
      if (active && result.success) setStock(result.data);
    });
    return () => {
      active = false;
    };
  }, [idsKey, saleId]);

  useEffect(() => {
    if (!complete) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const wanted = signature.split("|").map((part) => {
        const at = part.lastIndexOf(":");
        return { productId: part.slice(0, at), quantity: Number(part.slice(at + 1)) };
      });
      void findSameKitAction(wanted).then((result) => {
        if (active) setSame(result.success && result.kit ? { signature, kit: result.kit } : null);
      });
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [signature, complete]);

  const productOf = (id: string) => picked.get(id);
  const cost = kitSum(components, (id) => Number(productOf(id)?.buy_price));
  const partsPrice = kitSum(components, (id) => Number(productOf(id)?.sell_price));
  const autoName = components.map((c) => productOf(c.productId)?.name ?? "").filter(Boolean).join(" + ");
  const shownName = name ?? autoName;
  const shownPrice = price ?? String(partsPrice);
  const priceNumber = Number(shownPrice.replace(",", "."));
  const priceOk = shownPrice.trim() !== "" && Number.isFinite(priceNumber) && priceNumber >= 0;
  const buildable = kitBuildable(stock, components, warehouseId);
  const existing = complete && same?.signature === signature ? same.kit : null;
  const money = (value: number) => formatMoney(value, locale, { currency: "AZN" });
  const problem = !canCreate ? k("noPermission") : !complete ? k("needComponents") : !shownName.trim() ? k("needName") : !priceOk ? k("needPrice") : null;

  const change = (key: string, patch: Partial<Row>) => setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const pick = (key: string, record: LookupRecord | null) => {
    if (record) setPicked((prev) => new Map(prev).set(record.id, record as unknown as Product));
    change(key, { productId: record?.id ?? "", name: record ? String(record.name ?? "") : "" });
  };
  const submit = () => {
    if (problem) return;
    onBuild(
      { id: kit?.id ?? newKey(), name: shownName.trim(), sellPrice: Math.round(priceNumber * 100) / 100, components },
      components.flatMap((c) => productOf(c.productId) ?? [])
    );
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={portalContainer ?? undefined}>
        <Dialog.Overlay className="ds-overlay ds-line-drawer-overlay" />
        <Dialog.Content className="ds-panel ds-line-drawer ds-kit-drawer" aria-describedby="kit-builder-desc"
          onOpenAutoFocus={(e) => {
            // Start at the first component, not at the close button.
            const first = e.currentTarget instanceof HTMLElement ? e.currentTarget.querySelector<HTMLElement>(".ds-kit-row [role=combobox]") : null;
            if (!first) return;
            e.preventDefault();
            first.focus();
          }}
        >
          <div className="ds-line-drawer-head">
            <div className="min-w-0">
              <Dialog.Title className="font-semibold">
                <Truncate>{k("title")}</Truncate>
              </Dialog.Title>
              <p id="kit-builder-desc" className="ds-muted text-[length:var(--ds-text-xs)]">
                {k("subtitle")}
              </p>
            </div>
            <Dialog.Close asChild>
              <IconButton size="sm" label={t("common.close")} icon={<X className="h-4 w-4" />} />
            </Dialog.Close>
          </div>

          {/* Enter must not submit the invoice form behind the panel. */}
          <div className="ds-line-drawer-body" onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && e.preventDefault()}>
            {!canCreate ? (
              <p role="alert" className="ds-kit-note" data-tone="danger">
                {k("noPermission")}
              </p>
            ) : null}
            <label className="ds-kit-field">
              <span className="ds-kit-label">{k("name")}</span>
              <input className="ds-kit-input" value={shownName} maxLength={200} disabled={!canCreate} placeholder={k("namePlaceholder")} onChange={(e) => setName(e.target.value)} />
            </label>

            <div className="ds-kit-rows">
              <div className="ds-kit-row ds-kit-row-head" aria-hidden>
                <span>{k("component")}</span>
                <span>{k("quantity")}</span>
                <span title={warehouseName}>
                  <Truncate>{warehouseName || k("stock")}</Truncate>
                </span>
                <span />
              </div>
              {rows.map((row, index) => {
                const available = row.productId ? saleAvailable(stock, row.productId, warehouseId) : null;
                return (
                  <div key={row.key} className="ds-kit-row">
                    <EntityLookup
                      entity="product"
                      value={row.productId || null}
                      selectedLabel={row.name || undefined}
                      where={COMPONENT_WHERE}
                      size="sm"
                      inlineAdd={false}
                      clearable={false}
                      disabled={!canCreate}
                      placeholder={k("pickComponent")}
                      aria-label={`${k("component")} ${index + 1}`}
                      onChange={(_id, record) => pick(row.key, record)}
                    />
                    <input
                      className="ds-kit-input is-num"
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      value={row.quantity || ""}
                      disabled={!canCreate}
                      aria-label={`${k("quantity")} ${index + 1}`}
                      onChange={(e) => change(row.key, { quantity: Number(e.target.value) || 0 })}
                    />
                    <span className="ds-kit-stock" data-tone={available === null ? undefined : available + 1e-6 >= row.quantity ? "ok" : "bad"}>
                      {available === null ? "—" : formatQuantity(available, locale)}
                    </span>
                    <IconButton
                      size="sm"
                      label={`${k("removeComponent")} ${index + 1}`}
                      icon={<Trash2 className="h-4 w-4" />}
                      disabled={!canCreate || rows.length === 1}
                      onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))}
                    />
                  </div>
                );
              })}
              <button type="button" className="ds-line-add-btn" disabled={!canCreate} onClick={() => setRows((prev) => [...prev, emptyRow()])}>
                <Plus className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate">{k("addComponent")}</span>
              </button>
            </div>

            {existing ? (
              <p role="status" className="ds-kit-note">
                {k("exists")} <strong>{[existing.code, existing.name].filter(Boolean).join(" · ")}</strong>{" "}
                <button type="button" className="ds-kit-link" onClick={() => onUseExisting(existing)}>
                  {k("useExisting")}
                </button>
              </p>
            ) : null}

            <dl className="ds-kit-sums">
              {showCost ? (
                <div>
                  <dt>{k("cost")}</dt>
                  <dd>{money(cost)}</dd>
                </div>
              ) : null}
              <div>
                <dt>{k("partsPrice")}</dt>
                <dd>{money(partsPrice)}</dd>
              </div>
              <div>
                <dt>
                  <label htmlFor="kit-price">{k("price")}</label>
                </dt>
                <dd>
                  <input
                    id="kit-price"
                    className="ds-kit-input is-num"
                    inputMode="decimal"
                    value={shownPrice}
                    aria-invalid={!priceOk || undefined}
                    disabled={!canCreate}
                    onChange={(e) => setPrice(e.target.value)}
                    // Never empty: back to the components' sum.
                    onBlur={() => price !== null && !price.trim() && setPrice(null)}
                  />
                </dd>
              </div>
              <div>
                <dt>{k("buildable", { warehouse: warehouseName || "—" })}</dt>
                <dd className="ds-kit-stock" data-tone={buildable === null ? undefined : buildable > 0 ? "ok" : "bad"}>
                  {buildable === null ? "—" : k("count", { count: formatQuantity(buildable, locale) })}
                </dd>
              </div>
            </dl>
          </div>

          <div className="ds-drawer-footer">
            {problem && canCreate ? <span className="ds-muted me-auto text-[length:var(--ds-text-xs)]">{problem}</span> : null}
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={!!problem} onClick={submit}>
              {k(kit ? "apply" : "add")}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
