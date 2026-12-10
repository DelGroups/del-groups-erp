"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import PermissionGuard from "@/components/auth/PermissionGuard";
import SettingsTabs from "@/components/settings/SettingsTabs";
import { SettingsV2Page, useSettingsV2 } from "@/components/settings/v2/SettingsV2Page";
import { useAuth } from "@/components/auth/AuthProvider";
import { Button, Chip, MoneyCell, PageHeader, RowActionsMenu } from "@/design-system/components";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { usePartyScreen } from "@/components/partners/PartyScreenFlag";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchPartyReportAction } from "@/lib/actions/partyReport";
import {
  groupPartyDuplicates,
  groupPartyLinks,
  partyDetailFields,
  partyHref,
  partyReportCounts,
  type PartyReportRow,
} from "@/lib/partners/partyReport";
import { planGroupMerge, type MergePlan } from "@/lib/partners/partyMerge";
import { MergeGroupDialog, MergeRunsSection } from "./PartyMerge";
import { BalanceDifferencesSection } from "./BalanceDifferences";

/**
 * PARTY-1: Settings > Counterparty check (admins). The same company recorded as several customers,
 * suppliers, partners or consignment shops (same VÖEN, name or phone), and records that are not linked
 * together. Read-only, unless PARTY_MERGE is on (PARTY-5): then an admin merges a group into the card that
 * stays ("Keep this one" in the row menu), after a preview, and can undo a merge from the recent list.
 */
export default function PartyReportPage({ mergeEnabled = false, balancesEnabled = false }: { mergeEnabled?: boolean; balancesEnabled?: boolean }) {
  const { t, locale } = useI18n();
  const { isAdmin } = useAuth();
  const settingsV2 = useSettingsV2();
  const partyScreen = usePartyScreen();

  const query = useQuery({
    queryKey: ["party_unification_report"],
    enabled: isAdmin,
    queryFn: async (): Promise<PartyReportRow[]> => {
      const result = await fetchPartyReportAction();
      if (!result.success) throw new Error(result.error);
      return result.data;
    },
  });
  const rows = useMemo(() => query.data ?? [], [query.data]);
  const groups = useMemo(() => groupPartyDuplicates(rows), [rows]);
  const links = useMemo(() => groupPartyLinks(rows), [rows]);
  const counts = useMemo(() => partyReportCounts(rows), [rows]);
  const loading = query.isFetching;
  const [merging, setMerging] = useState<{ plan: MergePlan; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [runsKey, setRunsKey] = useState(0);
  const afterChange = (message: string) => {
    setNotice(message);
    setRunsKey((k) => k + 1);
    void query.refetch();
  };
  const groupRows = (key: string) => groups.find((g) => g.key === key)?.rows ?? [];
  const duplicateActions = (row: PartyReportRow) => {
    if (!mergeEnabled || !row.partnerId) return null;
    const plan = planGroupMerge(groupRows(row.groupKey), row);
    if (!plan || plan.sources.length === 0) return null;
    return (
      <RowActionsMenu
        label={t("partyReport.merge.rowActions")}
        items={[{ key: "keep", label: t("partyReport.merge.keepThis"), onSelect: () => setMerging({ plan, name: row.name }) }]}
      />
    );
  };
  const error = query.error instanceof Error ? query.error.message : null;

  const roleChips = (row: PartyReportRow) => (
    <span className="flex flex-wrap gap-1">
      {row.roles.map((role) => (
        <Chip key={role} tone={role === "supplier" ? "info" : role === "consignee" ? "warning" : role === "owner" ? "neutral" : "brand"}>
          {t(`partyReport.roles.${role}`)}
        </Chip>
      ))}
    </span>
  );

  const nameCell = (row: PartyReportRow) => (
    <Link href={partyHref(row, partyScreen)} className="font-medium underline-offset-2 hover:underline">
      {row.name || "—"}
    </Link>
  );

  const duplicateRows = groups.flatMap((g) => g.rows);
  const duplicateColumns: StandardColumn<PartyReportRow>[] = [
    {
      key: "match",
      header: t("partyReport.columns.match"),
      type: "text",
      width: 200,
      cell: (r) => `${t(`partyReport.kinds.${r.kind}`)}: ${r.groupKey.slice(r.kind.length + 1)}`,
      sortValue: (r) => r.groupKey,
    },
    { key: "name", header: t("partyReport.columns.name"), type: "text", width: 240, cell: nameCell, sortValue: (r) => r.name },
    { key: "roles", header: t("partyReport.columns.roles"), type: "text", cell: roleChips },
    { key: "voen", header: t("partyReport.columns.voen"), type: "code", cell: (r) => r.voen ?? "—", sortValue: (r) => r.voen ?? "" },
    { key: "phone", header: t("partyReport.columns.phone"), type: "text", cell: (r) => r.phone ?? "—" },
    { key: "documents", header: t("partyReport.columns.documents"), type: "number", cell: (r) => r.documents, sortValue: (r) => r.documents },
    { key: "receivable", header: t("partyReport.columns.receivable"), type: "money", cell: (r) => (r.receivable === null ? "—" : <MoneyCell value={r.receivable} locale={locale} />), sortValue: (r) => r.receivable ?? 0 },
    { key: "payable", header: t("partyReport.columns.payable"), type: "money", cell: (r) => (r.payable === null ? "—" : <MoneyCell value={r.payable} locale={locale} />), sortValue: (r) => r.payable ?? 0 },
  ];

  const linkDetails = (r: PartyReportRow): string => {
    if (r.kind === "partner_out_of_date") return partyDetailFields(r.details).map((f) => t(`partyReport.fields.${f}`)).join(", ");
    if (r.details === "deleted_partner") return t("partyReport.deletedPartner");
    return "";
  };
  const linkColumns: StandardColumn<PartyReportRow>[] = [
    { key: "name", header: t("partyReport.columns.name"), type: "text", width: 240, cell: nameCell, sortValue: (r) => r.name },
    { key: "roles", header: t("partyReport.columns.roles"), type: "text", cell: roleChips },
    { key: "details", header: t("partyReport.columns.details"), type: "text", width: 220, cell: linkDetails },
    { key: "voen", header: t("partyReport.columns.voen"), type: "code", cell: (r) => r.voen ?? "—" },
    { key: "phone", header: t("partyReport.columns.phone"), type: "text", cell: (r) => r.phone ?? "—" },
    { key: "documents", header: t("partyReport.columns.documents"), type: "number", cell: (r) => r.documents, sortValue: (r) => r.documents },
  ];

  const body = !isAdmin ? (
    <p role="alert" className="m-6">{t("permission.deniedBody")}</p>
  ) : (
    <div className="flex flex-col gap-6" data-party-report="">
      <p className="ds-muted text-[length:var(--ds-text-sm)]">{t(mergeEnabled ? "partyReport.merge.note" : "partyReport.readOnlyNote")}</p>
      {notice ? (
        <p role="status" className="text-[length:var(--ds-text-sm)]" data-party-merge-notice="">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
          {error}
        </p>
      ) : null}
      {!loading && !error ? (
        <p className="text-[length:var(--ds-text-sm)]" data-party-report-summary="">
          {t("partyReport.summary", { groups: counts.groups, counterparties: counts.counterparties, links: counts.links })}
        </p>
      ) : null}

      <section aria-labelledby="party-duplicates" className="flex flex-col gap-2">
        <h2 id="party-duplicates" className="font-semibold">{t("partyReport.duplicatesTitle")}</h2>
        <p className="ds-muted text-[length:var(--ds-text-xs)]">{t("partyReport.duplicatesHint")}</p>
        <StandardGrid<PartyReportRow>
          id="settings-party-report-duplicates"
          label={t("partyReport.duplicatesTitle")}
          columns={duplicateColumns}
          rows={duplicateRows}
          rowKey={(r) => `${r.groupKey}|${r.entityKey}`}
          loading={loading}
          empty={t("partyReport.noDuplicates")}
          defaultDensity="compact"
          rowActions={mergeEnabled ? duplicateActions : undefined}
        />
      </section>

      {mergeEnabled ? <MergeRunsSection refreshKey={runsKey} onUndone={afterChange} /> : null}
      {balancesEnabled ? <BalanceDifferencesSection refreshKey={runsKey} /> : null}
      {mergeEnabled ? (
        <MergeGroupDialog
          plan={merging?.plan ?? null}
          targetName={merging?.name ?? ""}
          onClose={() => setMerging(null)}
          onMerged={afterChange}
        />
      ) : null}

      <section aria-labelledby="party-links" className="flex flex-col gap-4">
        <h2 id="party-links" className="font-semibold">{t("partyReport.linksTitle")}</h2>
        {!loading && links.length === 0 ? <p className="ds-muted">{t("partyReport.noLinks")}</p> : null}
        {links.map((group) => (
          <div key={group.kind} className="flex flex-col gap-2">
            <h3 className="text-[length:var(--ds-text-sm)] font-semibold">
              {t(`partyReport.kinds.${group.kind}`)} ({group.rows.length})
            </h3>
            <p className="ds-muted text-[length:var(--ds-text-xs)]">{t(`partyReport.hints.${group.kind}`)}</p>
            <StandardGrid<PartyReportRow>
              id={`settings-party-report-${group.kind}`}
              label={t(`partyReport.kinds.${group.kind}`)}
              columns={linkColumns}
              rows={group.rows}
              rowKey={(r) => r.entityKey}
              defaultDensity="compact"
            />
          </div>
        ))}
      </section>
    </div>
  );

  const refresh = (
    <Button variant="secondary" icon={RefreshCw} onClick={() => void query.refetch()} loading={loading}>
      {t("partyReport.refresh")}
    </Button>
  );

  if (settingsV2) {
    return (
      <SettingsV2Page id="party-report" actions={isAdmin ? refresh : null}>
        {body}
      </SettingsV2Page>
    );
  }
  return (
    <PageLayout>
      <PermissionGuard permission="can_manage_settings">
        <SettingsTabs activeTab="party-report" />
        <div className="space-y-5 p-6">
          <PageHeader title={t("settingsNav.partyReport.title")} description={t("settingsNav.partyReport.description")} primary={isAdmin ? refresh : undefined} />
          {body}
        </div>
      </PermissionGuard>
    </PageLayout>
  );
}
