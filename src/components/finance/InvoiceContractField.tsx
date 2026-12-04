"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@/i18n/I18nProvider";
import { LookupFieldView } from "@/components/lookups";
import { contractOption, partyCanHaveContract } from "@/lib/finance/contractRef";
import {
  ContractQuickCreateModal,
  fetchActiveContractsForParty,
  fetchContractById,
  type Contract,
} from "@/modules/contracts";

export interface InvoiceContractFieldProps {
  transactionType: "sale" | "purchase";
  /** The customer (sale) or supplier (purchase); contracts are listed for it only. */
  party: { id: string; entity_type?: string | null; voen?: string | null } | null;
  partyName?: string;
  value: string | null;
  /** The picked (or just created) contract comes with its id, so the print can show its number. */
  onChange: (id: string | null, contract: Contract | null) => void;
  disabled?: boolean;
  id?: string;
  labelClassName?: string;
}

/**
 * VAT-U4 (VAT_UNIFIED): the optional "Contract" field of a sales or purchase invoice, in place of the old
 * official section. Lists the party's active contracts (plus the linked one when it is no longer active),
 * creates one in place (FORM-4: the user never leaves the form), and clears itself when the party changes.
 */
export default function InvoiceContractField({
  transactionType,
  party,
  partyName,
  value,
  onChange,
  disabled,
  id = `invoice-contract-${transactionType}`,
  labelClassName,
}: InvoiceContractFieldProps) {
  const { t } = useI18n();
  const partyId = party?.id ?? null;
  const allowed = partyCanHaveContract(party);
  const [createdHere, setCreatedHere] = useState<Contract[]>([]);
  const [creating, setCreating] = useState(false);

  // The party's active contracts (and the ones created here); a contract of another party never stays selected.
  const active = useQuery({
    queryKey: ["invoice-contract-field", "party", partyId],
    queryFn: () => fetchActiveContractsForParty(partyId as string),
    enabled: Boolean(partyId && allowed),
    staleTime: 30_000,
  });
  const contracts = useMemo(() => {
    if (!partyId || !allowed) return [] as Contract[];
    const fetched = active.data ?? [];
    const extra = createdHere.filter((c) => c.party_id === partyId && !fetched.some((f) => f.id === c.id));
    return [...extra, ...fetched];
  }, [partyId, allowed, active.data, createdHere]);

  // The linked contract, read once, so an older (completed) one still shows its number.
  const linkedQuery = useQuery({
    queryKey: ["invoice-contract-field", "one", value],
    queryFn: () => fetchContractById(value as string),
    enabled: Boolean(value) && !contracts.some((c) => c.id === value),
    staleTime: 60_000,
  });
  const linked = linkedQuery.data ?? null;

  // A party change drops a contract that belongs to someone else. No party yet (a saved invoice whose
  // customer is still loading) keeps it: the forms clear it themselves when the party is cleared.
  useEffect(() => {
    if (!value || !partyId) return;
    const current = contracts.find((c) => c.id === value) ?? (linked?.id === value ? linked : null);
    if (current && current.party_id !== partyId) onChange(null, null);
  }, [partyId, value, contracts, linked, onChange]);

  const options = useMemo(() => {
    const rows = linked && !contracts.some((c) => c.id === linked.id) && linked.party_id === partyId ? [linked, ...contracts] : contracts;
    return rows.map((c) => contractOption(c));
  }, [contracts, linked, partyId]);

  const placeholder = !partyId
    ? t(`invoice.contract.selectPartyFirst.${transactionType}`)
    : !allowed
      ? t("invoice.contract.companiesOnly")
      : options.length === 0
        ? t("invoice.contract.noneYet")
        : t("invoice.contract.placeholder");

  const selected = options.find((o) => o.value === value);

  return (
    <div className="min-w-0">
      <span id={`${id}-label`} className={labelClassName}>
        {t("invoice.contract.label")}
      </span>
      <LookupFieldView
        id={id}
        value={value}
        onChange={(next) => onChange(next, next ? (contracts.find((c) => c.id === next) ?? (linked?.id === next ? linked : null)) : null)}
        options={options}
        selectedLabel={selected?.label}
        placeholder={placeholder}
        disabled={disabled || !partyId || !allowed}
        createLabel={t("invoice.contract.new")}
        onCreate={!disabled && partyId && allowed ? () => setCreating(true) : undefined}
        aria-label={t("invoice.contract.label")}
      />
      {creating && partyId ? (
        <ContractQuickCreateModal
          transactionType={transactionType}
          partyId={partyId}
          partyName={partyName}
          partyVoen={party?.voen ?? null}
          onClose={() => setCreating(false)}
          onCreated={(contract) => {
            setCreatedHere((prev) => [contract, ...prev.filter((c) => c.id !== contract.id)]);
            onChange(contract.id, contract);
            setCreating(false);
          }}
        />
      ) : null}
    </div>
  );
}
