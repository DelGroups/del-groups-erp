"use client";

import { actionErrorOf } from "../lib/actionError";
import React, { useMemo, useState } from "react";
import { Factory, X } from "lucide-react";
import {
  createProductionOrderAction,
  type CreateProductionOrderInput,
  type ProductionLookups,
} from "../actions/production";
import {
  PRODUCTION_CREATION_TYPES,
  legacyFromProductionModel,
  productionCreationTypeToModel,
  type ProductionCreationType,
} from "../lib/models";
import type { ProductionOrder } from "../lib/types";
import type { Supplier } from "@/types/database.types";
import { EntityLookup } from "@/components/lookups";
import { useUiStandard } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";

interface Props {
  open: boolean;
  lookups: ProductionLookups | null;
  onClose: () => void;
  onCreated: (order: ProductionOrder) => void;
}

function customerLabel(customer: ProductionLookups["customers"][number]) {
  return customer.full_name || customer.name || customer.company_name || "";
}

function supplierLabel(supplier: Supplier) {
  return supplier.company_name || supplier.full_name || supplier.code || "Podratçı";
}

function FieldLabel({
  children,
  required,
}: {
  children: React.ReactNode;
  required?: boolean;
}) {
  return (
    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-app-muted">
      {children}
      {required ? <span className="ml-0.5 text-rose-500">*</span> : null}
    </span>
  );
}

function nullIfEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export default function ProductionOrderModal({ open, lookups, onClose, onCreated }: Props) {
  const [projectName, setProjectName] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [productionType, setProductionType] = useState<ProductionCreationType>("internal_custom");
  const [bomId, setBomId] = useState("");
  const [subcontractorId, setSubcontractorId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [totalPrice, setTotalPrice] = useState<number | "">("");
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState("");
  const [advancePayment, setAdvancePayment] = useState<number | "">(0);
  const [advanceAccountId, setAdvanceAccountId] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // UI_STANDARD (UI-2 lookups): customer, contractor, warehouse and account through EntityLookup.
  // A record picked or created there may not be in `lookups` yet, so its name is kept here.
  const uiStandard = useUiStandard();
  const { t } = useI18n();
  const [pickedCustomerName, setPickedCustomerName] = useState<string | null>(null);
  const [pickedWarehouseName, setPickedWarehouseName] = useState<string | null>(null);
  const [pickedSupplier, setPickedSupplier] = useState<Supplier | null>(null);
  const [createdWarehouseIds, setCreatedWarehouseIds] = useState<string[]>([]);

  const destinationWarehouses = useMemo(
    () => (lookups?.warehouses || []).filter((row) => row.warehouse_type !== "polywood"),
    [lookups?.warehouses]
  );

  const treasuryAccounts = lookups?.accounts || [];
  const advanceAmount = typeof advancePayment === "number" ? advancePayment : 0;
  const requiresAdvanceAccount = advanceAmount > 0;
  const selectedBom = useMemo(
    () => (lookups?.boms || []).find((row) => row.id === bomId) || null,
    [lookups?.boms, bomId]
  );
  const selectedSupplier = useMemo(
    () =>
      (lookups?.suppliers || []).find((row) => row.id === subcontractorId) ||
      (pickedSupplier?.id === subcontractorId ? pickedSupplier : null),
    [lookups?.suppliers, subcontractorId, pickedSupplier]
  );

  if (!open) return null;

  const reset = () => {
    setProjectName("");
    setCustomerId("");
    setProductionType("internal_custom");
    setBomId("");
    setSubcontractorId("");
    setWarehouseId("");
    setTotalPrice("");
    setExpectedDeliveryDate("");
    setAdvancePayment(0);
    setAdvanceAccountId("");
    setNotes("");
    setError(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleProductionTypeChange = (value: ProductionCreationType) => {
    setProductionType(value);
    setBomId("");
    setSubcontractorId("");
  };

  const buildPayload = (): CreateProductionOrderInput | { error: string } => {
    const name = projectName.trim();
    if (!name) return { error: t("production.errors.projectNameRequired") };
    if (!customerId) return { error: t("production.orderModal.customerRequired") };

    const price = typeof totalPrice === "number" ? totalPrice : Number(totalPrice);
    if (!Number.isFinite(price) || price <= 0) {
      return { error: t("production.orderModal.priceRequired") };
    }
    if (requiresAdvanceAccount && !advanceAccountId.trim()) {
      return { error: t("production.orderModal.advanceAccountRequired") };
    }
    if (productionType === "bom_series" && !bomId) {
      return { error: t("production.orderModal.bomRequired") };
    }
    if (productionType === "contractor_outsource" && !subcontractorId) {
      return { error: t("production.orderModal.contractorRequired") };
    }

    const customer = lookups?.customers.find((row) => row.id === customerId);
    const warehouse = destinationWarehouses.find((row) => row.id === warehouseId);
    const model = productionCreationTypeToModel(productionType);
    const legacy = legacyFromProductionModel(model);
    const resolvedWarehouseId = nullIfEmpty(warehouseId);

    const base: CreateProductionOrderInput = {
      production_model: model,
      production_type: productionType,
      type: legacy.type,
      custom_workflow: legacy.custom_workflow,
      project_name: name,
      customer_id: customerId,
      customer_name: customer ? customerLabel(customer) : pickedCustomerName,
      notes: notes.trim() || null,
      total_project_price: price,
      expected_delivery_date: nullIfEmpty(expectedDeliveryDate),
      warehouse_id: resolvedWarehouseId,
      warehouse_name: warehouse?.name || pickedWarehouseName || null,
      raw_material_warehouse_id: resolvedWarehouseId,
      furniture_warehouse_id: resolvedWarehouseId,
      advance_payment: advanceAmount,
      advance_account_id: requiresAdvanceAccount ? nullIfEmpty(advanceAccountId) : null,
    };

    if (productionType === "bom_series" && selectedBom) {
      return {
        ...base,
        finished_product_id: selectedBom.finished_product_id,
      };
    }

    if (productionType === "contractor_outsource" && selectedSupplier) {
      const contractorName = supplierLabel(selectedSupplier);
      return {
        ...base,
        subcontractor_id: subcontractorId,
        contractor: {
          contractor_id: subcontractorId,
          contractor_name: contractorName,
        },
      };
    }

    return base;
  };

  const handleSave = async () => {
    const payload = buildPayload();
    if ("error" in payload) {
      setError(payload.error);
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const result = await createProductionOrderAction(payload);
      if (!result.success || !result.data) {
        setError(actionErrorOf(result) || t("production.errors.documentNotCreated"));
        return;
      }
      reset();
      onCreated(result.data);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err && "message" in err
            ? String((err as { message?: unknown }).message)
            : t("production.orderModal.unknownError");
      setError(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[var(--ds-z-modal-nested)] flex items-center justify-center app-scrim p-4">
      <div className="app-modal w-full max-w-2xl overflow-hidden">
        <div className="flex items-start justify-between border-b border-app px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-app-accent/10 text-app-accent">
              <Factory className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-lg font-bold text-app">{t("production.orderModal.title")}</h3>
              <p className="text-sm text-app-muted">{t("production.orderModal.subtitle")}</p>
            </div>
          </div>
          <button type="button" onClick={handleClose} className="rounded p-1 hover:bg-app-card-hover">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-5 py-5">
          {error ? <p className="mb-4 rounded-lg alert-danger px-3 py-2 text-sm">{error}</p> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm">
              <FieldLabel required>{t("production.orderModal.projectName")}</FieldLabel>
              <input
                className="input-field w-full"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={t("production.orderModal.projectNamePlaceholder")}
                autoFocus
              />
            </label>

            <label className="block text-sm">
              <FieldLabel required>{t("sales.customer")}</FieldLabel>
              {uiStandard ? (
                <EntityLookup
                  entity="customer"
                  value={customerId}
                  required
                  aria-label={t("lookup.entities.customer")}
                  onChange={(id, row) => {
                    setCustomerId(id ?? "");
                    setPickedCustomerName(row ? String(row.full_name || row.company_name || "") : null);
                  }}
                />
              ) : (
              <select
                className="input-field w-full"
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">{t("production.orderModal.selectPlaceholder")}</option>
                {(lookups?.customers || []).map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customerLabel(customer)}
                  </option>
                ))}
              </select>
              )}
            </label>

            <label className="block text-sm sm:col-span-2">
              <FieldLabel required>{t("production.orderModal.productionType")}</FieldLabel>
              <select
                className="input-field w-full"
                value={productionType}
                onChange={(e) => handleProductionTypeChange(e.target.value as ProductionCreationType)}
              >
                {PRODUCTION_CREATION_TYPES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </option>
                ))}
              </select>
            </label>

            {productionType === "bom_series" ? (
              <label className="block text-sm sm:col-span-2">
                <FieldLabel required>{t("production.orderModal.selectBom")}</FieldLabel>
                <select
                  className="input-field w-full"
                  value={bomId}
                  onChange={(e) => setBomId(e.target.value)}
                >
                  <option value="">{t("production.orderModal.selectRecipe")}</option>
                  {(lookups?.boms || []).map((bom) => (
                    <option key={bom.id} value={bom.id}>
                      {bom.name} ({bom.items.length} material)
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {productionType === "contractor_outsource" ? (
              <label className="block text-sm sm:col-span-2">
                <FieldLabel required>{t("production.orderModal.contractor")}</FieldLabel>
                {uiStandard ? (
                  <EntityLookup
                    entity="supplier"
                    value={subcontractorId}
                    required
                    aria-label={t("lookup.entities.supplier")}
                    onChange={(id, row) => {
                      setSubcontractorId(id ?? "");
                      setPickedSupplier((row as unknown as Supplier | null) ?? null);
                    }}
                  />
                ) : (
                <select
                  className="input-field w-full"
                  value={subcontractorId}
                  onChange={(e) => setSubcontractorId(e.target.value)}
                >
                  <option value="">{t("production.orderModal.selectContractor")}</option>
                  {(lookups?.suppliers || []).map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplierLabel(supplier)}
                    </option>
                  ))}
                </select>
                )}
              </label>
            ) : null}

            <label className="block text-sm">
              <FieldLabel>{t("production.orderModal.productWarehouse")}</FieldLabel>
              {uiStandard ? (
                <EntityLookup
                  entity="warehouse"
                  value={warehouseId}
                  // Polywood warehouses are not production destinations (as in the list below).
                  allowedIds={[...destinationWarehouses.map((w) => w.id), ...createdWarehouseIds]}
                  onCreated={(row) => setCreatedWarehouseIds((prev) => [...prev, row.id])}
                  aria-label={t("lookup.entities.warehouse")}
                  onChange={(id, row) => {
                    setWarehouseId(id ?? "");
                    setPickedWarehouseName(row ? String(row.name ?? "") : null);
                  }}
                />
              ) : (
              <select
                className="input-field w-full"
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
              >
                <option value="">{t("production.orderModal.selectPlaceholder")}</option>
                {destinationWarehouses.map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.id}>
                    {warehouse.name}
                  </option>
                ))}
              </select>
              )}
            </label>

            <label className="block text-sm">
              <FieldLabel required>{t("production.orderModal.projectPrice")}</FieldLabel>
              <div className="relative">
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="input-field w-full pr-14"
                  value={totalPrice}
                  onChange={(e) =>
                    setTotalPrice(e.target.value === "" ? "" : Number(e.target.value))
                  }
                  placeholder="0.00"
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-app-muted">
                  AZN
                </span>
              </div>
            </label>

            <label className="block text-sm sm:col-span-2">
              <FieldLabel>{t("production.expectedDelivery")}</FieldLabel>
              <input
                type="date"
                className="input-field w-full"
                value={expectedDeliveryDate}
                onChange={(e) => setExpectedDeliveryDate(e.target.value)}
              />
            </label>

            <div className="sm:col-span-2 rounded-xl border border-app bg-app-card-hover/40 p-4">
              <p className="mb-3 text-xs font-bold uppercase tracking-wide text-app-muted">
                {t("production.orderModal.advance")}
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm">
                  <FieldLabel>{t("production.orderModal.advanceAmount")}</FieldLabel>
                  <div className="relative">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      className="input-field w-full pr-14"
                      value={advancePayment}
                      onChange={(e) => {
                        const next = e.target.value === "" ? "" : Number(e.target.value);
                        setAdvancePayment(next);
                        if (next === "" || next <= 0) setAdvanceAccountId("");
                      }}
                      placeholder="0.00"
                    />
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-app-muted">
                      AZN
                    </span>
                  </div>
                </label>

                <label className="block text-sm">
                  <FieldLabel required={requiresAdvanceAccount}>{t("production.orderModal.paymentAccount")}</FieldLabel>
                  {uiStandard ? (
                    <EntityLookup
                      entity="account"
                      value={advanceAccountId}
                      disabled={!requiresAdvanceAccount}
                      required={requiresAdvanceAccount}
                      aria-label={t("lookup.entities.account")}
                      onChange={(id) => setAdvanceAccountId(id ?? "")}
                    />
                  ) : (
                  <select
                    className="input-field w-full disabled:cursor-not-allowed disabled:opacity-50"
                    value={advanceAccountId}
                    onChange={(e) => setAdvanceAccountId(e.target.value)}
                    disabled={!requiresAdvanceAccount}
                  >
                    <option value="">
                      {requiresAdvanceAccount ? t("production.orderModal.selectAccount") : t("production.orderModal.noAdvanceNeeded")}
                    </option>
                    {treasuryAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                  )}
                </label>
              </div>
            </div>

            <label className="block text-sm sm:col-span-2">
              <FieldLabel>{t("production.orderModal.notes")}</FieldLabel>
              <textarea
                className="input-field w-full"
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t("production.orderModal.notesPlaceholder")}
              />
            </label>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-app px-5 py-4">
          <button type="button" className="btn-secondary" disabled={saving} onClick={handleClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn-primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? t("customers.quickAdd.creating") : t("production.orderModal.create")}
          </button>
        </div>
      </div>
    </div>
  );
}
