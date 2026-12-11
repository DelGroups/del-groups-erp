"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, List } from "lucide-react";
import { LookupScope } from "@/components/lookups";
import { Button, ToastProvider } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { cashTransferHref } from "@/lib/finance/cashTransfer";
import CashTransferDialog, { type TransferAccountOption } from "./CashTransferDialog";
import { useCashTransfersFlag } from "./CashTransfersFlag";

/**
 * TR-1 on the cash and bank page: the "Köçürmə" button and the link to the list, only with CASH_TRANSFERS on.
 * `fromId` (set by the row action "Bu hesabdan köçür") opens the dialog with the source chosen.
 */
export function CashTransferHeaderActions({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  const flag = useCashTransfersFlag();
  const { can } = useAuth();
  if (!flag) return null;
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="secondary" icon={List} asChild>
        <Link href="/cash-bank/transfers">{t("nav.items.cashTransfers")}</Link>
      </Button>
      {can("can_manage_finance") ? (
        <Button size="sm" variant="secondary" icon={ArrowLeftRight} onClick={onOpen}>
          {t("cashTransfers.new")}
        </Button>
      ) : null}
    </div>
  );
}

export function CashTransferLauncher({
  open,
  fromId,
  accounts,
  onClose,
  onDone,
}: {
  open: boolean;
  fromId: string | null;
  accounts: readonly TransferAccountOption[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const flag = useCashTransfersFlag();
  if (!flag || !open) return null;
  return (
    <LookupScope>
      <ToastProvider closeLabel={t("common.close")}>
        <CashTransferDialog
          // A new key per source gives every opening a fresh form and a fresh idempotency key.
          key={fromId ?? "none"}
          open
          accounts={accounts}
          defaultFromId={fromId}
          onClose={onClose}
          onDone={(id) => {
            onDone();
            router.push(cashTransferHref(id));
          }}
        />
      </ToastProvider>
    </LookupScope>
  );
}
