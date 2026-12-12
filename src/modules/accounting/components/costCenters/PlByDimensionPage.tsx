"use client";

import { useCallback, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileSpreadsheet, RefreshCw } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import { LookupScope } from "@/components/lookups";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Combobox, DateField, Drawer, ErrorState, Field, LoadingState, MoneyCell, PageFrame, PageHeader, SegmentedControl, Toolbar } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatMoney } from "@/lib/dates/localeDate";
import { isoDay } from "@/lib/home/dates";
import { downloadBlob, writeSheetBytes, XLSX_MIME, type XlsxModule } from "@/lib/export/exportXlsx";
import { patchBoldRows } from "@/lib/export/invoiceExport";
import {
  TOTAL,
  UNASSIGNED,
  buildPlMatrix,
  buildPlSheet,
  parsePlQuery,
  plFileName,
  plQueryString,
  unitTree,
  type PlCell,
  type PlCellLine,
  type PlDimension,
  type PlMatrix,
  type PlQuery,
  type PlSection,
  type PlValues,
} from "@/lib/accounting/costCentersPl";
import { loadPlByDimensionAction, loadPlCellLinesAction, loadPlFilterOptionsAction } from "../../actions/costCentersPl";

/** One line of the report grid: a section heading, an account, a section total or a profit line. */
type Line =
  | { kind: "heading"; key: string; label: string }
  | { kind: "account"; key: string; label: string; section: PlSection; coaId: string; values: PlValues }
  | { kind: "subtotal"; key: string; label: string; section: PlSection; values: PlValues }
  | { kind: "profit"; key: string; label: string; values: PlValues };

/**
 * CC-3 (COST_CENTERS): "Mənfəət və zərər: Şöbə / Layihə üzrə" at /dashboard/reports/cost-centers. Accounts down,
 * a column per Şöbə (or Layihə), "Təyin edilməyib" and the total across; the total column equals the existing P&L.
 * Every amount opens its journal lines. The filters live in the URL. The database limits a unit head to their units.
 */
export default function PlByDimensionPage() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const today = useMemo(() => isoDay(new Date()), []);
  const q = useMemo(() => parsePlQuery(params, today), [params, today]);
  const states = stateLabels(t);
  const k = useCallback((key: string, p?: Record<string, string | number>) => t(`costCenters.pl.${key}`, p), [t]);

  const setQuery = useCallback(
    (patch: Partial<PlQuery>) => {
      const qs = plQueryString({ ...q, ...patch }, today);
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, q, router, today]
  );

  const options = useQuery({
    queryKey: ["cost-centers", "pl-options"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await loadPlFilterOptionsAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const report = useQuery({
    queryKey: ["cost-centers", "pl", q.from, q.to, q.dimension, q.unitId, q.projectId],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const r = await loadPlByDimensionAction(q);
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });

  const matrix = useMemo(() => (report.data ? buildPlMatrix(report.data, k("unassigned"), locale) : null), [report.data, k, locale]);
  const lines = useMemo(() => (matrix ? toLines(matrix, k) : []), [matrix, k]);

  const [cell, setCell] = useState<{ cell: PlCell; title: string } | null>(null);
  const open = (c: PlCell, rowLabel: string, columnName: string) => setCell({ cell: c, title: `${rowLabel} · ${columnName}` });

  const message = (e: Error | null) => (e ? (t(e.message) === e.message ? k("errors.load") : t(e.message)) : null);
  const error = message(report.error as Error | null) ?? message(options.error as Error | null);

  const unitName = (id: string) => options.data?.units.find((u) => u.id === id)?.name ?? "";
  const projectName = (id: string) => options.data?.projects.find((p) => p.id === id)?.name ?? "";
  const filterLines = (): [string, string][] => {
    const out: [string, string][] = [
      [k("period"), `${formatGridDate(q.from)} — ${formatGridDate(q.to)}`],
      [k("groupBy"), k(`dimension.${q.dimension}`)],
    ];
    if (q.unitId) out.push([k("unit"), unitName(q.unitId)]);
    if (q.projectId) out.push([k("project"), projectName(q.projectId)]);
    return out;
  };

  const [exporting, setExporting] = useState(false);
  const exportXlsx = async () => {
    if (!matrix) return;
    setExporting(true);
    try {
      const sheet = buildPlSheet(
        matrix,
        {
          title: k("title"),
          account: k("account"),
          total: k("total"),
          sections: { revenue: k("sections.revenue"), cogs: k("sections.cogs"), expense: k("sections.expense") },
          sectionTotals: { revenue: k("sectionTotals.revenue"), cogs: k("sectionTotals.cogs"), expense: k("sectionTotals.expense") },
          grossProfit: k("grossProfit"),
          netProfit: k("netProfit"),
        },
        filterLines()
      );
      const XLSX = (await import("xlsx")) as unknown as XlsxModule;
      const bold = sheet.boldRows.map((r) => r + 1);
      const bytes = writeSheetBytes(XLSX, { name: k("sheetName").slice(0, 31), rows: sheet.rows, widths: sheet.widths }, (xml, style) => patchBoldRows(xml, style, bold));
      downloadBlob(new Blob([bytes as BlobPart], { type: XLSX_MIME }), plFileName(q));
    } catch {
      toast.error(k("errors.export"));
    } finally {
      setExporting(false);
    }
  };

  const money = (v: number | undefined) => <MoneyCell value={v ?? 0} locale={locale} currency={null} />;
  const columns: StandardColumn<Line>[] = matrix
    ? [
        {
          key: "label",
          header: k("account"),
          width: 300,
          cell: (r) =>
            r.kind === "heading" ? (
              <span className="font-semibold">{r.label}</span>
            ) : r.kind === "account" ? (
              <span className="ps-3" title={r.label}>{r.label}</span>
            ) : (
              <span className="font-semibold">{r.label}</span>
            ),
        },
        ...[...matrix.columns, { key: TOTAL, id: null, name: k("total") }].map<StandardColumn<Line>>((c) => ({
          key: `c:${c.key}`,
          header: c.name,
          type: "money",
          samples: ["1 234 567,89"],
          className: c.key === TOTAL ? "font-semibold" : c.key === UNASSIGNED ? "ds-muted" : undefined,
          cell: (r) => {
            if (r.kind === "heading") return null;
            const v = r.values[c.key] ?? 0;
            const strong = r.kind !== "account";
            // A profit line is computed, it has no journal lines of its own.
            if (r.kind === "profit" || v === 0) return <span className={strong ? "font-semibold" : undefined}>{money(v)}</span>;
            const target: PlCell = { column: c.key, section: r.section, coaId: r.kind === "account" ? r.coaId : null };
            return (
              <button
                type="button"
                className={`w-full text-end tabular-nums hover:underline focus-visible:underline ${strong ? "font-semibold" : ""}`}
                aria-label={k("openLines", { row: r.label, column: c.name })}
                onClick={() => open(target, r.label, c.name)}
              >
                {money(v)}
              </button>
            );
          },
        })),
      ]
    : [];

  const units = useMemo(() => unitTree(options.data?.units ?? [], locale), [options.data, locale]);
  const dateLabels = dateFieldLabels(t);
  const comboLabels = comboboxLabels(t);
  const empty = matrix !== null && (report.data?.length ?? 0) === 0;

  return (
    <PageLayout>
      <main className="app-page-content flex-1">
        <LookupScope>
          <PageFrame
            header={
              <PageHeader
                title={k("title")}
                description={k("description")}
                secondary={[
                  { id: "refresh", label: t("common.refresh"), icon: RefreshCw, onSelect: () => void report.refetch() },
                  { id: "excel", label: k("exportExcel"), icon: FileSpreadsheet, onSelect: () => void exportXlsx(), disabled: !matrix || exporting || empty },
                ]}
              />
            }
            toolbar={
              <Toolbar
                label={k("filters")}
                start={
                  <div className="flex w-full flex-wrap items-end gap-3">
                    <Field label={k("from")}>{({ id }) => <DateField id={id} value={q.from} locale={locale} labels={dateLabels} onChange={(v) => v && setQuery({ from: v > q.to ? q.to : v })} />}</Field>
                    <Field label={k("to")}>{({ id }) => <DateField id={id} value={q.to} locale={locale} labels={dateLabels} onChange={(v) => v && setQuery({ to: v, from: q.from > v ? v : q.from })} />}</Field>
                    <Field label={k("groupBy")}>
                      {() => (
                        <SegmentedControl
                          label={k("groupBy")}
                          size="sm"
                          value={q.dimension}
                          onValueChange={(v) => setQuery({ dimension: v as PlDimension })}
                          options={(["department", "project"] as const).map((id) => ({ id, label: k(`dimension.${id}`) }))}
                        />
                      )}
                    </Field>
                    <Field label={k("unit")}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          value={q.unitId || null}
                          clearable
                          labels={{ ...comboLabels, placeholder: options.data?.seesAll === false ? k("myUnits") : k("allUnits") }}
                          options={units.map((u) => ({ value: u.id, label: `${" ".repeat(u.depth)}${u.name}` }))}
                          onChange={(v) => setQuery({ unitId: v ?? "" })}
                        />
                      )}
                    </Field>
                    <Field label={k("project")}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          value={q.projectId || null}
                          clearable
                          labels={{ ...comboLabels, placeholder: k("allProjects") }}
                          options={(options.data?.projects ?? []).map((p) => ({ value: p.id, label: p.code ? `${p.code} · ${p.name}` : p.name }))}
                          onChange={(v) => setQuery({ projectId: v ?? "" })}
                        />
                      )}
                    </Field>
                  </div>
                }
              />
            }
          >
            <p className="ds-muted max-w-[72ch] text-[length:var(--ds-text-sm)]">{k("help")}</p>
            {error ? (
              <ErrorState title={states.errorTitle} description={error} retryLabel={states.retry} onRetry={() => void report.refetch()} />
            ) : !matrix ? (
              <LoadingState label={states.loading} rows={10} />
            ) : (
              <StandardGrid<Line>
                id={`cost-centers-pl-${q.dimension}`}
                label={k("title")}
                rows={empty ? [] : lines}
                rowKey={(r) => r.key}
                columns={columns}
                loading={report.isFetching}
                empty={k("empty")}
                defaultDensity="compact"
                showCount={false}
                onExport={empty ? undefined : () => void exportXlsx()}
                totals={
                  empty
                    ? null
                    : Object.fromEntries([
                        ["label", k("netProfit")],
                        ...[...matrix.columns.map((c) => c.key), TOTAL].map((key) => [`c:${key}`, money(matrix.netProfit[key])]),
                      ])
                }
              />
            )}
          </PageFrame>
        </LookupScope>
      </main>

      <CellLinesDrawer q={q} target={cell} onClose={() => setCell(null)} />
    </PageLayout>
  );
}

function toLines(m: PlMatrix, k: (key: string) => string): Line[] {
  const out: Line[] = [];
  for (const s of m.sections) {
    out.push({ kind: "heading", key: `h:${s.section}`, label: k(`sections.${s.section}`) });
    for (const a of s.accounts) {
      out.push({ kind: "account", key: `a:${s.section}:${a.coaId}`, label: `${a.code} ${a.name}`.trim(), section: s.section, coaId: a.coaId, values: a.values });
    }
    out.push({ kind: "subtotal", key: `s:${s.section}`, label: k(`sectionTotals.${s.section}`), section: s.section, values: s.totals });
    if (s.section === "cogs") out.push({ kind: "profit", key: "gross", label: k("grossProfit"), values: m.grossProfit });
  }
  return out;
}

/** The journal lines behind one amount, in a side panel (OVL-1). */
function CellLinesDrawer({ q, target, onClose }: { q: PlQuery; target: { cell: PlCell; title: string } | null; onClose: () => void }) {
  const { t, locale } = useI18n();
  const states = stateLabels(t);
  const k = (key: string, p?: Record<string, string | number>) => t(`costCenters.pl.${key}`, p);
  const lines = useQuery({
    queryKey: ["cost-centers", "pl-cell", q.from, q.to, q.dimension, q.unitId, q.projectId, target?.cell.column, target?.cell.section, target?.cell.coaId],
    enabled: target !== null,
    queryFn: async () => {
      const r = await loadPlCellLinesAction(q, target!.cell);
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const total = (lines.data ?? []).reduce((sum, l) => sum + Math.round(l.amount * 100), 0) / 100;
  const money = (v: number) => formatMoney(v, locale, { currency: null, decimals: 2 });
  const err = lines.error as Error | null;
  return (
    <Drawer open={target !== null} onOpenChange={(o) => !o && onClose()} title={k("linesTitle")} description={target?.title} labels={{ close: t("common.close") }}>
      {err ? (
        <ErrorState title={states.errorTitle} description={t(err.message) === err.message ? k("errors.load") : t(err.message)} retryLabel={states.retry} onRetry={() => void lines.refetch()} />
      ) : !lines.data ? (
        <LoadingState label={states.loading} rows={6} />
      ) : lines.data.length === 0 ? (
        <p className="ds-muted text-[length:var(--ds-text-sm)]">{k("noLines")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-[length:var(--ds-text-sm)]">
            {k("linesSummary", { count: lines.data.length, total: money(total) })}
            {lines.data.length >= 500 ? <span className="ds-muted"> {k("linesCapped")}</span> : null}
          </p>
          <ul className="flex flex-col divide-y divide-[color:var(--ds-border)]">
            {lines.data.map((l: PlCellLine) => (
              <li key={l.lineId} className="flex items-start justify-between gap-3 py-2 text-[length:var(--ds-text-sm)]">
                <div className="min-w-0">
                  <div className="font-medium">
                    {formatGridDate(l.entryDate)} · {l.entryNo || "—"}
                  </div>
                  <div className="ds-muted truncate" title={l.description}>{l.description || "—"}</div>
                  <div className="ds-muted truncate text-[length:var(--ds-text-xs)]">
                    {[`${l.coaCode} ${l.coaName}`.trim(), l.departmentName ?? k("unassigned"), l.projectName].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <span className="ds-num shrink-0 tabular-nums">{money(l.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Drawer>
  );
}

