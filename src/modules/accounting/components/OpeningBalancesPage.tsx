"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import PageLayout from "@/components/layout/PageLayout";
import PageHeader from "@/components/ui/page-header";
import { Landmark, Plus, Save, Users, Truck } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import { useI18n } from "@/i18n/I18nProvider";
import { useToast } from "@/hooks/useToast";
import ToastMessage from "@/components/ui/ToastMessage";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { cn } from "@/lib/cn";
import { useUiStandard } from "@/design-system/components";
import { LookupScope } from "@/components/lookups";
import { OpeningRateField } from "./currency/RateInput";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { formatMoney } from "@/lib/dates/localeDate";
import {
  createInitialAccountAction,
  fetchSetupAccountsAction,
  saveInitialBalancesAction,
  type AccountSetupRow,
} from "@/lib/actions/initialSetup";
import {
  fetchCustomerOpeningBalancesAction,
  setCustomerOpeningBalanceAction,
  type CustomerOpeningBalanceRow,
} from "@/lib/actions/customerAr";
import {
  fetchSupplierOpeningBalancesAction,
  setSupplierOpeningBalanceAction,
  type SupplierOpeningBalanceRow,
} from "../actions/supplierAp";

type TabId = "cash-bank" | "customers" | "suppliers";

function PartnerBalanceTable<T extends { id: string; code: string; name: string; balance: number; opening_balance: number }>({
  kind,
  rows,
  loading,
  onSave,
}: {
  kind: "customer" | "supplier";
  rows: T[];
  loading: boolean;
  onSave: (id: string, value: number) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  // UI_STANDARD (UI-6): the partner balances on the grid (amount input in the row, Save in the
  // pinned actions column); the old table with the flag off.
  const standard = useUiStandard();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const labels =
    kind === "customer"
      ? { code: t("finance.openingBalances.customerCode"), name: t("finance.openingBalances.customerName"), empty: t("finance.openingBalances.noCustomers") }
      : { code: t("finance.openingBalances.supplierCode"), name: t("finance.openingBalances.supplierName"), empty: t("finance.openingBalances.noSuppliers") };

  useEffect(() => {
    const next: Record<string, string> = {};
    rows.forEach((row) => {
      next[row.id] = String(row.opening_balance);
    });
    setDrafts(next);
  }, [rows]);

  if (standard) {
    const saveRow = async (row: T, draft: string) => {
      setSavingId(row.id);
      await onSave(row.id, Number(draft) || 0);
      setSavingId(null);
    };
    return (
      <StandardGrid<T>
        id="finance-opening-balances-partners"
        label={t("finance.openingBalances.openingBalanceCol")}
        rows={rows}
        rowKey={(r) => r.id}
        loading={loading}
        empty={labels.empty}
        actionsWidth={112}
        columns={[
          { key: "code", header: labels.code, type: "code", cell: (r) => <span className="ds-mono">{r.code || "—"}</span>, sortValue: (r) => r.code },
          { key: "name", header: labels.name, className: "font-medium", cell: (r) => r.name, sortValue: (r) => r.name },
          { key: "balance", header: t("finance.openingBalances.currentBalance"), type: "money", className: "ds-muted", cell: (r) => formatMoney(r.balance, locale), sortValue: (r) => r.balance },
          {
            key: "opening",
            header: t("finance.openingBalances.openingBalanceCol"),
            type: "money",
            width: 152,
            cell: (r) => (
              <input
                type="number"
                min="0"
                step="0.01"
                aria-label={`${t("finance.openingBalances.openingBalanceCol")}: ${r.name}`}
                value={drafts[r.id] ?? String(r.opening_balance)}
                onChange={(event) => setDrafts((prev) => ({ ...prev, [r.id]: event.target.value }))}
                className="ds-input ds-w-sm h-[var(--ds-control-h-sm)] text-end tabular-nums"
              />
            ),
            sortValue: (r) => r.opening_balance,
          },
        ]}
        rowActions={(r) => {
          const draft = drafts[r.id] ?? String(r.opening_balance);
          const dirty = Number(draft) !== r.opening_balance;
          return (
            <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm" disabled={!dirty || savingId === r.id} onClick={() => void saveRow(r, draft)}>
              <Save className="h-3.5 w-3.5" aria-hidden />
              {savingId === r.id ? t("common.saving") : t("common.save")}
            </button>
          );
        }}
      />
    );
  }

  if (loading) {
    return <p className="p-4 text-xs text-app-muted">{t("common.loading")}</p>;
  }

  return (
    <div className="app-table-wrap">
      <table className="app-table text-xs">
        <thead>
          <tr>
            <th className="px-3 py-2 text-left">{labels.code}</th>
            <th className="px-3 py-2 text-left">{labels.name}</th>
            <th className="px-3 py-2 text-right">{t("finance.openingBalances.currentBalance")}</th>
            <th className="px-3 py-2 text-right">{t("finance.openingBalances.openingBalanceCol")}</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const draft = drafts[row.id] ?? String(row.opening_balance);
            const dirty = Number(draft) !== row.opening_balance;
            return (
              <tr key={row.id} className="border-t border-app">
                <td className="px-3 py-2 font-mono">{row.code || "—"}</td>
                <td className="px-3 py-2 font-medium text-app">{row.name}</td>
                <td className="px-3 py-2 text-right font-mono text-app-muted">
                  {row.balance.toFixed(2)} AZN
                </td>
                <td className="px-3 py-2 text-right">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={draft}
                    onChange={(event) =>
                      setDrafts((prev) => ({ ...prev, [row.id]: event.target.value }))
                    }
                    className="app-input w-32 text-right text-xs"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    disabled={!dirty || savingId === row.id}
                    onClick={async () => {
                      setSavingId(row.id);
                      await onSave(row.id, Number(draft) || 0);
                      setSavingId(null);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold",
                      dirty
                        ? "border-app-accent text-app-accent hover:bg-app-accent/10"
                        : "border-app text-app-muted opacity-50"
                    )}
                  >
                    <Save className="h-3 w-3" />
                    {savingId === row.id ? t("common.saving") : t("common.save")}
                  </button>
                </td>
              </tr>
            );
          })}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={5} className="px-3 py-8 text-center text-app-muted">
                {labels.empty}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

export default function OpeningBalancesPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const canManage = can("can_manage_settings");
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();

  const [tab, setTab] = useState<TabId>("cash-bank");

  const [accounts, setAccounts] = useState<AccountSetupRow[]>([]);
  const [balances, setBalances] = useState<Record<string, string>>({});
  const [openingRates, setOpeningRates] = useState<Record<string, number | null>>({});
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [savingBalances, setSavingBalances] = useState(false);
  const [newAccount, setNewAccount] = useState({ name: "", type: "Kassa" as "Kassa" | "Bank", balance: "0" });
  const [creatingAccount, setCreatingAccount] = useState(false);

  const [customers, setCustomers] = useState<CustomerOpeningBalanceRow[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(true);

  const [suppliers, setSuppliers] = useState<SupplierOpeningBalanceRow[]>([]);
  const [loadingSuppliers, setLoadingSuppliers] = useState(true);

  const totalCashBankBalance = useMemo(
    () =>
      accounts.reduce((sum, acc) => {
        const balance = Number(balances[acc.id] ?? acc.balance) || 0;
        // A foreign-currency account counts in AZN: its book value, or the new balance at the typed rate.
        if (!acc.currency) return sum + balance;
        return sum + (balance === acc.balance ? (acc.balanceAzn ?? 0) : balance * (openingRates[acc.id] ?? 0));
      }, 0),
    [accounts, balances, openingRates]
  );

  const loadAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    const result = await fetchSetupAccountsAction();
    if (result.success && result.data) {
      setAccounts(result.data);
      const next: Record<string, string> = {};
      result.data.forEach((acc) => {
        next[acc.id] = String(acc.balance);
      });
      setBalances(next);
    }
    setLoadingAccounts(false);
  }, []);

  const loadCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    const result = await fetchCustomerOpeningBalancesAction();
    setCustomers(result.success ? result.data || [] : []);
    setLoadingCustomers(false);
  }, []);

  const loadSuppliers = useCallback(async () => {
    setLoadingSuppliers(true);
    const result = await fetchSupplierOpeningBalancesAction();
    setSuppliers(result.success ? result.data || [] : []);
    setLoadingSuppliers(false);
  }, []);

  useEffect(() => {
    void loadAccounts();
    void loadCustomers();
    void loadSuppliers();
  }, [loadAccounts, loadCustomers, loadSuppliers]);

  const handleSaveBalances = async () => {
    if (!canManage) return;
    setSavingBalances(true);
    // CUR-2: a foreign-currency account goes only when it was changed, with its rate.
    const payload = accounts.flatMap((acc) => {
      const balance = Number(balances[acc.id] ?? acc.balance) || 0;
      if (!acc.currency) return [{ accountId: acc.id, balance }];
      const rate = openingRates[acc.id];
      // No rate goes as 0, and the database says that one is needed.
      return balance === acc.balance ? [] : [{ accountId: acc.id, balance, rate: rate ?? 0 }];
    });
    const result = await saveInitialBalancesAction(payload);
    setSavingBalances(false);
    if (!result.success) {
      showError(formatRpcError(result.error, t) || t("common.error"));
      return;
    }
    showSuccess(t("initialSetup.balancesSaved", { count: result.data?.updated ?? 0 }));
    void loadAccounts();
  };

  const handleCreateAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManage) return;
    setCreatingAccount(true);
    const result = await createInitialAccountAction({
      name: newAccount.name,
      type: newAccount.type,
      balance: Number(newAccount.balance) || 0,
    });
    setCreatingAccount(false);
    if (!result.success) {
      showError(formatRpcError(result.error, t) || t("common.error"));
      return;
    }
    setNewAccount({ name: "", type: "Kassa", balance: "0" });
    void loadAccounts();
  };

  const handleSaveCustomer = async (id: string, value: number) => {
    const result = await setCustomerOpeningBalanceAction(id, value);
    if (!result.success) {
      showError(formatRpcError(result.error, t) || t("common.error"));
      return;
    }
    showSuccess(t("finance.openingBalances.saved"));
    void loadCustomers();
  };

  const handleSaveSupplier = async (id: string, value: number) => {
    const result = await setSupplierOpeningBalanceAction(id, value);
    if (!result.success) {
      showError(formatRpcError(result.error, t) || t("common.error"));
      return;
    }
    showSuccess(t("finance.openingBalances.saved"));
    void loadSuppliers();
  };

  const tabs: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: "cash-bank", label: t("finance.openingBalances.tabCashBank"), icon: <Landmark className="h-4 w-4" /> },
    { id: "customers", label: t("finance.openingBalances.tabCustomers"), icon: <Users className="h-4 w-4" /> },
    { id: "suppliers", label: t("finance.openingBalances.tabSuppliers"), icon: <Truck className="h-4 w-4" /> },
  ];

  return (
    <PageLayout>
      <PageHeader title={t("finance.openingBalances.title")} subtitle={t("finance.openingBalances.description")} />

      <div className="mb-4 flex flex-wrap gap-2">
        {tabs.map((tabItem) => (
          <button
            key={tabItem.id}
            type="button"
            onClick={() => setTab(tabItem.id)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold",
              tab === tabItem.id
                ? "border-app-accent bg-app-accent/10 text-app-accent"
                : "border-app text-app-muted hover:bg-app-card-hover"
            )}
          >
            {tabItem.icon}
            {tabItem.label}
          </button>
        ))}
      </div>

      {tab === "cash-bank" ? (
        <section className="ds-sentence-case app-card app-card-elevated p-6">
          <p className="mb-4 text-xs text-app-muted">{t("initialSetup.cashBankDesc")}</p>

          {loadingAccounts ? (
            <p className="text-xs text-app-muted">{t("common.loading")}</p>
          ) : accounts.length === 0 ? (
            <p className="mb-4 text-xs text-amber-500">{t("initialSetup.noAccounts")}</p>
          ) : (
            <div className="space-y-3">
              {accounts.map((acc) => (
                <div
                  key={acc.id}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-app bg-app-card-hover px-4 py-3"
                >
                  <div className="min-w-[140px] flex-1">
                    <p className="text-xs font-semibold text-app">{acc.name}</p>
                    <p className="text-[10px] uppercase tracking-wide text-app-muted">
                      {acc.type} · {acc.code}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      disabled={!canManage}
                      value={balances[acc.id] ?? ""}
                      onChange={(event) =>
                        setBalances((prev) => ({ ...prev, [acc.id]: event.target.value }))
                      }
                      className="app-input w-36 text-right text-sm"
                    />
                    <span className="text-xs text-app-muted">{acc.currency ?? "AZN"}</span>
                  </div>
                  {acc.currency && (Number(balances[acc.id]) || 0) !== acc.balance ? (
                    <LookupScope>
                      <OpeningRateField currency={acc.currency} amount={Number(balances[acc.id]) || 0} rate={openingRates[acc.id] ?? null} onRate={(rate) => setOpeningRates((prev) => ({ ...prev, [acc.id]: rate }))} />
                    </LookupScope>
                  ) : null}
                </div>
              ))}
              <div className="flex items-center justify-between rounded-xl border border-app bg-app-card-hover px-4 py-3">
                <span className="text-xs font-semibold text-app">
                  {t("initialSetup.totalOpeningBalance")}
                </span>
                <span className="text-sm font-bold tabular-nums text-app">
                  {totalCashBankBalance.toFixed(2)} AZN
                </span>
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={!canManage || savingBalances || accounts.length === 0}
            onClick={() => void handleSaveBalances()}
            className="btn-primary mt-4 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {savingBalances ? t("common.saving") : t("initialSetup.saveBalances")}
          </button>

          <form
            onSubmit={(event) => void handleCreateAccount(event)}
            className="mt-6 grid gap-3 border-t border-app pt-6 md:grid-cols-4"
          >
            <input
              required
              disabled={!canManage}
              placeholder={t("initialSetup.accountNamePlaceholder")}
              value={newAccount.name}
              onChange={(event) => setNewAccount((prev) => ({ ...prev, name: event.target.value }))}
              className="app-input text-xs md:col-span-2"
            />
            <UnifiedControl>
            <select
              disabled={!canManage}
              value={newAccount.type}
              onChange={(event) =>
                setNewAccount((prev) => ({ ...prev, type: event.target.value as "Kassa" | "Bank" }))
              }
              className="app-input text-xs"
            >
              <option value="Kassa">{t("initialSetup.accountTypeCash")}</option>
              <option value="Bank">{t("initialSetup.accountTypeBank")}</option>
            </select>
            </UnifiedControl>
            <div className="flex gap-2">
              <input
                type="number"
                min="0"
                step="0.01"
                disabled={!canManage}
                value={newAccount.balance}
                onChange={(event) => setNewAccount((prev) => ({ ...prev, balance: event.target.value }))}
                className="app-input px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={!canManage || creatingAccount}
                className="btn-ghost shrink-0 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("common.add")}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {tab === "customers" ? (
        <section className="ds-sentence-case app-card app-card-elevated p-6">
          <p className="mb-4 text-xs text-app-muted">{t("finance.openingBalances.customersDesc")}</p>
          <PartnerBalanceTable kind="customer" rows={customers} loading={loadingCustomers} onSave={handleSaveCustomer} />
        </section>
      ) : null}

      {tab === "suppliers" ? (
        <section className="ds-sentence-case app-card app-card-elevated p-6">
          <p className="mb-4 text-xs text-app-muted">{t("finance.openingBalances.suppliersDesc")}</p>
          <PartnerBalanceTable kind="supplier" rows={suppliers} loading={loadingSuppliers} onSave={handleSaveSupplier} />
        </section>
      ) : null}

      <ToastMessage message={toastMessage} variant={toastVariant} />
    </PageLayout>
  );
}
