"use client";

import React, { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import ExpenseCategorySelect from "@/components/finance/ExpenseCategorySelect";
import { EntityLookup } from "@/components/lookups";
import { AznEquivalent, DocumentCurrencyFields, DocumentRateField } from "@/components/invoices/DocumentCurrencyFields";
import { useDocumentCurrency } from "@/components/invoices/useDocumentCurrency";
import { exchangeRateAction } from "@/lib/actions/currencyRate";
import { documentTotalFc } from "@/lib/currency/documentCurrency";
import { accountCurrency, type SystemCurrency } from "@/lib/currency/rates";
import { useUiStandard } from "@/design-system/components";
import type { ExpenseFormOptions } from "../actions/expenses";
import {
  accountOutflow,
  aznAmounts,
  guessVatAccountId,
  roundMoney,
  splitGross,
  todayIsoDate,
  type ExpenseDocument,
  type ExpensePaymentMode,
  type ExpenseSaveInput,
} from "../lib/expenseDocuments";

const VAT_RATES = [0, 18];

interface Props {
  options: ExpenseFormOptions;
  /** A draft to edit; omitted for a new expense. */
  initial?: ExpenseDocument | null;
  saving: boolean;
  onClose: () => void;
  onSubmit: (input: ExpenseSaveInput) => void;
}

export default function ExpenseFormModal({ options, initial, saving, onClose, onSubmit }: Props) {
  const { t } = useI18n();
  const [form, setForm] = useState(() => ({
    paymentMode: (initial?.payment_mode || "company") as ExpensePaymentMode,
    employeeId: initial?.employee_id || "",
    expenseDate: initial?.expense_date || todayIsoDate(),
    categoryId: initial?.category_id || "",
    accountId: initial?.account_id || "",
    vatAccountId: initial ? initial.vat_account_id || "" : guessVatAccountId(options.accounts.filter((a) => !a.currency)),
    supplierId: initial?.supplier_id || "",
    payee: initial?.payee || "",
    referenceNo: initial?.reference_no || "",
    description: initial?.description || "",
    notes: initial?.notes || "",
    departmentId: initial?.department_id || "",
    amount: initial ? String(documentTotalFc(initial, initial.amount) ?? initial.amount) : "",
    vatRate: initial ? String(initial.vat_rate || 0) : "0",
  }));
  const [error, setError] = useState<string | null>(null);
  // UI_STANDARD (UI-2 lookups): employee, category, supplier and accounts through EntityLookup.
  const uiStandard = useUiStandard();
  // Accounts this user may pay from (role scope), plus any created here a moment ago.
  const [createdAccounts, setCreatedAccounts] = useState<{ id: string; currency: string }[]>([]);
  const accountCreated = (row: { id: string }) => setCreatedAccounts((prev) => [...prev, { id: row.id, currency: accountCurrency(row) }]);
  const allowedAccountIds = useMemo(() => [...options.accounts, ...createdAccounts].map((a) => a.id), [options.accounts, createdAccounts]);
  // The VAT deposit account is always an AZN one.
  const vatAccounts = options.accounts.filter((a) => !a.currency);
  const vatAccountIds = useMemo(
    () => [...options.accounts.filter((a) => !a.currency), ...createdAccounts.filter((a) => a.currency === "AZN")].map((a) => a.id),
    [options.accounts, createdAccounts]
  );
  const accountName = (id: string) => options.accounts.find((a) => a.id === id)?.name;

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // CUR-6 (MULTI_CURRENCY): the amount is typed in the document's currency; the books take it in AZN at its rate.
  const doc = useDocumentCurrency(form.expenseDate, undefined, initial);
  const cur = doc.currency;

  // The amount typed is what was paid (VAT included); net and VAT are derived from it.
  const totals = useMemo(() => {
    const gross = roundMoney(parseFloat(form.amount.replace(",", ".")) || 0);
    const rate = parseFloat(form.vatRate) || 0;
    const { net, vat } = splitGross(gross, rate);
    return { gross, rate, net, vat };
  }, [form.amount, form.vatRate]);

  const azn = aznAmounts(totals.gross, totals.vat, doc.factor);
  const payCurrency = (options.accounts.find((a) => a.id === form.accountId) ?? createdAccounts.find((a) => a.id === form.accountId))?.currency || "AZN";
  const needsPayRate = form.paymentMode === "company" && payCurrency !== "AZN" && payCurrency !== cur;
  const [payRate, setPayRate] = useState<{ key: string; rate: number | null } | null>(() =>
    initial?.payment_rate ? { key: `${payCurrency}|${initial.expense_date}`, rate: initial.payment_rate } : null
  );
  const payRateKey = `${payCurrency}|${form.expenseDate}`;
  const payRateKnown = payRate?.key === payRateKey ? payRate : null;
  useEffect(() => {
    if (!needsPayRate || payRateKnown) return;
    let live = true;
    const [currency, date] = payRateKey.split("|");
    void exchangeRateAction(currency, date).then((rate) => {
      if (live) setPayRate({ key: payRateKey, rate });
    });
    return () => {
      live = false;
    };
  }, [needsPayRate, payRateKnown, payRateKey]);

  const selectedAccount = options.accounts.find((a) => a.id === form.accountId);
  const byEmployee = form.paymentMode === "employee";
  // VAT paid from the ƏDV deposit account, the rest from the main account.
  const splitVat = !byEmployee && totals.vat > 0 && Boolean(form.vatAccountId);
  const vatAccount = splitVat ? options.accounts.find((a) => a.id === form.vatAccountId) : undefined;
  const mainOut = splitVat ? azn.net : azn.gross;
  const accountOut = accountOutflow({
    accountCurrency: payCurrency,
    documentCurrency: cur,
    amount: splitVat ? totals.net : totals.gross,
    azn: mainOut,
    accountRate: payRateKnown?.rate ?? null,
  });
  const overdraft =
    !byEmployee && selectedAccount && accountOut !== null ? accountOut > (selectedAccount.balance_fc ?? selectedAccount.balance) + 0.0001 : false;
  const vatOverdraft = vatAccount ? azn.vat > vatAccount.balance + 0.0001 : false;

  const submit = (action: "draft" | "submit" | "pay") => {
    const post = action === "pay";
    setError(null);
    if (!form.expenseDate) return setError(t("expenses.doc.errDate"));
    if (post && form.expenseDate > todayIsoDate()) return setError(t("expenses.doc.errFutureDate"));
    if (!form.categoryId) return setError(t("expenses.selectCategoryAlert"));
    if (byEmployee && !form.employeeId) return setError(t("expenses.doc.errEmployee"));
    if (!byEmployee && action !== "draft" && !form.accountId) {
      return setError(t("expenses.selectAccountAlert"));
    }
    if (totals.gross <= 0 || totals.net <= 0) return setError(t("expenses.invalidAmount"));
    if (doc.rateMissing || (needsPayRate && action !== "draft" && !payRateKnown?.rate)) return setError(t("currency.document.rateMissing"));
    if (splitVat && form.vatAccountId === form.accountId) return setError(t("expenses.doc.errVatAccount"));

    onSubmit({
      id: initial?.id,
      expenseDate: form.expenseDate,
      categoryId: form.categoryId,
      accountId: byEmployee ? "" : form.accountId,
      vatAccountId: splitVat ? form.vatAccountId : undefined,
      paymentMode: form.paymentMode,
      employeeId: byEmployee ? form.employeeId : undefined,
      supplierId: form.supplierId || undefined,
      payee: form.supplierId ? undefined : form.payee,
      referenceNo: form.referenceNo,
      description: form.description,
      notes: form.notes,
      departmentId: form.departmentId || undefined,
      netAmount: azn.net,
      vatRate: totals.rate,
      vatAmount: azn.vat,
      ...(doc.active && doc.rate ? { currency: cur, exchangeRate: doc.rate, totalFc: totals.gross } : {}),
      paymentRate: needsPayRate ? (payRateKnown?.rate ?? null) : null,
      post,
      submit: action === "submit",
    });
  };

  const label = "mb-1 block text-xs font-semibold text-app";
  const input = "app-input text-sm focus:ring-rose-500/40";

  return (
    <div className="app-modal-overlay">
      <div className="app-modal w-full max-w-2xl">
        <div className="app-modal-header flex items-center justify-between bg-app-card-hover">
          <h3 className="font-bold text-app">
            {initial ? t("expenses.doc.editTitle", { code: initial.code }) : t("expenses.addModalTitle")}
          </h3>
          <button type="button" onClick={onClose} className="text-app-muted hover:text-app">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(byEmployee ? "submit" : "pay");
          }}
          className="max-h-[75vh] space-y-4 overflow-y-auto p-6"
        >
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-app-card-hover p-1">
            {(["company", "employee"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => set("paymentMode", mode)}
                className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                  form.paymentMode === mode ? "bg-rose-600 text-white" : "text-app-muted hover:text-app"
                }`}
              >
                {t(mode === "company" ? "expenses.doc.modeCompany" : "expenses.doc.modeEmployee")}
              </button>
            ))}
          </div>

          {byEmployee ? (
            <div>
              <label className={label}>{t("expenses.doc.employeeRequired")}</label>
              {uiStandard ? (
                <EntityLookup
                  entity="employee"
                  value={form.employeeId}
                  selectedLabel={options.employees.find((emp) => emp.id === form.employeeId)?.name}
                  placeholder={t("expenses.doc.selectEmployee")}
                  aria-label={t("expenses.doc.employeeRequired")}
                  onChange={(id) => set("employeeId", id ?? "")}
                />
              ) : (
              <select
                value={form.employeeId}
                onChange={(e) => set("employeeId", e.target.value)}
                className={input}
              >
                <option value="">{t("expenses.doc.selectEmployee")}</option>
                {options.employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
              )}
              <p className="mt-1 text-[11px] text-app-muted">{t("expenses.doc.employeeHint")}</p>
            </div>
          ) : null}

          {initial?.rejected_reason ? (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {t("expenses.doc.rejectedNote", { reason: initial.rejected_reason })}
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={label}>{t("expenses.doc.dateRequired")}</label>
              <input
                type="date"
                required
                value={form.expenseDate}
                max={todayIsoDate()}
                onChange={(e) => set("expenseDate", e.target.value)}
                className={input}
              />
            </div>
            <div>
              <label className={label}>{t("expenses.categoryRequired")}</label>
              {uiStandard ? (
                <EntityLookup
                  entity="expenseCategory"
                  value={form.categoryId}
                  selectedLabel={options.categories.find((c) => c.id === form.categoryId)?.name}
                  required
                  aria-label={t("expenses.categoryRequired")}
                  onChange={(id) => set("categoryId", id ?? "")}
                />
              ) : (
              <ExpenseCategorySelect
                categories={options.categories}
                value={form.categoryId}
                onChange={(id) => set("categoryId", id)}
                className={input}
                required
              />
              )}
            </div>

            <div>
              <label className={label}>{t("expenses.doc.supplier")}</label>
              {uiStandard ? (
                <EntityLookup
                  entity="supplier"
                  value={form.supplierId}
                  selectedLabel={options.suppliers.find((s) => s.id === form.supplierId)?.name}
                  placeholder={t("expenses.doc.noSupplier")}
                  aria-label={t("expenses.doc.supplier")}
                  onChange={(id) => set("supplierId", id ?? "")}
                />
              ) : (
              <select
                value={form.supplierId}
                onChange={(e) => set("supplierId", e.target.value)}
                className={input}
              >
                <option value="">{t("expenses.doc.noSupplier")}</option>
                {options.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              )}
            </div>
            <div>
              <label className={label}>{t("expenses.doc.payee")}</label>
              <input
                type="text"
                value={form.supplierId ? "" : form.payee}
                disabled={Boolean(form.supplierId)}
                placeholder={t("expenses.doc.payeePlaceholder")}
                onChange={(e) => set("payee", e.target.value)}
                className={input}
              />
            </div>

            <div>
              <label className={label}>{t("expenses.doc.referenceNo")}</label>
              <input
                type="text"
                value={form.referenceNo}
                placeholder={t("expenses.doc.referencePlaceholder")}
                onChange={(e) => set("referenceNo", e.target.value)}
                className={input}
              />
            </div>
            <div>
              <label className={label}>{t("expenses.doc.department")}</label>
              <select
                value={form.departmentId}
                onChange={(e) => set("departmentId", e.target.value)}
                className={input}
              >
                <option value="">—</option>
                {options.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <DocumentCurrencyFields doc={doc} labelClassName={label} />
          </div>

          <div>
            <label className={label}>{t("expenses.doc.description")}</label>
            <input
              type="text"
              value={form.description}
              placeholder={t("expenses.notesPlaceholder")}
              onChange={(e) => set("description", e.target.value)}
              className={input}
            />
          </div>

          <div className="rounded-xl border border-app p-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className={label}>{t("expenses.doc.amountPaid", { currency: cur })}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  inputMode="decimal"
                  value={form.amount}
                  placeholder="0.00"
                  onChange={(e) => set("amount", e.target.value)}
                  className={`${input} font-bold text-rose-600`}
                />
              </div>
              <div>
                <label className={label}>{t("expenses.doc.vatRate")}</label>
                <select
                  value={form.vatRate}
                  onChange={(e) => set("vatRate", e.target.value)}
                  className={input}
                >
                  {VAT_RATES.map((rate) => (
                    <option key={rate} value={String(rate)}>
                      {rate === 0 ? t("expenses.doc.noVat") : `${rate}%`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
              <div>
                <div className="text-app-muted">{t("expenses.doc.net")}</div>
                <div className="font-semibold text-app">{totals.net.toFixed(2)} {cur}</div>
              </div>
              <div>
                <div className="text-app-muted">{t("expenses.doc.vat")}</div>
                <div className="font-semibold text-app">{totals.vat.toFixed(2)} {cur}</div>
              </div>
              <div>
                <div className="text-app-muted">{t("expenses.doc.total")}</div>
                <div className="font-bold text-rose-600">{totals.gross.toFixed(2)} {cur}</div>
              </div>
            </div>
            {doc.active ? (
              <div className="mt-2">
                <AznEquivalent doc={doc} azn={azn.gross} />
              </div>
            ) : null}
            {totals.rate > 0 && totals.gross > 0 ? (
              <p className="mt-2 text-[11px] text-app-muted">
                {t("expenses.doc.vatIncludedHint")}
              </p>
            ) : null}
          </div>

          {byEmployee ? null : (
            <div>
              <label className={label}>{t("expenses.paymentAccountRequired")}</label>
              {uiStandard ? (
                <EntityLookup
                  entity="account"
                  value={form.accountId}
                  selectedLabel={accountName(form.accountId)}
                  allowedIds={allowedAccountIds}
                  placeholder={t("expenses.selectAccount")}
                  aria-label={t("expenses.paymentAccountRequired")}
                  allowForeign={doc.on}
                  onCreated={accountCreated}
                  onChange={(id) => set("accountId", id ?? "")}
                />
              ) : (
              <select
                value={form.accountId}
                onChange={(e) => set("accountId", e.target.value)}
                className={input}
              >
                <option value="">{t("expenses.selectAccount")}</option>
                {options.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {t("expenses.accountBalance", { name: a.name, balance: (a.balance_fc ?? a.balance).toFixed(2), currency: a.currency ?? "AZN" })}
                  </option>
                ))}
              </select>
              )}
              {needsPayRate ? (
                <div className="mt-3">
                  <DocumentRateField
                    key={payCurrency}
                    doc={{
                      currency: payCurrency as SystemCurrency,
                      rate: payRateKnown?.rate ?? null,
                      rateMissing: payRateKnown !== null && !payRateKnown.rate,
                      setRate: (rate) => setPayRate({ key: payRateKey, rate }),
                    }}
                    label={t("expenses.doc.accountRate")}
                    labelClassName={label}
                  />
                </div>
              ) : null}
              {payCurrency !== "AZN" && accountOut !== null && totals.gross > 0 ? (
                <p className="mt-1 text-xs text-app-muted">{t("expenses.doc.accountOut", { amount: accountOut.toFixed(2), currency: payCurrency })}</p>
              ) : null}
              {overdraft ? (
                <p className="mt-1 text-xs font-semibold text-rose-600">{t("expenses.doc.overdraft")}</p>
              ) : null}
              {totals.vat > 0 ? (
                <div className="mt-3">
                  <label className={label}>{t("expenses.doc.vatAccount")}</label>
                  {uiStandard ? (
                    <EntityLookup
                      entity="account"
                      value={form.vatAccountId}
                      selectedLabel={accountName(form.vatAccountId)}
                      allowedIds={vatAccountIds}
                      placeholder={t("expenses.doc.vatFromMain")}
                      aria-label={t("expenses.doc.vatAccount")}
                      onCreated={accountCreated}
                      onChange={(id) => set("vatAccountId", id ?? "")}
                    />
                  ) : (
                  <select
                    value={form.vatAccountId}
                    onChange={(e) => set("vatAccountId", e.target.value)}
                    className={input}
                  >
                    <option value="">{t("expenses.doc.vatFromMain")}</option>
                    {vatAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {t("expenses.accountBalance", { name: a.name, balance: a.balance.toFixed(2), currency: "AZN" })}
                      </option>
                    ))}
                  </select>
                  )}
                  <p className="mt-1 text-[11px] text-app-muted">
                    {splitVat
                      ? t("expenses.doc.vatSplitHint", {
                          main: mainOut.toFixed(2),
                          vat: azn.vat.toFixed(2),
                        })
                      : t("expenses.doc.vatFromMainHint")}
                  </p>
                  {vatOverdraft ? (
                    <p className="mt-1 text-xs font-semibold text-rose-600">{t("expenses.doc.vatOverdraft")}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}

          <div>
            <label className={label}>{t("expenses.doc.internalNotes")}</label>
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              className={input}
            />
          </div>

          {error ? (
            <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-4 py-2 text-xs font-semibold text-app"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => submit("draft")}
              className="rounded-lg border border-rose-300 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              {t("expenses.doc.saveDraft")}
            </button>
            {byEmployee ? null : (
              <button
                type="button"
                disabled={saving}
                onClick={() => submit("submit")}
                className="rounded-lg border border-rose-300 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              >
                {t("expenses.doc.sendForApproval")}
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {byEmployee ? t("expenses.doc.sendForApproval") : t("expenses.doc.saveAndPost")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
