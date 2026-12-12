"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Eye, RefreshCw, Undo2 } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import PermissionGuard from "@/components/auth/PermissionGuard";
import { LookupScope } from "@/components/lookups";
import { SettingsV2Page, useSettingsV2 } from "@/components/settings/v2/SettingsV2Page";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import {
  Button,
  buttonClass,
  Chip,
  Combobox,
  ConfirmDialog,
  DateField,
  Dialog,
  ErrorState,
  Field,
  LoadingState,
  MoneyCell,
  PageHeader,
  RowActionsMenu,
  Section,
  SegmentedControl,
  Switch,
  ToastProvider,
  Toolbar,
  useToast,
} from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatGridDateTime, formatMoney } from "@/lib/dates/localeDate";
import { isoDay } from "@/lib/home/dates";
import { EMPTY_CC_DIMENSIONS, type CcDimensions } from "@/lib/accounting/costCenters";
import {
  ASSIGN_KINDS,
  assignChoiceError,
  assignQueryString,
  buildAssignDocs,
  docKey,
  parseAssignQuery,
  summarizePreview,
  totalsByKind,
  type AssignBatch,
  type AssignKind,
  type AssignMode,
  type AssignQuery,
  type AssignResult,
  type UnassignedDoc,
} from "@/lib/accounting/costCentersAssign";
import {
  applyAssignAction,
  loadAssignBatchesAction,
  loadAssignFilterOptionsAction,
  loadUnassignedDocumentsAction,
  previewAssignAction,
  undoAssignBatchAction,
  type AssignInput,
} from "../../actions/costCentersAssign";
import { DocumentCostCenterFields, useCostCenterPicker } from "./DocumentCostCenterFields";

const BACK = "/settings/cost-centers";

/**
 * CC-4 (COST_CENTERS): /settings/cost-centers/assign, "Köhnə sənədlərə Şöbə təyini". Posted expenses, sales,
 * purchases and payrolls whose P&L lines have no Şöbə; pick rows, give each its suggested Şöbə or one Şöbə (or a
 * split rule) for all plus a Layihə, preview, confirm. Every batch is logged and can be undone. Admins and
 * can_manage_finance; the database checks again.
 */
export default function AssignOldDocumentsPage() {
  const { t } = useI18n();
  const settingsV2 = useSettingsV2();
  const back = (
    <Link href={BACK} className={buttonClass("secondary", "md", "inline-flex items-center gap-1.5")}>
      <ArrowLeft className="h-4 w-4" aria-hidden />
      {t("costCenters.assign.back")}
    </Link>
  );
  const body = (
    <ToastProvider closeLabel={t("common.close")}>
      <Body />
    </ToastProvider>
  );
  if (settingsV2) {
    return (
      <SettingsV2Page id="cost-centers" permission="can_manage_finance" actions={back}>
        <h2 className="ds-section-title mb-3">{t("costCenters.assign.title")}</h2>
        {body}
      </SettingsV2Page>
    );
  }
  return (
    <PageLayout>
      <PermissionGuard permission="can_manage_finance">
        <div className="space-y-5 p-6">
          <PageHeader title={t("costCenters.assign.title")} description={t("costCenters.assign.description")} primary={back} />
          {body}
        </div>
      </PermissionGuard>
    </PageLayout>
  );
}

function Body() {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const today = useMemo(() => isoDay(new Date()), []);
  const q = useMemo(() => parseAssignQuery(params, today), [params, today]);
  const states = stateLabels(t);
  const k = useCallback((key: string, p?: Record<string, string | number>) => t(`costCenters.assign.${key}`, p), [t]);
  const errText = (e: string) => (e.startsWith("costCenters.") ? t(e) : k("errors.failed"));
  const setQuery = (patch: Partial<AssignQuery>) => {
    const qs = assignQueryString({ ...q, ...patch }, today);
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const picker = useCostCenterPicker();
  const options = useQuery({
    queryKey: ["cost-centers", "assign-options"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await loadAssignFilterOptionsAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const docsKey = ["cost-centers", "assign-docs", q.from, q.to, q.kind, q.partnerId, q.coaId, q.warehouseId];
  const list = useQuery({
    queryKey: docsKey,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const r = await loadUnassignedDocumentsAction(q);
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const batches = useQuery({
    queryKey: ["cost-centers", "assign-batches"],
    queryFn: async () => {
      const r = await loadAssignBatchesAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ["cost-centers", "assign-docs"] });
    void queryClient.invalidateQueries({ queryKey: ["cost-centers", "assign-batches"] });
    void queryClient.invalidateQueries({ queryKey: ["cost-centers", "pl"] });
  };

  const docs = useMemo(() => list.data ?? [], [list.data]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const chosen = useMemo(() => docs.filter((d) => selected.has(docKey(d))), [docs, selected]);
  const selectable = useMemo(() => docs.filter((d) => !d.closedPeriod), [docs]);
  const toggle = (d: UnassignedDoc) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const key = docKey(d);
      if (next.has(key)) next.delete(key);
      else if (!d.closedPeriod) next.add(key);
      return next;
    });
  const allSelected = selectable.length > 0 && selectable.every((d) => selected.has(docKey(d)));

  const [mode, setMode] = useState<AssignMode>("suggested");
  const [dims, setDims] = useState<CcDimensions>(EMPTY_CC_DIMENSIONS);
  const [overwrite, setOverwrite] = useState(false);
  const [preview, setPreview] = useState<{ input: AssignInput; result: AssignResult; withoutSuggestion: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<AssignBatch | null>(null);

  const departmentName = (id: string | null) => (id ? (picker?.departments.find((d) => d.id === id)?.name ?? null) : null);
  const ruleName = (id: string | null) => (id ? (picker?.rules.find((r) => r.id === id)?.name ?? null) : null);
  const money = (v: number) => formatMoney(v, locale, { currency: "AZN", decimals: 2 });

  const buildInput = () => {
    const built = buildAssignDocs(chosen, mode);
    const input: AssignInput = {
      docs: built.docs,
      departmentId: mode === "one" ? dims.departmentId : null,
      splitRuleId: mode === "one" ? dims.splitRuleId : null,
      projectId: dims.projectId,
      overwrite,
    };
    return { input, withoutSuggestion: built.withoutSuggestion };
  };
  const choiceError = assignChoiceError(mode, dims, chosen.length);

  const runPreview = async () => {
    const { input, withoutSuggestion } = buildInput();
    if (input.docs.length === 0) {
      toast(k("errors.noSuggestion"), undefined, "error");
      return;
    }
    setBusy(true);
    const r = await previewAssignAction(input);
    setBusy(false);
    if (!r.success) {
      toast(errText(r.error), undefined, "error");
      return;
    }
    setPreview({ input, result: r.data, withoutSuggestion });
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    const r = await applyAssignAction(preview.input);
    setBusy(false);
    if (!r.success) {
      toast(errText(r.error), undefined, "error");
      return;
    }
    setPreview(null);
    setSelected(new Set());
    toast(k("done", { documents: r.data.documents, lines: r.data.lines }), undefined, "success");
    reload();
  };
  const runUndo = async () => {
    if (!undo) return;
    const r = await undoAssignBatchAction(undo.id);
    if (!r.success) {
      toast(errText(r.error), undefined, "error");
      return;
    }
    toast(k("undone", { lines: r.data.lines }), undefined, "success");
    reload();
  };

  const kindLabel = (kind: AssignKind) => k(`kinds.${kind}`);
  const suggestionText = (d: UnassignedDoc) => {
    const name = ruleName(d.suggestedSplitRuleId) ?? departmentName(d.suggestedDepartmentId);
    return name ? `${name} · ${k(`sources.${d.suggestionSource ?? "document"}`)}` : "—";
  };
  const columns: StandardColumn<UnassignedDoc>[] = [
    { key: "kind", header: k("cols.kind"), cell: (d) => kindLabel(d.kind), samples: [k("kinds.purchase")] },
    { key: "docNo", header: k("cols.docNo"), cell: (d) => <span title={d.docNo}>{d.docNo || "—"}</span>, sortValue: (d) => d.docNo },
    { key: "docDate", header: k("cols.date"), type: "date", cell: (d) => (d.docDate ? formatGridDate(d.docDate) : "—"), sortValue: (d) => d.docDate },
    { key: "party", header: k("cols.party"), cell: (d) => d.partnerName ?? d.employeeName ?? "—", sortValue: (d) => d.partnerName ?? d.employeeName ?? "" },
    { key: "warehouse", header: k("cols.warehouse"), cell: (d) => d.warehouseName ?? "—" },
    { key: "lines", header: k("cols.lines"), type: "number", cell: (d) => String(d.lineCount), sortValue: (d) => d.lineCount },
    { key: "revenue", header: k("cols.revenue"), type: "money", cell: (d) => <MoneyCell value={d.revenue || null} locale={locale} currency={null} />, sortValue: (d) => d.revenue },
    { key: "cost", header: k("cols.cost"), type: "money", cell: (d) => <MoneyCell value={d.cost || null} locale={locale} currency={null} />, sortValue: (d) => d.cost },
    { key: "suggestion", header: k("cols.suggestion"), cell: (d) => <span title={suggestionText(d)}>{suggestionText(d)}</span> },
    {
      key: "status",
      header: k("cols.status"),
      samples: [k("closedPeriod")],
      cell: (d) => (d.closedPeriod ? <Chip tone="warning">{k("closedPeriod")}</Chip> : null),
    },
  ];

  const totals = totalsByKind(docs);
  const dateLabels = dateFieldLabels(t);
  const comboLabels = comboboxLabels(t);
  const error = list.error ? errText((list.error as Error).message) : null;
  const summary = preview ? summarizePreview(preview.result) : null;

  return (
    <LookupScope className="flex flex-col gap-4">
      <p className="ds-muted max-w-[72ch] text-[length:var(--ds-text-sm)]">{k("intro")}</p>

      <section aria-label={k("totalsLabel")} className="ds-kpi-grid">
        {totals.map((x) => (
          <div key={x.kind} className="ds-card flex min-w-0 flex-col gap-1 p-4">
            <span className="ds-muted truncate text-[length:var(--ds-text-xs)]">{kindLabel(x.kind)}</span>
            <span className="ds-num truncate text-[length:var(--ds-text-xl)] font-semibold tabular-nums">{k("docCount", { count: x.count })}</span>
            <span className="ds-muted truncate text-[length:var(--ds-text-xs)] tabular-nums">
              {x.revenue ? `${k("cols.revenue")}: ${money(x.revenue)}` : null}
              {x.revenue && x.cost ? " · " : null}
              {x.cost || !x.revenue ? `${k("cols.cost")}: ${money(x.cost)}` : null}
            </span>
          </div>
        ))}
      </section>

      <Toolbar
        label={k("filters")}
        start={
          <div className="flex w-full flex-wrap items-end gap-3">
            <Field label={k("from")}>{({ id }) => <DateField id={id} value={q.from} locale={locale} labels={dateLabels} onChange={(v) => v && setQuery({ from: v > q.to ? q.to : v })} />}</Field>
            <Field label={k("to")}>{({ id }) => <DateField id={id} value={q.to} locale={locale} labels={dateLabels} onChange={(v) => v && setQuery({ to: v, from: q.from > v ? v : q.from })} />}</Field>
            <Field label={k("cols.kind")}>
              {() => (
                <SegmentedControl
                  label={k("cols.kind")}
                  size="sm"
                  value={q.kind || "all"}
                  onValueChange={(v) => setQuery({ kind: v === "all" ? "" : (v as AssignKind) })}
                  options={[{ id: "all", label: k("kinds.all") }, ...ASSIGN_KINDS.map((id) => ({ id, label: k(`kinds.${id}`) }))]}
                />
              )}
            </Field>
            <Field label={k("partner")}>
              {({ id }) => (
                <Combobox id={id} value={q.partnerId || null} clearable labels={{ ...comboLabels, placeholder: k("any") }}
                  options={(options.data?.partners ?? []).map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => setQuery({ partnerId: v ?? "" })} />
              )}
            </Field>
            <Field label={k("account")}>
              {({ id }) => (
                <Combobox id={id} value={q.coaId || null} clearable labels={{ ...comboLabels, placeholder: k("any") }}
                  options={(options.data?.accounts ?? []).map((a) => ({ value: a.id, label: `${a.code} ${a.name}`.trim() }))} onChange={(v) => setQuery({ coaId: v ?? "" })} />
              )}
            </Field>
            <Field label={k("cols.warehouse")}>
              {({ id }) => (
                <Combobox id={id} value={q.warehouseId || null} clearable labels={{ ...comboLabels, placeholder: k("any") }}
                  options={(options.data?.warehouses ?? []).map((w) => ({ value: w.id, label: w.name }))} onChange={(v) => setQuery({ warehouseId: v ?? "" })} />
              )}
            </Field>
          </div>
        }
      />

      <Section
        title={k("assignTitle", { count: chosen.length })}
        description={k("assignHelp")}
        actions={
          <Button variant="primary" icon={Eye} onClick={() => void runPreview()} loading={busy && !preview} disabled={busy || choiceError !== null}>
            {k("preview")}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <SegmentedControl
            label={k("mode")}
            size="sm"
            value={mode}
            onValueChange={(v) => setMode(v as AssignMode)}
            options={[{ id: "suggested", label: k("modes.suggested") }, { id: "one", label: k("modes.one") }]}
          />
          <div className="grid gap-3 md:grid-cols-2">
            {mode === "one" ? (
              <DocumentCostCenterFields value={dims} onChange={setDims} allowRule />
            ) : (
              <DocumentCostCenterFields value={{ ...dims, departmentId: null, splitRuleId: null }} onChange={(next) => setDims({ ...dims, projectId: next.projectId })} />
            )}
          </div>
          {mode === "suggested" ? <p className="ds-muted text-[length:var(--ds-text-xs)]">{k("suggestedHelp")}</p> : null}
          <Switch checked={overwrite} onCheckedChange={setOverwrite} label={k("overwrite")} description={k("overwriteHelp")} />
          {choiceError && chosen.length > 0 ? <p className="text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-danger-strong)" }}>{t(choiceError)}</p> : null}
        </div>
      </Section>

      {error ? (
        <ErrorState title={states.errorTitle} description={error} retryLabel={states.retry} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <LoadingState label={states.loading} rows={8} />
      ) : (
        <StandardGrid<UnassignedDoc>
          id="cost-centers-assign"
          label={k("listTitle")}
          rows={docs}
          rowKey={docKey}
          columns={columns}
          loading={list.isFetching}
          empty={k("empty")}
          defaultDensity="compact"
          countText={k("docCount", { count: docs.length })}
          selection={{
            isSelected: (d) => selected.has(docKey(d)),
            toggle,
            allSelected,
            someSelected: chosen.length > 0 && !allSelected,
            toggleAll: () => setSelected(allSelected ? new Set() : new Set(selectable.map(docKey))),
          }}
        />
      )}

      <Section
        title={k("batchesTitle")}
        description={k("batchesHelp")}
        actions={<Button variant="secondary" icon={RefreshCw} onClick={() => void batches.refetch()}>{t("common.refresh")}</Button>}
      >
        {batches.error ? (
          <ErrorState title={states.errorTitle} description={errText((batches.error as Error).message)} retryLabel={states.retry} onRetry={() => void batches.refetch()} />
        ) : (
          <StandardGrid<AssignBatch>
            id="cost-centers-assign-batches"
            label={k("batchesTitle")}
            rows={batches.data ?? []}
            rowKey={(b) => b.id}
            loading={batches.isFetching}
            showCount={false}
            empty={k("noBatches")}
            defaultDensity="compact"
            columns={[
              { key: "when", header: k("cols.when"), type: "datetime", cell: (b) => formatGridDateTime(b.createdAt) },
              { key: "who", header: k("cols.who"), cell: (b) => b.createdByName ?? "—" },
              {
                key: "target",
                header: k("cols.target"),
                cell: (b) => {
                  const text = [b.perDocument ? k("modes.suggested") : (b.ruleName ?? b.departmentName), b.projectName].filter(Boolean).join(" · ") || "—";
                  return <span title={text}>{text}</span>;
                },
              },
              { key: "docs", header: k("cols.documents"), type: "number", cell: (b) => String(b.documentCount) },
              { key: "lines", header: k("cols.lines"), type: "number", cell: (b) => String(b.lineCount) },
              {
                key: "state",
                header: k("cols.status"),
                samples: [k("undoneOn", { date: "01.01.2026" })],
                cell: (b) => (b.undoneAt ? <Chip tone="neutral">{k("undoneOn", { date: formatGridDate(b.undoneAt) })}</Chip> : <Chip tone="success">{k("applied")}</Chip>),
              },
            ]}
            rowActions={(b) =>
              b.undoneAt ? null : (
                <RowActionsMenu label={k("actions")} items={[{ key: "undo", label: k("undo"), icon: <Undo2 size={16} />, destructive: true, onSelect: () => setUndo(b) }]} />
              )
            }
            actionsWidth={56}
          />
        )}
      </Section>

      <Dialog
        open={preview !== null}
        onOpenChange={(o) => !o && !busy && setPreview(null)}
        title={k("previewTitle")}
        description={k("previewHelp")}
        labels={{ close: t("common.close") }}
        busy={busy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPreview(null)} disabled={busy}>{t("common.cancel")}</Button>
            <Button variant="primary" onClick={() => void confirm()} loading={busy} disabled={!summary || summary.ok === 0}>
              {k("confirm", { count: summary?.ok ?? 0 })}
            </Button>
          </>
        }
      >
        {summary ? (
          <ul className="flex flex-col gap-1.5 text-[length:var(--ds-text-sm)]">
            <li>{k("summary.ok", { count: summary.ok, lines: summary.lines, amount: money(summary.amount) })}</li>
            {summary.parts > 0 ? <li>{k("summary.parts", { count: summary.parts })}</li> : null}
            {summary.nothing > 0 ? <li className="ds-muted">{k("summary.nothing", { count: summary.nothing })}</li> : null}
            {summary.periodClosed > 0 ? <li style={{ color: "var(--ds-warning-strong, inherit)" }}>{k("summary.periodClosed", { count: summary.periodClosed })}</li> : null}
            {preview && preview.withoutSuggestion > 0 ? <li className="ds-muted">{k("summary.withoutSuggestion", { count: preview.withoutSuggestion })}</li> : null}
            <li className="ds-muted">{k("summary.safe")}</li>
          </ul>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={undo !== null}
        onOpenChange={(o) => !o && setUndo(null)}
        title={k("undoTitle")}
        description={undo ? k("undoHelp", { documents: undo.documentCount, lines: undo.lineCount }) : undefined}
        labels={{ close: t("common.close"), cancel: t("common.cancel"), confirm: k("undo"), working: k("working") }}
        onConfirm={runUndo}
      />
    </LookupScope>
  );
}
