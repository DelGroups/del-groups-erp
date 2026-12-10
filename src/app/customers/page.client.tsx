"use client";
import PageLayout from "@/components/layout/PageLayout";
import ListPageChrome from "@/components/layout/ListPageChrome";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { useI18n } from "@/i18n/I18nProvider";
import { useAuth } from "@/components/auth/AuthProvider";
import type { Customer, PriceTier } from "@/types/database.types";
import type { EntityType } from "@/lib/customers/entityType";
import { entityTypeLabel } from "@/lib/customers/entityType";
import { customerFromRow } from "@/lib/customers/customerRow";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import {
  Plus,
  Pencil,
  Search,
  RefreshCw,
  X,
  Phone,
  Trash2,
  FileCheck2,
} from "lucide-react";
import ConfirmDeleteModal from "@/components/ui/ConfirmDeleteModal";
import { deleteCustomerAction } from "@/lib/actions/entityDelete";
import { TableRowActionsMenu } from "@/components/ui/table-row-actions-menu";
import { usePartnerLedgers } from "@/components/reports/PartnerLedgersFlag";
import { usePartyBalances } from "@/components/partners/PartyBalances";
import { useRouter } from "next/navigation";
import { ActionsTd, ActionsTh, Table, TableWrap, THead, Th, Td, Tr } from "@/components/ui/table";
import CustomFieldsSection, { draftFromValues, type CustomFieldDraft } from "@/components/studio/CustomFieldsSection";
import { useStudioFields } from "@/components/studio/useStudioFields";
import { buildCustomFieldValues, formatFieldValue } from "@/lib/studio/fields";
import { useNewUi } from "@/components/shell/NewUiProvider";
import { RecordChatter } from "@/views/chatter/RecordChatter";
import { ListGrid } from "@/components/lists/ListGrid";
import { useTableColumns, type TableColumn } from "@/components/lists/listTable";
import { formatMoney } from "@/lib/dates/localeDate";
import { DuplicateCandidatesPanel, useDuplicateCandidates } from "@/components/duplicates/DuplicateWarning";
import type { DuplicateCandidate } from "@/lib/duplicates/duplicateCandidates";

export default function CustomersPage() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const canManageCustomers = can("can_manage_customers");
  // PARTNER_LEDGERS (LED-3): "Hesab çıxarışı" in the row menu; off = the menu as before.
  const partnerLedgers = usePartnerLedgers();
  const router = useRouter();
  const showRowActions = canManageCustomers || partnerLedgers;
  const { fields: studioFields } = useStudioFields("customers");
  const listStudioFields = useMemo(() => studioFields.filter((field) => field.show_in_list), [studioFields]);
  const [customDraft, setCustomDraft] = useState<CustomFieldDraft>({});
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();
  const [deleteTarget, setDeleteTarget] = useState<Customer | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Form State
  const [formData, setFormData] = useState({
    code: "",
    full_name: "",
    phone: "",
    company_name: "",
    address: "",
    director_name: "",
    voen: "",
    entity_type: "physical" as EntityType,
    default_price_tier: "retail" as PriceTier,
  });
  const [viewBalance, setViewBalance] = useState(0);
  // PARTY-8 (PARTY_BALANCES): the receivable from the partner ledger; the stored balance while off.
  const { customerBalance } = usePartyBalances();

  const fetchCustomers = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("customers")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Xəta baş verdi:", error.message);
    } else {
      setCustomers((data || []).map(customerFromRow));
    }
    setLoading(false);
  };

  useEffect(() => {
    void fetchCustomers();
  }, []);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleEntityTypeChange = (entityType: EntityType) => {
    setFormData((prev) => ({
      ...prev,
      entity_type: entityType,
      voen: entityType === "physical" ? "" : prev.voen,
      address: entityType === "physical" ? "" : prev.address,
    }));
  };

  const buildCustomerPayload = () => {
    const entityType: EntityType = formData.entity_type === "legal" ? "legal" : "physical";
    const trimmedVoen = formData.voen.trim();

    return {
      code: formData.code.trim() || `CUST-${Math.floor(1000 + Math.random() * 9000)}`,
      full_name: formData.full_name.trim(),
      name: formData.full_name.trim(),
      phone: formData.phone.trim() || null,
      company_name: formData.company_name.trim() || null,
      address: formData.address.trim() || null,
      entity_type: entityType,
      voen: entityType === "legal" ? trimmedVoen : trimmedVoen || null,
      // Delivery act: who signs for a company customer ("direktoru X şəxsində"); individuals have none.
      director_name: entityType === "legal" ? formData.director_name.trim() || null : null,
      default_price_tier: formData.default_price_tier,
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.full_name.trim()) {
      showError(t("customers.fullNameRequired"));
      return;
    }

    if (formData.entity_type === "legal") {
      if (!formData.company_name.trim()) {
        showError(t("customers.companyRequiredForLegal"));
        return;
      }
      if (!formData.voen.trim()) {
        showError(t("customers.voenRequiredForLegal"));
        return;
      }
    }

    const isEdit = Boolean(editingCustomerId);
    const newCustomer: ReturnType<typeof buildCustomerPayload> & { custom_fields?: Record<string, unknown> } =
      buildCustomerPayload();
    if (studioFields.length > 0) {
      const previous = isEdit ? customers.find((item) => item.id === editingCustomerId)?.custom_fields : {};
      const custom = buildCustomFieldValues(studioFields, customDraft, previous);
      if (!custom.ok) {
        const first = custom.errors[0];
        showError(`${first.label}: ${t(first.error)}`);
        return;
      }
      newCustomer.custom_fields = custom.value;
    }

    setSaving(true);

    const save = (payload: Record<string, unknown>) =>
      isEdit
        ? supabase.from("customers").update(payload as never).eq("id", editingCustomerId as string).select("*").single()
        : supabase.from("customers").insert([{ ...payload, balance: 0 } as never]).select("*").single();
    let { data, error } = await save(newCustomer);
    if (error && /director_name/.test(error.message)) {
      // 20261121150000_delivery_act_directors.sql has not run yet: save without the director.
      const { director_name: _skip, ...rest } = newCustomer;
      void _skip;
      ({ data, error } = await save(rest));
    }

    if (error) {
      showError(t("common.errorOccurred", { message: error.message }));
    } else {
      const row = data as Customer;
      setCustomers((prev) =>
        isEdit ? prev.map((item) => (item.id === row.id ? row : item)) : [row, ...prev]
      );
      setIsModalOpen(false);
      setEditingCustomerId(null);
      setFormData({
        code: "",
        full_name: "",
        phone: "",
        company_name: "",
        address: "",
        director_name: "",
        voen: "",
        entity_type: "physical",
        default_price_tier: "retail",
      });
      setViewBalance(0);
    }
    setSaving(false);
  };

  const handleDeleteCustomer = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const result = await deleteCustomerAction(deleteTarget.id);
    setDeleting(false);
    if (!result.success) {
      showError(result.error || t("common.error"));
      return;
    }
    setDeleteTarget(null);
    showSuccess(t("customers.deleteSuccess"));
    void fetchCustomers();
  };

  const openCreateModal = () => {
    if (!canManageCustomers) return;
    setEditingCustomerId(null);
    setViewBalance(0);
    setCustomDraft(draftFromValues(studioFields, {}));
    setFormData({
      code: "",
      full_name: "",
      phone: "",
      company_name: "",
      address: "",
      director_name: "",
      voen: "",
      entity_type: "physical",
      default_price_tier: "retail",
    });
    setIsModalOpen(true);
  };

  const openEditModal = (customer: Customer) => {
    if (!canManageCustomers) return;
    setEditingCustomerId(customer.id);
    setViewBalance(customerBalance(customer.id, customer.balance));
    setCustomDraft(draftFromValues(studioFields, customer.custom_fields));
    setFormData({
      code: customer.code || "",
      full_name: customer.full_name || "",
      phone: customer.phone || "",
      company_name: customer.company_name || "",
      address: customer.address || "",
      voen: customer.voen || "",
      director_name: customer.director_name || "",
      entity_type: customer.entity_type === "legal" ? "legal" : "physical",
      default_price_tier: customer.default_price_tier || "retail",
    });
    setIsModalOpen(true);
  };

  // DUP-1 (DUPLICATE_WARNING): customers that look like the one being typed (name without the legal form,
  // VÖEN, phone). Creating: "Use this one" opens the existing customer instead. Editing: "Open" links only.
  const duplicateCheck = useDuplicateCandidates(
    "customer",
    {
      name: formData.entity_type === "legal" && formData.company_name.trim() ? formData.company_name : formData.full_name,
      voen: formData.voen,
      phone: formData.phone,
    },
    { excludeId: editingCustomerId, active: isModalOpen }
  );
  const openExistingCustomer = async (candidate: DuplicateCandidate) => {
    const known = customers.find((c) => c.id === candidate.id);
    if (known) {
      openEditModal(known);
      return;
    }
    const { data } = await supabase.from("customers").select("*").eq("id", candidate.id).maybeSingle();
    if (data) openEditModal(data as Customer);
    else showError(t("duplicates.useFailed"));
  };

  // New UI: the customer's chatter in the edit dialog, and "?record=<id>" (from My activities) opens it.
  const { active: newUi } = useNewUi();
  const withChatter = newUi && Boolean(editingCustomerId);
  const openedFromLink = useRef(false);
  useEffect(() => {
    if (!newUi || openedFromLink.current || !customers.length) return;
    const id = new URLSearchParams(window.location.search).get("record");
    const customer = id ? customers.find((c) => c.id === id) : undefined;
    if (!customer) return;
    const timer = window.setTimeout(() => {
      openedFromLink.current = true;
      openEditModal(customer);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once, when the list has loaded
  }, [newUi, customers]);

  const filteredCustomers = customers.filter(
    (c) =>
      c.full_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (c.company_name && c.company_name.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (c.code && c.code.toLowerCase().includes(searchTerm.toLowerCase()))
  );

  // UI_STANDARD (UI-2): the list through DataGrid, one line per customer. The company name follows
  // the person's name (muted) and VÖEN has its own column instead of a second line.
  const columnDefs = useMemo<TableColumn<Customer>[]>(
    () => [
      { key: "code", labelKey: "common.code", defaultVisible: true, required: true, gridType: "code", tdClassName: "font-mono font-semibold", cell: (c) => c.code ?? "-" },
      {
        key: "name",
        labelKey: "customers.customerCompany",
        defaultVisible: true,
        cell: (c) => (
          <>
            <span className="font-medium">{c.full_name}</span>
            {c.company_name ? <span className="ds-muted">{` · ${c.company_name}`}</span> : null}
          </>
        ),
      },
      { key: "phone", labelKey: "common.phone", defaultVisible: true, cell: (c) => c.phone || "-" },
      { key: "entity_type", labelKey: "customers.entityType", defaultVisible: true, gridType: "status", cell: (c) => entityTypeLabel(c.entity_type === "legal" ? "legal" : "physical", t) },
      { key: "voen", labelKey: "partners.voen", defaultVisible: true, gridType: "code", cell: (c) => c.voen || "-" },
      {
        key: "balance",
        labelKey: "customers.balanceDebt",
        defaultVisible: true,
        numeric: true,
        cell: (c) =>
          customerBalance(c.id, c.balance) > 0 ? (
            <span className="font-semibold text-amber-600" title={t("common.debtor")}>{formatMoney(customerBalance(c.id, c.balance), locale)}</span>
          ) : (
            <span className="font-semibold text-emerald-600">{formatMoney(customerBalance(c.id, c.balance), locale)}</span>
          ),
      },
      ...listStudioFields.map(
        (field): TableColumn<Customer> => ({
          key: `x:${field.name}`,
          // A Studio label is shown as written (t() returns an unknown key unchanged).
          labelKey: field.label,
          defaultVisible: true,
          cell: (c) => formatFieldValue(field, c.custom_fields?.[field.name], { yes: t("studio.yes"), no: t("studio.no") }) || "-",
        })
      ),
    ],
    [listStudioFields, t, locale, customerBalance]
  );
  const gridColumns = useTableColumns("customers", columnDefs);

  const rowActions = (c: Customer) => {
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
                    onClick: () => router.push(`/dashboard/reports/partner-statement?customerId=${encodeURIComponent(c.id)}`),
                  },
                ]
              : []),
            ...(!canManageCustomers ? [] : [
            {
              key: "edit",
              label: t("common.edit"),
              icon: <Pencil className="h-4 w-4" />,
              onClick: () => openEditModal(c),
            },
            {
              key: "delete",
              label: t("common.delete"),
              icon: <Trash2 className="h-4 w-4" />,
              onClick: () => setDeleteTarget(c),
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
              <h2 className="text-xl font-bold text-app">{t("customers.title")}</h2>
              <p className="text-sm text-app-muted">{t("customers.pageDescription")}</p>
            </div>
            <button
              onClick={openCreateModal}
              className="btn-primary disabled:opacity-50"
              disabled={!canManageCustomers}
            >
              <Plus className="w-4 h-4" />
              <span>{t("customers.createButton")}</span>
            </button>
          </header>
        }
        filters={
          <div className="app-card app-card-elevated flex flex-col items-center justify-between gap-4 p-4 sm:flex-row">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 absolute left-3 top-3 text-app-muted" />
              <input
                type="text"
                placeholder={t("customers.searchPlaceholder")}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="app-input pl-9"
              />
            </div>
            <button
              onClick={fetchCustomers}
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
                rows={filteredCustomers}
                rowKey={(c) => c.id}
                label={t("customers.title")}
                loading={loading}
                empty={<p className="text-sm ds-muted">{t("customers.emptyHint")}</p>}
                rowActions={showRowActions ? rowActions : undefined}
              />
            ) : loading ? (
              <div className="p-8 text-center text-app-muted text-sm">{t("common.loading")}</div>
            ) : filteredCustomers.length === 0 ? (
              <div className="p-8 text-center text-app-muted text-sm">
                {t("customers.emptyHint")}
              </div>
            ) : (
              <TableWrap className="rounded-none border-0 shadow-none">
                <Table>
                  <THead>
                    <tr>
                      <Th>{t("common.code")}</Th>
                      <Th>{t("customers.customerCompany")}</Th>
                      <Th>{t("common.phone")}</Th>
                      <Th>{t("customers.entityType")}</Th>
                      <Th>{t("customers.balanceDebt")}</Th>
                      {listStudioFields.map((field) => (
                        <Th key={field.name}>{field.label}</Th>
                      ))}
                      {showRowActions ? <ActionsTh>{t("common.actions")}</ActionsTh> : null}
                    </tr>
                  </THead>
                  <tbody>
                    {filteredCustomers.map((c) => {
                      const shown = customerBalance(c.id, c.balance);
                      const isDebtor = shown > 0;
                      return (
                        <Tr key={c.id}>
                          <Td className="font-mono font-semibold text-app">
                            {c.code}
                          </Td>
                          <Td>
                            <div className="font-medium text-app">{c.full_name}</div>
                            {c.company_name && (
                              <div className="text-xs text-app-muted">{c.company_name}</div>
                            )}
                          </Td>
                          <Td className="text-app-muted">
                            {c.phone ? (
                              <span className="flex items-center space-x-1">
                                <Phone className="mr-1 h-3.5 w-3.5 text-app-muted" />
                                {c.phone}
                              </span>
                            ) : (
                              "-"
                            )}
                          </Td>
                          <Td className="text-app-muted">
                            {entityTypeLabel(c.entity_type === "legal" ? "legal" : "physical", t)}
                            {c.voen ? (
                              <div className="text-[11px]">{t("partners.voen")}: {c.voen}</div>
                            ) : null}
                          </Td>
                          <Td className="font-bold">
                            {isDebtor ? (
                              <span className="text-amber-600">{shown.toFixed(2)} AZN ({t("common.debtor")})</span>
                            ) : (
                              <span className="text-emerald-600">{shown.toFixed(2)} AZN</span>
                            )}
                          </Td>
                          {listStudioFields.map((field) => (
                            <Td key={field.name} className="text-app-muted">
                              {formatFieldValue(field, c.custom_fields?.[field.name], {
                                yes: t("studio.yes"),
                                no: t("studio.no"),
                              }) || "-"}
                            </Td>
                          ))}
                          {showRowActions ? (
                            <ActionsTd>{rowActions(c)}</ActionsTd>
                          ) : null}
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
              </TableWrap>
            )}
          </div>
      </ListPageChrome>

      {/* Modal Add Customer */}
      {isModalOpen && (
        <div className="app-modal-overlay">
          <div className={`app-modal w-full ${withChatter ? "max-h-[92vh] max-w-2xl overflow-y-auto" : "max-w-md"}`}>
            <div className="app-modal-header flex justify-between items-center">
              <h3 className="font-bold text-app">
                {editingCustomerId ? t("common.edit") : t("customers.addModalTitle")}
              </h3>
              <button onClick={() => setIsModalOpen(false)} className="text-app-muted hover:text-app-muted">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-app mb-2">
                  {t("customers.entityType")}
                </label>
                <div className="inline-flex overflow-hidden rounded-lg border border-app">
                  <button
                    type="button"
                    onClick={() => handleEntityTypeChange("physical")}
                    className={`px-3 py-1.5 text-xs font-semibold ${
                      formData.entity_type === "physical"
                        ? "bg-slate-600 text-white"
                        : "bg-app-card text-app-muted"
                    }`}
                  >
                    {t("customers.entityPhysical")}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEntityTypeChange("legal")}
                    className={`px-3 py-1.5 text-xs font-semibold ${
                      formData.entity_type === "legal"
                        ? "bg-emerald-600 text-white"
                        : "bg-app-card text-app-muted"
                    }`}
                  >
                    {t("customers.entityLegal")}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-app mb-1">{t("customers.customerCode")}</label>
                <input
                  type="text"
                  name="code"
                  placeholder={t("customers.customerCodePlaceholder")}
                  value={formData.code}
                  onChange={handleInputChange}
                  className="app-input"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-app mb-1">{t("customers.fullNameRequired")}</label>
                <input
                  type="text"
                  name="full_name"
                  required
                  placeholder={t("customers.fullNamePlaceholder")}
                  value={formData.full_name}
                  onChange={handleInputChange}
                  className="app-input"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-app mb-1">
                  {t("common.companyName")}
                  {formData.entity_type === "legal" ? " *" : ""}
                </label>
                <input
                  type="text"
                  name="company_name"
                  required={formData.entity_type === "legal"}
                  placeholder={t("customers.companyPlaceholder")}
                  value={formData.company_name}
                  onChange={handleInputChange}
                  className="app-input"
                />
              </div>

              {formData.entity_type === "legal" && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-app mb-1">
                      {t("invoice.voen")} *
                    </label>
                    <input
                      type="text"
                      name="voen"
                      required
                      value={formData.voen}
                      onChange={handleInputChange}
                      className="app-input"
                    />
                  </div>
                  <div>
                    <label htmlFor="customer-director" className="block text-xs font-medium text-app mb-1">
                      {t("customers.directorName")}
                    </label>
                    <input
                      id="customer-director"
                      type="text"
                      name="director_name"
                      maxLength={120}
                      value={formData.director_name}
                      onChange={handleInputChange}
                      placeholder={t("customers.directorNamePlaceholder")}
                      className="app-input"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-app mb-1">
                      {t("invoice.addressLabel")}
                    </label>
                    <input
                      type="text"
                      name="address"
                      value={formData.address}
                      onChange={handleInputChange}
                      className="app-input"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-app mb-1">
                  {t("customers.defaultPriceTier")}
                </label>
                <select
                  name="default_price_tier"
                  value={formData.default_price_tier}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      default_price_tier: e.target.value as PriceTier,
                    })
                  }
                  className="app-input"
                >
                  <option value="retail">{t("customers.priceTierRetail")}</option>
                  <option value="wholesale">{t("customers.priceTierWholesale")}</option>
                  <option value="distributor">{t("customers.priceTierDistributor")}</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-app mb-1">{t("common.contactPhone")}</label>
                <input
                  type="text"
                  name="phone"
                  placeholder={t("customers.phonePlaceholder")}
                  value={formData.phone}
                  onChange={handleInputChange}
                  className="app-input"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-app mb-1">
                  {t("customers.balanceDebt")}
                </label>
                <div className="app-input bg-app-card-hover text-app-muted cursor-not-allowed">
                  {editingCustomerId
                    ? `${viewBalance.toFixed(2)} AZN`
                    : t("customers.balanceComputedHint")}
                </div>
                <p className="mt-1 text-[11px] text-app-muted">{t("customers.balanceReadOnlyHint")}</p>
              </div>

              <CustomFieldsSection fields={studioFields} value={customDraft} onChange={setCustomDraft} />

              <DuplicateCandidatesPanel
                entity="customer"
                check={duplicateCheck}
                onUse={editingCustomerId ? undefined : (candidate) => void openExistingCustomer(candidate)}
              />

              <div className="pt-3 flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-app rounded-lg text-xs font-semibold text-app hover:bg-app-card-hover"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-primary disabled:opacity-50"
                >
                  {saving ? t("common.saving") : t("common.save")}
                </button>
              </div>
            </form>
            {withChatter ? <RecordChatter model="customers" recordId={editingCustomerId} className="border-t border-app p-4" /> : null}
          </div>
        </div>
      )}
      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        itemName={deleteTarget?.full_name ?? undefined}
        loading={deleting}
        onConfirm={() => void handleDeleteCustomer()}
        onCancel={() => setDeleteTarget(null)}
      />
      <ToastMessage message={toastMessage} variant={toastVariant} />
    </PageLayout>
  );
}
