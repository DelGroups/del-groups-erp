"use client";

import React, { useId, useState } from "react";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, CalendarClock, PencilLine, Plus, Trash2 } from "lucide-react";
import { relabelKeys } from "@/lib/ui/relabelKeys";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { UnifiedScope } from "@/components/ui/UnifiedText";
import { useSentenceLabels } from "@/components/ui/useSentenceLabels";
import { arrangeDocumentActions } from "@/lib/documents/arrangeActions";
import { useUnifiedText } from "@/components/ui/UnifiedText";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import { TypeToConfirmDialog, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { DATE_CHANGE_ACTION_KEY, useDocumentDateChange } from "@/components/documents/DocumentDateChange";
import PaymentFormModal from "@/components/payments/PaymentFormModal";
import { useI18n } from "@/i18n/I18nProvider";
import { createAccountAction, deleteAccountAction, fetchAccountLedgerBalancesAction, fetchUnifiedLedgerAction, updateAccountAction } from "@/lib/actions/finance";
import { formatMoney } from "@/lib/dates/localeDate";
import { bakuIsoDate } from "@/lib/documents/dateChange";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { fetchPartnerPayments } from "@/lib/payments/fetchPayments";
import type { UnifiedLedgerTransaction } from "@/lib/finance/unifiedLedger";
import { EngineScreen, FormView, invalidateModel, RecordPanel, useFormatter, ViewToastScope, type FormAction, type RowActionSpec } from "@/views";
import {
  accountKpis,
  accountsDefinition,
  ACCOUNTS_VIEW_KEY,
  ledgerDefinition,
  ledgerKpis,
  LEDGER_VIEW_KEY,
  paymentKpis,
  paymentsDefinition,
  PAYMENTS_VIEW_KEY,
  type AccountRecord,
  type LedgerRecord,
} from "../views/accounting";
import { CashTransferHeaderActions, CashTransferLauncher } from "./cashTransfers/CashTransferLauncher";
import { useCashTransfersFlag } from "./cashTransfers/CashTransfersFlag";
import UnifiedLedgerRowActions from "./UnifiedLedgerRowActions";
import { AccountCurrencyField } from "./currency/AccountCurrencyField";
import { AccountStatement } from "./currency/AccountStatement";
import { OpeningRateField } from "./currency/RateInput";

type Row = Record<string, unknown>;
const fetchLedger = async () => {
  const r = await fetchUnifiedLedgerAction();
  if (!r.success || !r.data) throw new Error(r.success ? "" : r.error);
  return r.data.transactions as unknown as Row[];
};
const LEDGER = ledgerDefinition({ fetchAll: fetchLedger });
const accountFetchers = {
  fetchAll: async () => {
    const r = await fetchAccountLedgerBalancesAction();
    if (!r.success || !r.data) throw new Error(r.success ? "" : r.error);
    return r.data.accounts as unknown as Row[];
  },
};
const ACCOUNTS = accountsDefinition(accountFetchers);
/** CUR-1 (MULTI_CURRENCY). */
const ACCOUNTS_MULTI = accountsDefinition(accountFetchers, true);
/** UI_UNIFIED: the labels in sentence case. */
const ACCOUNT_LABELS = Object.fromEntries(["accountCode", "accountName", "currentBalance", "typeCash", "typeBank"].map((key) => [`cashBank.${key}`, `financeUi.${key}`]));
const ACCOUNTS_UNIFIED = relabelKeys(ACCOUNTS, ACCOUNT_LABELS);
const ACCOUNTS_MULTI_UNIFIED = relabelKeys(ACCOUNTS_MULTI, ACCOUNT_LABELS);
const accountsView = (multiCurrency: boolean, unified: boolean) => (multiCurrency ? (unified ? ACCOUNTS_MULTI_UNIFIED : ACCOUNTS_MULTI) : unified ? ACCOUNTS_UNIFIED : ACCOUNTS);
const PAYMENTS = paymentsDefinition({ fetchAll: async () => (await fetchPartnerPayments()) as unknown as Row[] });

// ── Finance ledger ───────────────────────────────────────────────────────────

/** The unified finance ledger on the view engine (new UI). */
export function FinanceLedgerScreen() {
  const sentence = useSentenceLabels();
  const unified = useUiUnified();
  const tt = useUnifiedText();
  return (
    <EngineScreen
      definition={LEDGER}
      title={tt("finance.title")}
      figuresKey={unified ? "finance-ledger-figures-open" : undefined}
      kpis={(records, fmt, ctx) => sentence(ledgerKpis(records, fmt, ctx.now))}
      recordTitle={(r) => `${r.category} · ${r.transaction_date}`}
      // UI-5: the classic ledger row menu itself (view, edit, print receipt, delete, with its rules).
      renderRowActions={(r) => <LedgerRowMenu record={r} />}
      renderRecord={(r) => <LedgerRecordView record={r} />}
    />
  );
}

/** The classic ledger row menu in a list row (UI-5), on the raw row the list read. */
function LedgerRowMenu({ record }: { record: LedgerRecord }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const { can } = useAuth();
  const { toast } = useToast();
  const canManage = can("can_manage_finance") || can("can_manage_expenses");
  const raw = (client.getQueryData(["views", LEDGER_VIEW_KEY, "rows"]) as UnifiedLedgerTransaction[] | undefined)?.find((x) => x.id === record.id);
  if (!raw) return null;
  return (
    <UnifiedLedgerRowActions
      transaction={raw}
      canManage={canManage}
      onChanged={() => void invalidateModel(client, LEDGER_VIEW_KEY)}
      onError={(message) => toast(t("common.error"), message, "error")}
      onSuccess={(message) => toast(message, undefined, "success")}
    />
  );
}

function LedgerRecordView({ record }: { record: LedgerRecord }) {
  const { t } = useI18n();
  const fmt = useFormatter();
  const client = useQueryClient();
  const { can } = useAuth();
  const { toast } = useToast();
  // The classic row menu (view, edit, print receipt, delete), with its own rules: lines that
  // belong to sales, purchases, production, expenses or payroll are changed there, not here.
  const canManage = can("can_manage_finance") || can("can_manage_expenses");
  const raw = (client.getQueryData(["views", LEDGER_VIEW_KEY, "rows"]) as UnifiedLedgerTransaction[] | undefined)?.find((x) => x.id === record.id);
  return (
    <div className="flex flex-col gap-3">
      {raw ? (
        <div className="flex items-center justify-end gap-2">
          <span className="ds-muted text-[length:var(--ds-text-xs)]">{t("common.actions")}</span>
          <UnifiedLedgerRowActions
            transaction={raw}
            canManage={canManage}
            onChanged={() => void invalidateModel(client, LEDGER_VIEW_KEY)}
            onError={(message) => toast(t("common.error"), message, "error")}
            onSuccess={(message) => toast(message, undefined, "success")}
          />
        </div>
      ) : null}
      <UnifiedScope><FormView definition={LEDGER} record={record} canWrite={false} fmt={fmt} /></UnifiedScope>
    </div>
  );
}

// ── Cash and bank accounts ───────────────────────────────────────────────────

type AccountForm = { id: string | null; code: string; name: string; type: string; balance: string; currency: string; locked: boolean };

/** Cash registers and bank accounts on the view engine (new UI). */
export function CashBankScreen() {
  // Its toasts and side panels sit next to <EngineScreen>, so the screen brings its own toast scope (FIX-1).
  return (
    <ViewToastScope>
      <CashBankScreenBody />
    </ViewToastScope>
  );
}

function CashBankScreenBody() {
  const sentence = useSentenceLabels();
  const unified = useUiUnified();
  const { t } = useI18n();
  const tt = useUnifiedText();
  const { can } = useAuth();
  const [form, setForm] = useState<AccountForm | null>(null);
  const canManage = can("can_manage_finance");
  const multiCurrency = useMultiCurrency();
  const client = useQueryClient();
  // CASH_TRANSFERS (TR-1): the "Köçürmə" button, and "from this account" on each account.
  const transfersOn = useCashTransfersFlag() && canManage;
  const [transfer, setTransfer] = useState<{ from: string | null } | null>(null);
  const accounts = useQuery({ queryKey: ["views", ACCOUNTS_VIEW_KEY, "rows"], queryFn: accountFetchers.fetchAll, enabled: transfer !== null });
  return (
    <>
      <EngineScreen
        definition={accountsView(multiCurrency, unified)}
        title={tt("cashBank.pageTitle")}
        figuresKey={unified ? "accounts-figures-open" : undefined}
        kpis={(records, fmt) => sentence(accountKpis(records, fmt))}
        actions={
          <>
          <CashTransferHeaderActions onOpen={() => setTransfer({ from: null })} />
          {canManage ? (
            <button type="button" className="ds-btn ds-btn-sm ds-btn-primary" onClick={() => setForm({ id: null, code: "", name: "", type: "Kassa", balance: "0.00", currency: "AZN", locked: false })}>
              <Plus className="h-4 w-4" aria-hidden />
              {tt("cashBank.createButton")}
            </button>
          ) : null}
          </>
        }
        recordTitle={(r) => r.name}
        rowActions={(): RowActionSpec[] => [
          { key: "edit", label: t("common.edit"), icon: <PencilLine className="h-4 w-4" />, hidden: !canManage },
          { key: "transfer", label: t("cashTransfers.fromThisAccount"), icon: <ArrowLeftRight className="h-4 w-4" />, hidden: !transfersOn },
          { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" />, destructive: true, hidden: !canManage },
        ]}
        renderRecord={(r, { close }) => (
          <AccountRecordView
            record={r}
            canManage={canManage}
            onEdit={() => {
              close();
              setForm({ id: r.id, code: r.code, name: r.name, type: r.type, balance: r.balance.toFixed(2), currency: r.currency, locked: r.has_movements });
            }}
            onDeleted={close}
            onTransfer={
              transfersOn
                ? () => {
                    close();
                    setTransfer({ from: r.id });
                  }
                : undefined
            }
          />
        )}
      />
      <AccountFormPanel form={form} onClose={() => setForm(null)} />
      <CashTransferLauncher
        open={transfer !== null}
        fromId={transfer?.from ?? null}
        accounts={((accounts.data ?? []) as Row[]).map(ACCOUNTS.model.toRecord).map((a) => ({ id: a.id, name: a.name, balance: a.balance, currency: a.currency }))}
        onClose={() => setTransfer(null)}
        onDone={() => {
          setTransfer(null);
          void invalidateModel(client, ACCOUNTS_VIEW_KEY);
        }}
      />
    </>
  );
}

function AccountRecordView({ record, canManage, onEdit, onDeleted, onTransfer }: { record: AccountRecord; canManage: boolean; onEdit: () => void; onDeleted: () => void; /** CASH_TRANSFERS on: "from this account". */ onTransfer?: () => void }) {
  const unified = useUiUnified();
  const { t } = useI18n();
  const fmt = useFormatter();
  const client = useQueryClient();
  const { toast } = useToast();
  const [deleting, setDeleting] = useState(false);
  const multiCurrency = useMultiCurrency();
  const actions: FormAction[] = canManage
    ? [
        { key: "edit", label: t("common.edit"), primary: true, icon: <PencilLine className="h-4 w-4" aria-hidden />, onClick: onEdit },
        ...(onTransfer ? [{ key: "transfer", label: t("cashTransfers.fromThisAccount"), icon: <ArrowLeftRight className="h-4 w-4" aria-hidden />, onClick: onTransfer }] : []),
        { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" aria-hidden />, onClick: () => setDeleting(true) },
      ]
    : [];
  return (
    <>
      <UnifiedScope><FormView definition={accountsView(multiCurrency, unified)} record={record} canWrite={false} fmt={fmt} actions={unified ? arrangeDocumentActions(actions, { last: ["delete"] }) : actions} /></UnifiedScope>
      {multiCurrency ? (
        <section className="mt-4 flex flex-col gap-2" aria-label={t("currency.statement.title")}>
          <h2 className="text-[length:var(--ds-text-md)] font-semibold">{t("currency.statement.title")}</h2>
          <AccountStatement accountId={record.id} />
        </section>
      ) : null}
      <TypeToConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        confirmText={record.name}
        labels={{
          title: t("common.delete"),
          description: t("accounting.engine.deleteAccount"),
          instruction: t("accounting.engine.typeName"),
          copy: t("sales.engine.void.copy"),
          cancel: t("common.cancel"),
          confirm: t("common.delete"),
          working: t("common.loading"),
          audit: t("accounting.engine.deleteAudit"),
        }}
        onConfirm={async () => {
          const result = await deleteAccountAction(record.id);
          if (!result.success) {
            toast(t("common.error"), t("common.errorOccurred", { message: formatRpcError(result.error, t) }), "error");
            return;
          }
          toast(t("cashBank.deleteSuccess"), undefined, "success");
          await invalidateModel(client, ACCOUNTS_VIEW_KEY);
          onDeleted();
        }}
      />
    </>
  );
}

/**
 * New or edited account (the classic dialog is written inside its page): code, name, type and,
 * for a new account, the opening balance. Saved with the same server actions.
 */
function AccountFormPanel({ form, onClose }: { form: AccountForm | null; onClose: () => void }) {
  const { t } = useI18n();
  const tt = useUnifiedText();
  const client = useQueryClient();
  const { toast } = useToast();
  const [values, setValues] = useState<AccountForm | null>(form);
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState<AccountForm | null>(form);
  const multiCurrency = useMultiCurrency();
  const [openingRate, setOpeningRate] = useState<number | null>(null);
  if (form !== shown) {
    // A new form was opened: start from its values.
    setShown(form);
    setValues(form);
  }
  const base = useId();
  if (!values) return <RecordPanel open={false} onClose={onClose} title="" closeLabel={t("common.close")}>{null}</RecordPanel>;
  // CUR-2: an opening balance posts in AZN, so a foreign-currency one asks for its rate.
  const foreign = multiCurrency && values.currency !== "AZN";
  const set = (patch: Partial<AccountForm>) => setValues((v) => (v ? { ...v, ...patch } : v));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const result = values.id
      ? await updateAccountAction({ accountId: values.id, code: values.code, name: values.name, type: values.type, ...(multiCurrency && !values.locked ? { currency: values.currency } : {}) })
      : await createAccountAction({ code: values.code, name: values.name, type: values.type, balance: parseFloat(values.balance) || 0, currency: values.currency, rate: foreign ? openingRate : null });
    setSaving(false);
    if (!result.success) {
      toast(t("common.error"), t("common.errorOccurred", { message: formatRpcError(result.error, t) }), "error");
      return;
    }
    if (values.id) toast(t("cashBank.updateSuccess"), undefined, "success");
    await invalidateModel(client, ACCOUNTS_VIEW_KEY);
    onClose();
  };
  return (
    <RecordPanel open onClose={onClose} title={values.id ? t("cashBank.editModalTitle") : tt("cashBank.addModalTitle")} closeLabel={t("common.close")}>
      <form onSubmit={submit} className="ds-sentence-case ds-card ds-card-pad flex max-w-xl flex-col gap-4">
        <label className="flex flex-col gap-1" htmlFor={`${base}-code`}>
          <span className="ds-label">{tt("cashBank.accountCode")}</span>
          <input id={`${base}-code`} className="ds-input" value={values.code} placeholder={t("cashBank.accountCodePlaceholder")} onChange={(e) => set({ code: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${base}-name`}>
          <span className="ds-label">{tt("cashBank.accountNameRequired")}</span>
          <input id={`${base}-name`} className="ds-input" required value={values.name} placeholder={t("cashBank.accountNamePlaceholder")} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${base}-type`}>
          <span className="ds-label">{t("cashBank.typeRequired")}</span>
          <UnifiedControl>
            <select id={`${base}-type`} className="ds-input" value={values.type} onChange={(e) => set({ type: e.target.value })}>
              <option value="Kassa">{tt("cashBank.typeCash")}</option>
              <option value="Bank">{tt("cashBank.typeBank")}</option>
            </select>
          </UnifiedControl>
        </label>
        {multiCurrency ? <AccountCurrencyField value={values.currency} locked={values.locked} onChange={(currency) => set({ currency })} /> : null}
        <label className="flex flex-col gap-1" htmlFor={`${base}-balance`}>
          <span className="ds-label">{tt("cashBank.initialBalance", { currency: foreign ? values.currency : t("common.currency") })}</span>
          <input id={`${base}-balance`} className="ds-input" type="number" step="0.01" value={values.balance} disabled={!!values.id} onChange={(e) => set({ balance: e.target.value })} />
          {values.id ? <span className="ds-muted text-[length:var(--ds-text-xs)]">{t("cashBank.balanceEditHint")}</span> : foreign ? <span className="ds-muted text-[length:var(--ds-text-xs)]">{t("currency.account.openingIn", { currency: values.currency })}</span> : null}
        </label>
        {foreign && !values.id ? <OpeningRateField currency={values.currency} amount={parseFloat(values.balance) || 0} rate={openingRate} onRate={setOpeningRate} /> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className="ds-btn ds-btn-sm ds-btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="ds-btn ds-btn-sm ds-btn-primary" disabled={saving}>
            {t("common.save")}
          </button>
        </div>
      </form>
    </RecordPanel>
  );
}

// ── Partner payments ─────────────────────────────────────────────────────────

/** Partner payments on the view engine. */
export function PaymentsScreen() {
  const unified = useUiUnified();
  const { t } = useI18n();
  const { can } = useAuth();
  const client = useQueryClient();
  const [creating, setCreating] = useState(false);
  const fmt = useFormatter();
  // DOC_DATE_CHANGE (DATE-2): admins change a payment's date in place.
  const dateChange = useDocumentDateChange(() => void invalidateModel(client, PAYMENTS_VIEW_KEY));
  return (
    <>
      <EngineScreen
        definition={PAYMENTS}
        title={t("payments.pageTitle")}
        figuresKey={unified ? "payments-figures-open" : undefined}
        kpis={(records, f, ctx) => paymentKpis(records, f, ctx.now)}
        actions={
          can("can_manage_finance") ? (
            <button type="button" className="ds-btn ds-btn-sm ds-btn-primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              {t("payments.newPayment")}
            </button>
          ) : null
        }
        recordTitle={(r) => r.partner_name}
        rowActions={dateChange.allowed ? (): RowActionSpec[] => [{ key: DATE_CHANGE_ACTION_KEY, label: t("dateChange.action"), icon: <CalendarClock className="h-4 w-4" /> }] : undefined}
        renderRecord={(r) => (
          <UnifiedScope>
            <FormView
              definition={PAYMENTS}
              record={r}
              canWrite={false}
              fmt={fmt}
              actions={dateChange.formActions(true, { type: "partner_payment", id: r.id, label: `${r.partner_name} · ${formatMoney(r.amount, fmt.locale)}`, date: r.payment_date ? bakuIsoDate(r.payment_date) : null })}
            />
          </UnifiedScope>
        )}
      />
      {dateChange.dialog}
      <PaymentFormModal open={creating} onClose={() => setCreating(false)} onSaved={() => void invalidateModel(client, PAYMENTS_VIEW_KEY)} />
    </>
  );
}
