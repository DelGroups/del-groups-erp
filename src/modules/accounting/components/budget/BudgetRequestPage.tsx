"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Check, Copy, Equal, History, Percent, Save, Scissors, Send, Undo2, X } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import { LineGrid, LineNumberCell, LineText, LineTextCell, type LineColumn } from "@/components/line-grid";
import {
  Button,
  Chip,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Section,
  Switch,
  Toolbar,
  useToast,
  useUnsavedChangesGuard,
} from "@/design-system/components";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { confirmDialogLabels, dialogLabels, leaveDialogLabels, stateLabels } from "@/i18n/uiUnifiedLabels";
import { dateFormat, formatGridDate, formatGridDateTime } from "@/lib/dates/localeDate";
import {
  CHIP_TONE,
  MONTHS,
  adjustByPercent,
  copyLastYear,
  cutError,
  diffVsLastYear,
  groupBySection,
  linesForCut,
  linesForSave,
  monthTotals,
  rowTotal,
  spreadEvenly,
  spreadLikeLastYear,
  type BudgetLine,
  type BudgetRequestDetail,
  type BudgetSection,
} from "@/lib/accounting/budget";
import {
  approveBudgetRequestAction,
  cutBudgetRequestAction,
  loadBudgetRequestAction,
  returnBudgetRequestAction,
  saveBudgetRequestAction,
  setBudgetRequestRevenueAction,
  submitBudgetRequestAction,
} from "../../actions/budget";
import { BudgetToasts, ReturnDialog, useBudgetText } from "./BudgetHomePage";

/**
 * B1 (BUDGET): one unit's request (/budget/request/[id]). The head fills a grid of P&L accounts × 12 months next
 * to last year's actuals of the unit and sends it; the CEO approves, cuts (?mode=cut; the original stays) or
 * returns it with a reason. Grouped like the P&L: revenue targets, cost of sales, expenses (UI-3 line grids).
 */
export default function BudgetRequestPage({ requestId }: { requestId: string }) {
  return (
    <PageLayout>
      <BudgetToasts>
        <Body requestId={requestId} />
      </BudgetToasts>
    </PageLayout>
  );
}

type Mode = "view" | "edit" | "cut";
type Scope = { kind: "all" } | { kind: "row"; coaId: string };

function Body({ requestId }: { requestId: string }) {
  const { t, k, locale, errText, money } = useBudgetText();
  const { toast } = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const states = stateLabels(t);

  const detail = useQuery({
    queryKey: ["budget", "request", requestId],
    queryFn: async () => {
      const r = await loadBudgetRequestAction(requestId);
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });

  if (detail.error) {
    const e = (detail.error as Error).message;
    return (
      <div className="space-y-5 p-6">
        <PageHeader title={k("requestTitle")} />
        <ErrorState title={e === "budget.errors.forbidden" ? k("noAccessTitle") : states.errorTitle} description={errText(e)} retryLabel={states.retry} onRetry={() => void detail.refetch()} />
      </div>
    );
  }
  if (!detail.data) {
    return (
      <div className="space-y-5 p-6">
        <PageHeader title={k("requestTitle")} />
        <LoadingState label={states.loading} variant="form" />
      </div>
    );
  }
  return (
    <Editor
      // A new server copy (after save, approve, return) starts the editor again.
      key={`${detail.dataUpdatedAt}`}
      detail={detail.data}
      initialMode={params.get("mode") === "cut" && detail.data.canDecide ? "cut" : detail.data.canEdit ? "edit" : "view"}
      onChanged={async () => {
        await queryClient.invalidateQueries({ queryKey: ["budget"] });
      }}
      k={k}
      t={t}
      locale={locale}
      errText={errText}
      money={money}
      toast={toast}
      onBack={() => router.push(`/budget?cycle=${detail.data.cycleId}`)}
    />
  );
}

function Editor({
  detail,
  initialMode,
  onChanged,
  k,
  t,
  locale,
  errText,
  money,
  toast,
  onBack,
}: {
  detail: BudgetRequestDetail;
  initialMode: Mode;
  onChanged: () => Promise<void>;
  k: (key: string, p?: Record<string, string | number>) => string;
  t: (key: string, p?: Record<string, string | number>) => string;
  locale: string;
  errText: (e: string) => string;
  money: (v: number) => string;
  toast: ReturnType<typeof useToast>["toast"];
  onBack: () => void;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [lines, setLines] = useState<BudgetLine[]>(detail.lines);
  const [busy, setBusy] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [returning, setReturning] = useState(false);
  const [cutReason, setCutReason] = useState<string | null>(null);
  const [percentScope, setPercentScope] = useState<Scope | null>(null);
  const [hideEmpty, setHideEmpty] = useState(initialMode === "view");

  const dirty = useMemo(
    () => lines.some((l, i) => l.comment !== detail.lines[i]?.comment || l.amounts.some((x, m) => x !== detail.lines[i]?.amounts[m])),
    [lines, detail.lines]
  );
  const leaveGuard = useUnsavedChangesGuard(dirty && mode !== "view", leaveDialogLabels(t));
  const base = useMemo(() => new Map(detail.lines.map((l) => [l.coaId, l.amounts])), [detail.lines]);

  const monthNames = useMemo(() => {
    const f = dateFormat(locale, { month: "short" });
    return Array.from({ length: MONTHS }, (_, i) => f.format(new Date(2001, i, 15)));
  }, [locale]);

  const update = useCallback((coaId: string, patch: (l: BudgetLine) => Partial<BudgetLine>) => {
    setLines((ls) => ls.map((l) => (l.coaId === coaId ? { ...l, ...patch(l) } : l)));
  }, []);
  const updateAll = (patch: (l: BudgetLine) => Partial<BudgetLine>) => setLines((ls) => ls.map((l) => ({ ...l, ...patch(l) })));

  const editing = mode === "edit";
  const cutting = mode === "cut";
  const visible = lines.filter((l) => !hideEmpty || rowTotal(l.amounts) > 0 || rowTotal(l.actual) !== 0 || l.comment || (l.original && rowTotal(l.original) > 0));
  const groups = groupBySection(visible);
  const anyOriginal = lines.some((l) => l.original);
  const expense = lines.filter((l) => l.section !== "revenue");
  const revenue = lines.filter((l) => l.section === "revenue");
  const expenseTotal = rowTotal(monthTotals(expense));
  const lastYearExpense = rowTotal(monthTotals(expense.map((l) => ({ amounts: l.actual }))));
  const revenueTotal = rowTotal(monthTotals(revenue));
  const cutProblems = cutting ? lines.map((l) => (base.get(l.coaId) ? cutError(base.get(l.coaId)!, l.amounts) : null)).filter((e) => e === "cutIncrease" || e === "negative") : [];

  const lineName = (l: BudgetLine) => `${l.code} ${l.nameI18n?.[locale] || l.name}`.trim();
  const sectionTitle = (s: BudgetSection) => k(`sections.${s}`);

  const columnsFor = (section: BudgetSection, rowsOf: BudgetLine[]): LineColumn<BudgetLine>[] => {
    const totals = monthTotals(rowsOf);
    const cols: LineColumn<BudgetLine>[] = [
      {
        key: "account",
        header: k("cols.account"),
        type: "text",
        width: 240,
        cell: (l) => <LineText>{lineName(l)}</LineText>,
        total: <LineText>{k("sectionTotal", { section: sectionTitle(section) })}</LineText>,
      },
      {
        key: "lastYear",
        header: k("cols.lastYear", { year: detail.fiscalYear - 1 }),
        hint: k("cols.lastYearHint"),
        type: "money",
        width: 120,
        cell: (l) => <LineText muted>{money(rowTotal(l.actual))}</LineText>,
        total: <LineText muted>{money(rowTotal(monthTotals(rowsOf.map((l) => ({ amounts: l.actual })))))}</LineText>,
      },
    ];
    for (let m = 0; m < MONTHS; m++) {
      cols.push({
        key: `m${m}`,
        header: monthNames[m],
        hint: k("cols.monthHint", { year: detail.fiscalYear - 1 }),
        type: "money",
        width: 104,
        cell: (l, ctx) =>
          editing || cutting ? (
            <LineNumberCell ctx={ctx} value={l.amounts[m]} min={0} onChange={(v) => update(l.coaId, (x) => ({ amounts: x.amounts.map((a, i) => (i === m ? Math.max(0, v ?? 0) : a)) }))} />
          ) : (
            <LineText>{money(l.amounts[m])}</LineText>
          ),
        error: cutting ? (l) => ((base.get(l.coaId)?.[m] ?? 0) < l.amounts[m] ? t("budget.errors.cutIncrease") : null) : undefined,
        total: <LineText>{money(totals[m])}</LineText>,
      });
    }
    cols.push(
      {
        key: "total",
        header: k("cols.yearTotal", { year: detail.fiscalYear }),
        hint: editing ? k("cols.yearTotalHint") : undefined,
        type: "money",
        width: 130,
        cell: (l, ctx) =>
          editing ? (
            <LineNumberCell ctx={ctx} value={rowTotal(l.amounts)} min={0} onChange={(v) => update(l.coaId, () => ({ amounts: spreadEvenly(v ?? 0) }))} />
          ) : (
            <LineText className="font-semibold">{money(rowTotal(l.amounts))}</LineText>
          ),
        total: <LineText className="font-semibold">{money(rowTotal(totals))}</LineText>,
      },
      {
        key: "diff",
        header: k("cols.diff"),
        type: "number",
        width: 86,
        cell: (l) => <LineText muted>{percentText(diffVsLastYear(rowTotal(l.amounts), rowTotal(l.actual)).percent)}</LineText>,
      }
    );
    if (anyOriginal) {
      cols.push({
        key: "original",
        header: k("cols.original"),
        hint: k("cols.originalHint"),
        type: "money",
        width: 120,
        cell: (l) => <LineText muted>{l.original ? money(rowTotal(l.original)) : "—"}</LineText>,
      });
    }
    cols.push({
      key: "comment",
      header: k("cols.comment"),
      type: "text",
      width: 220,
      cell: (l, ctx) => (editing ? <LineTextCell ctx={ctx} value={l.comment} maxLength={500} placeholder={k("commentPlaceholder")} onChange={(v) => update(l.coaId, () => ({ comment: v ?? "" }))} /> : <LineText muted>{l.comment || "—"}</LineText>),
    });
    return cols;
  };

  const run = async (fn: () => Promise<{ success: boolean; error?: string }>, done: string) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (!r.success) {
      toast(errText(r.error ?? ""), undefined, "error");
      return false;
    }
    toast(done, undefined, "success");
    await onChanged();
    return true;
  };
  const save = () => run(() => saveBudgetRequestAction(detail.id, linesForSave(lines)), k("saved"));
  const submit = () =>
    run(async () => {
      const s = await saveBudgetRequestAction(detail.id, linesForSave(lines));
      if (!s.success) return s;
      return submitBudgetRequestAction(detail.id);
    }, k("submitted"));

  const applyPercent = (percent: number, scope: Scope) => {
    if (scope.kind === "all") updateAll((l) => ({ amounts: adjustByPercent(rowTotal(l.amounts) > 0 ? l.amounts : copyLastYear(l.actual), percent) }));
    else update(scope.coaId, (l) => ({ amounts: adjustByPercent(rowTotal(l.amounts) > 0 ? l.amounts : copyLastYear(l.actual), percent) }));
  };

  const title = k("requestHeading", { unit: detail.departmentName, year: detail.fiscalYear });
  const status = <Chip tone={CHIP_TONE[detail.status]}>{k(`status.${detail.status}`)}</Chip>;
  let primary: React.ReactNode = null;
  const secondary: { id: string; label: string; icon?: typeof Save; onSelect?: () => void; disabled?: boolean }[] = [];
  if (editing) {
    primary = (
      <Button variant="primary" icon={Send} loading={busy} onClick={() => setConfirmSubmit(true)}>
        {k("submit")}
      </Button>
    );
    secondary.push({ id: "save", label: k("save"), icon: Save, onSelect: () => void save(), disabled: busy || !dirty });
  } else if (cutting) {
    primary = (
      <Button variant="primary" icon={Check} loading={busy} disabled={cutProblems.length > 0 || linesForCut(detail.lines, lines).length === 0} onClick={() => setCutReason("")}>
        {k("cutAndApprove")}
      </Button>
    );
    secondary.push({
      id: "cancelCut",
      label: k("cancelCut"),
      icon: X,
      onSelect: () => {
        setLines(detail.lines);
        setMode("view");
      },
    });
  } else if (detail.canDecide) {
    primary = (
      <Button variant="primary" icon={Check} loading={busy} onClick={() => setConfirmApprove(true)}>
        {k("approve")}
      </Button>
    );
    secondary.push({ id: "cut", label: k("cut"), icon: Scissors, onSelect: () => setMode("cut") });
  }
  if (detail.canReturn && !cutting) secondary.push({ id: "return", label: k("return"), icon: Undo2, onSelect: () => setReturning(true) });

  return (
    <div className="space-y-5 p-6">
      {leaveGuard}
      <PageHeader title={title} status={status} description={headerLine(detail, k)} primary={primary} secondary={secondary} more={[{ id: "back", label: k("backToCycle"), icon: BarChart3, onSelect: onBack }]} />

      {detail.status === "returned" && detail.returnReason ? (
        <div className="ds-card flex flex-col gap-1 p-4" role="status" style={{ borderColor: "var(--ds-warning)" }}>
          <span className="font-semibold">{k("returnedBanner")}</span>
          <span className="whitespace-pre-wrap">{detail.returnReason}</span>
        </div>
      ) : null}
      {cutting ? (
        <div className="ds-card p-4" role="status">
          {k("cutHint")}
        </div>
      ) : null}

      <section aria-label={k("kpiLabel")} className="ds-kpi-grid">
        <Kpi label={k("kpi.requested")} value={money(expenseTotal)} />
        <Kpi label={k("kpi.lastYear", { year: detail.fiscalYear - 1 })} value={money(lastYearExpense)} />
        <Kpi label={k("kpi.diff")} value={`${money(expenseTotal - lastYearExpense)} · ${percentText(diffVsLastYear(expenseTotal, lastYearExpense).percent)}`} />
        {detail.revenueTargets ? <Kpi label={k("kpi.revenue")} value={money(revenueTotal)} /> : null}
      </section>

      <Toolbar
        label={k("fillLabel")}
        start={
          <div className="flex flex-wrap items-center gap-2">
            {editing ? (
              <>
                <Button size="sm" icon={Equal} onClick={() => updateAll((l) => ({ amounts: spreadEvenly(rowTotal(l.amounts)) }))}>
                  {k("fill.spreadEvenly")}
                </Button>
                <Button size="sm" icon={BarChart3} onClick={() => updateAll((l) => ({ amounts: spreadLikeLastYear(rowTotal(l.amounts), l.actual) }))}>
                  {k("fill.spreadLikeLastYear")}
                </Button>
                <Button size="sm" icon={Copy} onClick={() => updateAll((l) => ({ amounts: copyLastYear(l.actual) }))}>
                  {k("fill.copyLastYear")}
                </Button>
                <Button size="sm" icon={Percent} onClick={() => setPercentScope({ kind: "all" })}>
                  {k("fill.percent")}
                </Button>
              </>
            ) : null}
            <Switch checked={hideEmpty} onCheckedChange={setHideEmpty} label={k("hideEmpty")} />
            {detail.canManage && (detail.status === "draft" || detail.status === "returned") && detail.cycleStatus !== "approved" && detail.cycleStatus !== "locked" ? (
              <Switch
                checked={detail.revenueTargets}
                busy={busy}
                label={k("revenueTargets")}
                description={k("revenueTargetsHint")}
                onCheckedChange={(on) => void run(() => setBudgetRequestRevenueAction(detail.id, on), k("saved"))}
              />
            ) : null}
          </div>
        }
      />

      {groups.length === 0 ? (
        <p className="ds-muted">{k("noRows")}</p>
      ) : (
        groups.map((g) => (
          <Section key={g.section} title={sectionTitle(g.section)} description={g.section === "revenue" ? k("revenueHint") : undefined}>
            <LineGrid
              id={`budget-${g.section}`}
              label={sectionTitle(g.section)}
              lines={g.lines}
              lineKey={(l) => l.coaId}
              lineLabel={(l) => lineName(l)}
              columns={columnsFor(g.section, g.lines)}
              labels={{ ...lineGridLabels(t), empty: k("noRows") }}
              editable={editing || cutting}
              rowMenuItems={
                editing
                  ? (l) => [
                      { key: "copy", label: k("fill.copyLastYear"), icon: <Copy size={16} />, onSelect: () => update(l.coaId, (x) => ({ amounts: copyLastYear(x.actual) })) },
                      { key: "pattern", label: k("fill.spreadLikeLastYear"), icon: <BarChart3 size={16} />, onSelect: () => update(l.coaId, (x) => ({ amounts: spreadLikeLastYear(rowTotal(x.amounts), x.actual) })) },
                      { key: "percent", label: k("fill.percent"), icon: <Percent size={16} />, onSelect: () => setPercentScope({ kind: "row", coaId: l.coaId }) },
                    ]
                  : undefined
              }
            />
          </Section>
        ))
      )}

      <Section title={k("history")}>
        {detail.history.length === 0 ? (
          <p className="ds-muted">{k("noHistory")}</p>
        ) : (
          <ol className="flex flex-col gap-3" aria-label={k("history")}>
            {detail.history.map((h) => (
              <li key={h.id} className="flex gap-3">
                <History size={16} aria-hidden className="mt-1 shrink-0" />
                <div className="flex min-w-0 flex-col">
                  <span>
                    <span className="font-semibold">{k(`actions.${h.action}`)}</span>
                    {h.actorName ? ` · ${h.actorName}` : ""} · <span className="ds-muted">{formatGridDateTime(h.at)}</span>
                  </span>
                  {h.action === "cut" && h.oldTotal !== null && h.newTotal !== null ? <span className="ds-muted tabular-nums">{k("cutTotals", { from: money(h.oldTotal), to: money(h.newTotal) })}</span> : null}
                  {h.reason ? <span className="whitespace-pre-wrap">{h.reason}</span> : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <ConfirmDialog
        open={confirmSubmit}
        onOpenChange={setConfirmSubmit}
        danger={false}
        title={k("submitConfirm", { unit: detail.departmentName })}
        description={k("submitHint", { amount: money(expenseTotal) })}
        labels={confirmDialogLabels(t, k("submit"))}
        onConfirm={async () => {
          await submit();
          setConfirmSubmit(false);
        }}
      />
      <ConfirmDialog
        open={confirmApprove}
        onOpenChange={setConfirmApprove}
        danger={false}
        title={k("approveConfirm", { unit: detail.departmentName, amount: money(expenseTotal) })}
        labels={confirmDialogLabels(t, k("approve"))}
        onConfirm={async () => {
          await run(() => approveBudgetRequestAction(detail.id), k("approved"));
          setConfirmApprove(false);
        }}
      />
      <Dialog
        open={cutReason !== null}
        onOpenChange={(o) => !o && setCutReason(null)}
        title={k("cutConfirm", { unit: detail.departmentName })}
        description={k("cutConfirmHint", { from: money(rowTotal(monthTotals(detail.lines.filter((l) => l.section !== "revenue")))), to: money(expenseTotal) })}
        labels={dialogLabels(t)}
        busy={busy}
        footer={
          <>
            <Button onClick={() => setCutReason(null)} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              icon={Check}
              loading={busy}
              onClick={async () => {
                const ok = await run(() => cutBudgetRequestAction(detail.id, linesForCut(detail.lines, lines), cutReason ?? ""), k("cutDone"));
                if (ok) setCutReason(null);
              }}
            >
              {k("cutAndApprove")}
            </Button>
          </>
        }
      >
        <Field label={k("fields.cutReason")}>
          {({ id }) => <textarea id={id} className="ds-input min-h-20 w-full" value={cutReason ?? ""} maxLength={1000} onChange={(e) => setCutReason(e.target.value)} />}
        </Field>
      </Dialog>
      <ReturnDialog
        unit={detail.departmentName}
        open={returning}
        onOpenChange={setReturning}
        onReturn={async (reason) => {
          const ok = await run(() => returnBudgetRequestAction(detail.id, reason), k("returned"));
          if (ok) setReturning(false);
          return ok;
        }}
      />
      <PercentDialog
        open={!!percentScope}
        onOpenChange={(o) => !o && setPercentScope(null)}
        onApply={(p) => {
          if (percentScope) applyPercent(p, percentScope);
          setPercentScope(null);
        }}
      />
    </div>
  );
}

function percentText(p: number | null): string {
  return p === null ? "—" : `${p > 0 ? "+" : ""}${p.toFixed(1)}%`;
}

function headerLine(d: BudgetRequestDetail, k: (key: string, p?: Record<string, string | number>) => string): string {
  const parts = [d.cycleName];
  if (d.headName) parts.push(k("headIs", { name: d.headName }));
  if (d.deadline) parts.push(k("deadlineOn", { date: formatGridDate(d.deadline) }));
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

/** +/- %: every month of the rows (or of last year's months when a row is empty) changed by a percentage. */
function PercentDialog({ open, onOpenChange, onApply }: { open: boolean; onOpenChange: (o: boolean) => void; onApply: (percent: number) => void }) {
  const { t, k } = useBudgetText();
  const [text, setText] = useState("10");
  const value = Number(text.replace(",", "."));
  const valid = text.trim() !== "" && Number.isFinite(value) && value >= -100 && value <= 1000;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={k("fill.percent")}
      description={k("fill.percentHint")}
      labels={dialogLabels(t)}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button variant="primary" icon={Percent} disabled={!valid} onClick={() => onApply(value)}>
            {k("fill.apply")}
          </Button>
        </>
      }
    >
      <Field label={k("fill.percentField")} error={valid ? null : k("fill.percentRange")}>
        {({ id, describedBy }) => <input id={id} className="ds-input" inputMode="decimal" aria-describedby={describedBy} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
    </Dialog>
  );
}
