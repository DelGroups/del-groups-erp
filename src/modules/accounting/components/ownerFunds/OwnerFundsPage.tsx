"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Landmark, Plus } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { EntityLookup, LookupScope } from "@/components/lookups";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Button, Chip, Combobox, DateField, Dialog, Drawer, ErrorState, Field, ToastProvider, Toolbar, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatGridDateTime, formatMoney } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import {
  EMPTY_OWNER_FILTER,
  OWNER_KINDS,
  filterOwnerOperations,
  ownerCounterRole,
  ownerKindDirection,
  ownerTotals,
  parseOwnerMoney,
  validateOwnerForm,
  type OwnerFieldErrors,
  type OwnerFilter,
  type OwnerKind,
} from "@/lib/finance/ownerFunds";
import { useGlRoleCodes } from "@/lib/accounting/useGlRoleCodes";
import { cancelOwnerOperationAction, createOwnerOperationAction, fetchOwnerFundsAction, type OwnerBalance, type OwnerOperation } from "../../actions/ownerFunds";
import FounderFundsBody, { type FounderLotsSlot } from "./FounderFundsBody";

const KEY = ["owner-funds"] as const;

/**
 * OWN-1: owner / founder money (/finance/owner-funds): balances per owner, the operations, a new operation.
 * COA-5: with FOUNDER_1C on (founder1c), the founder operations the 1C way (FounderFundsBody).
 */
export default function OwnerFundsPage({ founder1c = false, lots }: { founder1c?: boolean; lots?: FounderLotsSlot }) {
  const { t } = useI18n();
  return (
    <PageLayout>
      <LookupScope className="flex flex-1 flex-col">
        <ToastProvider closeLabel={t("common.close")}>
          {founder1c ? <FounderFundsBody lots={lots} /> : <Body />}
        </ToastProvider>
      </LookupScope>
    </PageLayout>
  );
}

function Body() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const states = stateLabels(t);
  const g = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.${key}`, p);
  const [creating, setCreating] = useState<OwnerKind | "new" | null>(null);
  const [open, setOpen] = useState<OwnerOperation | null>(null);
  const [filter, setFilter] = useState<OwnerFilter>(EMPTY_OWNER_FILTER);

  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await fetchOwnerFundsAction();
      if (!r.success) throw new Error(r.error.startsWith("ownerFunds.") ? t(r.error) : r.error);
      return r.data;
    },
  });
  const ops = useMemo(() => filterOwnerOperations(q.data?.operations ?? [], filter), [q.data, filter]);
  const totals = ownerTotals(ops);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: KEY });
  const comboLabels = comboboxLabels(t);
  const dateLabels = dateFieldLabels(t);
  const canManage = can("can_manage_finance");

  const balanceColumns: StandardColumn<OwnerBalance>[] = [
    { key: "owner", header: g("owner"), width: 240, className: "font-medium", cell: (b) => b.ownerName, sortValue: (b) => b.ownerName },
    { key: "capital", header: g("kind_capital_in"), type: "money", cell: (b) => formatMoney(b.capital, locale), sortValue: (b) => b.capital },
    { key: "loans", header: g("loansIn"), type: "money", cell: (b) => formatMoney(b.loansIn, locale), sortValue: (b) => b.loansIn },
    { key: "repaid", header: g("loansRepaid"), type: "money", cell: (b) => formatMoney(b.loansRepaid, locale), sortValue: (b) => b.loansRepaid },
    { key: "owed", header: g("loanOutstanding"), type: "money", className: "font-semibold", cell: (b) => formatMoney(b.loanOutstanding, locale), sortValue: (b) => b.loanOutstanding },
    { key: "drawings", header: g("kind_drawing"), type: "money", cell: (b) => formatMoney(b.drawings, locale), sortValue: (b) => b.drawings },
    { key: "last", header: g("lastDate"), type: "date", cell: (b) => (b.lastDate ? formatGridDate(b.lastDate) : "—"), sortValue: (b) => b.lastDate ?? "" },
  ];
  const opColumns: StandardColumn<OwnerOperation>[] = [
    { key: "no", header: g("colNo"), type: "code", width: 150, cell: (o) => <span className="ds-mono">{o.docNo}</span>, sortValue: (o) => o.docNo },
    { key: "date", header: g("date"), type: "date", cell: (o) => formatGridDate(o.docDate), sortValue: (o) => o.docDate },
    { key: "kind", header: g("kind"), width: 200, cell: (o) => g(`kind_${o.kind}`), sortValue: (o) => o.kind },
    { key: "owner", header: g("owner"), width: 200, cell: (o) => o.ownerName, sortValue: (o) => o.ownerName },
    { key: "account", header: g("account"), width: 180, cell: (o) => o.accountName, sortValue: (o) => o.accountName },
    {
      key: "amount",
      header: g("amount"),
      type: "money",
      className: "font-semibold",
      cell: (o) => `${ownerKindDirection(o.kind) === "in" ? "+" : "−"}${formatMoney(o.amount, locale)}`,
      sortValue: (o) => o.amount,
    },
    {
      key: "status",
      header: g("colStatus"),
      type: "status",
      samples: [g("status_posted"), g("status_cancelled")],
      cell: (o) => <Chip tone={o.status === "posted" ? "success" : "neutral"}>{g(`status_${o.status}`)}</Chip>,
      sortValue: (o) => o.status,
    },
  ];

  return (
    <>
      <DocumentPageHeader
        icon={<Landmark className="h-6 w-6 text-app-accent" />}
        title={t("nav.items.ownerFunds")}
        description={g("pageDescription")}
        extraActions={
          canManage ? (
            <Button className="shrink-0 whitespace-nowrap" variant="primary" icon={Plus} onClick={() => setCreating("new")}>
              {g("new")}
            </Button>
          ) : null
        }
      />
      <main className="app-page-content flex-1 space-y-4">
        {q.isError ? (
          <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />
        ) : (
          <>
            <section aria-label={g("balancesTitle")} className="space-y-2">
              <h2 className="text-[length:var(--ds-text-md)] font-semibold">{g("balancesTitle")}</h2>
              <StandardGrid<OwnerBalance>
                id="owner-fund-balances"
                label={g("balancesTitle")}
                rows={q.data?.balances ?? []}
                rowKey={(b) => b.ownerId}
                loading={q.isLoading}
                empty={g("noBalances")}
                columns={balanceColumns}
                onOpen={(b) => setFilter({ ...filter, ownerId: b.ownerId })}
              />
            </section>
            <section aria-label={g("operationsTitle")} className="space-y-2">
              <h2 className="text-[length:var(--ds-text-md)] font-semibold">{g("operationsTitle")}</h2>
              <Toolbar
                label={g("filters")}
                start={
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label={g("search")} className="min-w-[12rem]">
                      {({ id }) => <input id={id} className="ds-input w-full" value={filter.search} placeholder={g("searchPlaceholder")} onChange={(e) => setFilter({ ...filter, search: e.target.value })} />}
                    </Field>
                    <Field label={g("kind")}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          value={filter.kind}
                          labels={comboLabels}
                          options={[{ value: "all", label: g("all") }, ...OWNER_KINDS.map((k) => ({ value: k, label: g(`kind_${k}`) }))]}
                          onChange={(v) => setFilter({ ...filter, kind: (v as OwnerFilter["kind"]) ?? "all" })}
                        />
                      )}
                    </Field>
                    <Field label={g("owner")}>
                      {({ id }) => <EntityLookup id={id} entity="partner" value={filter.ownerId} allowCreate={false} clearable onChange={(v) => setFilter({ ...filter, ownerId: v })} />}
                    </Field>
                    <Field label={g("colStatus")}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          width="sm"
                          value={filter.status}
                          labels={comboLabels}
                          options={(["all", "posted", "cancelled"] as const).map((s) => ({ value: s, label: s === "all" ? g("all") : g(`status_${s}`) }))}
                          onChange={(v) => setFilter({ ...filter, status: (v as OwnerFilter["status"]) ?? "all" })}
                        />
                      )}
                    </Field>
                    <Field label={g("dateFrom")}>{({ id }) => <DateField id={id} value={filter.from ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, from: v || null })} />}</Field>
                    <Field label={g("dateTo")}>{({ id }) => <DateField id={id} value={filter.to ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, to: v || null })} />}</Field>
                  </div>
                }
              />
              <StandardGrid<OwnerOperation>
                id="owner-fund-operations"
                label={g("operationsTitle")}
                rows={ops}
                rowKey={(o) => o.id}
                loading={q.isLoading}
                empty={g("empty")}
                columns={opColumns}
                onOpen={setOpen}
                totals={ops.length ? { no: g("netIn"), amount: formatMoney(totals.netIn, locale) } : null}
              />
            </section>
          </>
        )}
      </main>

      {creating ? (
        <OwnerOperationDialog
          key={creating}
          defaultKind={creating === "new" ? null : creating}
          balances={q.data?.balances ?? []}
          onClose={() => setCreating(null)}
          onDone={() => {
            setCreating(null);
            refresh();
          }}
        />
      ) : null}
      <OperationDrawer op={open} canManage={canManage} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); refresh(); }} />
    </>
  );
}

function OwnerOperationDialog({ defaultKind, balances, onClose, onDone }: { defaultKind: OwnerKind | null; balances: readonly OwnerBalance[]; onClose: () => void; onDone: () => void }) {
  const { t, locale } = useI18n();
  const roleCodes = useGlRoleCodes();
  const { toast } = useToast();
  const g = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.${key}`, p);
  const [today] = useState(() => bakuToday());
  const [key] = useState(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`));
  const [kind, setKind] = useState<OwnerKind | null>(defaultKind);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [ownerName, setOwnerName] = useState<string>("");
  const [accountId, setAccountId] = useState<string | null>(null);
  const [accountName, setAccountName] = useState<string>("");
  const [accountBalance, setAccountBalance] = useState<number | null>(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const owed = ownerId ? (balances.find((b) => b.ownerId === ownerId)?.loanOutstanding ?? 0) : null;
  const errors: OwnerFieldErrors = validateOwnerForm({ kind, ownerId, accountId, amount, date }, { accountBalance, loanOutstanding: owed, today });
  const err = (f: keyof OwnerFieldErrors) => {
    const live = (f === "amount" && amount !== "") || (f === "date" && date !== today);
    const k = touched || live ? errors[f] : undefined;
    return k ? t(k) : undefined;
  };

  const submit = async () => {
    setTouched(true);
    setServerError(null);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    const res = await createOwnerOperationAction({ kind: kind as OwnerKind, ownerId: ownerId as string, accountId: accountId as string, amount: parseOwnerMoney(amount), date, notes, idempotencyKey: key });
    setBusy(false);
    if (!res.success) {
      setServerError(res.error.startsWith("ownerFunds.") ? t(res.error) : res.error);
      return;
    }
    toast(g("saved", { no: res.data.docNo }), undefined, "success");
    onDone();
  };

  const counterRole = kind ? ownerCounterRole(kind) : null;
  const counter = counterRole ? roleCodes[counterRole] ?? "" : null;
  const cashCode = roleCodes.cash ?? "";
  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={g("dialogTitle")}
      description={kind ? g(`help_${kind}`) : g("dialogDescription")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {g("submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={g("kind")} required error={err("kind")}>
          {({ id }) => (
            <Combobox id={id} value={kind} labels={comboboxLabels(t)} options={OWNER_KINDS.map((k) => ({ value: k, label: g(`kind_${k}`) }))} onChange={(v) => setKind((v as OwnerKind | null) ?? null)} />
          )}
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={g("owner")} required error={err("owner")} hint={kind === "loan_repay" && owed !== null ? g("owedHint", { amount: formatMoney(owed, locale) }) : undefined}>
            {({ id, describedBy, invalid }) => (
              <EntityLookup
                id={id}
                entity="partner"
                value={ownerId}
                selectedLabel={ownerName || undefined}
                required
                invalid={invalid}
                aria-describedby={describedBy}
                createDefaults={{ legal: false }}
                onChange={(next, row) => {
                  setOwnerId(next);
                  setOwnerName(row ? String(row.full_name || row.company_name || row.name || "") : "");
                }}
              />
            )}
          </Field>
          <Field label={g("account")} required error={err("account")} hint={accountBalance !== null ? g("available", { amount: formatMoney(accountBalance, locale) }) : undefined}>
            {({ id, describedBy, invalid }) => (
              <EntityLookup
                id={id}
                entity="account"
                value={accountId}
                selectedLabel={accountName || undefined}
                required
                invalid={invalid}
                aria-describedby={describedBy}
                onChange={(next, row) => {
                  setAccountId(next);
                  setAccountName(row ? String(row.name ?? "") : "");
                  const b = row ? Number(row.balance) : NaN;
                  setAccountBalance(Number.isFinite(b) ? b : null);
                }}
              />
            )}
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={g("amount")} required error={err("amount")}>
            {({ id, describedBy, invalid }) => (
              <input id={id} className="ds-input ds-mono w-full tabular-nums" inputMode="decimal" placeholder="0.00" value={amount} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => setAmount(e.target.value)} />
            )}
          </Field>
          <Field label={g("date")} required error={err("date")}>
            {({ id, describedBy, invalid }) => <DateField id={id} value={date} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => setDate(v || "")} />}
          </Field>
        </div>
        <Field label={g("notes")}>
          {({ id }) => <textarea id={id} className="ds-input w-full" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
        {kind && counter ? (
          <p className="ds-muted text-[length:var(--ds-text-xs)]" role="note">
            {ownerKindDirection(kind) === "in"
              ? g("entryIn", { account: counter, name: g(`coa_${counterRole}`), cash: cashCode })
              : g("entryOut", { account: counter, name: g(`coa_${counterRole}`), cash: cashCode })}
          </p>
        ) : null}
        {serverError ? (
          <p role="alert" className="ds-text-danger text-[length:var(--ds-text-sm)]">
            {serverError}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** "Dr 1100 / Cr 3000" with the codes of the cash and owner roles. */
function ownerLedgerText(kind: OwnerKind, codes: ReturnType<typeof useGlRoleCodes>): string {
  const cash = codes.cash ?? "—";
  const counter = codes[ownerCounterRole(kind)] ?? "—";
  return ownerKindDirection(kind) === "in" ? `Dr ${cash} / Cr ${counter}` : `Dr ${counter} / Cr ${cash}`;
}

function OperationDrawer({ op, canManage, onClose, onChanged }: { op: OwnerOperation | null; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const roleCodes = useGlRoleCodes();
  const { toast } = useToast();
  const g = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.${key}`, p);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (!op) return;
    if (reason.trim().length < 3) {
      setReasonError(g("errors.reasonRequired"));
      return;
    }
    setBusy(true);
    const r = await cancelOwnerOperationAction(op.id, reason);
    setBusy(false);
    if (!r.success) {
      setReasonError(r.error.startsWith("ownerFunds.") ? t(r.error) : r.error);
      return;
    }
    setAsking(false);
    setReason("");
    toast(g("cancelled"), undefined, "success");
    onChanged();
  };

  const fact = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-0.5">
      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{label}</dt>
      <dd className="text-[length:var(--ds-text-sm)]">{value}</dd>
    </div>
  );

  return (
    <>
      <Drawer
        open={!!op}
        onOpenChange={(next) => (next ? undefined : onClose())}
        title={op ? `${op.docNo} — ${g(`kind_${op.kind}`)}` : ""}
        labels={{ close: t("common.close") }}
        footer={
          op && op.status === "posted" && canManage ? (
            <Button variant="secondary" icon={Ban} onClick={() => setAsking(true)}>
              {g("cancel")}
            </Button>
          ) : undefined
        }
      >
        {op ? (
          <dl className="grid grid-cols-2 gap-3">
            {fact(g("colStatus"), <Chip tone={op.status === "posted" ? "success" : "neutral"}>{g(`status_${op.status}`)}</Chip>)}
            {fact(g("date"), formatGridDate(op.docDate))}
            {fact(g("owner"), op.ownerName)}
            {fact(g("account"), op.accountName)}
            {fact(g("amount"), formatMoney(op.amount, locale))}
            {fact(g("ledger"), ownerLedgerText(op.kind, roleCodes))}
            {fact(g("createdBy"), `${op.createdByName ?? "—"}, ${formatGridDateTime(op.createdAt)}`)}
            {fact(g("notes"), op.notes ?? "—")}
            {op.status === "cancelled"
              ? fact(g("cancelledLabel"), g("cancelledInfo", { when: op.cancelledAt ? formatGridDateTime(op.cancelledAt) : "—", who: op.cancelledByName ?? "—", reason: op.cancelReason ?? "—" }))
              : null}
          </dl>
        ) : null}
      </Drawer>
      <Dialog
        open={asking}
        onOpenChange={(next) => (next ? undefined : setAsking(false))}
        size="sm"
        title={g("cancelTitle", { no: op?.docNo ?? "" })}
        description={g("cancelHelp")}
        labels={{ close: t("common.close") }}
        busy={busy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(false)} disabled={busy}>
              {t("common.close")}
            </Button>
            <Button variant="danger" icon={Ban} onClick={() => void cancel()} loading={busy}>
              {g("cancel")}
            </Button>
          </>
        }
      >
        <Field label={g("cancelReason")} required error={reasonError ?? undefined}>
          {({ id, describedBy, invalid }) => (
            <textarea
              id={id}
              className="ds-input w-full"
              rows={3}
              maxLength={500}
              value={reason}
              aria-describedby={describedBy}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(null);
              }}
            />
          )}
        </Field>
      </Dialog>
    </>
  );
}
