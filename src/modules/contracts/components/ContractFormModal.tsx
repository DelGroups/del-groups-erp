"use client";

import React, { useEffect, useId, useMemo, useState } from "react";
import { AznEquivalent, DocumentCurrencyFields } from "@/components/invoices/DocumentCurrencyFields";
import { useDocumentCurrency } from "@/components/invoices/useDocumentCurrency";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { EntityLookup, mergeRecord } from "@/components/lookups";
import { Button, Combobox, DateField, Dialog, Field, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { documentTotalFc } from "@/lib/currency/documentCurrency";
import { fcToAzn } from "@/lib/currency/fx";
import { filterLegalCustomers, filterLegalSuppliers } from "@/lib/customers/entityType";
import { companyToday } from "@/lib/dates/today";
import { supabase } from "@/lib/supabase";
import type { Customer, Supplier } from "@/types/database.types";
import { contractAmountFields, createContract, generateContractNumber, updateContract, type Contract, type ContractStatus, type ContractType } from "../lib/api";

/** A new contract (`contract` null) or an existing one to change, from the contracts screen. */
export default function ContractFormModal({ contract, onClose, onSaved }: { contract: Contract | null; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n();
  const formId = useId();
  const { toast } = useToast();
  const multiCurrency = useMultiCurrency();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(() => ({
    contract_number: contract?.contract_number ?? generateContractNumber("sale"),
    type: contract?.type ?? ("sale" as ContractType),
    party_id: contract?.party_id ?? "",
    title: contract?.title ?? "",
    // CUR-6: a foreign-currency contract's amount is shown in its own currency.
    total_amount: contract?.total_amount != null ? String((multiCurrency ? documentTotalFc(contract, contract.total_amount) : null) ?? contract.total_amount) : "",
    status: contract?.status ?? ("active" as ContractStatus),
    advance_percentage: contract?.advance_percentage != null ? String(contract.advance_percentage) : "",
    payment_stages: contract?.payment_stages != null ? String(contract.payment_stages) : "",
    payment_terms_notes: contract?.payment_terms_notes || "",
    contract_date: contract?.contract_date || companyToday(),
    expiry_date: contract?.expiry_date || "",
  }));
  // CUR-6 (MULTI_CURRENCY): the contract's currency; the amount is typed in it and saved in AZN at the rate.
  const doc = useDocumentCurrency(form.contract_date, undefined, contract);

  useEffect(() => {
    void Promise.all([supabase.from("customers").select("*").order("full_name"), supabase.from("suppliers").select("*").order("full_name")]).then(([c, s]) => {
      setCustomers((c.data as Customer[]) || []);
      setSuppliers((s.data as Supplier[]) || []);
    });
  }, []);

  const partyOptions = useMemo(
    () =>
      form.type === "purchase"
        ? filterLegalSuppliers(suppliers).map((s) => ({ id: s.id, name: s.full_name || s.company_name || "-", voen: s.voen }))
        : filterLegalCustomers(customers).map((c) => ({ id: c.id, name: c.full_name || c.company_name || c.name || "-", voen: c.voen })),
    [form.type, customers, suppliers]
  );

  const showError = (message: string) => toast(t("common.error"), message, "error");
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.party_id || !form.title.trim()) return showError(t("official.contractFieldsRequired"));
    const party = partyOptions.find((p) => p.id === form.party_id);
    if (!party?.voen?.trim()) return showError(t("official.legalPartyVoenRequired"));
    if (doc.rateMissing) return showError(t("currency.document.rateMissing"));
    setSaving(true);
    const payload = {
      contract_number: form.contract_number.trim(),
      party_id: form.party_id,
      party_name: party.name,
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
    const result = contract ? await updateContract(contract.id, payload) : await createContract(payload);
    setSaving(false);
    if (!result.ok) return showError(result.error);
    toast(t("common.success"), undefined, "success");
    onSaved();
  };

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="lg"
      dismissOutside={false}
      title={contract ? t("official.editContract") : t("official.newContract")}
      labels={{ close: t("common.close") }}
      busy={saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saving} disabled={saving}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("official.contractType")} required>
            {({ id }) => (
              <Combobox
                id={id}
                value={form.type}
                clearable={false}
                options={[
                  { value: "sale", label: t("official.typeSale") },
                  { value: "purchase", label: t("official.typePurchase") },
                  { value: "service", label: t("official.typeService") },
                ]}
                onChange={(v) => v && set({ type: v as ContractType, party_id: "", contract_number: generateContractNumber(v as ContractType) })}
                labels={comboboxLabels(t)}
                locale={locale}
                width="full"
              />
            )}
          </Field>
          <Field label={t("official.contractNumber")} required>
            {({ id }) => <input id={id} className="ds-input w-full" value={form.contract_number} required onChange={(e) => set({ contract_number: e.target.value })} />}
          </Field>
          <Field label={t("official.party")} required>
            {({ id }) => (
              <EntityLookup
                key={form.type}
                id={id}
                entity={form.type === "purchase" ? "supplier" : "customer"}
                value={form.party_id}
                selectedLabel={partyOptions.find((p) => p.id === form.party_id)?.name ?? contract?.party_name ?? undefined}
                where={{ entity_type: "legal" }}
                createDefaults={{ legal: true }}
                required
                onChange={(next, row) => {
                  if (row && form.type === "purchase") setSuppliers((prev) => mergeRecord(prev, row as unknown as Supplier));
                  else if (row) setCustomers((prev) => mergeRecord(prev, row as unknown as Customer));
                  set({ party_id: next ?? "" });
                }}
              />
            )}
          </Field>
          <Field label={t("official.contractTitle")} required>
            {({ id }) => <input id={id} className="ds-input w-full" value={form.title} required onChange={(e) => set({ title: e.target.value })} />}
          </Field>
          <Field label={t("official.contractDate")}>
            {({ id }) => <DateField id={id} value={form.contract_date || null} onChange={(v) => set({ contract_date: v ?? "" })} locale={locale} labels={dateFieldLabels(t)} width="full" />}
          </Field>
          <Field label={t("official.expiryDate")}>
            {({ id }) => <DateField id={id} value={form.expiry_date || null} onChange={(v) => set({ expiry_date: v ?? "" })} locale={locale} labels={dateFieldLabels(t)} width="full" />}
          </Field>
          <Field label={t("common.status")} required>
            {({ id }) => (
              <Combobox
                id={id}
                value={form.status}
                clearable={false}
                options={[
                  { value: "active", label: t("official.statusActive") },
                  { value: "completed", label: t("official.statusCompleted") },
                  { value: "cancelled", label: t("official.statusCancelled") },
                ]}
                onChange={(v) => v && set({ status: v as ContractStatus })}
                labels={comboboxLabels(t)}
                locale={locale}
                width="full"
              />
            )}
          </Field>
          <DocumentCurrencyFields doc={doc} labelClassName="ds-field-label mb-1" />
        </div>
        <h3 className="font-semibold">{t("official.paymentTerms")}</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label={t("official.advancePercentage")}>
            {({ id }) => <input id={id} className="ds-input w-full" type="number" inputMode="decimal" min="0" step="0.01" max="100" value={form.advance_percentage} onChange={(e) => set({ advance_percentage: e.target.value })} />}
          </Field>
          <Field label={t("official.paymentStages")}>
            {({ id }) => <input id={id} className="ds-input w-full" type="number" inputMode="numeric" min="1" step="1" value={form.payment_stages} onChange={(e) => set({ payment_stages: e.target.value })} />}
          </Field>
          <Field label={`${t("official.contractAmount")}${doc.active ? `, ${doc.currency}` : ""}`}>
            {({ id }) => <input id={id} className="ds-input w-full" type="number" inputMode="decimal" min="0" step="0.01" value={form.total_amount} onChange={(e) => set({ total_amount: e.target.value })} />}
          </Field>
        </div>
        <AznEquivalent doc={doc} azn={fcToAzn(Number(form.total_amount), doc.rate)} />
        <Field label={t("official.paymentTermsNotes")}>
          {({ id }) => <textarea id={id} rows={3} className="ds-input w-full py-2" value={form.payment_terms_notes} onChange={(e) => set({ payment_terms_notes: e.target.value })} />}
        </Field>
      </form>
    </Dialog>
  );
}
