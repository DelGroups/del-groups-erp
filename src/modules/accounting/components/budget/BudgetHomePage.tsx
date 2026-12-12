"use client";

import { useCallback, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, FolderOpen, Plus, Scissors, SlidersHorizontal, Undo2, Wallet } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import {
  Button,
  Chip,
  Combobox,
  ConfirmDialog,
  DateField,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  MoneyCell,
  PageHeader,
  RowActionsMenu,
  Section,
  ToastProvider,
  useToast,
} from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { confirmDialogLabels, dialogLabels, stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatMoney } from "@/lib/dates/localeDate";
import {
  CHIP_TONE,
  CYCLE_TRANSITIONS,
  boardTotals,
  diffVsLastYear,
  type BudgetCycle,
  type BudgetCycleStatus,
  type BudgetRequestRow,
} from "@/lib/accounting/budget";
import {
  approveBudgetRequestAction,
  loadBudgetAccessAction,
  loadBudgetCyclesAction,
  loadBudgetRequestsAction,
  openBudgetCycleAction,
  returnBudgetRequestAction,
  setBudgetCycleStatusAction,
  updateBudgetCycleAction,
} from "../../actions/budget";

/**
 * B1 (BUDGET): /budget. Finance opens a cycle per year and moves it along; the CEO sees every unit's request
 * against last year and approves or returns it (cuts are made on the request page); a unit head sees the
 * requests of their own units and opens them to fill in.
 */
export default function BudgetHomePage() {
  return (
    <PageLayout>
      <BudgetToasts>
        <Body />
      </BudgetToasts>
    </PageLayout>
  );
}

/** Toasts of the budget pages. */
export function BudgetToasts({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  return <ToastProvider closeLabel={t("common.close")}>{children}</ToastProvider>;
}

export function useBudgetText() {
  const { t, locale } = useI18n();
  const k = useCallback((key: string, p?: Record<string, string | number>) => t(`budget.${key}`, p), [t]);
  const errText = useCallback((e: string) => (e.startsWith("budget.errors.") ? t(e) : t("budget.errors.failed")), [t]);
  const money = useCallback((v: number) => formatMoney(v, locale, { currency: "AZN", decimals: 2 }), [locale]);
  return { t, k, locale, errText, money };
}

function Body() {
  const { t, k, locale, errText, money } = useBudgetText();
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const states = stateLabels(t);

  const access = useQuery({
    queryKey: ["budget", "access"],
    queryFn: async () => {
      const r = await loadBudgetAccessAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const cycles = useQuery({
    queryKey: ["budget", "cycles"],
    queryFn: async () => {
      const r = await loadBudgetCyclesAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const cycleId = params.get("cycle") || cycles.data?.[0]?.id || "";
  const cycle = cycles.data?.find((c) => c.id === cycleId) ?? null;
  const requests = useQuery({
    queryKey: ["budget", "requests", cycleId],
    enabled: !!cycleId,
    queryFn: async () => {
      const r = await loadBudgetRequestsAction(cycleId);
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });

  const canManage = access.data?.canManage ?? false;
  const canApprove = access.data?.canApprove ?? false;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["budget"] });

  const [openNew, setOpenNew] = useState(false);
  const [editCycle, setEditCycle] = useState(false);
  const [move, setMove] = useState<BudgetCycleStatus | null>(null);
  const [returning, setReturning] = useState<BudgetRequestRow | null>(null);
  const [approving, setApproving] = useState<BudgetRequestRow | null>(null);

  const status = (s: string) => k(`status.${s}`);
  const list = useMemo(() => requests.data ?? [], [requests.data]);
  const totals = useMemo(() => boardTotals(list), [list]);
  const decidable = (r: BudgetRequestRow) => canApprove && r.status === "submitted" && (cycle?.status === "collecting" || cycle?.status === "review");

  const columns: StandardColumn<BudgetRequestRow>[] = [
    {
      key: "unit",
      header: k("cols.unit"),
      type: "text",
      width: 200,
      cell: (r) => r.departmentName,
      sortValue: (r) => r.departmentName,
    },
    { key: "head", header: k("cols.head"), type: "text", width: 170, cell: (r) => r.headName ?? <span className="ds-muted">{k("noHead")}</span>, sortValue: (r) => r.headName ?? "" },
    { key: "lastYear", header: k("cols.lastYear", { year: (cycle?.fiscalYear ?? 0) - 1 }), type: "money", cell: (r) => <MoneyCell value={r.lastYearExpense} locale={locale} currency="AZN" />, sortValue: (r) => r.lastYearExpense },
    { key: "requested", header: k("cols.requested", { year: cycle?.fiscalYear ?? "" }), type: "money", cell: (r) => <MoneyCell value={r.expenseTotal} locale={locale} currency="AZN" />, sortValue: (r) => r.expenseTotal },
    {
      key: "diff",
      header: k("cols.diff"),
      type: "number",
      width: 90,
      cell: (r) => {
        const d = diffVsLastYear(r.expenseTotal, r.lastYearExpense);
        return d.percent === null ? <span className="ds-muted">—</span> : <span className="tabular-nums">{`${d.percent > 0 ? "+" : ""}${d.percent.toFixed(1)}%`}</span>;
      },
      sortValue: (r) => diffVsLastYear(r.expenseTotal, r.lastYearExpense).percent ?? 0,
    },
    {
      key: "revenue",
      header: k("cols.revenueTarget"),
      type: "money",
      cell: (r) => (r.revenueTargets ? <MoneyCell value={r.revenueTotal} locale={locale} currency="AZN" /> : <span className="ds-muted">—</span>),
      sortValue: (r) => r.revenueTotal,
    },
    {
      key: "status",
      header: k("cols.status"),
      type: "status",
      samples: ["draft", "submitted", "returned", "approved"].map(status),
      cell: (r) => <Chip tone={CHIP_TONE[r.status]}>{status(r.status)}</Chip>,
      sortValue: (r) => r.status,
    },
  ];

  if (access.error || cycles.error) {
    const e = ((access.error ?? cycles.error) as Error).message;
    return (
      <div className="space-y-5 p-6">
        <PageHeader title={k("title")} />
        <ErrorState title={e === "budget.errors.forbidden" ? k("noAccessTitle") : states.errorTitle} description={errText(e)} retryLabel={states.retry} onRetry={refresh} />
      </div>
    );
  }

  const header = (
    <PageHeader
      title={k("title")}
      description={k("description")}
      primary={canManage ? <Button variant="primary" icon={Plus} onClick={() => setOpenNew(true)}>{k("openCycle")}</Button> : undefined}
      secondary={canManage || canApprove ? [{ id: "control", label: k("control.title"), icon: SlidersHorizontal, href: "/budget/control" }] : []}
    />
  );

  return (
    <div className="space-y-5 p-6">
      {header}
      {access.isLoading || cycles.isLoading ? (
        <LoadingState label={states.loading} />
      ) : !cycles.data?.length ? (
        <EmptyState
          icon={Wallet}
          title={k("emptyTitle")}
          description={canManage ? k("emptyManage") : k("emptyOthers")}
          action={canManage ? <Button variant="primary" icon={Plus} onClick={() => setOpenNew(true)}>{k("openCycle")}</Button> : undefined}
        />
      ) : (
        <>
          <Section
            title={cycle ? cycle.name : k("title")}
            description={cycle ? cycleLine(cycle, k, status) : undefined}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-44">
                  <Combobox
                    id="budget-cycle"
                    value={cycleId || null}
                    labels={{ ...comboboxLabels(t), placeholder: k("pickCycle") }}
                    options={(cycles.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
                    onChange={(v) => v && router.replace(`${pathname}?cycle=${v}`, { scroll: false })}
                  />
                </div>
                {canManage && cycle && cycle.status !== "locked" ? (
                  <Button icon={CalendarClock} onClick={() => setEditCycle(true)}>
                    {k("editCycle")}
                  </Button>
                ) : null}
                {canManage && cycle
                  ? CYCLE_TRANSITIONS[cycle.status].map((s, i) => (
                      <Button key={s} variant={i === 0 ? "primary" : "secondary"} onClick={() => setMove(s)}>
                        {k(`moveTo.${s}`)}
                      </Button>
                    ))
                  : null}
              </div>
            }
          >
            {cycle ? (
              <div className="flex flex-col gap-4">
                <section aria-label={k("kpiLabel")} className="ds-kpi-grid">
                  <Kpi label={k("kpi.requested")} value={money(totals.requested)} />
                  <Kpi label={k("kpi.lastYear", { year: cycle.fiscalYear - 1 })} value={money(totals.lastYear)} />
                  <Kpi label={k("kpi.revenue")} value={money(totals.revenue)} />
                  <Kpi label={k("kpi.approved")} value={k("kpi.approvedOf", { done: totals.approved, total: list.length })} />
                </section>
                {requests.error ? (
                  <ErrorState title={states.errorTitle} description={errText((requests.error as Error).message)} retryLabel={states.retry} onRetry={refresh} />
                ) : (
                  <StandardGrid
                    id="budget-requests"
                    label={k("requestsLabel")}
                    rows={list}
                    rowKey={(r) => r.requestId}
                    columns={columns}
                    loading={requests.isLoading}
                    empty={cycle.status === "draft" ? k("noRequestsDraft") : k("noRequests")}
                    rowHref={(r) => `/budget/request/${r.requestId}`}
                    totals={{
                      unit: k("total"),
                      lastYear: <MoneyCell value={totals.lastYear} locale={locale} currency="AZN" />,
                      requested: <MoneyCell value={totals.requested} locale={locale} currency="AZN" />,
                      revenue: <MoneyCell value={totals.revenue} locale={locale} currency="AZN" />,
                    }}
                    actionsWidth={44}
                    rowActions={(r) => (
                      <RowActionsMenu
                        label={k("rowActions", { unit: r.departmentName })}
                        items={[
                          { key: "open", label: k("openRequest"), icon: <FolderOpen size={16} />, onSelect: () => router.push(`/budget/request/${r.requestId}`) },
                          ...(decidable(r)
                            ? [
                                { key: "approve", label: k("approve"), icon: <Check size={16} />, onSelect: () => setApproving(r) },
                                { key: "cut", label: k("cut"), icon: <Scissors size={16} />, onSelect: () => router.push(`/budget/request/${r.requestId}?mode=cut`) },
                                { key: "return", label: k("return"), icon: <Undo2 size={16} />, destructive: true, onSelect: () => setReturning(r) },
                              ]
                            : []),
                        ]}
                      />
                    )}
                  />
                )}
              </div>
            ) : null}
          </Section>
        </>
      )}

      <CycleDialog
        open={openNew}
        mode="new"
        onOpenChange={setOpenNew}
        onDone={(id) => {
          setOpenNew(false);
          toast(k("cycleOpened"), undefined, "success");
          void refresh();
          if (id) router.replace(`${pathname}?cycle=${id}`, { scroll: false });
        }}
      />
      {cycle ? (
        <CycleDialog
          key={`${cycle.id}-${String(editCycle)}`}
          open={editCycle}
          mode="edit"
          cycle={cycle}
          onOpenChange={setEditCycle}
          onDone={() => {
            setEditCycle(false);
            toast(k("cycleSaved"), undefined, "success");
            void refresh();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={!!move}
        onOpenChange={(o) => !o && setMove(null)}
        danger={false}
        title={move && cycle ? k(`moveConfirm.${move}`, { name: cycle.name }) : ""}
        description={move ? k(`moveHint.${move}`) : undefined}
        labels={confirmDialogLabels(t, move ? k(`moveTo.${move}`) : "")}
        onConfirm={async () => {
          if (!move || !cycle) return;
          const r = await setBudgetCycleStatusAction(cycle.id, move);
          setMove(null);
          if (!r.success) toast(errText(r.error), undefined, "error");
          else toast(k("cycleMoved", { status: status(move) }), undefined, "success");
          void refresh();
        }}
      />
      <ConfirmDialog
        open={!!approving}
        onOpenChange={(o) => !o && setApproving(null)}
        danger={false}
        title={approving ? k("approveConfirm", { unit: approving.departmentName, amount: money(approving.expenseTotal) }) : ""}
        labels={confirmDialogLabels(t, k("approve"))}
        onConfirm={async () => {
          if (!approving) return;
          const r = await approveBudgetRequestAction(approving.requestId);
          setApproving(null);
          if (!r.success) toast(errText(r.error), undefined, "error");
          else toast(k("approved"), undefined, "success");
          void refresh();
        }}
      />
      <ReturnDialog
        unit={returning?.departmentName ?? ""}
        open={!!returning}
        onOpenChange={(o) => !o && setReturning(null)}
        onReturn={async (reason) => {
          if (!returning) return false;
          const r = await returnBudgetRequestAction(returning.requestId, reason);
          if (!r.success) {
            toast(errText(r.error), undefined, "error");
            return false;
          }
          setReturning(null);
          toast(k("returned"), undefined, "success");
          void refresh();
          return true;
        }}
      />
    </div>
  );
}

function cycleLine(c: BudgetCycle, k: (key: string, p?: Record<string, string | number>) => string, status: (s: string) => string): string {
  const parts = [status(c.status)];
  if (c.deadline) parts.push(k("deadlineOn", { date: formatGridDate(c.deadline) }));
  if (c.versionNo) parts.push(k("version", { no: c.versionNo }));
  return parts.join(" · ");
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="ds-card flex min-w-0 flex-col gap-1 p-4">
      <span className="ds-muted truncate text-[length:var(--ds-text-xs)]">{label}</span>
      <span className="ds-num truncate text-[length:var(--ds-text-xl)] font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function CycleDialog({
  open,
  mode,
  cycle,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  mode: "new" | "edit";
  cycle?: BudgetCycle;
  onOpenChange: (o: boolean) => void;
  onDone: (id?: string) => void;
}) {
  const { t, k, locale, errText } = useBudgetText();
  const nextYear = new Date().getFullYear() + 1;
  const [year, setYear] = useState(String(cycle?.fiscalYear ?? nextYear));
  const [name, setName] = useState(cycle?.name ?? "");
  const [deadline, setDeadline] = useState<string | null>(cycle?.deadline ?? null);
  const [note, setNote] = useState(cycle?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    const r =
      mode === "new"
        ? await openBudgetCycleAction({ year: Number(year), deadline, name: name.trim() || k("defaultName", { year }), note })
        : await updateBudgetCycleAction({ cycleId: cycle?.id ?? "", deadline, name, note });
    setBusy(false);
    if (!r.success) return setError(errText(r.error));
    onDone(mode === "new" && r.success ? (r.data as string) : undefined);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "new" ? k("openCycle") : k("editCycle")}
      description={mode === "new" ? k("openCycleHint") : undefined}
      labels={dialogLabels(t)}
      busy={busy}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} onClick={save}>
            {mode === "new" ? k("openCycle") : k("saveCycle")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {mode === "new" ? (
          <Field label={k("fields.year")} required>
            {({ id }) => <input id={id} className="ds-input" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))} />}
          </Field>
        ) : null}
        <Field label={k("fields.name")} hint={mode === "new" ? k("fields.nameHint", { year }) : undefined}>
          {({ id }) => <input id={id} className="ds-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={k("fields.deadline")} hint={k("fields.deadlineHint")}>
          {({ id }) => <DateField id={id} value={deadline} locale={locale} labels={dateFieldLabels(t)} onChange={(v) => setDeadline(v)} />}
        </Field>
        <Field label={k("fields.note")}>
          {({ id }) => <textarea id={id} className="ds-input min-h-20 w-full" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {error ? (
          <p role="alert" className="text-[length:var(--ds-text-sm)]" style={{ color: "var(--ds-danger)" }}>
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Return a request to its head; the reason is required (they see it on their request). */
export function ReturnDialog({ unit, open, onOpenChange, onReturn }: { unit: string; open: boolean; onOpenChange: (o: boolean) => void; onReturn: (reason: string) => Promise<boolean> }) {
  const { t, k } = useBudgetText();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const missing = touched && !reason.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setReason("");
          setTouched(false);
        }
        onOpenChange(o);
      }}
      title={k("returnTitle", { unit })}
      description={k("returnHint")}
      labels={dialogLabels(t)}
      busy={busy}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            icon={Undo2}
            loading={busy}
            onClick={async () => {
              setTouched(true);
              if (!reason.trim()) return;
              setBusy(true);
              const ok = await onReturn(reason.trim());
              setBusy(false);
              if (ok) {
                setReason("");
                setTouched(false);
              }
            }}
          >
            {k("return")}
          </Button>
        </>
      }
    >
      <Field label={k("fields.reason")} required error={missing ? t("budget.errors.reasonRequired") : null}>
        {({ id, describedBy, invalid }) => (
          <textarea
            id={id}
            className="ds-input min-h-24 w-full"
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            value={reason}
            maxLength={1000}
            onBlur={() => setTouched(true)}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}
