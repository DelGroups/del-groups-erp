"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Chip, ConfirmDialog, DateCell, Dialog } from "@/design-system/components";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { useI18n } from "@/i18n/I18nProvider";
import { listPartyMergeRunsAction, mergePartiesAction, unmergePartiesAction } from "@/lib/actions/partyMerge";
import {
  isRunUndone,
  summarizeMerge,
  summarizeUnmerge,
  type MergePlan,
  type MergeRun,
  type MergeSummary,
} from "@/lib/partners/partyMerge";

/**
 * PARTY-5 (PARTY_MERGE flag, admins): merge a duplicate group into the card that stays, after a preview,
 * and undo a merge from the list of recent ones. The SQL functions do the work and log every change.
 */

interface Preview {
  partnerId: string;
  name: string;
  summary: MergeSummary | null;
  error: string | null;
}

export function MergeGroupDialog({
  plan,
  targetName,
  onClose,
  onMerged,
}: {
  plan: MergePlan | null;
  targetName: string;
  onClose: () => void;
  onMerged: (message: string) => void;
}) {
  const { t } = useI18n();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The preview: each other card's merge, listed only (nothing changes).
  const preview = useQuery({
    queryKey: ["party_merge_preview", plan?.targetId ?? "", ...(plan?.sources.map((x) => x.partnerId) ?? [])],
    enabled: plan !== null,
    gcTime: 0,
    staleTime: 0,
    queryFn: async (): Promise<Preview[]> => {
      const out: Preview[] = [];
      for (const source of plan?.sources ?? []) {
        const result = await mergePartiesAction(source.partnerId, plan!.targetId, false);
        out.push({
          ...source,
          summary: result.success ? summarizeMerge(result.data) : null,
          error: result.success ? null : result.error,
        });
      }
      return out;
    },
  });
  const previews = preview.isFetching ? null : (preview.data ?? null);
  const close = () => {
    setError(null);
    onClose();
  };

  const ready = previews !== null && previews.length > 0 && previews.every((p) => p.error === null);

  const merge = async () => {
    if (!plan || !ready) return;
    setWorking(true);
    setError(null);
    let merged = 0;
    for (const source of plan.sources) {
      const result = await mergePartiesAction(source.partnerId, plan.targetId, true);
      if (!result.success) {
        setError(`${source.name}: ${result.error}`);
        break;
      }
      merged += 1;
    }
    setWorking(false);
    if (merged > 0) onMerged(t("partyReport.merge.done", { count: merged, name: targetName }));
    if (merged === plan.sources.length) close();
  };

  const columns: StandardColumn<Preview>[] = [
    { key: "source", header: t("partyReport.merge.source"), type: "text", width: 220, cell: (p) => p.name || "—" },
    { key: "moved", header: t("partyReport.merge.moved"), type: "number", cell: (p) => p.summary?.moved ?? "—" },
    { key: "filled", header: t("partyReport.merge.filled"), type: "number", cell: (p) => p.summary?.filled ?? "—" },
    { key: "roles", header: t("partyReport.merge.roles"), type: "number", cell: (p) => p.summary?.roles ?? "—" },
    { key: "removed", header: t("partyReport.merge.removed"), type: "number", cell: (p) => p.summary?.removed ?? "—" },
    { key: "kept", header: t("partyReport.merge.kept"), type: "number", cell: (p) => p.summary?.kept ?? "—" },
    {
      key: "where",
      header: t("partyReport.merge.where"),
      type: "text",
      width: 280,
      cell: (p) => p.error ?? (p.summary?.tables.map((x) => `${x.table} (${x.rows})`).join(", ") || "—"),
    },
  ];

  const count = plan?.sources.length ?? 0;
  return (
    <Dialog
      open={plan !== null}
      onOpenChange={(open) => (!open && !working ? close() : undefined)}
      size="lg"
      title={t("partyReport.merge.dialogTitle", { name: targetName })}
      description={t("partyReport.merge.dialogDescription", { name: targetName })}
      labels={{ close: t("partyReport.merge.close") }}
      busy={working}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={working}>
            {t("partyReport.merge.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void merge()} disabled={!ready} loading={working}>
            {working ? t("partyReport.merge.working") : t("partyReport.merge.confirm", { count })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-party-merge-dialog="">
        {plan && plan.unlinked.length > 0 ? (
          <p className="ds-muted text-[length:var(--ds-text-sm)]">{t("partyReport.merge.unlinked", { count: plan.unlinked.length })}</p>
        ) : null}
        {count === 0 ? (
          <p>{t("partyReport.merge.noSources")}</p>
        ) : previews === null ? (
          <p role="status">{t("partyReport.merge.loading")}</p>
        ) : (
          <StandardGrid<Preview>
            id="settings-party-merge-preview"
            label={t("partyReport.merge.dialogTitle", { name: targetName })}
            columns={columns}
            rows={previews}
            rowKey={(p) => p.partnerId}
            defaultDensity="compact"
          />
        )}
        {previews?.some((p) => (p.summary?.kept ?? 0) > 0) ? (
          <p className="ds-muted text-[length:var(--ds-text-xs)]">{t("partyReport.merge.keptHint")}</p>
        ) : null}
        {error ? (
          <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

export function MergeRunsSection({ refreshKey, onUndone }: { refreshKey: number; onUndone: (message: string) => void }) {
  const { t, locale } = useI18n();
  const [undoing, setUndoing] = useState<MergeRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["party_merge_runs", refreshKey],
    queryFn: async (): Promise<MergeRun[]> => {
      const result = await listPartyMergeRunsAction();
      if (!result.success) throw new Error(result.error);
      return result.data;
    },
  });
  const runs = query.data ?? [];
  const loadError = query.error instanceof Error ? query.error.message : null;

  const status = (run: MergeRun) =>
    isRunUndone(run) ? (
      <Chip tone="neutral">{t("partyReport.merge.statusUndone")}</Chip>
    ) : run.undone > 0 ? (
      <Chip tone="warning">{t("partyReport.merge.statusPartly")}</Chip>
    ) : (
      <Chip tone="success">{t("partyReport.merge.statusDone")}</Chip>
    );

  const columns: StandardColumn<MergeRun>[] = [
    { key: "mergedAt", header: t("partyReport.merge.runColumns.mergedAt"), type: "datetime", cell: (r) => <DateCell value={r.mergedAt} locale={locale} time />, sortValue: (r) => r.mergedAt },
    { key: "source", header: t("partyReport.merge.runColumns.source"), type: "text", width: 220, cell: (r) => r.sourceName || "—", sortValue: (r) => r.sourceName },
    { key: "target", header: t("partyReport.merge.runColumns.target"), type: "text", width: 220, cell: (r) => r.targetName || "—", sortValue: (r) => r.targetName },
    { key: "changes", header: t("partyReport.merge.runColumns.changes"), type: "number", cell: (r) => r.changes, sortValue: (r) => r.changes },
    { key: "status", header: t("partyReport.merge.runColumns.status"), type: "status", cell: status },
  ];

  const undo = async () => {
    if (!undoing) return;
    setError(null);
    const result = await unmergePartiesAction(undoing.runId, true);
    if (!result.success) {
      // Shown above the list; the dialog closes.
      setError(result.error);
      return;
    }
    const { restored, conflicts } = summarizeUnmerge(result.data);
    onUndone(
      conflicts > 0
        ? t("partyReport.merge.undoneConflicts", { restored, conflicts })
        : t("partyReport.merge.undone", { restored }),
    );
    await query.refetch();
  };

  return (
    <section aria-labelledby="party-merge-runs" className="flex flex-col gap-2" data-party-merge-runs="">
      <h2 id="party-merge-runs" className="font-semibold">{t("partyReport.merge.runsTitle")}</h2>
      <p className="ds-muted text-[length:var(--ds-text-xs)]">{t("partyReport.merge.runsHint")}</p>
      {loadError || error ? (
        <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
          {loadError ?? error}
        </p>
      ) : null}
      <StandardGrid<MergeRun>
        id="settings-party-merge-runs"
        label={t("partyReport.merge.runsTitle")}
        columns={columns}
        rows={runs}
        rowKey={(r) => r.runId}
        loading={query.isFetching}
        empty={t("partyReport.merge.noRuns")}
        defaultDensity="compact"
        rowActions={(r) =>
          isRunUndone(r) ? null : (
            <Button variant="secondary" size="sm" onClick={() => setUndoing(r)}>
              {t("partyReport.merge.undo")}
            </Button>
          )
        }
      />
      <ConfirmDialog
        open={undoing !== null}
        onOpenChange={(open) => (!open ? setUndoing(null) : undefined)}
        title={t("partyReport.merge.undoTitle", { source: undoing?.sourceName ?? "", target: undoing?.targetName ?? "" })}
        description={t("partyReport.merge.undoDescription", { source: undoing?.sourceName ?? "" })}
        danger={false}
        labels={{
          close: t("partyReport.merge.close"),
          cancel: t("partyReport.merge.cancel"),
          confirm: t("partyReport.merge.undoConfirm"),
          working: t("partyReport.merge.undoWorking"),
        }}
        onConfirm={undo}
      />
    </section>
  );
}
