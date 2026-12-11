"use client";

import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { companyToday } from "@/lib/dates/today";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { createConsignmentReturnAction, fetchConsignmentLookupsAction, listConsignmentInventoryAction } from "../actions/consignment";
import { DOCS_VIEW_KEY, STOCK_VIEW_KEY } from "../views/consignment";
import ConsignmentReturnModal from "./ConsignmentReturnModal";

/** Goods a partner sends back: the button and its dialog (partner, warehouse, quantities). */
export default function ConsignmentReturnButton({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [partnerId, setPartnerId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  // Read again each time the dialog opens, so the quantities left at the partner are current.
  const source = useQuery({
    queryKey: ["consignments", "return-dialog"],
    enabled: open,
    staleTime: 0,
    queryFn: async () => {
      const [lookups, inventory] = await Promise.all([fetchConsignmentLookupsAction(), listConsignmentInventoryAction()]);
      if (!lookups.success) throw new Error(lookups.error);
      if (!inventory.success) throw new Error(inventory.error);
      return { lookups: lookups.data ?? null, inventory: inventory.data ?? [] };
    },
  });

  const choosePartner = (id: string) => {
    setPartnerId(id);
    // Quantities belong to the partner they were typed for.
    setQuantities({});
  };

  const save = async () => {
    const items = Object.entries(quantities)
      .map(([product_id, quantity]) => ({ product_id, quantity: Number(quantity) || 0 }))
      .filter((item) => item.quantity > 0);
    setSaving(true);
    const result = await createConsignmentReturnAction({
      partner_id: partnerId,
      warehouse_id: warehouseId,
      warehouse_name: source.data?.lookups?.warehouses.find((w) => w.id === warehouseId)?.name || null,
      return_date: companyToday(),
      items,
    });
    setSaving(false);
    if (!result.success) {
      toast(t("common.error"), formatRpcError(result.error, t), "error");
      return;
    }
    setQuantities({});
    setOpen(false);
    // The lists and the documents read next to them ("sources").
    await Promise.all([STOCK_VIEW_KEY, DOCS_VIEW_KEY].map((key) => client.invalidateQueries({ queryKey: ["views", key] })));
  };

  return (
    <>
      <button type="button" className="ds-btn ds-btn-sm" onClick={() => setOpen(true)}>
        {children}
      </button>
      <ConsignmentReturnModal
        open={open}
        onOpenChange={setOpen}
        lookups={source.data?.lookups ?? null}
        saving={saving}
        partnerId={partnerId}
        setPartnerId={choosePartner}
        partnerInventory={(source.data?.inventory ?? []).filter((row) => row.partner_id === partnerId)}
        returnWarehouseId={warehouseId}
        setReturnWarehouseId={setWarehouseId}
        returnQtyByProduct={quantities}
        setReturnQtyByProduct={setQuantities}
        onReturn={() => void save()}
      />
    </>
  );
}
