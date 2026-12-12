"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import PageLayout from "@/components/layout/PageLayout";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { buttonClass, ErrorState, PageHeader, SegmentedControl, useToast } from "@/design-system/components";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import {
  BUDGET_CONTROL_MODES,
  BUDGET_CONTROL_PERIODS,
  type BudgetControlMode,
  type BudgetControlPeriod,
  type BudgetControlRow,
} from "@/lib/accounting/budget";
import { loadBudgetAccessAction, loadBudgetControlAction, setBudgetControlAction } from "../../actions/budget";
import { BudgetToasts, useBudgetText } from "./BudgetHomePage";

/**
 * B1 (BUDGET): /budget/control. Per expense account: what happens when spending goes over the budget (only show,
 * warn, block) and whether the month or the year is compared. Stored now; B3 enforces it. Finance edits, the CEO
 * reads.
 */
export default function BudgetControlPage() {
  return (
    <PageLayout>
      <BudgetToasts>
        <Body />
      </BudgetToasts>
    </PageLayout>
  );
}

function Body() {
  const { t, k, errText } = useBudgetText();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const states = stateLabels(t);
  const [filter, setFilter] = useState<"all" | BudgetControlMode>("all");
  const [saving, setSaving] = useState<string | null>(null);

  const access = useQuery({
    queryKey: ["budget", "access"],
    queryFn: async () => {
      const r = await loadBudgetAccessAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const list = useQuery({
    queryKey: ["budget", "control"],
    queryFn: async () => {
      const r = await loadBudgetControlAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const canEdit = access.data?.canManage ?? false;
  const rows = useMemo(() => (list.data ?? []).filter((r) => filter === "all" || r.mode === filter), [list.data, filter]);

  const change = async (row: BudgetControlRow, mode: BudgetControlMode, period: BudgetControlPeriod) => {
    setSaving(row.coaId);
    const r = await setBudgetControlAction(row.coaId, mode, period);
    setSaving(null);
    if (!r.success) return toast(errText(r.error), undefined, "error");
    queryClient.setQueryData<BudgetControlRow[]>(["budget", "control"], (old) => (old ?? []).map((x) => (x.coaId === row.coaId ? { ...x, mode, period } : x)));
    toast(k("control.saved"), undefined, "success");
  };

  const modeOptions = BUDGET_CONTROL_MODES.map((m) => ({ id: m, label: k(`control.modes.${m}`), disabled: !canEdit }));
  const periodOptions = BUDGET_CONTROL_PERIODS.map((p) => ({ id: p, label: k(`control.periods.${p}`), disabled: !canEdit }));
  const columns: StandardColumn<BudgetControlRow>[] = [
    { key: "account", header: k("cols.account"), type: "text", width: 280, cell: (r) => `${r.code} ${r.name}`.trim(), sortValue: (r) => r.code },
    { key: "section", header: k("control.section"), type: "text", width: 140, cell: (r) => k(`sections.${r.section}`), sortValue: (r) => r.section },
    {
      key: "mode",
      header: k("control.mode"),
      type: "text",
      width: 280,
      cell: (r) => (
        <SegmentedControl
          size="sm"
          label={k("control.modeOf", { account: r.code })}
          value={r.mode}
          options={modeOptions}
          onValueChange={(v) => saving !== r.coaId && v !== r.mode && void change(r, v as BudgetControlMode, r.period)}
        />
      ),
      sortValue: (r) => r.mode,
    },
    {
      key: "period",
      header: k("control.period"),
      type: "text",
      width: 200,
      cell: (r) => (
        <SegmentedControl
          size="sm"
          label={k("control.periodOf", { account: r.code })}
          value={r.period}
          options={periodOptions}
          onValueChange={(v) => saving !== r.coaId && v !== r.period && void change(r, r.mode, v as BudgetControlPeriod)}
        />
      ),
      sortValue: (r) => r.period,
    },
  ];

  const error = (access.error ?? list.error) as Error | null;
  return (
    <div className="space-y-5 p-6">
      <PageHeader
        title={k("control.title")}
        description={k("control.description")}
        primary={
          <Link href="/budget" className={buttonClass("secondary", "md", "inline-flex items-center gap-1.5")}>
            <ArrowLeft size={16} aria-hidden />
            {k("title")}
          </Link>
        }
      />
      {error ? (
        <ErrorState
          title={error.message === "budget.errors.forbidden" ? k("noAccessTitle") : states.errorTitle}
          description={errText(error.message)}
          retryLabel={states.retry}
          onRetry={() => void queryClient.invalidateQueries({ queryKey: ["budget"] })}
        />
      ) : (
        <>
          <p className="ds-muted max-w-[72ch] text-[length:var(--ds-text-sm)]">{canEdit ? k("control.intro") : k("control.readOnly")}</p>
          <StandardGrid
            id="budget-control"
            label={k("control.title")}
            rows={rows}
            rowKey={(r) => r.coaId}
            columns={columns}
            loading={list.isLoading || access.isLoading}
            empty={k("control.empty")}
            toolbarStart={
              <SegmentedControl
                label={k("control.filter")}
                size="sm"
                value={filter}
                onValueChange={(v) => setFilter(v as "all" | BudgetControlMode)}
                options={[{ id: "all", label: k("control.all") }, ...BUDGET_CONTROL_MODES.map((m) => ({ id: m, label: k(`control.modes.${m}`) }))]}
              />
            }
          />
        </>
      )}
    </div>
  );
}
