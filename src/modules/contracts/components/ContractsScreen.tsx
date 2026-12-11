"use client";

import React, { useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, PencilLine, Plus, Printer, RotateCcw, Trash2 } from "lucide-react";
import { TypeToConfirmDialog, useToast } from "@/design-system/components";
import { formatFigure } from "@/design-system/logic";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { useAuth } from "@/components/auth/AuthProvider";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { arrangeDocumentActions } from "@/lib/documents/arrangeActions";
import { useCompanyBranding } from "@/hooks/useCompanyBranding";
import { useDocumentPrint } from "@/hooks/useDocumentPrint";
import { deleteContractAction } from "@/lib/actions/entityDelete";
import { EngineScreen, FormView, invalidateModel, useFormatter, ViewToastScope, type FormAction, type RowActionSpec } from "@/views";
import { fetchContracts, fetchLinkedDocuments, updateContract, type Contract } from "../lib/api";
import { contractKpis, contractsDefinition, CONTRACTS_VIEW_KEY, type ContractRecord } from "../views/contracts";
import ContractFormModal from "./ContractFormModal";
import ContractAttachmentButton from "./ContractAttachmentButton";
import { useUiStandard } from "@/design-system/components";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { formatGridDate } from "@/lib/dates/localeDate";
import type { LinkedDocument } from "../lib/api";
import ContractPrintTemplate, { type ContractPrintData } from "./ContractPrintTemplate";

const fetchAll = async () => (await fetchContracts()) as unknown as Record<string, unknown>[];
const DEFINITION = contractsDefinition({ fetchAll });
/** MULTI_CURRENCY (CUR-6): with the amount in the contract's own currency. */
const DEFINITION_MULTI = contractsDefinition({ fetchAll }, true);

/** Contracts on the view engine; a new or changed contract opens in ContractFormModal. */
export default function ContractsScreen() {
  // Its dialog sits next to <EngineScreen>, so the screen brings its own toast scope.
  return (
    <ViewToastScope>
      <ContractsScreenBody />
    </ViewToastScope>
  );
}

function ContractsScreenBody() {
  const { t } = useI18n();
  const { can } = useAuth();
  const multiCurrency = useMultiCurrency();
  // UI_UNIFIED: the figure cards in a collapsible block.
  const unified = useUiUnified();
  const canManage = can("can_create_invoice") || can("can_view_purchases");
  const client = useQueryClient();
  /** The open form: null = closed, contract null = a new one. */
  const [form, setForm] = useState<{ contract: Contract | null } | null>(null);
  return (
    <>
    <EngineScreen
      definition={multiCurrency ? DEFINITION_MULTI : DEFINITION}
      title={t("official.contractsPageTitle")}
      figuresKey={unified ? "contracts-figures-open" : undefined}
      kpis={(records, fmt, ctx) => contractKpis(records, fmt, ctx.now)}
      recordTitle={(r) => `${r.contract_number} · ${r.title}`}
      // UI-5: the row "…" menu, the same actions as the record's form (which runs them, ?do=).
      actions={
        canManage ? (
          <button type="button" className="ds-btn ds-btn-sm ds-btn-primary" onClick={() => setForm({ contract: null })}>
            <Plus className="h-4 w-4" aria-hidden />
            {t("official.newContract")}
          </button>
        ) : null
      }
      rowActions={(r): RowActionSpec[] => [
        { key: "edit", label: t("official.editContract"), icon: <PencilLine className="h-4 w-4" />, hidden: !canManage },
        { key: "print", label: t("official.printContract"), icon: <Printer className="h-4 w-4" /> },
        r.status === "cancelled"
          ? { key: "status", label: t("official.reactivateContract"), icon: <RotateCcw className="h-4 w-4" />, hidden: !canManage }
          : { key: "status", label: t("official.cancelContract"), icon: <Ban className="h-4 w-4" />, destructive: true, hidden: !canManage },
        { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" />, destructive: true, hidden: !canManage },
      ]}
      renderRecord={(r, { close }) => <ContractRecordView record={r} close={close} onEdit={(contract) => { close(); setForm({ contract }); }} />}
    />
    {form ? (
      <ContractFormModal
        key={form.contract?.id ?? "new"}
        contract={form.contract}
        onClose={() => setForm(null)}
        onSaved={() => {
          setForm(null);
          void invalidateModel(client, CONTRACTS_VIEW_KEY);
        }}
      />
    ) : null}
    </>
  );
}

function ContractRecordView({ record, close, onEdit }: { record: ContractRecord; close: () => void; onEdit: (contract: Contract) => void }) {
  const { t, formatDate } = useI18n();
  const fmt = useFormatter();
  const client = useQueryClient();
  const { can } = useAuth();
  const multiCurrency = useMultiCurrency();
  const { toast } = useToast();
  const unified = useUiUnified();
  const branding = useCompanyBranding();
  const { printData, setPrintData } = useDocumentPrint<ContractPrintData>();
  const [confirm, setConfirm] = useState<"status" | "delete" | null>(null);
  // The raw contract rows the list read (same cache entry), for print, attachment and links.
  const raw = useQuery({ queryKey: ["views", CONTRACTS_VIEW_KEY, "rows"], queryFn: fetchAll });
  const contract = (raw.data as unknown as Contract[] | undefined)?.find((c) => c.id === record.id) ?? null;
  const linked = useQuery({ queryKey: ["contracts", "linked", record.id], queryFn: () => fetchLinkedDocuments(contract!), enabled: !!contract });
  const canManage = can("can_create_invoice") || can("can_view_purchases");
  const reload = () => invalidateModel(client, CONTRACTS_VIEW_KEY);

  const actions: FormAction[] = contract
    ? [
        ...(canManage ? [{ key: "edit", label: t("official.editContract"), primary: true, icon: <PencilLine className="h-4 w-4" aria-hidden />, onClick: () => onEdit(contract) }] : []),
        { key: "print", label: t("official.printContract"), icon: <Printer className="h-4 w-4" aria-hidden />, onClick: () => setPrintData({ contract, branding }) },
        ...(canManage
          ? [
              record.status === "cancelled"
                ? { key: "status", label: t("official.reactivateContract"), icon: <RotateCcw className="h-4 w-4" aria-hidden />, onClick: () => setConfirm("status") }
                : { key: "status", label: t("official.cancelContract"), icon: <Ban className="h-4 w-4" aria-hidden />, onClick: () => setConfirm("status") },
              { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" aria-hidden />, onClick: () => setConfirm("delete") },
            ]
          : []),
      ]
    : [];

  const docs = linked.data ?? [];
  // UI_STANDARD (UI-6): the linked invoices on the grid; old table with the flag off.
  const standard = useUiStandard();
  const total = docs.reduce((s, d) => s + d.totalAmount, 0);
  const paid = docs.reduce((s, d) => s + d.paidAmount, 0);
  const linkedTab = (
    <div className="flex flex-col gap-3">
      {docs.length === 0 ? (
        <p className="ds-muted">{linked.isLoading ? t("common.loading") : t("official.noLinkedInvoices")}</p>
      ) : (
        <>
          <div>
            <div className="mb-1 flex justify-between text-[length:var(--ds-text-xs)]">
              <span className="ds-muted">{t("official.paymentProgress")}</span>
              <span className="ds-mono">{total > 0 ? Math.round(Math.min(100, (paid / total) * 100)) : 0}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full" style={{ background: "var(--ds-track)" }} aria-hidden>
              <div className="h-full rounded-full" style={{ width: `${total > 0 ? Math.min(100, (paid / total) * 100) : 0}%`, background: "var(--ds-success)" }} />
            </div>
          </div>
          {standard ? (
            <StandardGrid<LinkedDocument>
              id="contracts-record-linked"
              label={t("official.linkedInvoices")}
              rows={docs}
              rowKey={(d) => `${d.kind}-${d.id}`}
              rowHref={(d) => (d.kind === "sale" ? `/sales/${d.id}` : `/purchases?record=${d.id}`)}
              columns={[
                { key: "docNo", header: t("official.contractNumber"), type: "code", cell: (d) => <span className="ds-mono">{d.docNo}</span>, sortValue: (d) => d.docNo },
                { key: "date", header: t("common.date"), type: "date", cell: (d) => formatGridDate(d.docDate), sortValue: (d) => d.docDate },
                { key: "total", header: t("official.totalInvoiced"), type: "money", cell: (d) => formatFigure(d.totalAmount, 2, fmt.locale), sortValue: (d) => d.totalAmount },
                { key: "remaining", header: t("official.remainingBalance"), type: "money", cell: (d) => formatFigure(d.remainingBalance, 2, fmt.locale), sortValue: (d) => d.remainingBalance },
              ]}
            />
          ) : (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                <th scope="col" className="px-2 py-1.5 ds-label">{t("official.contractNumber")}</th>
                <th scope="col" className="px-2 py-1.5 ds-label">{t("common.date")}</th>
                <th scope="col" className="px-2 py-1.5 text-right ds-label">{t("official.totalInvoiced")}</th>
                <th scope="col" className="px-2 py-1.5 text-right ds-label">{t("official.remainingBalance")}</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={`${d.kind}-${d.id}`} style={{ borderTop: "1px solid var(--ds-border)" }}>
                  <td className="px-2 py-1.5">
                    <Link href={d.kind === "sale" ? `/sales/${d.id}` : `/purchases?record=${d.id}`} className="ds-mono hover:underline">
                      {d.docNo}
                    </Link>
                  </td>
                  <td className="px-2 py-1.5">{d.docDate ? formatDate(d.docDate) : "—"}</td>
                  <td className="px-2 py-1.5 text-right ds-mono">{formatFigure(d.totalAmount, 2, fmt.locale)}</td>
                  <td className="px-2 py-1.5 text-right ds-mono">{formatFigure(d.remainingBalance, 2, fmt.locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          )}
        </>
      )}
    </div>
  );

  return (
    <>
      <div className={unified ? "ds-sentence-case" : undefined}>
      <FormView
        definition={multiCurrency ? DEFINITION_MULTI : DEFINITION}
        record={record}
        canWrite={false}
        fmt={fmt}
        actions={unified ? arrangeDocumentActions(actions, { last: record.status === "cancelled" ? ["delete"] : ["status", "delete"] }) : actions}
        extraTabs={[
          { key: "linked", label: t("official.linkedInvoices"), content: linkedTab },
          ...(contract && canManage
            ? [{
                key: "attachment",
                label: t("official.attachScan"),
                content: (
                  <ContractAttachmentButton
                    contract={contract}
                    onUploaded={() => {
                      toast(t("common.success"), undefined, "success");
                      void reload();
                    }}
                    onError={(message) => toast(t("common.error"), message, "error")}
                  />
                ),
              }]
            : []),
        ]}
      />
      </div>
      <TypeToConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        confirmText={record.contract_number}
        labels={{
          title: confirm === "delete" ? t("common.delete") : record.status === "cancelled" ? t("official.reactivateContract") : t("official.cancelContract"),
          description: confirm === "delete" ? t("contracts.engine.deleteConfirm") : t("official.cancelConfirmMessage"),
          instruction: t("contracts.engine.typeNumber"),
          copy: t("sales.engine.void.copy"),
          cancel: t("common.cancel"),
          confirm: confirm === "delete" ? t("common.delete") : t("common.confirm"),
          working: t("common.loading"),
          audit: t("contracts.engine.audit"),
        }}
        onConfirm={async () => {
          if (confirm === "delete") {
            const result = await deleteContractAction(record.id);
            if (!result.success) {
              toast(t("common.error"), result.error, "error");
              return;
            }
            toast(t("official.deleteSuccess"), undefined, "success");
            await reload();
            close();
            return;
          }
          const result = await updateContract(record.id, { status: record.status === "cancelled" ? "active" : "cancelled" });
          if (!result.ok) {
            toast(t("common.error"), result.error, "error");
            return;
          }
          toast(t("common.success"), undefined, "success");
          await reload();
        }}
      />
      {printData ? createPortal(<div className="print-area"><ContractPrintTemplate data={printData} /></div>, document.body) : null}
    </>
  );
}
