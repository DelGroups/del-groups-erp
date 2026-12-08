"use client";
import PageLayout from "@/components/layout/PageLayout";
import ListPageChrome from "@/components/layout/ListPageChrome";
import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useI18n } from "@/i18n/I18nProvider";
import { useAuth } from "@/components/auth/AuthProvider";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { useSuppliers, useUpsertSupplier } from "@/hooks/useSuppliers";
import type { Supplier } from "@/types/database.types";
import type { EntityType } from "@/lib/customers/entityType";
import { useProcurementConfig } from "@/hooks/useProcurementConfig";
import { formatSupplierScore, weightedSupplierScore } from "@/lib/purchases/supplierScore";
import {
  Plus,
  Pencil,
  Search,
  RefreshCw,
  Phone,
  Trash2,
  FileCheck2,
} from "lucide-react";
import ConfirmDeleteModal from "@/components/ui/ConfirmDeleteModal";
import { deleteSupplierAction } from "@/lib/actions/entityDelete";
import { TableRowActionsMenu } from "@/components/ui/table-row-actions-menu";
import { usePartnerLedgers } from "@/components/reports/PartnerLedgersFlag";
import { useRouter } from "next/navigation";
import { ActionsTd, ActionsTh, Table, TableWrap, THead, Th, Td, Tr } from "@/components/ui/table";
import SupplierFormDrawer from "@/components/suppliers/SupplierFormDrawer";
import { queryKeys } from "@/lib/query/keys";
import { ListGrid } from "@/components/lists/ListGrid";
import { useTableColumns, type TableColumn } from "@/components/lists/listTable";
import { formatMoney } from "@/lib/dates/localeDate";
import { DuplicateCandidatesPanel, useDuplicateCandidates } from "@/components/duplicates/DuplicateWarning";
import type { DuplicateCandidate } from "@/lib/duplicates/duplicateCandidates";
import { usePartyBalances } from "@/components/partners/PartyBalances";

const EMPTY_FORM = {
  code: "",
  full_name: "",
  phone: "",
  company_name: "",
  address: "",
  voen: "",
  entity_type: "physical" as EntityType,
  balance: "0.00",
};

export default function SuppliersPage() {
  const { t, locale } = useI18n();
  // PARTY-8 (PARTY_BALANCES): the payable from the partner ledger; the stored balance while off.
  const { supplierBalance } = usePartyBalances();
  const { can } = useAuth();
  const canManageSuppliers = can("can_manage_suppliers");
  // PARTNER_LEDGERS (LED-3): "Hesab çıxarışı" in the row menu; off = the menu as before.
  const partnerLedgers = usePartnerLedgers();
  const router = useRouter();
  const showRowActions = canManageSuppliers || partnerLedgers;
  const { config: procurementConfig } = useProcurementConfig();
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();
  const queryClient = useQueryClient();
  const { data: suppliers = [], isLoading, isFetching, refetch } = useSuppliers();
  const upsertSupplier = useUpsertSupplier();

  const [deleteTarget, setDeleteTarget] = useState<Supplier | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null);
  const [formData, setFormData] = useState(EMPTY_FORM);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (formData.entity_type === "legal" && !formData.voen.trim()) {
      showError(t("customers.voenRequiredForLegal"));
      return;
    }

    try {
      await upsertSupplier.mutateAsync({
        id: editingSupplierId,
        code: formData.code || `SUP-${Math.floor(1000 + Math.random() * 9000)}`,
        full_name: formData.full_name,
        phone: formData.phone,
        company_name: formData.company_name,
        address: formData.address,
        voen: formData.entity_type === "legal" ? formData.voen.trim() : formData.voen.trim() || null,
        entity_type: formData.entity_type,
        balance: parseFloat(formData.balance) || 0,
      });
      setIsDrawerOpen(false);
      setEditingSupplierId(null);
      setFormData(EMPTY_FORM);
      showSuccess(t("common.save"));
    } catch (error) {
      showError(
        t("common.errorOccurred", {
          message: error instanceof Error ? error.message : t("common.error"),
        })
      );
    }
  };

  const handleDeleteSupplier = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const result = await deleteSupplierAction(deleteTarget.id);
    setDeleting(false);
    if (!result.success) {
      showError(result.error || t("common.error"));
      return;
    }
    queryClient.setQueryData<Supplier[]>(queryKeys.suppliers.all, (current = []) =>
      current.filter((row) => row.id !== deleteTarget.id)
    );
    setDeleteTarget(null);
    showSuccess(t("suppliers.deleteSuccess"));
  };

  const closeDrawer = () => {
    setIsDrawerOpen(false);
    setEditingSupplierId(null);
  };

  const openCreateDrawer = () => {
    if (!canManageSuppliers) return;
    setEditingSupplierId(null);
    setFormData(EMPTY_FORM);
    setIsDrawerOpen(true);
  };

  const openEditModal = (supplier: Supplier) => {
    if (!canManageSuppliers) return;
    setEditingSupplierId(supplier.id);
    setFormData({
      code: supplier.code || "",
      full_name: supplier.full_name || "",
      phone: supplier.phone || "",
      company_name: supplier.company_name || "",
      address: supplier.address || "",
      voen: supplier.voen || "",
      entity_type: supplier.entity_type === "legal" ? "legal" : "physical",
      balance: String(supplier.balance ?? 0),
    });
    setIsDrawerOpen(true);
  };

  // DUP-1 (DUPLICATE_WARNING): suppliers that look like the one being typed (name without the legal form,
  // VÖEN, phone). Creating: "Use this one" opens the existing supplier instead.
  const duplicateCheck = useDuplicateCandidates(
    "supplier",
    {
      name: formData.entity_type === "legal" && formData.company_name.trim() ? formData.company_name : formData.full_name,
      voen: formData.voen,
      phone: formData.phone,
    },
    { excludeId: editingSupplierId, active: isDrawerOpen }
  );
  const openExistingSupplier = (candidate: DuplicateCandidate) => {
    const known = suppliers.find((s) => s.id === candidate.id);
    if (known) openEditModal(known);
    else showError(t("duplicates.useFailed"));
  };

  const filteredSuppliers = suppliers.filter(
    (s) =>
      (s.full_name ?? "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (s.company_name && s.company_name.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (s.code && s.code.toLowerCase().includes(searchTerm.toLowerCase()))
  );

  const loading = isLoading || isFetching;
  // UI_STANDARD (UI-2): the list through DataGrid, one line per supplier (company name muted on
  // the same line).
  const star = (n: number | null | undefined) => (n ? `★ ${Number(n).toFixed(1)}` : "—");
  const columnDefs = useMemo<TableColumn<Supplier>[]>(
    () => [
      { key: "code", labelKey: "common.code", defaultVisible: true, required: true, gridType: "code", tdClassName: "font-mono font-semibold", cell: (s) => s.code ?? "-" },
      {
        key: "name",
        labelKey: "suppliers.supplierCompany",
        defaultVisible: true,
        cell: (s) => (
          <>
            <span className="font-medium">{s.full_name}</span>
            {s.company_name ? <span className="ds-muted">{` · ${s.company_name}`}</span> : null}
          </>
        ),
      },
      { key: "phone", labelKey: "common.phone", defaultVisible: true, cell: (s) => s.phone || "-" },
      { key: "quality", labelKey: "purchases.qualityScore", defaultVisible: true, numeric: true, exportType: "number", cell: (s) => star(s.quality_score) },
      { key: "delivery", labelKey: "purchases.deliverySpeedScore", defaultVisible: true, numeric: true, exportType: "number", cell: (s) => star(s.delivery_speed_score) },
      {
        key: "score",
        labelKey: "purchases.totalScore",
        defaultVisible: true,
        numeric: true,
        exportType: "number",
        cell: (s) => {
          const total = weightedSupplierScore(s, procurementConfig);
          return total != null ? `★ ${formatSupplierScore(total)}` : "—";
        },
      },
      {
        key: "balance",
        labelKey: "suppliers.ourDebt",
        defaultVisible: true,
        numeric: true,
        cell: (s) =>
          supplierBalance(s.id, s.balance) > 0 ? (
            <span className="font-semibold text-rose-600" title={t("common.weOwe")}>{formatMoney(supplierBalance(s.id, s.balance), locale)}</span>
          ) : (
            <span className="font-semibold text-emerald-600">{formatMoney(supplierBalance(s.id, s.balance), locale)}</span>
          ),
      },
    ],
    [t, locale, procurementConfig, supplierBalance]
  );
  const gridColumns = useTableColumns("suppliers", columnDefs);

  const rowActions = (s: Supplier) => {
    return (
      <>
        <TableRowActionsMenu
          items={[
            ...(partnerLedgers
              ? [
                  {
                    key: "statement",
                    label: t("nav.items.partnerStatement"),
                    icon: <FileCheck2 className="h-4 w-4" />,
                    onClick: () => router.push(`/dashboard/reports/partner-statement?supplierId=${encodeURIComponent(s.id)}`),
                  },
                ]
              : []),
            ...(!canManageSuppliers ? [] : [
            {
              key: "edit",
              label: t("common.edit"),
              icon: <Pencil className="h-4 w-4" />,
              onClick: () => openEditModal(s),
            },
            {
              key: "delete",
              label: t("common.delete"),
              icon: <Trash2 className="h-4 w-4" />,
              onClick: () => setDeleteTarget(s),
              variant: "destructive" as const,
            },
            ]),
          ]}
        />
      </>
    );
  };


  return (
    <PageLayout>
      <ListPageChrome
        header={
          <header className="flex items-center justify-between bg-transparent px-0 py-0">
            <div>
              <h2 className="text-xl font-bold text-app">{t("suppliers.pageTitle")}</h2>
              <p className="text-sm text-app-muted">{t("suppliers.pageDescription")}</p>
            </div>
            <button
              onClick={openCreateDrawer}
              className="btn-primary disabled:opacity-50"
              disabled={!canManageSuppliers}
            >
              <Plus className="w-4 h-4" />
              <span>{t("suppliers.createButton")}</span>
            </button>
          </header>
        }
        filters={
          <div className="app-card app-card-elevated flex flex-col items-center justify-between gap-4 p-4 sm:flex-row">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 absolute left-3 top-3 text-app-muted" />
              <input
                type="text"
                placeholder={t("suppliers.searchPlaceholder")}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="app-input pl-9"
              />
            </div>
            <button
              onClick={() => void refetch()}
              className="p-2 border border-app rounded-lg text-app-muted hover:bg-app-card-hover"
              title={t("common.refresh")}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        }
      >
          <div className={gridColumns.grid ? undefined : "app-table-wrap"}>
            {gridColumns.grid ? (
              <ListGrid
                columns={gridColumns}
                rows={filteredSuppliers}
                rowKey={(s) => s.id}
                label={t("suppliers.title")}
                loading={isLoading}
                empty={<p className="text-sm ds-muted">{t("suppliers.emptyHint")}</p>}
                rowActions={showRowActions ? rowActions : undefined}
              />
            ) : isLoading ? (
              <div className="p-8 text-center text-app-muted text-sm">{t("common.loading")}</div>
            ) : filteredSuppliers.length === 0 ? (
              <div className="p-8 text-center text-app-muted text-sm">
                {t("suppliers.emptyHint")}
              </div>
            ) : (
              <TableWrap className="rounded-none border-0 shadow-none">
                <Table>
                  <THead>
                    <tr>
                      <Th>{t("common.code")}</Th>
                      <Th>{t("suppliers.supplierCompany")}</Th>
                      <Th>{t("common.phone")}</Th>
                      <Th>{t("purchases.qualityScore")}</Th>
                      <Th>{t("purchases.deliverySpeedScore")}</Th>
                      <Th>{t("purchases.totalScore")}</Th>
                      <Th>{t("suppliers.ourDebt")}</Th>
                      {showRowActions ? <ActionsTh>{t("common.actions")}</ActionsTh> : null}
                    </tr>
                  </THead>
                  <tbody>
                    {filteredSuppliers.map((s) => (
                      <Tr key={s.id}>
                        <Td className="font-mono font-semibold text-app">
                          {s.code}
                        </Td>
                        <Td>
                          <div className="font-medium text-app">{s.full_name}</div>
                          {s.company_name && (
                            <div className="text-xs text-app-muted">{s.company_name}</div>
                          )}
                        </Td>
                        <Td className="text-app-muted">
                          {s.phone ? (
                            <span className="flex items-center space-x-1">
                              <Phone className="mr-1 h-3.5 w-3.5 text-app-muted" />
                              {s.phone}
                            </span>
                          ) : (
                            "-"
                          )}
                        </Td>
                        <Td className="font-mono">
                          {s.quality_score ? `★ ${Number(s.quality_score).toFixed(1)}` : "—"}
                        </Td>
                        <Td className="font-mono">
                          {s.delivery_speed_score
                            ? `★ ${Number(s.delivery_speed_score).toFixed(1)}`
                            : "—"}
                        </Td>
                        <Td className="font-mono font-semibold">
                          {(() => {
                            const total = weightedSupplierScore(s, procurementConfig);
                            return total != null ? `★ ${formatSupplierScore(total)}` : "—";
                          })()}
                        </Td>
                        <Td className="font-bold">
                          {supplierBalance(s.id, s.balance) > 0 ? (
                            <span className="text-rose-600">{supplierBalance(s.id, s.balance).toFixed(2)} AZN ({t("common.weOwe")})</span>
                          ) : (
                            <span className="text-emerald-600">{supplierBalance(s.id, s.balance).toFixed(2)} AZN</span>
                          )}
                        </Td>
                        {showRowActions ? (
                          <ActionsTd>{rowActions(s)}</ActionsTd>
                        ) : null}
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </TableWrap>
            )}
          </div>
      </ListPageChrome>

      <SupplierFormDrawer
        open={isDrawerOpen}
        editing={Boolean(editingSupplierId)}
        formData={formData}
        saving={upsertSupplier.isPending}
        onClose={closeDrawer}
        onInputChange={handleInputChange}
        onEntityTypeChange={(entityType) =>
          setFormData((current) => ({ ...current, entity_type: entityType }))
        }
        onSubmit={handleSubmit}
        notice={
          <DuplicateCandidatesPanel
            entity="supplier"
            check={duplicateCheck}
            onUse={editingSupplierId ? undefined : openExistingSupplier}
          />
        }
      />
      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        itemName={deleteTarget?.full_name ?? undefined}
        loading={deleting}
        onConfirm={() => void handleDeleteSupplier()}
        onCancel={() => setDeleteTarget(null)}
      />
      <ToastMessage message={toastMessage} variant={toastVariant} />
    </PageLayout>
  );
}
