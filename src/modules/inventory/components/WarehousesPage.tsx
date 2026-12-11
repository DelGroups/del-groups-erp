"use client";
import PageLayout from "@/components/layout/PageLayout";
import React, { useState, useEffect, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import { useI18n } from "@/i18n/I18nProvider";
import Button from "@/components/ui/button";
import Card, { CardMeta } from "@/components/ui/card";
import Input from "@/components/ui/input";
import PageHeader from "@/components/ui/page-header";
import StatusBadge from "@/components/ui/status-badge";
import { ActionsTd, ActionsTh, Table, TableWrap, THead, Th, Td } from "@/components/ui/table";
import { TableRowActionsMenu } from "@/components/ui/table-row-actions-menu";
import { Button as DsButton, Chip, Dialog, Field, useUiStandard } from "@/design-system/components";
import { StandardGrid } from "@/components/lists/StandardGrid";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import type { Warehouse, Product } from "@/types/database.types";
import { RefreshCw, Plus, Pencil, Warehouse as WarehouseIcon, X } from "lucide-react";
import { LookupScope } from "@/components/lookups/LookupScope";
import { CollapsibleFigures } from "@/views/components/CollapsibleFigures";
import { UnifiedScope } from "@/components/ui/UnifiedText";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useUnifiedText } from "@/components/ui/UnifiedText";
import { useQueryClient } from "@tanstack/react-query";
import { EngineScreen, invalidateModel } from "@/views";
import { relabelKeys } from "@/lib/ui/relabelKeys";
import { useSentenceLabels } from "@/components/ui/useSentenceLabels";
import { dialogLabels } from "@/i18n/uiUnifiedLabels";
import { warehouseKpis, warehousesDefinition, WAREHOUSES_VIEW_KEY, type WarehouseRecord } from "../views/inventory";

const WAREHOUSES = warehousesDefinition({
  fetchAll: async () => {
    const { data, error } = await supabase.from("warehouses").select("*").order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as Record<string, unknown>[];
  },
});

const LABEL_KEYS = ["warehouses.warehouseName", "warehouses.mainWarehouse", "warehouses.secondaryWarehouse"];

const FORM_ID = "warehouse-form";

export default function WarehousesPage() {
  const { t } = useI18n();
  const tt = useUnifiedText();
  // UI_UNIFIED: the figure cards in a collapsible block, normal-case labels.
  const unified = useUiUnified();
  const client = useQueryClient();
  const sentence = useSentenceLabels();
  // The column labels in sentence case: the engine shows a label that is no translation key as it is.
  const definition = useMemo(() => relabelKeys(WAREHOUSES, Object.fromEntries(LABEL_KEYS.map((key) => [key, tt(key)]))), [tt]);
  // UI_STANDARD (UI-6): the warehouses on the grid; old table with the flag off.
  const standard = useUiStandard();
  const { message: toastMessage, variant: toastVariant, showError } = useToast();
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingWarehouseId, setEditingWarehouseId] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    code: "",
    name: "",
    location: "",
  });

  const fetchData = async () => {
    setLoading(true);
    const { data: whData } = await supabase.from("warehouses").select("*").order("created_at", { ascending: true });
    const { data: prdData } = await supabase.from("products").select("*");

    setWarehouses(whData || []);
    setProducts(prdData || []);
    setLoading(false);
  };

  useEffect(() => {
    void fetchData();
  }, []);

  const handleCreateWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    const newWh = {
      code: formData.code || `WH-${Math.floor(100 + Math.random() * 900)}`,
      name: formData.name,
      location: formData.location,
      is_default: false,
    };

    const editingId = editingWarehouseId;
    const isEdit = Boolean(editingId);
    const { data, error } = editingId
      ? await supabase
          .from("warehouses")
          .update({
            code: newWh.code,
            name: newWh.name,
            location: newWh.location,
          })
          .eq("id", editingId)
          .select("*")
          .single()
      : await supabase.from("warehouses").insert([newWh]).select("*").single();

    if (error) {
      showError(t("common.errorOccurred", { message: error.message }));
    } else {
      const row = data as Warehouse;
      setWarehouses((prev) =>
        isEdit ? prev.map((item) => (item.id === row.id ? row : item)) : [...prev, row]
      );
      setIsModalOpen(false);
      setEditingWarehouseId(null);
      setFormData({ code: "", name: "", location: "" });
      if (unified) void invalidateModel(client, WAREHOUSES_VIEW_KEY);
    }
  };

  const openCreateModal = () => {
    setEditingWarehouseId(null);
    setFormData({ code: "", name: "", location: "" });
    setIsModalOpen(true);
  };

  const openEditModal = (warehouse: Pick<Warehouse, "id" | "code" | "name" | "location">) => {
    setEditingWarehouseId(warehouse.id);
    setFormData({
      code: warehouse.code || "",
      name: warehouse.name || "",
      location: warehouse.location || "",
    });
    setIsModalOpen(true);
  };

  const totalStockValuation = products.reduce(
    (sum, p) => sum + (p.stock ?? 0) * (p.buy_price ?? 0),
    0
  );

  // UI_UNIFIED: the same screen as every other list (view engine) and the design system's dialog.
  if (unified) {
    const stock = { products: products.length, value: totalStockValuation };
    return (
      <>
        <EngineScreen<WarehouseRecord>
          definition={definition}
          title={tt("warehouses.pageTitle")}
          figuresKey="warehouses-figures-open"
          kpis={(records, fmt) => sentence(warehouseKpis(records, fmt, stock))}
          actions={
            <button type="button" className="ds-btn ds-btn-sm ds-btn-primary" onClick={openCreateModal}>
              <Plus className="h-4 w-4" aria-hidden />
              {t("warehouses.createLabel")}
            </button>
          }
          renderRowActions={(r) => <TableRowActionsMenu items={[{ key: "edit", label: t("common.edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => openEditModal(r) }]} />}
        />
        <LookupScope>
          <Dialog
            open={isModalOpen}
            onOpenChange={setIsModalOpen}
            size="md"
            title={editingWarehouseId ? t("common.edit") : tt("warehouses.addModalTitle")}
            labels={dialogLabels(t)}
            footer={
              <>
                <DsButton variant="secondary" onClick={() => setIsModalOpen(false)}>
                  {t("common.cancel")}
                </DsButton>
                <DsButton variant="primary" type="submit" form={FORM_ID}>
                  {t("common.save")}
                </DsButton>
              </>
            }
          >
            <form id={FORM_ID} onSubmit={handleCreateWarehouse} className="space-y-4">
              <Field label={tt("warehouses.warehouseCode")}>
                {({ id }) => <input id={id} className="ds-input w-full" placeholder={t("warehouses.warehouseCodePlaceholder")} value={formData.code} onChange={(e) => setFormData({ ...formData, code: e.target.value })} />}
              </Field>
              <Field label={tt("warehouses.warehouseName")} required>
                {({ id }) => <input id={id} required className="ds-input w-full" placeholder={t("warehouses.warehouseNamePlaceholder")} value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} />}
              </Field>
              <Field label={tt("warehouses.locationLabel")}>
                {({ id }) => <input id={id} className="ds-input w-full" placeholder={t("warehouses.locationPlaceholder")} value={formData.location} onChange={(e) => setFormData({ ...formData, location: e.target.value })} />}
              </Field>
            </form>
          </Dialog>
        </LookupScope>
        <ToastMessage message={toastMessage} variant={toastVariant} />
      </>
    );
  }

  const figures = (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
      <Card>
        <CardMeta>{tt("warehouses.activeCount")}</CardMeta>
        <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-app">
          {tt("warehouses.warehouseCount", { count: warehouses.length })}
        </div>
      </Card>
      <Card>
        <CardMeta>{tt("warehouses.totalProductTypes")}</CardMeta>
        <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-app-accent">
          {tt("warehouses.productTypeCount", { count: products.length })}
        </div>
      </Card>
      <Card>
        <CardMeta>{tt("warehouses.totalStockValue")}</CardMeta>
        <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-600">
          {totalStockValuation.toFixed(2)} AZN
        </div>
      </Card>
    </div>
  );

  return (
    <PageLayout>
      <UnifiedScope>
        <PageHeader
          icon={<WarehouseIcon className="h-6 w-6 text-app-accent" />}
          title={tt("warehouses.pageTitle")}
          subtitle={t("warehouses.pageDescription")}
          actions={
            <Button type="button" onClick={openCreateModal}>
              <Plus className="h-4 w-4" />
              {t("warehouses.createLabel")}
            </Button>
          }
        />

        <main className="app-page-content flex-1 space-y-4">
          {unified ? (
            <LookupScope>
              <CollapsibleFigures storageKey="warehouses-figures-open" t={t}>
                {figures}
              </CollapsibleFigures>
            </LookupScope>
          ) : (
            figures
          )}

          <Card padding={false}>
            <div className="flex items-center justify-between border-b border-app bg-app-card-hover p-4">
              <h3 className="font-bold text-app">{tt("warehouses.listTitle")}</h3>
              <Button type="button" variant="ghost" size="sm" onClick={() => void fetchData()} loading={loading}>
                {loading ? null : <RefreshCw className="h-4 w-4" />}
              </Button>
            </div>
            {standard ? (
              <StandardGrid<Warehouse>
                id="inventory-warehouses"
                label={tt("warehouses.listTitle")}
                rows={warehouses}
                rowKey={(w) => w.id}
                loading={loading}
                empty={t("warehouses.empty")}
                columns={[
                  { key: "code", header: t("common.code"), type: "code", cell: (w) => <span className="ds-mono font-semibold">{w.code}</span>, sortValue: (w) => w.code },
                  { key: "name", header: tt("warehouses.warehouseName"), className: "font-semibold", cell: (w) => w.name, sortValue: (w) => w.name },
                  { key: "location", header: tt("common.location"), className: "ds-muted", cell: (w) => w.location || "—", sortValue: (w) => w.location },
                  {
                    key: "status",
                    header: t("common.status"),
                    type: "status",
                    samples: [tt("warehouses.mainWarehouse"), tt("warehouses.secondaryWarehouse")],
                    cell: (w) => (w.is_default ? <Chip tone="success">{tt("warehouses.mainWarehouse")}</Chip> : <Chip>{tt("warehouses.secondaryWarehouse")}</Chip>),
                    sortValue: (w) => (w.is_default ? 0 : 1),
                  },
                ]}
                rowActions={(w) => <TableRowActionsMenu items={[{ key: "edit", label: t("common.edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => openEditModal(w) }]} />}
              />
            ) : loading ? (
              <div className="p-8 text-center text-sm text-app-muted">{t("common.loading")}</div>
            ) : warehouses.length === 0 ? (
              <div className="p-8 text-center text-sm text-app-muted">{t("warehouses.empty")}</div>
            ) : (
              <TableWrap>
                <Table>
                  <THead>
                    <tr>
                      <Th>{t("common.code")}</Th>
                      <Th>{tt("warehouses.warehouseName")}</Th>
                      <Th>{tt("common.location")}</Th>
                      <Th>{t("common.status")}</Th>
                      <ActionsTh>{t("common.actions")}</ActionsTh>
                    </tr>
                  </THead>
                  <tbody>
                    {warehouses.map((w) => (
                      <tr key={w.id} className="hover:bg-app-card-hover">
                        <Td className="font-mono text-xs font-bold text-app">{w.code}</Td>
                        <Td className="font-semibold text-app">{w.name}</Td>
                        <Td className="text-app-muted">{w.location || "-"}</Td>
                        <Td>
                          {w.is_default ? (
                            <StatusBadge tone="posted">{tt("warehouses.mainWarehouse")}</StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral">{tt("warehouses.secondaryWarehouse")}</StatusBadge>
                          )}
                        </Td>
                        <ActionsTd>
                          <TableRowActionsMenu
                            items={[
                              {
                                key: "edit",
                                label: t("common.edit"),
                                icon: <Pencil className="h-4 w-4" />,
                                onClick: () => openEditModal(w),
                              },
                            ]}
                          />
                        </ActionsTd>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </TableWrap>
            )}
          </Card>
        </main>

      {isModalOpen && (
        <div className="app-modal-overlay">
          <div className="app-modal w-full max-w-md">
            <div className="app-modal-header flex items-center justify-between">
              <h3 className="font-bold text-app">
                {editingWarehouseId ? t("common.edit") : tt("warehouses.addModalTitle")}
              </h3>
              <Button type="button" variant="ghost" size="sm" onClick={() => setIsModalOpen(false)}>
                <X className="h-5 w-5" />
              </Button>
            </div>
            <form onSubmit={handleCreateWarehouse} className="space-y-4 p-6">
              <div>
                <label className="mb-1 block text-xs font-medium text-app">{tt("warehouses.warehouseCode")}</label>
                <Input
                  type="text"
                  placeholder={t("warehouses.warehouseCodePlaceholder")}
                  value={formData.code}
                  onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-app">{tt("warehouses.warehouseNameRequired")}</label>
                <Input
                  type="text"
                  required
                  placeholder={t("warehouses.warehouseNamePlaceholder")}
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-app">{tt("warehouses.locationLabel")}</label>
                <Input
                  type="text"
                  placeholder={t("warehouses.locationPlaceholder")}
                  value={formData.location}
                  onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                />
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setIsModalOpen(false)}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit">
                  {t("common.save")}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ToastMessage message={toastMessage} variant={toastVariant} />
      </UnifiedScope>
    </PageLayout>
  );
}
