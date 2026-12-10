"use client";

import React, { useEffect, useState } from "react";
import ConfirmDeleteModal from "@/components/ui/ConfirmDeleteModal";
import ExpenseCategorySelect from "@/components/finance/ExpenseCategorySelect";
import { useI18n } from "@/i18n/I18nProvider";
import {
  deleteTransactionAction,
  fetchAccountLedgerBalancesAction,
  fetchFinancialCategoriesAction,
  updateTransactionAction,
} from "@/lib/actions/finance";
import type { ExpenseCategoryOption } from "@/lib/finance/financialCategories";
import {
  canDeleteLedgerTransaction,
  canEditLedgerTransaction,
} from "../lib/ledgerTransactionRules";
import { printLedgerReceipt } from "../lib/printLedgerReceipt";
import { useCompanyProfile } from "@/hooks/useCompanyProfile";
import {
  formatReferenceTypeLabel,
  type UnifiedLedgerTransaction,
} from "@/lib/finance/unifiedLedger";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { CalendarClock, Eye, Pencil, Printer, Trash2, X } from "lucide-react";
import { formatGridDate, formatGridDateTime } from "@/lib/dates/localeDate";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import { OverlayPortal } from "@/components/ui/OverlayPortal";
import { TableRowActionsMenu } from "@/components/ui/table-row-actions-menu";
import { useDocumentDateChange } from "@/components/documents/DocumentDateChange";

interface AccountOption {
  id: string;
  name: string;
}

interface Props {
  transaction: UnifiedLedgerTransaction;
  canManage: boolean;
  onChanged: () => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

function formatTypeLabel(type: string, t: (key: string) => string): string {
  if (type === "INCOME") return t("finance.typeIncome");
  if (type === "EXPENSE") return t("finance.typeExpense");
  if (type === "TRANSFER") return t("finance.typeTransfer");
  return type;
}

export default function UnifiedLedgerRowActions({
  transaction,
  canManage,
  onChanged,
  onError,
  onSuccess,
}: Props) {
  const { t } = useI18n();
  // UI_UNIFIED: normal-case labels, dates as dd.mm.yyyy, the app's own pickers.
  const unified = useUiUnified();
  const companyName = useCompanyProfile().displayName;
  const [viewOpen, setViewOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [categories, setCategories] = useState<ExpenseCategoryOption[]>([]);
  const [form, setForm] = useState({
    amount: String(transaction.amount),
    category_id: transaction.category_id || "",
    category: transaction.category,
    description: transaction.description || transaction.notes || "",
    account_id: transaction.account_id || "",
  });

  // DOC_DATE_CHANGE (DATE-2): admins change the date of the document this cash row belongs to.
  const dateChange = useDocumentDateChange(() => {
    onSuccess(t("dateChange.ledgerDone"));
    onChanged();
  });
  const [resolving, setResolving] = useState(false);
  const openDateChange = async () => {
    setResolving(true);
    try {
      const { resolveDateChangeDocument } = await import("@/lib/documents/dateChangeApi");
      const doc = await resolveDateChangeDocument(transaction.id);
      if (!doc) {
        onError(t("dateChange.notResolvable"));
        return;
      }
      dateChange.open(doc);
    } catch (e) {
      onError(formatRpcError(e instanceof Error ? e.message : null, t));
    } finally {
      setResolving(false);
    }
  };

  const editable = canManage && canEditLedgerTransaction(transaction);
  const deletable = canManage && canDeleteLedgerTransaction(transaction);

  useEffect(() => {
    if (!editOpen) return;
    setForm({
      amount: String(transaction.amount),
      category_id: transaction.category_id || "",
      category: transaction.category,
      description: transaction.description || transaction.notes || "",
      account_id: transaction.account_id || "",
    });
    void fetchAccountLedgerBalancesAction().then((result) => {
      if (result.success && result.data) {
        setAccounts(
          result.data.accounts.map((row) => ({
            id: row.account_id,
            name: row.name,
          }))
        );
      }
    });
    if (transaction.type === "EXPENSE") {
      void fetchFinancialCategoriesAction().then((result) => {
        if (!result.success || !result.data?.length) return;
        const options = result.data.map((row) => ({
          id: row.id,
          name: row.name,
          parent_id: row.parent_id,
          parent_name: row.parent_name,
        }));
        setCategories(options);
        if (!transaction.category_id) {
          const match = options.find(
            (row) =>
              row.name === transaction.category ||
              `${row.parent_name || ""} / ${row.name}` === transaction.category
          );
          if (match) {
            setForm((prev) => ({ ...prev, category_id: match.id }));
          }
        }
      });
    }
  }, [editOpen, transaction]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      onError(t("expenses.invalidAmount"));
      return;
    }
    setSaving(true);
    const selectedCategory = categories.find((row) => row.id === form.category_id);
    const categoryLabel = selectedCategory?.parent_name
      ? `${selectedCategory.parent_name} / ${selectedCategory.name}`
      : selectedCategory?.name || form.category;

    const result = await updateTransactionAction({
      transactionId: transaction.id,
      amount,
      category: categoryLabel,
      description: form.description,
      accountId: form.account_id || null,
      notes: form.description,
    });
    setSaving(false);
    if (!result.success) {
      onError(formatRpcError(result.error, t));
      return;
    }
    setEditOpen(false);
    onSuccess(t("finance.updateSuccess"));
    onChanged();
  };

  const handleDelete = async () => {
    setDeleting(true);
    const result = await deleteTransactionAction(transaction.id);
    setDeleting(false);
    if (!result.success) {
      onError(formatRpcError(result.error, t));
      return;
    }
    setDeleteOpen(false);
    onSuccess(t("finance.deleteSuccess"));
    onChanged();
  };

  return (
    <>
      <TableRowActionsMenu
        items={[
          {
            key: "view",
            label: t("finance.actionView"),
            icon: <Eye className="h-4 w-4" />,
            onClick: () => setViewOpen(true),
          },
          {
            key: "edit",
            label: t("finance.actionEdit"),
            icon: <Pencil className="h-4 w-4" />,
            onClick: () => setEditOpen(true),
            disabled: !editable,
          },
          {
            key: "print",
            label: t("finance.actionPrint"),
            icon: <Printer className="h-4 w-4" />,
            onClick: () =>
              printLedgerReceipt(transaction, { title: t("finance.receiptTitle"), companyName }),
          },
          {
            key: "change_date",
            label: t("dateChange.action"),
            icon: <CalendarClock className="h-4 w-4" />,
            onClick: () => void openDateChange(),
            hidden: !dateChange.allowed,
            disabled: resolving,
          },
          {
            key: "delete",
            label: t("finance.actionDelete"),
            icon: <Trash2 className="h-4 w-4" />,
            onClick: () => setDeleteOpen(true),
            disabled: !deletable,
            variant: "destructive",
          },
        ]}
      />

      <OverlayPortal>
      {viewOpen ? (
        <div className={unified ? "app-modal-overlay ds-sentence-case" : "app-modal-overlay"}>
          <div className="app-modal w-full max-w-lg">
            <div className="app-modal-header flex items-center justify-between">
              <h3 className="font-bold text-app">{t("finance.viewTitle")}</h3>
              <button type="button" onClick={() => setViewOpen(false)} className="text-app-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3 p-6 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnDate")}</p>
                  <p className="font-medium">
                    {unified
                      ? (transaction.transaction_date || transaction.created_at).length > 10
                        ? formatGridDateTime(transaction.transaction_date || transaction.created_at)
                        : formatGridDate(transaction.transaction_date)
                      : (transaction.transaction_date || transaction.created_at)
                      .slice(0, 16)
                      .replace("T", " ")}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnType")}</p>
                  <p className="font-medium">{formatTypeLabel(transaction.type, t)}</p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnCategory")}</p>
                  <p className="font-medium">{transaction.category || "—"}</p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnAmount")}</p>
                  <p className="font-mono font-bold">
                    {transaction.type === "INCOME" ? "+" : "-"}
                    {transaction.amount.toFixed(2)} AZN
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnAccount")}</p>
                  <p className="font-medium">{transaction.account_name || "—"}</p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnSource")}</p>
                  <p className="font-medium">
                    {formatReferenceTypeLabel(transaction.reference_type)}
                  </p>
                </div>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.columnDescription")}</p>
                <p className="font-medium">{transaction.description || transaction.notes || "—"}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase text-app-muted">{t("finance.transactionId")}</p>
                <p className="font-mono text-xs text-app-muted">{transaction.id}</p>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {editOpen ? (
        <div className={unified ? "app-modal-overlay ds-sentence-case" : "app-modal-overlay"}>
          <div className="app-modal w-full max-w-md">
            <div className="app-modal-header flex items-center justify-between">
              <h3 className="font-bold text-app">{t("finance.editTitle")}</h3>
              <button type="button" onClick={() => setEditOpen(false)} className="text-app-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSave(e)} className="space-y-4 p-6">
              <label className="block text-sm">
                <span className="text-app-muted">{t("finance.columnCategory")}</span>
                {transaction.type === "EXPENSE" && categories.length > 0 ? (
                  <ExpenseCategorySelect
                    className="input-field mt-1 w-full"
                    categories={categories}
                    value={form.category_id}
                    onChange={(categoryId) => setForm({ ...form, category_id: categoryId })}
                    picker
                    required
                  />
                ) : (
                  <input
                    className="input-field mt-1 w-full"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    required
                  />
                )}
              </label>
              <label className="block text-sm">
                <span className="text-app-muted">{t("finance.columnAmount")}</span>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input-field mt-1 w-full"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  required
                />
              </label>
              <label className="block text-sm">
                <span className="text-app-muted">{t("finance.columnAccount")}</span>
                <UnifiedControl className="mt-1">
                  <select
                    className="input-field mt-1 w-full"
                    value={form.account_id}
                    onChange={(e) => setForm({ ...form, account_id: e.target.value })}
                  >
                    <option value="">{t("expenses.selectAccount")}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>{account.name}</option>
                    ))}
                  </select>
                </UnifiedControl>
              </label>
              <label className="block text-sm">
                <span className="text-app-muted">{t("finance.columnDescription")}</span>
                <textarea
                  rows={3}
                  className="input-field mt-1 w-full"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-secondary text-xs" onClick={() => setEditOpen(false)}>
                  {t("common.cancel")}
                </button>
                <button type="submit" className="btn-primary text-xs" disabled={saving}>
                  {saving ? t("common.saving") : t("common.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {dateChange.dialog}

      <ConfirmDeleteModal
        open={deleteOpen}
        loading={deleting}
        message={t("finance.deleteConfirm")}
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteOpen(false)}
      />
      </OverlayPortal>
    </>
  );
}
