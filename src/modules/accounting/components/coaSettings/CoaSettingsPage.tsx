"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, ChevronDown, ChevronRight, Pencil, Plus, Power, PowerOff, RefreshCw } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import PermissionGuard from "@/components/auth/PermissionGuard";
import SettingsTabs from "@/components/settings/SettingsTabs";
import { SettingsV2Page, useSettingsV2 } from "@/components/settings/v2/SettingsV2Page";
import { useAuth } from "@/components/auth/AuthProvider";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import {
  Button,
  Chip,
  Combobox,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Field,
  IconButton,
  PageHeader,
  RowActionsMenu,
  Switch,
  Tabs,
  ToastProvider,
  Toolbar,
  useToast,
  type RowMenuItem,
} from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { formatGridDate, formatGridDateTime, formatMoney } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import {
  COA_LOCALES,
  COA_NAME_MAX,
  allCoaParentIds,
  buildCoaTree,
  canAddSubaccount,
  coaName,
  deactivateBlocker,
  flattenCoaTree,
  isEditableSubaccount,
  nextSubaccountCode,
  remapTargetOptions,
  roleTargetOptions,
  validateCoaNames,
  type CoaChartRow,
  type CoaFlatRow,
  type CoaLocale,
  type CoaNode,
} from "@/lib/accounting/coaTree";
import {
  addCoaSubaccountAction,
  loadCoaSettingsAction,
  remapCoaAccountAction,
  renameCoaSubaccountAction,
  setCoaRoleAccountAction,
  setCoaSubaccountActiveAction,
  type CoaMappingRow,
  type CoaRoleRow,
} from "../../actions/coaSettings";

const KEY = ["coa-settings"] as const;
type TabId = "chart" | "roles" | "mapping";

/**
 * COA-4 (COA_SETTINGS): /settings/chart-of-accounts. The national chart as a tree (sections, groups,
 * 3-digit accounts, XXX.NN sub-accounts) with balances as of today; sub-accounts can be added,
 * renamed and switched off; GL roles can point at another sub-account; an admin can remap lines;
 * the old → new code map is read-only. Admins and can_manage_finance; the RPCs check again.
 */
export default function CoaSettingsPage() {
  const { t } = useI18n();
  const settingsV2 = useSettingsV2();
  const queryClient = useQueryClient();
  const refresh = (
    <Button variant="secondary" icon={RefreshCw} onClick={() => void queryClient.invalidateQueries({ queryKey: KEY })}>
      {t("coaSettings.refresh")}
    </Button>
  );
  const body = (
    <ToastProvider closeLabel={t("common.close")}>
      <Body />
    </ToastProvider>
  );

  if (settingsV2) {
    return (
      <SettingsV2Page id="chart-of-accounts" permission="can_manage_finance" actions={refresh}>
        {body}
      </SettingsV2Page>
    );
  }
  return (
    <PageLayout>
      <PermissionGuard permission="can_manage_finance">
        <SettingsTabs activeTab="chart-of-accounts" />
        <div className="space-y-5 p-6">
          <PageHeader title={t("settingsNav.coaSettings.title")} description={t("settingsNav.coaSettings.description")} primary={refresh} />
          {body}
        </div>
      </PermissionGuard>
    </PageLayout>
  );
}

type Dialogs =
  | { kind: "add"; node: CoaNode }
  | { kind: "rename"; node: CoaNode }
  | { kind: "deactivate"; node: CoaNode }
  | { kind: "remap"; node: CoaNode }
  | { kind: "role"; role: CoaRoleRow }
  | null;

function Body() {
  const { t, locale } = useI18n();
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const c = (key: string, p?: Record<string, string | number>) => t(`coaSettings.${key}`, p);
  const errText = (e: string) => (e.startsWith("coaSettings.") ? t(e) : e);
  const today = bakuToday();

  const [tab, setTab] = useState<TabId>("chart");
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  const [dialog, setDialog] = useState<Dialogs>(null);

  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await loadCoaSettingsAction(today);
      if (!r.success) throw new Error(errText(r.error));
      return r.data;
    },
  });
  const reload = () => void queryClient.invalidateQueries({ queryKey: KEY });

  const chart = useMemo(() => q.data?.chart ?? [], [q.data]);
  const roles = q.data?.roles ?? [];
  const mapping = q.data?.mapping ?? [];
  const tree = useMemo(() => buildCoaTree(chart), [chart]);
  const byId = useMemo(() => new Map(chart.map((r) => [r.id, r])), [chart]);
  // Sections and groups open by default; 3-digit accounts closed (their sub-accounts on demand).
  const open = useMemo(() => {
    if (expanded) return expanded;
    const ids = new Set<string>();
    const walk = (n: CoaNode) => {
      if (n.kind === "section" || n.kind === "group") ids.add(n.row.id);
      n.children.forEach(walk);
    };
    tree.forEach(walk);
    return ids;
  }, [expanded, tree]);
  const flat = useMemo(() => flattenCoaTree(tree, { expanded: open, search, showInactive, locale }), [tree, open, search, showInactive, locale]);

  const toggle = (id: string) => {
    const next = new Set(open);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
  };

  const money = (n: number) => formatMoney(n, locale);
  const typeLabel = (v: string | null) => c(`types.${v && ["asset", "liability", "equity", "revenue", "income", "expense", "contra"].includes(v) ? v : "other"}`);
  const sideLabel = (v: string | null) => (v === "debit" || v === "credit" ? c(`sides.${v}`) : "—");
  const roleName = (r: CoaRoleRow) => {
    const key = `coaSettings.roleNames.${r.roleKey}`;
    const own = t(key);
    return own !== key ? own : (r.description ?? r.roleKey);
  };

  const setActive = async (node: CoaNode, active: boolean) => {
    const r = await setCoaSubaccountActiveAction(node.row.id, active);
    if (!r.success) {
      toast(errText(r.error), undefined, "error");
      throw new Error(r.error);
    }
    toast(c(active ? "done.activated" : "done.deactivated", { code: node.row.code }), undefined, "success");
    reload();
  };

  const askDeactivate = (node: CoaNode) => {
    const blocker = deactivateBlocker(node);
    if (blocker === "hasBalance") return toast(c("blockers.hasBalance", { amount: money(node.balance) }), undefined, "error");
    if (blocker === "hasRole") return toast(c("blockers.hasRole", { roles: node.row.roles.join(", ") }), undefined, "error");
    if (blocker === "hasCashAccount") return toast(c("blockers.hasCashAccount", { names: node.row.cash_accounts.join(", ") }), undefined, "error");
    setDialog({ kind: "deactivate", node });
  };

  const menu = (flatRow: CoaFlatRow) => {
    const node = flatRow.node;
    const row = node.row;
    const items: RowMenuItem[] = [];
    if (canAddSubaccount(row)) items.push({ key: "add", label: c("actions.addSub"), icon: <Plus size={16} />, onSelect: () => setDialog({ kind: "add", node }) });
    if (isEditableSubaccount(row)) {
      items.push({ key: "rename", label: c("actions.rename"), icon: <Pencil size={16} />, onSelect: () => setDialog({ kind: "rename", node }) });
      if (!row.is_active) items.push({ key: "activate", label: c("actions.activate"), icon: <Power size={16} />, onSelect: () => void setActive(node, true).catch(() => undefined) });
    }
    if (isAdmin && !row.is_group && row.line_count > 0) items.push({ key: "remap", label: c("actions.remap"), icon: <ArrowRightLeft size={16} />, onSelect: () => setDialog({ kind: "remap", node }) });
    if (isEditableSubaccount(row) && row.is_active) items.push({ key: "deactivate", label: c("actions.deactivate"), icon: <PowerOff size={16} />, destructive: true, onSelect: () => askDeactivate(node) });
    return items.length ? <RowActionsMenu items={items} label={c("actions.menu", { code: row.code })} /> : null;
  };

  const chartColumns: StandardColumn<CoaFlatRow>[] = [
    {
      key: "code",
      header: c("columns.code"),
      type: "code",
      width: 200,
      cell: ({ node, hasChildren, expanded: isOpen }) => (
        <span className="inline-flex items-center gap-1" style={{ paddingInlineStart: `calc(${node.depth} * var(--ds-space-4))` }}>
          {hasChildren && !search.trim() ? (
            <IconButton
              size="sm"
              label={c(isOpen ? "collapse" : "expand", { code: node.row.code })}
              icon={isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              aria-expanded={isOpen}
              onClick={(e) => {
                e.stopPropagation();
                toggle(node.row.id);
              }}
            />
          ) : (
            <span aria-hidden className="inline-block w-7 shrink-0" />
          )}
          <span className={node.kind === "subaccount" ? "ds-mono" : "ds-mono font-semibold"}>{node.row.code}</span>
        </span>
      ),
    },
    {
      key: "name",
      header: c("columns.name"),
      width: 360,
      cell: ({ node }) => <span className={node.row.is_active ? (node.kind === "subaccount" ? undefined : "font-medium") : "ds-muted"}>{coaName(node.row, locale)}</span>,
    },
    { key: "type", header: c("columns.type"), width: 130, cell: ({ node }) => typeLabel(node.row.account_type) },
    { key: "side", header: c("columns.side"), width: 120, cell: ({ node }) => sideLabel(node.row.normal_side) },
    { key: "legacy", header: c("columns.legacy"), type: "code", width: 110, cell: ({ node }) => <span className="ds-mono">{node.row.legacy_code ?? "—"}</span> },
    { key: "balance", header: c("columns.balance"), type: "money", width: 150, cell: ({ node }) => (node.lineCount ? money(node.balance) : "—") },
    {
      key: "active",
      header: c("columns.active"),
      width: 110,
      cell: ({ node }) => <Chip tone={node.row.is_active ? "success" : "neutral"}>{c(node.row.is_active ? "status.active" : "status.inactive")}</Chip>,
    },
  ];

  const roleColumns: StandardColumn<CoaRoleRow>[] = [
    { key: "role", header: c("columns.role"), type: "code", width: 200, cell: (r) => <span className="ds-mono">{r.roleKey}</span>, sortValue: (r) => r.roleKey },
    { key: "description", header: c("columns.description"), width: 360, cell: (r) => roleName(r), sortValue: (r) => roleName(r) },
    {
      key: "account",
      header: c("columns.account"),
      width: 320,
      cell: (r) => {
        const a = byId.get(r.coaId);
        return a ? (
          <span>
            <span className="ds-mono">{a.code}</span> {coaName(a, locale)}
          </span>
        ) : (
          "—"
        );
      },
      sortValue: (r) => byId.get(r.coaId)?.code ?? "",
    },
  ];

  const mappingColumns: StandardColumn<CoaMappingRow>[] = [
    { key: "old", header: c("columns.oldCode"), type: "code", width: 120, cell: (m) => <span className="ds-mono">{m.oldCode}</span>, sortValue: (m) => m.oldCode },
    { key: "new", header: c("columns.newCode"), type: "code", width: 120, cell: (m) => <span className="ds-mono">{m.newCode}</span>, sortValue: (m) => m.newCode },
    { key: "name", header: c("columns.newName"), width: 280, cell: (m) => m.newNameAz ?? "—" },
    { key: "reason", header: c("columns.reason"), width: 360, cell: (m) => m.reason ?? "—" },
    { key: "applied", header: c("columns.appliedAt"), type: "datetime", width: 160, cell: (m) => (m.appliedAt ? formatGridDateTime(m.appliedAt, { timeZone: "Asia/Baku" }) : "—"), sortValue: (m) => m.appliedAt ?? "" },
  ];

  if (q.error) return <ErrorState title={t("common.error")} description={q.error instanceof Error ? q.error.message : c("errors.failed")} retryLabel={c("refresh")} onRetry={reload} />;

  return (
    <div className="flex flex-col gap-4" data-coa-settings-page="">
      <Tabs
        label={c("tabsLabel")}
        value={tab}
        onValueChange={(id) => setTab(id as TabId)}
        items={[
          { id: "chart", label: c("tabs.chart"), count: chart.length },
          { id: "roles", label: c("tabs.roles"), count: roles.length },
          { id: "mapping", label: c("tabs.mapping"), count: mapping.length },
        ]}
      >
        {tab === "chart" ? (
          <div className="flex flex-col gap-3">
            <Toolbar
              label={c("tabs.chart")}
              start={
                <div className="flex flex-wrap items-end gap-3">
                  <Field label={c("search")} className="min-w-[14rem]">
                    {({ id }) => <input id={id} className="ds-input w-full" value={search} onChange={(e) => setSearch(e.target.value)} />}
                  </Field>
                  <Switch checked={showInactive} onCheckedChange={setShowInactive} label={c("showInactive")} />
                </div>
              }
              end={
                <div className="flex flex-wrap items-center gap-2">
                  <span className="ds-muted text-[length:var(--ds-text-sm)]">{c("asOf", { date: formatGridDate(today) })}</span>
                  <Button variant="secondary" onClick={() => setExpanded(allCoaParentIds(tree))}>
                    {c("expandAll")}
                  </Button>
                  <Button variant="secondary" onClick={() => setExpanded(new Set())}>
                    {c("collapseAll")}
                  </Button>
                </div>
              }
            />
            <p className="ds-muted text-[length:var(--ds-text-sm)]">{c("readOnlyHint")}</p>
            <StandardGrid<CoaFlatRow>
              id="settings-coa-chart"
              label={c("tabs.chart")}
              columns={chartColumns}
              rows={flat}
              rowKey={(r) => r.node.row.id}
              rowActions={menu}
              loading={q.isFetching}
              empty={c("empty.chart")}
            />
          </div>
        ) : null}
        {tab === "roles" ? (
          <StandardGrid<CoaRoleRow>
            id="settings-coa-roles"
            label={c("tabs.roles")}
            columns={roleColumns}
            rows={roles}
            rowKey={(r) => r.roleKey}
            rowActions={(r) => (
              <RowActionsMenu
                label={c("actions.menu", { code: r.roleKey })}
                items={[{ key: "change", label: c("actions.changeAccount"), icon: <ArrowRightLeft size={16} />, onSelect: () => setDialog({ kind: "role", role: r }) }]}
              />
            )}
            loading={q.isFetching}
            empty={c("empty.roles")}
          />
        ) : null}
        {tab === "mapping" ? (
          <div className="flex flex-col gap-3">
            <p className="ds-muted text-[length:var(--ds-text-sm)]">{c("mapping.note")}</p>
            <StandardGrid<CoaMappingRow> id="settings-coa-mapping" label={c("tabs.mapping")} columns={mappingColumns} rows={mapping} rowKey={(m) => m.oldCode} loading={q.isFetching} empty={c("empty.mapping")} />
          </div>
        ) : null}
      </Tabs>

      {dialog?.kind === "add" || dialog?.kind === "rename" ? (
        <NamesDialog
          mode={dialog.kind}
          node={dialog.node}
          nextCode={dialog.kind === "add" ? nextSubaccountCode(dialog.node.row.code, [...chart.map((r) => r.code), ...mapping.map((m) => m.newCode)]) : dialog.node.row.code}
          onClose={() => setDialog(null)}
          onDone={(msg) => {
            toast(msg, undefined, "success");
            setDialog(null);
            if (dialog.kind === "add") setExpanded(new Set([...open, dialog.node.row.id]));
            reload();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === "deactivate"}
        onOpenChange={(next) => (next ? undefined : setDialog(null))}
        title={c("deactivate.title", { code: dialog?.kind === "deactivate" ? dialog.node.row.code : "" })}
        description={c("deactivate.description")}
        labels={{ close: t("common.close"), cancel: t("common.cancel"), confirm: c("deactivate.confirm"), working: t("common.saving") }}
        onConfirm={async () => {
          if (dialog?.kind === "deactivate") await setActive(dialog.node, false);
        }}
      />
      {dialog?.kind === "role" ? (
        <RoleDialog
          role={dialog.role}
          roleTitle={roleName(dialog.role)}
          chart={chart}
          current={byId.get(dialog.role.coaId) ?? null}
          onClose={() => setDialog(null)}
          onDone={(msg) => {
            toast(msg, undefined, "success");
            setDialog(null);
            reload();
          }}
        />
      ) : null}
      {dialog?.kind === "remap" ? (
        <RemapDialog
          node={dialog.node}
          chart={chart}
          onClose={() => setDialog(null)}
          onDone={(msg) => {
            toast(msg, undefined, "success");
            setDialog(null);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

function NamesDialog({ mode, node, nextCode, onClose, onDone }: { mode: "add" | "rename"; node: CoaNode; nextCode: string; onClose: () => void; onDone: (message: string) => void }) {
  const { t, locale } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`coaSettings.${key}`, p);
  const start = mode === "rename" ? { az: node.row.name_i18n?.az ?? node.row.name, en: node.row.name_i18n?.en ?? "", ru: node.row.name_i18n?.ru ?? "" } : { az: "", en: "", ru: "" };
  const [names, setNames] = useState<Record<CoaLocale, string>>(start);
  const [error, setError] = useState<{ field: CoaLocale | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const checked = validateCoaNames(names);
    if (!checked.ok) return setError({ field: checked.field, text: c(checked.error === "required" ? "errors.nameRequired" : "errors.nameTooLong") });
    setBusy(true);
    const r = mode === "add" ? await addCoaSubaccountAction(node.row.id, checked.names) : await renameCoaSubaccountAction(node.row.id, checked.names);
    setBusy(false);
    if (!r.success) return setError({ field: null, text: r.error.startsWith("coaSettings.") ? t(r.error) : r.error });
    const code = mode === "add" && r.data !== true ? r.data.code : node.row.code;
    onDone(c(mode === "add" ? "done.added" : "done.renamed", { code }));
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={mode === "add" ? c("add.title", { code: node.row.code }) : c("rename.title", { code: node.row.code })}
      description={mode === "add" ? c("add.description", { code: nextCode, parent: `${node.row.code} ${coaName(node.row, locale)}` }) : coaName(node.row, locale)}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {mode === "add" ? c("add.submit") : c("rename.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {COA_LOCALES.map((loc) => (
          <Field key={loc} label={c(`names.${loc}`)} required={loc === "az"} hint={loc === "az" ? undefined : c("names.fallback")} error={error?.field === loc ? error.text : undefined}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                className="ds-input w-full"
                maxLength={COA_NAME_MAX}
                value={names[loc]}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                onChange={(e) => {
                  setNames({ ...names, [loc]: e.target.value });
                  setError(null);
                }}
              />
            )}
          </Field>
        ))}
        {error && error.field === null ? (
          <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
            {error.text}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function ReasonField({ value, onChange, error, label }: { value: string; onChange: (v: string) => void; error?: string; label: string }) {
  return (
    <Field label={label} required error={error}>
      {({ id, describedBy, invalid }) => (
        <textarea id={id} className="ds-input w-full" rows={3} maxLength={500} value={value} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}

function RoleDialog({ role, roleTitle, chart, current, onClose, onDone }: { role: CoaRoleRow; roleTitle: string; chart: readonly CoaChartRow[]; current: CoaChartRow | null; onClose: () => void; onDone: (message: string) => void }) {
  const { t, locale } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`coaSettings.${key}`, p);
  const options = useMemo(() => roleTargetOptions(chart, current), [chart, current]);
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ target?: string; reason?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const next = { target: target ? undefined : c("errors.targetRequired"), reason: reason.trim() ? undefined : c("errors.reasonRequired") };
    if (next.target || next.reason) return setErrors(next);
    setBusy(true);
    const r = await setCoaRoleAccountAction(role.roleKey, target as string, reason);
    setBusy(false);
    if (!r.success) return setErrors({ form: r.error.startsWith("coaSettings.") ? t(r.error) : r.error });
    const code = chart.find((a) => a.id === target)?.code ?? "";
    onDone(c("done.roleChanged", { role: roleTitle, code }));
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={c("role.title", { role: roleTitle })}
      description={current ? c("role.current", { code: current.code, name: coaName(current, locale) }) : undefined}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy || options.length === 0}>
            {c("role.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {options.length === 0 ? <p className="ds-muted">{c("role.none")}</p> : null}
        <Field label={c("role.target")} required hint={c("role.targetHint")} error={errors.target}>
          {({ id, describedBy, invalid }) => (
            <Combobox
              id={id}
              aria-describedby={describedBy}
              invalid={invalid}
              value={target}
              labels={comboboxLabels(t)}
              locale={locale}
              disabled={options.length === 0}
              options={options.map((a) => ({ value: a.id, label: `${a.code} ${coaName(a, locale)}`, hint: a.code }))}
              onChange={(v) => {
                setTarget(v);
                setErrors({});
              }}
            />
          )}
        </Field>
        <ReasonField
          label={c("role.reason")}
          value={reason}
          error={errors.reason}
          onChange={(v) => {
            setReason(v);
            setErrors({});
          }}
        />
        {errors.form ? (
          <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
            {errors.form}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function RemapDialog({ node, chart, onClose, onDone }: { node: CoaNode; chart: readonly CoaChartRow[]; onClose: () => void; onDone: (message: string) => void }) {
  const { t, locale } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`coaSettings.${key}`, p);
  const options = useMemo(() => remapTargetOptions(chart, node.row.id), [chart, node.row.id]);
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ target?: string; reason?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const own = Number(node.row.debit) - Number(node.row.credit);

  const submit = async () => {
    const next = { target: target ? undefined : c("errors.targetRequired"), reason: reason.trim() ? undefined : c("errors.reasonRequired") };
    if (next.target || next.reason) return setErrors(next);
    setBusy(true);
    const r = await remapCoaAccountAction(node.row.id, target as string, reason);
    setBusy(false);
    if (!r.success) return setErrors({ form: r.error.startsWith("coaSettings.") ? t(r.error) : r.error });
    onDone(c("done.remapped", { lines: r.data.lines, from: r.data.from, to: r.data.to }));
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={c("remap.title", { code: node.row.code })}
      description={c("remap.description", { lines: node.row.line_count, amount: formatMoney(Math.round(own * 100) / 100, locale) })}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" icon={ArrowRightLeft} onClick={() => void submit()} loading={busy} disabled={busy}>
            {c("remap.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={c("remap.target")} required error={errors.target}>
          {({ id, describedBy, invalid }) => (
            <Combobox
              id={id}
              aria-describedby={describedBy}
              invalid={invalid}
              value={target}
              labels={comboboxLabels(t)}
              locale={locale}
              options={options.map((a) => ({ value: a.id, label: `${a.code} ${coaName(a, locale)}`, hint: a.code }))}
              onChange={(v) => {
                setTarget(v);
                setErrors({});
              }}
            />
          )}
        </Field>
        <ReasonField
          label={c("remap.reason")}
          value={reason}
          error={errors.reason}
          onChange={(v) => {
            setReason(v);
            setErrors({});
          }}
        />
        {errors.form ? (
          <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
            {errors.form}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
