"use client";

import React, { useEffect, useMemo, useState } from "react";
import PageLayout from "@/components/layout/PageLayout";
import ContractAttachmentButton from "./ContractAttachmentButton";
import ContractLinkedInvoicesModal from "./ContractLinkedInvoicesModal";
import ContractPrintTemplate, {
  type ContractPrintData,
} from "./ContractPrintTemplate";
import ContractStatsCards from "./ContractStatsCards";
import {
  Ban,
  FileSpreadsheet,
  FileText,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import ConfirmDeleteModal from "@/components/ui/ConfirmDeleteModal";
import { deleteContractAction } from "@/lib/actions/entityDelete";
import { AznEquivalent, DocumentCurrencyFields } from "@/components/invoices/DocumentCurrencyFields";
import { useDocumentCurrency } from "@/components/invoices/useDocumentCurrency";
import { fcToAzn } from "@/lib/currency/fx";
import { documentTotalFc, documentTotalText } from "@/lib/currency/documentCurrency";
import { useI18n } from "@/i18n/I18nProvider";
import { useAuth } from "@/components/auth/AuthProvider";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { useDocumentPrint } from "@/hooks/useDocumentPrint";
import {
  contractAmountFields,
  createContract,
  fetchContracts,
  formatContractOptionLabel,
  generateContractNumber,
  getContractStatusLabel,
  getContractTypeLabel,
  updateContract,
  type Contract,
  type ContractStatus,
  type ContractType,
} from "../lib/api";
import { filterLegalCustomers, filterLegalSuppliers } from "@/lib/customers/entityType";
import type { CompanyBranding } from "@/lib/print/types";
import { useCompanyProfile } from "@/hooks/useCompanyProfile";
import { dash, useTableColumns, type TableColumn } from "@/components/lists/listTable";
import { exportXlsx, xlsxFileName } from "@/lib/export/exportXlsx";

/** Column choice key of this list (prompt 24c). */
const CONTRACTS_LIST_KEY = "contracts.list";
import { supabase } from "@/lib/supabase";
import type { Customer, Supplier } from "@/types/database.types";
import { ListGrid } from "@/components/lists/ListGrid";
import { EntityLookup, mergeRecord } from "@/components/lookups";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { useUiStandard } from "@/design-system/components";

const TYPE_TABS: Array<"all" | ContractType> = ["all", "sale", "purchase", "service"];
const STATUS_TABS: Array<"all" | ContractStatus> = [
  "all",
  "active",
  "completed",
  "cancelled",
];

export default function ContractsPageClient() {
  const { t, formatDateTime } = useI18n();
  // UI_STANDARD (UI-2 lookups): the contract party through EntityLookup (legal entities only).
  const uiStandard = useUiStandard();
  const multiCurrency = useMultiCurrency();
  const { can } = useAuth();
  const canManage = can("can_create_invoice") || can("can_view_purchases");
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();
  const { printData, setPrintData } = useDocumentPrint<ContractPrintData>();

  const [contracts, setContracts] = useState<Contract[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const company = useCompanyProfile();
  const branding = useMemo<CompanyBranding>(
    () => ({
      companyName: company.legalName,
      logoUrl: null,
      voen: company.profile.voen || null,
      address: company.profile.address || null,
      phone: company.profile.phone || null,
      email: company.profile.email || null,
      bankName: company.profile.bankName || null,
      iban: company.profile.iban || null,
    }),
    [company.legalName, company.profile]
  );
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState<"all" | ContractType>("all");
  const [filterStatus, setFilterStatus] = useState<"all" | ContractStatus>("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [linkedContract, setLinkedContract] = useState<Contract | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Contract | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Contract | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [form, setForm] = useState({
    contract_number: "",
    type: "sale" as ContractType,
    party_id: "",
    title: "",
    total_amount: "",
    status: "active" as ContractStatus,
    advance_percentage: "",
    payment_stages: "",
    payment_terms_notes: "",
    contract_date: new Date().toISOString().slice(0, 10),
    expiry_date: "",
  });

  // CUR-6 (MULTI_CURRENCY): the contract's currency; the amount is typed in it and saved in AZN at the rate.
  const doc = useDocumentCurrency(form.contract_date);

  const loadData = async () => {
    setLoading(true);
    const [contractRows, customerRes, supplierRes] = await Promise.all([
      fetchContracts(),
      supabase.from("customers").select("*").order("full_name"),
      supabase.from("suppliers").select("*").order("full_name"),
    ]);

    setContracts(contractRows);
    setCustomers((customerRes.data as Customer[]) || []);
    setSuppliers((supplierRes.data as Supplier[]) || []);


    setLoading(false);
  };

  useEffect(() => {
    void loadData();
  }, []);

  const legalCustomers = useMemo(() => filterLegalCustomers(customers), [customers]);
  const legalSuppliers = useMemo(() => filterLegalSuppliers(suppliers), [suppliers]);

  const partyOptions = useMemo(() => {
    if (form.type === "purchase") {
      return legalSuppliers.map((s) => ({
        id: s.id,
        name: s.full_name || s.company_name || "-",
        voen: s.voen,
      }));
    }
    return legalCustomers.map((c) => ({
      id: c.id,
      name: c.full_name || c.company_name || c.name || "-",
      voen: c.voen,
    }));
  }, [form.type, legalCustomers, legalSuppliers]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return contracts.filter((c) => {
      if (filterType !== "all" && c.type !== filterType) return false;
      if (filterStatus !== "all" && c.status !== filterStatus) return false;
      if (!term) return true;
      return (
        c.contract_number.toLowerCase().includes(term) ||
        c.title.toLowerCase().includes(term) ||
        (c.party_name || "").toLowerCase().includes(term) ||
        (c.voen || "").toLowerCase().includes(term)
      );
    });
  }, [contracts, search, filterType, filterStatus]);

  // Columns of the list (prompt 24c): contracts have no salesperson.
  const columnDefs = useMemo<TableColumn<Contract>[]>(
    () => [
      { key: "contract_number", labelKey: "official.contractNumber", defaultVisible: true, required: true, tdClassName: "font-mono", cell: (c) => c.contract_number },
      { key: "title", labelKey: "official.contractTitle", defaultVisible: true, cell: (c) => c.title },
      { key: "type", labelKey: "official.contractType", defaultVisible: true, cell: (c) => getContractTypeLabel(c.type, t) },
      {
        key: "party",
        labelKey: "official.party",
        defaultVisible: true,
        exportValue: (c) => c.party_name,
        cell: (c) => (
          <>
            <div>{c.party_name || "—"}</div>
            {c.voen && <div className="text-[10px] text-app-muted">VÖEN: {c.voen}</div>}
          </>
        ),
      },
      { key: "total_amount", labelKey: "official.contractAmount", defaultVisible: true, numeric: true, tdClassName: "font-mono", exportValue: (c) => c.total_amount, cell: (c) => (c.total_amount != null ? Number(c.total_amount).toFixed(2) : "—") },
      // CUR-6: the amount in the contract's own currency.
      ...(multiCurrency
        ? ([
            { key: "currency", labelKey: "currency.currency", defaultVisible: false, exportValue: (c) => c.currency ?? "AZN", cell: (c) => c.currency ?? "AZN" },
            {
              key: "total_fc",
              labelKey: "currency.document.total",
              defaultVisible: true,
              numeric: true,
              tdClassName: "font-mono",
              exportValue: (c) => documentTotalFc(c, c.total_amount ?? 0),
              cell: (c) => (c.total_amount != null && documentTotalText(c, c.total_amount)) || "—",
            },
          ] as TableColumn<Contract>[])
        : []),
      { key: "payment_terms", labelKey: "official.paymentTerms", defaultVisible: true, tdClassName: "text-app-muted", cell: (c) => formatContractOptionLabel(c, t).split(" - ").slice(1).join(" - ") || "—" },
      {
        key: "status",
        labelKey: "common.status",
        defaultVisible: true,
        exportValue: (c) => getContractStatusLabel(c.status, t),
        cell: (c) => (
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              c.status === "active" ? "bg-emerald-500/10 text-emerald-600" : c.status === "completed" ? "bg-blue-500/10 text-blue-600" : "bg-rose-500/10 text-rose-600"
            }`}
          >
            {getContractStatusLabel(c.status, t)}
          </span>
        ),
      },
      { key: "created_at", labelKey: "listColumns.issuedAt", defaultVisible: true, standard: true, tdClassName: "whitespace-nowrap text-app-muted", exportType: "datetime", exportValue: (c) => c.created_at, cell: (c) => (c.created_at ? formatDateTime(c.created_at) : "—") },
      { key: "created_by", labelKey: "listColumns.createdBy", defaultVisible: true, standard: true, cell: (c) => dash(c.created_by_name) },
      { key: "contract_date", labelKey: "listColumns.documentDate", defaultVisible: false, exportType: "date", exportValue: (c) => c.contract_date, cell: (c) => dash(c.contract_date) },
      { key: "expiry_date", labelKey: "official.expiryDate", defaultVisible: false, exportType: "date", exportValue: (c) => c.expiry_date, cell: (c) => dash(c.expiry_date) },
      { key: "advance", labelKey: "official.advancePercentage", defaultVisible: false, numeric: true, exportType: "number", exportValue: (c) => c.advance_percentage, cell: (c) => (c.advance_percentage != null ? `${c.advance_percentage}%` : "—") },
      { key: "voen", labelKey: "contracts.engine.voen", defaultVisible: false, cell: (c) => dash(c.voen) },
      { key: "notes", labelKey: "official.paymentTermsNotes", defaultVisible: false, tdClassName: "max-w-xs truncate", cell: (c) => dash(c.payment_terms_notes) },
    ],
    [t, formatDateTime, multiCurrency]
  );
  const columns = useTableColumns(CONTRACTS_LIST_KEY, columnDefs);
  const handleExport = () => {
    if (!filtered.length) return;
    void exportXlsx(xlsxFileName(t("official.contractsPageTitle"), new Date()), { sheetName: t("official.contractsPageTitle"), columns: columns.exportColumns, rows: filtered });
  };

  const resetForm = (type: ContractType = "sale") => ({
    contract_number: generateContractNumber(type),
    type,
    party_id: "",
    title: "",
    total_amount: "",
    status: "active" as ContractStatus,
    advance_percentage: "",
    payment_stages: "",
    payment_terms_notes: "",
    contract_date: new Date().toISOString().slice(0, 10),
    expiry_date: "",
  });

  const openCreate = () => {
    setEditingId(null);
    setForm(resetForm("sale"));
    doc.reset();
    setModalOpen(true);
  };

  const openEdit = (contract: Contract) => {
    const contractDate = contract.contract_date || new Date().toISOString().slice(0, 10);
    const ownAmount = doc.on && contract.total_amount != null ? documentTotalFc(contract, contract.total_amount) : null;
    doc.loadDocument(contract, contractDate);
    setEditingId(contract.id);
    setForm({
      contract_number: contract.contract_number,
      type: contract.type,
      party_id: contract.party_id,
      title: contract.title,
      total_amount: contract.total_amount != null ? String(ownAmount ?? contract.total_amount) : "",
      status: contract.status,
      advance_percentage:
        contract.advance_percentage != null ? String(contract.advance_percentage) : "",
      payment_stages: contract.payment_stages != null ? String(contract.payment_stages) : "",
      payment_terms_notes: contract.payment_terms_notes || "",
      contract_date: contractDate,
      expiry_date: contract.expiry_date || "",
    });
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) {
      showError(t("common.noPermission"));
      return;
    }
    if (!form.party_id || !form.title.trim()) {
      showError(t("official.contractFieldsRequired"));
      return;
    }

    const party = partyOptions.find((p) => p.id === form.party_id);
    if (!party?.voen?.trim()) {
      showError(t("official.legalPartyVoenRequired"));
      return;
    }

    if (doc.rateMissing) {
      showError(t("currency.document.rateMissing"));
      return;
    }

    setSaving(true);
    const payload = {
      contract_number: form.contract_number.trim(),
      party_id: form.party_id,
      party_name: party?.name ?? null,
      type: form.type,
      title: form.title.trim(),
      ...contractAmountFields(form.total_amount, doc),
      status: form.status,
      voen: party.voen.trim(),
      advance_percentage: form.advance_percentage.trim() ? Number(form.advance_percentage) : null,
      payment_stages: form.payment_stages.trim() ? Number(form.payment_stages) : null,
      payment_terms_notes: form.payment_terms_notes.trim() || null,
      contract_date: form.contract_date || null,
      expiry_date: form.expiry_date || null,
    };

    const result = editingId
      ? await updateContract(editingId, payload)
      : await createContract(payload);
    setSaving(false);

    if (!result.ok) {
      showError(result.error);
      return;
    }

    showSuccess(t("common.success"));
    setModalOpen(false);
    void loadData();
  };

  const handleToggleStatus = (contract: Contract) => {
    if (!canManage) {
      showError(t("common.noPermission"));
      return;
    }
    setCancelTarget(contract);
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    setDeleting(true);
    const nextStatus: ContractStatus =
      cancelTarget.status === "cancelled" ? "active" : "cancelled";
    const result = await updateContract(cancelTarget.id, { status: nextStatus });
    setDeleting(false);
    if (!result.ok) {
      showError(result.error);
      return;
    }
    showSuccess(t("common.success"));
    setCancelTarget(null);
    setContracts((rows) =>
      rows.map((row) => (row.id === cancelTarget.id ? result.contract : row))
    );
  };

  const handleDeleteContract = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const result = await deleteContractAction(deleteTarget.id);
    setDeleting(false);
    if (!result.success) {
      showError(result.error || t("common.error"));
      return;
    }
    setDeleteTarget(null);
    showSuccess(t("official.deleteSuccess"));
    void loadData();
  };

  const handlePrint = (contract: Contract) => {
    setPrintData({ contract, branding });
  };

  const handleAttachmentUploaded = (updated: Contract) => {
    setContracts((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
    showSuccess(t("common.success"));
  };

  const typeTabLabel = (tab: "all" | ContractType) => {
    if (tab === "all") return t("common.all");
    return getContractTypeLabel(tab, t);
  };

  const statusTabLabel = (tab: "all" | ContractStatus) => {
    if (tab === "all") return t("official.filterStatusAll");
    return getContractStatusLabel(tab, t);
  };

  const rowActions = (c: Contract) => {
    return (
      <>
        <button
          type="button"
          onClick={() => handlePrint(c)}
          className="rounded p-1.5 hover:bg-app-card-hover"
          title={t("official.printContract")}
        >
          <Printer className="h-4 w-4" />
        </button>
        {canManage && (
          <ContractAttachmentButton
            contract={c}
            disabled={!canManage}
            onUploaded={handleAttachmentUploaded}
            onError={showError}
          />
        )}
        <button
          type="button"
          onClick={() => setLinkedContract(c)}
          className="rounded p-1.5 hover:bg-app-card-hover"
          title={t("official.linkedInvoices")}
        >
          <FileText className="h-4 w-4" />
        </button>
        {canManage && (
          <>
            <button
              type="button"
              onClick={() => openEdit(c)}
              className="rounded p-1.5 hover:bg-app-card-hover"
              title={t("official.editContract")}
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => handleToggleStatus(c)}
              className="rounded p-1.5 text-rose-500 hover:bg-rose-500/10"
              title={
                c.status === "cancelled"
                  ? t("official.reactivateContract")
                  : t("official.cancelContract")
              }
            >
              <Ban className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget(c)}
              className="rounded p-1.5 text-rose-600 hover:bg-rose-500/10"
              title={t("common.delete")}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </>
        )}
      </>
    );
  };

  return (
    <PageLayout>
      <div className="space-y-4">
        <ContractStatsCards contracts={contracts} />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-2 top-2 h-4 w-4 text-app-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("official.searchContractsPlaceholder")}
              className="app-input w-full pl-8"
            />
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void loadData()} className="btn-secondary p-2">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            {canManage && (
              <button type="button" onClick={openCreate} className="btn-primary flex items-center gap-1">
                <Plus className="h-4 w-4" />
                {t("official.newContract")}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {TYPE_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilterType(tab)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                filterType === tab
                  ? "bg-app-accent text-white"
                  : "bg-app-card-hover text-app-muted hover:text-app"
              }`}
            >
              {typeTabLabel(tab)}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilterStatus(tab)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                filterStatus === tab
                  ? "border border-app-accent bg-app-accent/10 text-app-accent"
                  : "border border-app bg-app-card-hover text-app-muted hover:text-app"
              }`}
            >
              {statusTabLabel(tab)}
            </button>
          ))}
        </div>

        {/* Excel and the column picker come with LIST_COLUMNS (prompt 24c). */}
        {columns.enabled && !columns.grid ? (
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={handleExport}>
              <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
              {t("common.excelDownload")}
            </button>
            {columns.picker}
          </div>
        ) : null}

        {columns.grid ? (
          <ListGrid
            columns={columns}
            rows={filtered}
            rowKey={(c) => c.id}
            label={t("official.contractsPageTitle")}
            loading={loading}
            empty={<p className="text-sm ds-muted">{t("common.noData")}</p>}
            rowActions={rowActions}
            actionsWidth={184}
            onExport={columns.enabled ? handleExport : undefined}
          />
        ) : (
        <div className="app-card overflow-hidden">
          {loading ? (
            <p className="p-6 text-center text-sm text-app-muted">{t("common.loading")}</p>
          ) : filtered.length === 0 ? (
            <p className="p-6 text-center text-sm text-app-muted">{t("common.noData")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-xs">
                <thead className="border-b border-app bg-app-card-hover text-left text-app-muted">
                  <tr>
                    {columns.visible.map((col) => (
                      <th key={col.key} className={col.numeric ? "px-4 py-2 text-right" : "px-4 py-2"}>
                        {col.label}
                      </th>
                    ))}
                    <th className="px-4 py-2 text-right">{t("common.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((c) => (
                    <tr key={c.id} className="border-b border-app/50 hover:bg-app-card-hover">
                      {columns.visible.map((col) => (
                        <td key={col.key} className={["px-4 py-2", col.numeric ? "text-right" : "", col.tdClassName ?? ""].join(" ").trim()}>
                          {col.cell(c)}
                        </td>
                      ))}
                      <td className="px-4 py-2">
                        <div className="flex items-center justify-end gap-0.5">{rowActions(c)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center app-scrim p-4">
          <div className="app-modal max-h-[90vh] w-full max-w-lg overflow-y-auto">
            <div className="flex items-center justify-between border-b border-app px-5 py-4">
              <h3 className="font-bold">
                {editingId ? t("official.editContract") : t("official.newContract")}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-3 p-5 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold">{t("official.contractType")}</span>
                <select
                  value={form.type}
                  onChange={(e) => {
                    const nextType = e.target.value as ContractType;
                    setForm((f) => ({
                      ...f,
                      type: nextType,
                      party_id: "",
                      contract_number: generateContractNumber(nextType),
                    }));
                  }}
                  className="app-input w-full"
                >
                  <option value="sale">{t("official.typeSale")}</option>
                  <option value="purchase">{t("official.typePurchase")}</option>
                  <option value="service">{t("official.typeService")}</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-semibold">{t("official.contractNumber")}</span>
                <input
                  type="text"
                  value={form.contract_number}
                  onChange={(e) => setForm((f) => ({ ...f, contract_number: e.target.value }))}
                  className="app-input w-full"
                  required
                />
              </label>

              <label className="block space-y-1">
                <span className="font-semibold">{t("official.party")}</span>
                {uiStandard ? (
                  <EntityLookup
                    key={form.type}
                    entity={form.type === "purchase" ? "supplier" : "customer"}
                    value={form.party_id}
                    selectedLabel={partyOptions.find((p) => p.id === form.party_id)?.name}
                    where={{ entity_type: "legal" }}
                    createDefaults={{ legal: true }}
                    required
                    aria-label={t("official.party")}
                    onChange={(id, row) => {
                      if (row && form.type === "purchase") setSuppliers((prev) => mergeRecord(prev, row as unknown as Supplier));
                      else if (row) setCustomers((prev) => mergeRecord(prev, row as unknown as Customer));
                      setForm((f) => ({ ...f, party_id: id ?? "" }));
                    }}
                  />
                ) : partyOptions.length === 0 ? (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-700">
                    {t("official.noLegalParties")}
                  </p>
                ) : (
                  <select
                    value={form.party_id}
                    onChange={(e) => setForm((f) => ({ ...f, party_id: e.target.value }))}
                    className="app-input w-full"
                    required
                  >
                    <option value="">{t("common.select")}</option>
                    {partyOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.voen ? `(VÖEN: ${p.voen})` : ""}
                      </option>
                    ))}
                  </select>
                )}
              </label>

              <label className="block space-y-1">
                <span className="font-semibold">{t("official.contractTitle")}</span>
                <input
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                  className="app-input w-full"
                  required
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-semibold">{t("official.contractDate")}</span>
                  <input
                    type="date"
                    value={form.contract_date}
                    onChange={(e) => setForm((f) => ({ ...f, contract_date: e.target.value }))}
                    className="app-input w-full"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold">{t("official.expiryDate")}</span>
                  <input
                    type="date"
                    value={form.expiry_date}
                    onChange={(e) => setForm((f) => ({ ...f, expiry_date: e.target.value }))}
                    className="app-input w-full"
                  />
                </label>
                <DocumentCurrencyFields doc={doc} labelClassName="mb-1 block font-semibold" />
              </div>

              <div className="rounded-lg border border-app bg-app-card-hover p-3 space-y-3">
                <p className="font-semibold text-app">{t("official.paymentTerms")}</p>
                <label className="block space-y-1">
                  <span className="font-semibold">{t("official.advancePercentage")}</span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={form.advance_percentage}
                    onChange={(e) => setForm((f) => ({ ...f, advance_percentage: e.target.value }))}
                    className="app-input w-full"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold">{t("official.paymentStages")}</span>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={form.payment_stages}
                    onChange={(e) => setForm((f) => ({ ...f, payment_stages: e.target.value }))}
                    className="app-input w-full"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold">
                    {t("official.contractAmount")} ({doc.active ? `${doc.currency}, ` : ""}{t("official.optional")})
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.total_amount}
                    onChange={(e) => setForm((f) => ({ ...f, total_amount: e.target.value }))}
                    className="app-input w-full"
                  />
                </label>
                <AznEquivalent doc={doc} azn={fcToAzn(Number(form.total_amount), doc.rate)} />
              </div>

              <label className="block space-y-1">
                <span className="font-semibold">{t("official.paymentTermsNotes")}</span>
                <textarea
                  value={form.payment_terms_notes}
                  onChange={(e) => setForm((f) => ({ ...f, payment_terms_notes: e.target.value }))}
                  rows={3}
                  className="app-input w-full resize-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-semibold">{t("common.status")}</span>
                  <select
                    value={form.status}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, status: e.target.value as ContractStatus }))
                    }
                    className="app-input w-full"
                  >
                    <option value="active">{t("official.statusActive")}</option>
                    <option value="completed">{t("official.statusCompleted")}</option>
                    <option value="cancelled">{t("official.statusCancelled")}</option>
                  </select>
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setModalOpen(false)} className="btn-secondary">
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={saving || partyOptions.length === 0}
                  className="btn-primary"
                >
                  {saving ? t("common.saving") : t("common.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {linkedContract && (
        <ContractLinkedInvoicesModal
          contract={linkedContract}
          onClose={() => setLinkedContract(null)}
        />
      )}

      {printData && (
        <div className="print-area">
          <ContractPrintTemplate data={printData} />
        </div>
      )}

      <ConfirmDeleteModal
        open={Boolean(cancelTarget)}
        title={
          cancelTarget?.status === "cancelled"
            ? t("official.reactivateContract")
            : t("official.cancelContract")
        }
        message={t("official.cancelConfirmMessage")}
        itemName={cancelTarget?.contract_number}
        confirmLabel={
          cancelTarget?.status === "cancelled"
            ? t("official.reactivateContract")
            : t("official.cancelContract")
        }
        loading={deleting}
        onConfirm={() => void handleConfirmCancel()}
        onCancel={() => setCancelTarget(null)}
      />

      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        itemName={deleteTarget?.contract_number}
        loading={deleting}
        onConfirm={() => void handleDeleteContract()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ToastMessage message={toastMessage} variant={toastVariant} />
    </PageLayout>
  );
}
