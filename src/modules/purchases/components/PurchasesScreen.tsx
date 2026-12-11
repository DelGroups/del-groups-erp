"use client";

import { documentTotalText } from "@/lib/currency/documentCurrency";
import { unitPriceDecimals } from "@/lib/finance/unitPrice";
import React, { useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Banknote, CalendarClock, FileCode2, FileJson, PencilLine, Plus, Printer, Truck } from "lucide-react";
import { SkeletonList, TypeToConfirmDialog, useToast, useUiStandard } from "@/design-system/components";
import { DocumentLinesGrid } from "@/components/lists/DocumentLinesGrid";
import { formatFigure } from "@/design-system/logic";
import { useAuth } from "@/components/auth/AuthProvider";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import DocumentFindingsChip from "@/components/guard/DocumentFindingsChip";
import DocumentPaymentModal from "@/components/documents/DocumentPaymentModal";
import { purchaseDocumentDate } from "../lib/purchaseDates";
import WarehouseResendModal from "@/components/documents/WarehouseResendModal";
import DeliveryTimeModal from "@/components/documents/DeliveryTimeModal";
import WarehouseSlipPrintTemplate from "@/components/warehouse/WarehouseSlipPrintTemplate";
import ToastMessage from "@/components/ui/ToastMessage";
import { useI18n } from "@/i18n/I18nProvider";
import { useCompanyBranding } from "@/hooks/useCompanyBranding";
import { useDocumentPrint } from "@/hooks/useDocumentPrint";
import { useWarehouseDocumentSend } from "@/hooks/useWarehouseDocumentSend";
import { voidPurchaseAction } from "@/lib/actions/entityDelete";
import { sendPurchaseToWarehouseAction } from "@/lib/actions/sendToWarehouse";
import { exportPurchaseEQaime } from "@/lib/tax/eQaimeDocuments";
import { arrangeDocumentActions } from "@/lib/documents/arrangeActions";
import { usePartyDocuments } from "@/components/partners/PartyDocumentsFlag";
import type { PurchaseRecord } from "@/types/database.types";
import { EngineScreen, FormView, invalidateModel, RECORD_PARAM, useFormatter, useViewRecord, ViewScope, type FormAction, type RowActionSpec } from "@/views";
import { recordPurchasePaymentAction } from "../actions/payments";
import { fetchPurchaseFormData } from "../lib/fetchPurchases";
import { usePurchasesDefinition } from "../hooks/usePurchasesDefinition";
import { useVatUnifiedOn } from "@/components/invoices/VatUnifiedFlag";
import { withContractRef } from "../lib/purchaseContract";
import { purchaseKpis, PURCHASES_VIEW_KEY, type PurchaseListRecord } from "../views/purchases";
import PurchaseForm from "./PurchaseForm";
import PurchasePrintTemplate from "./PurchasePrintTemplate";
import PurchaseRequisitionsPanel from "./PurchaseRequisitionsPanel";
import { useInvoiceTools } from "@/components/invoices/InvoiceToolsFlag";
import { useInvoiceExport } from "@/components/invoices/useInvoiceExport";
import { invoiceExportFormActions, invoiceExportRowActions } from "@/components/invoices/invoiceExportActions";
import { DATE_CHANGE_ACTION_KEY, useDocumentDateChange } from "@/components/documents/DocumentDateChange";
import { useDocDateChangeAllowed } from "@/components/documents/DocDateChangeFlag";
import FindSuspiciousButton from "@/components/guard/FindSuspiciousButton";

/** Purchases on the view engine (new UI): invoices with a dashboard, and purchase requisitions. */
export default function PurchasesScreen() {
  const params = useSearchParams();
  return params.get("tab") === "requisitions" ? <RequisitionsTab /> : <InvoicesTab />;
}

function Tabs({ active }: { active: "invoices" | "requisitions" }) {
  const { t } = useI18n();
  const unified = useUiUnified();
  return (
    <nav aria-label={t(unified ? "tradeUi.purchasesTitle" : "purchases.title")} className="flex gap-4 border-b" style={{ borderColor: "var(--ds-border)" }}>
      <Link href="/purchases" className="ds-tab" aria-current={active === "invoices" ? "page" : undefined}>
        {t("purchases.tabInvoices")}
      </Link>
      <Link href="/purchases?tab=requisitions" className="ds-tab" aria-current={active === "requisitions" ? "page" : undefined}>
        {t(unified ? "tradeUi.purchaseRequisitions" : "purchases.tabRequisitions")}
      </Link>
    </nav>
  );
}

function RequisitionsTab() {
  const router = useRouter();
  return (
    <ViewScope>
      <div className="flex flex-col gap-4">
        <Tabs active="requisitions" />
        <PurchaseRequisitionsPanel onOpenPurchase={(id) => router.push(`/purchases?${RECORD_PARAM}=${encodeURIComponent(id)}`)} />
      </div>
    </ViewScope>
  );
}

function InvoicesTab() {
  const { t } = useI18n();
  const { can } = useAuth();
  // UI_UNIFIED: the cards in a collapsible block, sentence-case title, plain e-Qaimə labels.
  const unified = useUiUnified();
  // INVOICE_TOOLS (INV-2): "Download Excel" / "Download PDF" in the row menu.
  const exportOn = useInvoiceTools();
  // DOC_DATE_CHANGE (DATE-1): admins change a posted invoice's date in place.
  const dateChangeOn = useDocDateChangeAllowed();
  // VAT-U3 (VAT_UNIFIED): no official field; the VAT amount is a default column.
  const purchasesDefinition = usePurchasesDefinition();
  return (
    <EngineScreen
      definition={purchasesDefinition}
      title={t(unified ? "tradeUi.purchasesTitle" : "purchases.title")}
      figuresKey={unified ? "purchases-figures-open" : undefined}
      header={<Tabs active="invoices" />}
      kpis={(records, fmt, ctx) => purchaseKpis(records, fmt, ctx.now)}
      actions={
        <>
          {/* ACCOUNTING_GUARD (GUARD-3): admins only; renders nothing otherwise. */}
          <FindSuspiciousButton entity="purchase" />
          <Link href="/purchases/new" className="ds-btn ds-btn-sm ds-btn-primary">
            <Plus className="h-4 w-4" aria-hidden />
            {t("purchases.createLabel")}
          </Link>
        </>
      }
      recordTitle={(r) => r.invoice_number}
      rowActions={(r) => purchaseRowActions(r, t, can, exportOn, dateChangeOn, unified)}
      // INVOICE_TOOLS (INV-3): pick suppliers / responsible people / creators.
      valueFilters={exportOn}
      renderRecord={(r, { close }) => <PurchaseRecordView id={r.id} close={close} />}
    />
  );
}

/**
 * The row "…" menu of the purchase list (UI-5): the classic list's actions, as the row's status
 * allows; PurchaseRecordView's form runs them (?do=).
 */
function purchaseRowActions(r: PurchaseListRecord, t: (key: string) => string, can: ReturnType<typeof useAuth>["can"], exportOn = false, dateChangeOn = false, unified = false): RowActionSpec[] {
  const draft = r.doc_status === "draft";
  const cancelled = r.doc_status === "cancelled";
  const icon = (C: typeof Printer) => <C className="h-4 w-4" />;
  return [
    { key: "edit", label: draft ? t("sales.engine.actions.editDraft") : t("common.edit"), icon: icon(PencilLine), hidden: cancelled || !(draft ? can("can_edit_purchases") : can("can_edit_posted_purchases")) },
    { key: "pay", label: t("purchases.engine.registerPayment"), icon: icon(Banknote), hidden: cancelled || !(r.remaining > 0) },
    { key: DATE_CHANGE_ACTION_KEY, label: t("dateChange.action"), icon: icon(CalendarClock), hidden: !(dateChangeOn && r.doc_status === "posted") },
    { key: "print", label: t("common.print"), icon: icon(Printer) },
    ...invoiceExportRowActions(t, exportOn),
    { key: "send", label: t("sales.engine.actions.sendToWarehouse"), icon: icon(Truck), hidden: !(r.doc_status === "posted" && (r.warehouse_state === "not_sent" || r.warehouse_state === "rejected")) },
    { key: "xml", label: unified ? t("tradeUi.eQaimeXml") : `${t("tax.eQaimeExport")} · ${t("taxPayrollSettings.formats.XML_ETAXES")}`, icon: icon(FileCode2), hidden: cancelled },
    { key: "json", label: unified ? t("tradeUi.eQaimeJson") : `${t("tax.eQaimeExport")} · ${t("taxPayrollSettings.formats.JSON_STANDARD")}`, icon: icon(FileJson), hidden: cancelled },
    { key: "void", label: t("common.void"), icon: icon(Ban), destructive: true, hidden: cancelled || !can("can_delete_purchases") },
  ];
}

/** One purchase invoice in the side panel: read-only form with the classic actions. */
function PurchaseRecordView({ id, close }: { id: string; close: () => void }) {
  const { t } = useI18n();
  const unified = useUiUnified();
  const fmt = useFormatter();
  const router = useRouter();
  const pathname = usePathname();
  const client = useQueryClient();
  const { can } = useAuth();
  const { toast } = useToast();
  const branding = useCompanyBranding();
  const data = useViewRecord(usePurchasesDefinition(), id);
  // VAT-U3 (VAT_UNIFIED): no base / VAT split of the payment (no official invoice).
  const vatUnified = useVatUnifiedOn();
  const purchase = data.row as unknown as PurchaseRecord | null;
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const { printData, setPrintData } = useDocumentPrint<PurchaseRecord>();
  // INVOICE_TOOLS (INV-2): "Download Excel" / "Download PDF" next to Print.
  const invoiceExport = useInvoiceExport();
  const fromParty = usePartyDocuments();
  // DOC_DATE_CHANGE (DATE-1): "Tarixi dəyiş" for admins on a posted invoice.
  const dateChange = useDocumentDateChange(() => void invalidateModel(client, PURCHASES_VIEW_KEY));
  const formData = useQuery({ queryKey: ["purchases", "form-data"], queryFn: fetchPurchaseFormData, enabled: mode === "edit" });
  const reload = async () => {
    await invalidateModel(client, PURCHASES_VIEW_KEY);
  };
  const warehouseSend = useWarehouseDocumentSend(sendPurchaseToWarehouseAction, reload);
  // UI_STANDARD (UI-6): the purchase lines on the grid; old table with the flag off.
  const standard = useUiStandard();

  if (data.status !== "ready" || !data.record || !purchase) {
    return <SkeletonList loading={data.status === "loading"} rows={6} label={t("common.loading")}>{<p className="ds-muted">{t("common.notFound")}</p>}</SkeletonList>;
  }
  const record = data.record as PurchaseListRecord;

  if (mode === "edit") {
    if (!formData.data) return <SkeletonList loading rows={6} label={t("common.loading")}>{null}</SkeletonList>;
    return (
      <PurchaseForm
        key={purchase.id}
        suppliers={formData.data.suppliers}
        products={formData.data.products}
        warehouses={formData.data.warehouses}
        mode="edit"
        initialPurchase={purchase}
        onCancel={() => setMode("view")}
        onSuccess={() => {
          setMode("view");
          void reload();
        }}
      />
    );
  }

  const isDraft = record.doc_status === "draft";
  const send = warehouseSend.getSendButtonProps(purchase);
  const eQaime = async (format: "xml" | "json") => {
    try {
      await exportPurchaseEQaime(purchase, branding, format, fromParty);
      toast(t("tax.exportSuccess"), undefined, "success");
    } catch (err) {
      toast(t("common.error"), err instanceof Error ? err.message : undefined, "error");
    }
  };
  const actions: FormAction[] = [
    // Drafts: anyone who may edit purchases. Posted: admins only (fix F1).
    ...((isDraft ? can("can_edit_purchases") : can("can_edit_posted_purchases"))
      ? [{ key: "edit", label: isDraft ? t("sales.engine.actions.editDraft") : t("common.edit"), primary: isDraft, icon: <PencilLine className="h-4 w-4" aria-hidden />, onClick: () => (isDraft ? router.push(`/purchases/new?draft=${purchase.id}`) : setMode("edit")) }]
      : []),
    ...(record.remaining > 0 ? [{ key: "pay", label: t("purchases.engine.registerPayment"), primary: !isDraft, icon: <Banknote className="h-4 w-4" aria-hidden />, onClick: () => setPaying(true) }] : []),
    { key: "print", label: t("common.print"), icon: <Printer className="h-4 w-4" aria-hidden />, onClick: () => void withContractRef(purchase, vatUnified).then(setPrintData) },
    ...invoiceExportFormActions(t, invoiceExport.enabled, (format) => void invoiceExport.exportPurchase(purchase, format)),
    ...dateChange.formActions(record.doc_status === "posted", { type: "purchase", id: purchase.id, label: purchase.invoice_number ?? purchase.id, date: purchaseDocumentDate(purchase) }),
    { key: "xml", label: unified ? t("tradeUi.eQaimeXml") : `${t("tax.eQaimeExport")} · ${t("taxPayrollSettings.formats.XML_ETAXES")}`, icon: <FileCode2 className="h-4 w-4" aria-hidden />, onClick: () => void eQaime("xml") },
    { key: "json", label: unified ? t("tradeUi.eQaimeJson") : `${t("tax.eQaimeExport")} · ${t("taxPayrollSettings.formats.JSON_STANDARD")}`, icon: <FileJson className="h-4 w-4" aria-hidden />, onClick: () => void eQaime("json") },
    ...(send.show
      ? [{
          key: "send",
          label: t("sales.engine.actions.sendToWarehouse"),
          icon: <Truck className="h-4 w-4" aria-hidden />,
          disabled: send.disabled,
          onClick: () => warehouseSend.handleSendClick({ id: purchase.id, warehouse_sent: purchase.warehouse_sent === true, documentLabel: t("purchases.invoiceNo"), documentNumber: purchase.invoice_number }),
        }]
      : []),
    ...(can("can_delete_purchases") ? [{ key: "void", label: t("common.void"), icon: <Ban className="h-4 w-4" aria-hidden />, onClick: () => setVoiding(true) }] : []),
  ];

  // CUR-4: the lines of a foreign-currency purchase are in its currency; the total shows both.
  const totalFc = documentTotalText(purchase, purchase.total_amount, (n) => formatFigure(n, 2, fmt.locale));
  const lineSumText = totalFc
    ? `${totalFc} = ${formatFigure(purchase.total_amount, 2, fmt.locale)} ${t("common.currency")}`
    : formatFigure(purchase.items.reduce((sum, item) => sum + item.total, 0), 2, fmt.locale);

  const lines = standard ? (
    <DocumentLinesGrid
      id="purchases-record-lines"
      label={t("sales.engine.tabs.lines", { count: purchase.items.length })}
      lines={purchase.items.map((item, i) => ({ key: item.id || String(i), code: item.product_code, name: item.product_name, quantity: item.quantity, unit: item.unit, price: item.unit_price, total: item.total }))}
      headers={{ product: t("dashboard.product"), quantity: t("modals.salesView.quantity"), price: t("modals.salesView.price"), total: t("modals.salesView.lineTotal") }}
      total={lineSumText}
    />
  ) : (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] border-collapse text-left">
        <thead>
          <tr>
            <th scope="col" className="px-2 py-1.5 ds-label">{t("dashboard.product")}</th>
            <th scope="col" className="px-2 py-1.5 text-right ds-label">{t("modals.salesView.quantity")}</th>
            <th scope="col" className="px-2 py-1.5 text-right ds-label">{t("modals.salesView.price")}</th>
            <th scope="col" className="px-2 py-1.5 text-right ds-label">{t("modals.salesView.lineTotal")}</th>
          </tr>
        </thead>
        <tbody>
          {purchase.items.map((item, i) => (
            <tr key={item.id || i} style={{ borderTop: "1px solid var(--ds-border)" }}>
              <td className="px-2 py-1.5">
                {item.product_name}
                {item.product_code ? <span className="ml-2 ds-mono ds-subtle text-[length:var(--ds-text-xs)]">{item.product_code}</span> : null}
              </td>
              <td className="px-2 py-1.5 text-right ds-mono">{`${formatFigure(item.quantity, 2, fmt.locale)} ${item.unit}`}</td>
              <td className="px-2 py-1.5 text-right ds-mono">{formatFigure(item.unit_price, unitPriceDecimals(item.unit_price), fmt.locale)}</td>
              <td className="px-2 py-1.5 text-right ds-mono font-semibold">{formatFigure(item.total, 2, fmt.locale)}</td>
            </tr>
          ))}
        </tbody>
        {totalFc ? (
          <tfoot>
            <tr style={{ borderTop: "2px solid var(--ds-border-strong)" }}>
              <th scope="row" colSpan={3} className="px-2 py-2 text-left">{t("modals.salesView.total")}</th>
              <td className="px-2 py-2 text-right ds-mono font-semibold">{lineSumText}</td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );

  return (
    <>
      {/* ACCOUNTING_GUARD (GUARD-3): admins only; renders nothing otherwise. */}
      <div className="flex justify-end">
        <DocumentFindingsChip entity="purchase" id={purchase.id} docNo={purchase.invoice_number} />
      </div>
      <div className={unified ? "ds-sentence-case" : undefined}>
        <FormView
          definition={data.definition}
          record={record}
          canWrite={false}
          fmt={fmt}
          actions={unified ? arrangeDocumentActions(actions) : actions}
          extraTabs={[{ key: "lines", label: t("sales.engine.tabs.lines", { count: purchase.items.length }), content: lines }]}
        />
      </div>
      {paying ? (
        <DocumentPaymentModal
          direction="out"
          isOpen
          onClose={() => setPaying(false)}
          documentLabel={t("purchases.invoiceNo")}
          documentNumber={purchase.invoice_number}
          counterpartyLabel={t("purchases.supplier")}
          counterpartyName={purchase.supplier_name || "-"}
          totalAmount={purchase.total_amount}
          paidAmount={purchase.paid_amount}
          remainingAmount={purchase.debt_amount}
          isOfficial={!vatUnified && purchase.is_official === true}
          documentSubtotalAmount={Number(purchase.subtotal_amount ?? purchase.total_amount ?? 0)}
          documentVatAmount={Number(purchase.vat_amount ?? 0)}
          documentDate={purchaseDocumentDate(purchase)}
          documentCurrency={purchase}
          onSubmit={async (payload) => {
            const result = await recordPurchasePaymentAction({
              purchaseId: purchase.id,
              invoiceNumber: purchase.invoice_number,
              supplierId: purchase.supplier_id,
              amount: payload.amount,
              accountId: payload.accountId,
              method: payload.method,
              notes: payload.notes,
              paymentDate: payload.paymentDate,
              currentPaid: purchase.paid_amount,
              totalAmount: purchase.total_amount,
              currentDebt: purchase.debt_amount,
              treasurySplits: payload.treasurySplits,
            });
            if (result.success) void reload();
            return result;
          }}
        />
      ) : null}
      <TypeToConfirmDialog
        open={voiding}
        onOpenChange={setVoiding}
        confirmText={purchase.invoice_number || purchase.id}
        consequences={[t("purchases.engine.voidConsequence")]}
        labels={{
          title: t("purchases.engine.voidTitle"),
          description: t("common.voidConfirmMessage"),
          instruction: t("sales.engine.void.instruction"),
          copy: t("sales.engine.void.copy"),
          cancel: t("common.cancel"),
          confirm: t("common.void"),
          working: t("sales.engine.void.working"),
          audit: t("sales.engine.void.audit"),
        }}
        onConfirm={async () => {
          const result = await voidPurchaseAction(purchase.id);
          if (!result.success) {
            toast(t("common.error"), result.error, "error");
            return;
          }
          toast(t("common.voidSuccessRestore"), undefined, "success");
          await reload();
          close();
          router.replace(pathname);
        }}
      />
      <WarehouseResendModal
        isOpen={!!warehouseSend.resendTarget}
        documentLabel={warehouseSend.resendTarget?.documentLabel || t("purchases.invoiceNo")}
        documentNumber={warehouseSend.resendTarget?.documentNumber || "-"}
        onCancel={() => warehouseSend.setResendTarget(null)}
        onConfirm={warehouseSend.confirmResend}
        loading={!!warehouseSend.sendingId}
      />
      <DeliveryTimeModal
        isOpen={!!warehouseSend.deliveryTarget}
        documentLabel={warehouseSend.deliveryTarget?.documentLabel || t("purchases.invoiceNo")}
        documentNumber={warehouseSend.deliveryTarget?.documentNumber || "-"}
        onCancel={warehouseSend.cancelDelivery}
        onConfirm={(iso) => void warehouseSend.confirmDelivery(iso)}
        loading={!!warehouseSend.sendingId}
      />
      <ToastMessage message={warehouseSend.toastMessage} variant={warehouseSend.toastVariant} />
      {dateChange.dialog}
      {/* Print templates go to the page root, outside the side panel, so the print styles apply. */}
      {printData ? createPortal(<div className="print-area"><PurchasePrintTemplate purchase={printData} /></div>, document.body) : null}
      {warehouseSend.printSlip ? createPortal(<div className="print-area"><WarehouseSlipPrintTemplate slip={warehouseSend.printSlip} /></div>, document.body) : null}
    </>
  );
}
