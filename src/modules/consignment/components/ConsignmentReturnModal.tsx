"use client";

import React from "react";
import { Modal } from "@/components/ui/modal";
import { useI18n } from "@/i18n/I18nProvider";
import type { ConsignmentLookups } from "../actions/consignment";
import type { ConsignmentInventoryRow } from "../lib/types";
import { EntityLookup } from "@/components/lookups";
import { useUiStandard } from "@/design-system/components";
import { LineProductQuantityCell } from "@/components/products/NewUnit";
import { LineGrid, LineText } from "@/components/line-grid";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatQuantity } from "@/lib/dates/localeDate";

export interface ConsignmentReturnModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lookups: ConsignmentLookups | null;
  saving: boolean;

  partnerId: string;
  setPartnerId: (id: string) => void;
  partnerInventory: ConsignmentInventoryRow[];

  returnWarehouseId: string;
  setReturnWarehouseId: (value: string) => void;
  returnQtyByProduct: Record<string, string>;
  setReturnQtyByProduct: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onReturn: () => void;
}

export default function ConsignmentReturnModal(props: ConsignmentReturnModalProps) {
  const { t, locale } = useI18n();
  // UI_STANDARD (UI-2 lookups, UI-6 lines on LineGrid): partner, sales rep and warehouse through EntityLookup.
  const uiStandard = useUiStandard();
  const { lookups, partnerId, setPartnerId, partnerInventory, saving } = props;

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("consignments.opTypeReturn")}
      footer={
        <>
          <button type="button" className="btn-secondary text-xs" onClick={() => props.onOpenChange(false)}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn-primary text-xs" disabled={saving} onClick={props.onReturn}>
            {saving ? t("common.saving") : t("consignments.confirmReturn")}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="mb-1 block text-xs font-semibold text-app-muted">{t("consignments.partner")}</label>
          {uiStandard ? (
            <EntityLookup
              entity="consignmentPartner"
              value={partnerId}
              selectedLabel={(() => {
                const p = (lookups?.partners || []).find((x) => x.id === partnerId);
                return p ? p.company_name || p.name : undefined;
              })()}
              placeholder={t("consignments.partner")}
              aria-label={t("consignments.partner")}
              onChange={(id) => setPartnerId(id ?? "")}
            />
          ) : (
          <select
            className="w-full rounded-lg border border-app bg-app px-3 py-2 text-sm"
            value={partnerId}
            onChange={(e) => setPartnerId(e.target.value)}
          >
            <option value="">{t("consignments.partner")}</option>
            {(lookups?.partners || []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.company_name || p.name}
              </option>
            ))}
          </select>
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-app-muted">{t("common.warehouse")}</label>
          {uiStandard ? (
            <EntityLookup
              entity="warehouse"
              value={props.returnWarehouseId}
              selectedLabel={(lookups?.warehouses || []).find((w) => w.id === props.returnWarehouseId)?.name}
              aria-label={t("common.warehouse")}
              onChange={(id) => props.setReturnWarehouseId(id ?? "")}
            />
          ) : (
          <select
            className="w-full rounded-lg border border-app bg-app px-3 py-2 text-sm"
            value={props.returnWarehouseId}
            onChange={(e) => props.setReturnWarehouseId(e.target.value)}
          >
            <option value="">{t("common.warehouse")}</option>
            {(lookups?.warehouses || []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          )}
        </div>

        {!partnerId ? (
          <p className="text-sm text-app-muted">{t("consignments.selectPartnerFirst")}</p>
        ) : uiStandard ? (
          <LineGrid<ConsignmentInventoryRow>
            id="consignment-return-lines"
            label={t("consignments.opTypeReturn")}
            lines={partnerInventory.filter((row) => row.remaining_qty > 0)}
            lineKey={(row) => row.id}
            lineLabel={(row) => row.product_name}
            labels={lineGridLabels(t)}
            columns={[
              { key: "product", header: t("print.product"), width: 240, cell: (row) => <LineText>{row.product_name}</LineText> },
              { key: "remaining", header: t("consignments.remaining"), type: "number", cell: (row) => <LineText className="font-semibold">{formatQuantity(row.remaining_qty, locale)}</LineText> },
              {
                key: "returnQty",
                header: t("consignments.returnQty"),
                type: "number",
                width: 128,
                error: (row) => (Number(props.returnQtyByProduct[row.product_id] || 0) > row.remaining_qty ? t("consignments.qtyExceedsRemaining") : null),
                cell: (row, ctx) => {
                  const raw = props.returnQtyByProduct[row.product_id];
                  return (
                    <LineProductQuantityCell
                      ctx={ctx}
                      product={lookups?.products.find((p) => p.id === row.product_id)}
                      value={raw ? Number(raw) : null}
                      max={row.remaining_qty}
                      onChange={(value) => props.setReturnQtyByProduct((prev) => ({ ...prev, [row.product_id]: value === null ? "" : String(value) }))}
                    />
                  );
                },
              },
            ]}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-app">
            <table className="min-w-full text-sm">
              <thead className="bg-app text-left text-xs uppercase text-app-muted">
                <tr>
                  <th className="px-3 py-2">{t("print.product")}</th>
                  <th className="px-3 py-2 text-right">{t("consignments.remaining")}</th>
                  <th className="px-3 py-2">{t("consignments.returnQty")}</th>
                </tr>
              </thead>
              <tbody>
                {partnerInventory
                  .filter((row) => row.remaining_qty > 0)
                  .map((row) => (
                    <tr key={row.id} className="border-t border-app">
                      <td className="px-3 py-2">{row.product_name}</td>
                      <td className="px-3 py-2 text-right font-bold">{row.remaining_qty}</td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          min={0}
                          max={row.remaining_qty}
                          className="w-24 rounded-lg border border-app px-2 py-1"
                          value={props.returnQtyByProduct[row.product_id] || ""}
                          onChange={(e) =>
                            props.setReturnQtyByProduct((prev) => ({
                              ...prev,
                              [row.product_id]: e.target.value,
                            }))
                          }
                        />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}
