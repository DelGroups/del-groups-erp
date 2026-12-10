"use client";

import PageLayout from "@/components/layout/PageLayout";
import React, { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import {
  createAccountAction,
  deleteAccountAction,
  fetchAccountLedgerBalancesAction,
  updateAccountAction,
} from "@/lib/actions/finance";
import type { AccountLedgerBalance } from "@/lib/finance/unifiedLedger";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import ToastMessage from "@/components/ui/ToastMessage";
import ConfirmDeleteModal from "@/components/ui/ConfirmDeleteModal";
import { useToast } from "@/hooks/useToast";
import { ArrowLeftRight, List as ListIcon, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { AccountCurrencyField } from "./currency/AccountCurrencyField";
import { CashTransferHeaderActions, CashTransferLauncher } from "./cashTransfers/CashTransferLauncher";
import { useCashTransfersFlag } from "./cashTransfers/CashTransfersFlag";
import { LookupScope } from "@/components/lookups";
import { AccountStatement } from "./currency/AccountStatement";
import { OpeningRateField } from "./currency/RateInput";
import { Chip, Dialog, useUiStandard } from "@/design-system/components";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { TableRowActionsMenu } from "@/components/ui/table-row-actions-menu";
import { formatMoney } from "@/lib/dates/localeDate";

const EMPTY_FORM = { code: "", name: "", type: "Kassa", balance: "0.00", currency: "AZN" };

/** An account's balance in AZN for the totals; 0 when its currency has no rate (CUR-1). */
const aznOf = (a: AccountLedgerBalance) => (a.balance_azn === undefined ? a.ledger_balance : (a.balance_azn ?? 0));

export default function CashBankPage() {
  const { t, locale } = useI18n();
  // UI_STANDARD (UI-6): the accounts list on the grid; the old table stays with the flag off.
  const standard = useUiStandard();
  const [accounts, setAccounts] = useState<AccountLedgerBalance[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountLedgerBalance | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AccountLedgerBalance | null>(null);
  const [deleting, setDeleting] = useState(false);
  // TR-1: the transfer dialog (null = closed; id = the source chosen from a row, null id = none).
  const [transferFrom, setTransferFrom] = useState<{ id: string | null } | null>(null);
  const transfersOn = useCashTransfersFlag();
  // CUR-1 (MULTI_CURRENCY): accounts in their own currency.
  const multiCurrency = useMultiCurrency();
  // CUR-2: the movements of one account, and the rate of a new foreign account's opening balance.
  const [statementOf, setStatementOf] = useState<AccountLedgerBalance | null>(null);
  const [openingRate, setOpeningRate] = useState<number | null>(null);

  const [formData, setFormData] = useState(EMPTY_FORM);
  const foreign = multiCurrency && formData.currency !== "AZN";
  const currencyLocked = editingAccount?.has_movements === true;
  const aznText = (a: AccountLedgerBalance) => (a.balance_azn === null ? t("currency.account.noRate") : formatMoney(aznOf(a), locale));
  const { can } = useAuth();
  const canManageFinance = can("can_manage_finance");
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();

  const fetchData = useCallback(async () => {
    setLoading(true);
    const result = await fetchAccountLedgerBalancesAction();
    if (!result.success || !result.data) {
      showError((!result.success && result.error) || t("common.error"));
      setAccounts([]);
    } else {
      setAccounts(result.data.accounts);
    }
    setLoading(false);
  }, [showError, t]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageFinance) {
      showError(t("cashBank.noPermission"));
      return;
    }

    if (editingAccount) {
      const result = await updateAccountAction({
        accountId: editingAccount.account_id,
        code: formData.code,
        name: formData.name,
        type: formData.type,
        ...(multiCurrency && !currencyLocked ? { currency: formData.currency } : {}),
      });
      if (!result.success) {
        showError(t("common.errorOccurred", { message: formatRpcError(result.error, t) }));
        return;
      }
      setIsModalOpen(false);
      setEditingAccount(null);
      setFormData(EMPTY_FORM);
      showSuccess(t("cashBank.updateSuccess"));
      void fetchData();
      return;
    }

    const result = await createAccountAction({
      code: formData.code,
      name: formData.name,
      type: formData.type,
      balance: parseFloat(formData.balance) || 0,
      currency: formData.currency,
      rate: foreign ? openingRate : null,
    });

    if (!result.success) {
      showError(t("common.errorOccurred", { message: formatRpcError(result.error, t) }));
      return;
    }

    setIsModalOpen(false);
    setFormData(EMPTY_FORM);
    void fetchData();
  };

  const openEditAccount = (account: AccountLedgerBalance) => {
    setEditingAccount(account);
    setFormData({
      code: account.code,
      name: account.name,
      type: account.type,
      balance: account.ledger_balance.toFixed(2),
      currency: account.currency ?? "AZN",
    });
    setIsModalOpen(true);
  };

  const openCreateAccount = () => {
    setEditingAccount(null);
    setFormData(EMPTY_FORM);
    setIsModalOpen(true);
  };

  const handleDeleteAccount = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const result = await deleteAccountAction(deleteTarget.account_id);
    setDeleting(false);
    if (!result.success) {
      showError(t("common.errorOccurred", { message: formatRpcError(result.error, t) }));
      return;
    }
    setDeleteTarget(null);
    showSuccess(t("cashBank.deleteSuccess"));
    void fetchData();
  };

  const totalCashBalance = accounts
    .filter((a) => a.type === "Kassa")
    .reduce((sum, a) => sum + aznOf(a), 0);

  const totalBankBalance = accounts
    .filter((a) => a.type === "Bank")
    .reduce((sum, a) => sum + aznOf(a), 0);

  return (
    <PageLayout>
      <header className="flex items-center justify-between border-b border-app app-glass px-6 py-4">
        <div>
          <h2 className="text-xl font-bold text-app">{t("cashBank.pageTitle")}</h2>
          <p className="text-sm text-app-muted">{t("cashBank.pageDescription")}</p>
        </div>
        <div className="flex items-center gap-2">
          <CashTransferHeaderActions onOpen={() => setTransferFrom({ id: null })} />
          <button
            onClick={openCreateAccount}
            disabled={!canManageFinance}
            className="btn-primary disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>{t("cashBank.createButton")}</span>
          </button>
        </div>
      </header>
      <CashTransferLauncher
        open={transferFrom !== null}
        fromId={transferFrom?.id ?? null}
        accounts={accounts.map((a) => ({ id: a.account_id, name: a.name, balance: a.ledger_balance, currency: a.currency }))}
        onClose={() => setTransferFrom(null)}
        onDone={() => {
          setTransferFrom(null);
          void fetchData();
        }}
      />

      <main className="app-page-content flex-1 space-y-4">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="app-card app-card-elevated p-5">
            <span className="text-xs font-semibold uppercase text-app-muted">
              {t("cashBank.totalCash")}
            </span>
            <div className="mt-1 text-2xl font-bold text-emerald-600">
              {totalCashBalance.toFixed(2)} AZN
            </div>
          </div>
          <div className="app-card app-card-elevated p-5">
            <span className="text-xs font-semibold uppercase text-app-muted">
              {t("cashBank.totalBank")}
            </span>
            <div className="mt-1 text-2xl font-bold text-app-accent">
              {totalBankBalance.toFixed(2)} AZN
            </div>
          </div>
          <div className="app-card app-card-elevated p-5">
            <span className="text-xs font-semibold uppercase text-app-muted">
              {t("cashBank.totalFinance")}
            </span>
            <div className="mt-1 text-2xl font-bold text-app">
              {(totalCashBalance + totalBankBalance).toFixed(2)} AZN
            </div>
          </div>
        </div>

        <div className="app-table-wrap">
          <div className="flex items-center justify-between border-b border-app bg-app-card-hover p-4">
            <h3 className="font-bold text-app">{t("cashBank.listTitle")}</h3>
            <button
              onClick={() => void fetchData()}
              className="rounded-lg p-1.5 text-app-muted hover:bg-app-card-hover"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>

          {standard ? (
            <StandardGrid<AccountLedgerBalance>
              id="cash-bank-accounts"
              label={t("cashBank.listTitle")}
              rows={accounts}
              rowKey={(a) => a.account_id}
              loading={loading}
              empty={t("cashBank.emptyAccounts")}
              columns={[
                { key: "code", header: t("common.code"), type: "code", cell: (a) => <span className="ds-mono">{a.code}</span>, sortValue: (a) => a.code },
                { key: "name", header: t("cashBank.accountName"), cell: (a) => a.name, className: "font-semibold", sortValue: (a) => a.name },
                { key: "type", header: t("common.type"), type: "status", samples: ["Kassa", "Bank"], cell: (a) => <Chip tone={a.type === "Kassa" ? "success" : "info"}>{a.type}</Chip>, sortValue: (a) => a.type },
                { key: "balance", header: t("cashBank.currentBalance"), type: "money", className: "font-semibold", cell: (a) => formatMoney(a.ledger_balance, locale, { currency: a.currency ?? "AZN" }), sortValue: (a) => a.ledger_balance },
                ...(multiCurrency ? [{ key: "azn", header: t("currency.account.azn"), type: "money" as const, cell: aznText, sortValue: aznOf }] : []),
                { key: "income", header: t("cashBank.ledgerIncome"), type: "money", className: "ds-text-success", cell: (a) => `+${formatMoney(a.income_total, locale, { currency: null })}`, sortValue: (a) => a.income_total },
                { key: "expense", header: t("cashBank.ledgerExpense"), type: "money", className: "ds-text-danger", cell: (a) => `-${formatMoney(a.expense_total, locale, { currency: null })}`, sortValue: (a) => a.expense_total },
              ]}
              rowActions={
                canManageFinance
                  ? (a) => (
                      <TableRowActionsMenu
                        items={[
                          ...(multiCurrency ? [{ key: "statement", label: t("currency.statement.title"), icon: <ListIcon className="h-4 w-4" />, onClick: () => setStatementOf(a) }] : []),
                          ...(transfersOn
                            ? [{ key: "transfer", label: t("cashTransfers.fromThisAccount"), icon: <ArrowLeftRight className="h-4 w-4" />, onClick: () => setTransferFrom({ id: a.account_id }) }]
                            : []),
                          { key: "edit", label: t("common.edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => openEditAccount(a) },
                          { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" />, onClick: () => setDeleteTarget(a), variant: "destructive" },
                        ]}
                      />
                    )
                  : undefined
              }
            />
          ) : loading ? (
            <div className="p-8 text-center text-sm text-app-muted">{t("common.loading")}</div>
          ) : accounts.length === 0 ? (
            <div className="p-8 text-center text-sm text-app-muted">{t("cashBank.emptyAccounts")}</div>
          ) : (
            <table className="app-table">
              <thead className="border-b border-app bg-app-card-hover text-xs uppercase text-app-muted">
                <tr>
                  <th className="px-6 py-3">{t("common.code")}</th>
                  <th className="px-6 py-3">{t("cashBank.accountName")}</th>
                  <th className="px-6 py-3">{t("common.type")}</th>
                  <th className="px-6 py-3 text-right">{t("cashBank.currentBalance")}</th>
                  <th className="px-6 py-3 text-right">{t("cashBank.ledgerIncome")}</th>
                  <th className="px-6 py-3 text-right">{t("cashBank.ledgerExpense")}</th>
                  {canManageFinance ? <th className="px-6 py-3">{t("common.actions")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.account_id} className="hover:bg-app-card-hover">
                    <td className="px-6 py-4 font-mono text-xs font-bold text-app">{a.code}</td>
                    <td className="px-6 py-4 font-semibold text-app">{a.name}</td>
                    <td className="px-6 py-4">
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                          a.type === "Kassa"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-blue-100 text-blue-800"
                        }`}
                      >
                        {a.type}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right font-bold text-app">
                      {a.ledger_balance.toFixed(2)} {a.currency ?? "AZN"}
                      {a.currency && a.currency !== "AZN" ? <div className="text-xs font-normal text-app-muted">{aznText(a)}</div> : null}
                    </td>
                    <td className="px-6 py-4 text-right text-emerald-600">
                      +{a.income_total.toFixed(2)}
                    </td>
                    <td className="px-6 py-4 text-right text-rose-600">
                      -{a.expense_total.toFixed(2)}
                    </td>
                    {canManageFinance ? (
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditAccount(a)}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            {t("common.edit")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(a)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t("common.delete")}
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </main>

      {isModalOpen && (
        <div className="app-modal-overlay">
          <div className="app-modal w-full max-w-md">
            <div className="app-modal-header flex items-center justify-between">
              <h3 className="font-bold text-app">
                {editingAccount ? t("cashBank.editModalTitle") : t("cashBank.addModalTitle")}
              </h3>
              <button
                onClick={() => {
                  setIsModalOpen(false);
                  setEditingAccount(null);
                }}
                className="text-app-muted hover:text-app-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreateAccount} className="space-y-4 p-6">
              <div>
                <label className="mb-1 block text-xs font-medium text-app">
                  {t("cashBank.accountCode")}
                </label>
                <input
                  type="text"
                  placeholder={t("cashBank.accountCodePlaceholder")}
                  value={formData.code}
                  onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 text-sm focus:ring-2 focus:ring-[color:var(--app-accent-ring)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-app">
                  {t("cashBank.accountNameRequired")}
                </label>
                <input
                  type="text"
                  required
                  placeholder={t("cashBank.accountNamePlaceholder")}
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 text-sm focus:ring-2 focus:ring-[color:var(--app-accent-ring)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-app">
                  {t("cashBank.typeRequired")}
                </label>
                <select
                  value={formData.type}
                  onChange={(e) => setFormData({ ...formData, type: e.target.value })}
                  className="app-input w-full text-sm focus:ring-2 focus:ring-[color:var(--app-accent-ring)]"
                >
                  <option value="Kassa">{t("cashBank.typeCash")}</option>
                  <option value="Bank">{t("cashBank.typeBank")}</option>
                </select>
              </div>
              {multiCurrency ? <AccountCurrencyField value={formData.currency} locked={currencyLocked} onChange={(currency) => setFormData({ ...formData, currency })} /> : null}
              <div>
                <label className="mb-1 block text-xs font-medium text-app">
                  {t("cashBank.initialBalance")}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={formData.balance}
                  onChange={(e) => setFormData({ ...formData, balance: e.target.value })}
                  disabled={Boolean(editingAccount)}
                  className="w-full rounded-lg border px-3 py-2 text-sm focus:ring-2 focus:ring-[color:var(--app-accent-ring)] disabled:bg-app-card-hover disabled:text-app-muted"
                />
                {editingAccount ? (
                  <p className="mt-1 text-[11px] text-app-muted">{t("cashBank.balanceEditHint")}</p>
                ) : foreign ? (
                  <p className="mt-1 text-xs text-app-muted">{t("currency.account.openingIn", { currency: formData.currency })}</p>
                ) : null}
              </div>
              {foreign && !editingAccount ? (
                <LookupScope>
                  <OpeningRateField currency={formData.currency} amount={parseFloat(formData.balance) || 0} rate={openingRate} onRate={setOpeningRate} />
                </LookupScope>
              ) : null}
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="rounded-lg border px-4 py-2 text-xs font-semibold text-app"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={!canManageFinance}
                  className="rounded-lg bg-[image:var(--app-gradient)] px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {t("common.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {statementOf ? (
        <LookupScope>
          <Dialog open onOpenChange={(next) => (next ? undefined : setStatementOf(null))} size="lg" title={`${t("currency.statement.title")}: ${statementOf.name}`} labels={{ close: t("common.close") }}>
            <AccountStatement accountId={statementOf.account_id} />
          </Dialog>
        </LookupScope>
      ) : null}
      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        itemName={deleteTarget?.name}
        loading={deleting}
        onConfirm={() => void handleDeleteAccount()}
        onCancel={() => setDeleteTarget(null)}
      />
      <ToastMessage message={toastMessage} variant={toastVariant} />
    </PageLayout>
  );
}
