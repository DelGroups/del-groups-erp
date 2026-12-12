"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, ListChecks, Lock, Pencil, Plus, Power, PowerOff, RefreshCw, Trash2, Unlock } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import PermissionGuard from "@/components/auth/PermissionGuard";
import { SettingsV2Page, useSettingsV2 } from "@/components/settings/v2/SettingsV2Page";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import {
  Button,
  buttonClass,
  Chip,
  Combobox,
  DateField,
  Dialog,
  ErrorState,
  Field,
  IconButton,
  PageHeader,
  RowActionsMenu,
  Section,
  Switch,
  ToastProvider,
  useToast,
  type ComboOption,
} from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { formatGridDate, formatQuantity } from "@/lib/dates/localeDate";
import {
  CC_REQUIRED_GROUPS,
  ccGroupOn,
  ccSetGroup,
  validateProject,
  validateSplitRule,
  type CcRequiredGroup,
  type SplitLineInput,
} from "@/lib/accounting/costCenters";
import {
  createProjectAction,
  loadCostCentersAction,
  saveCostCenterSettingsAction,
  saveSplitRuleAction,
  searchProjectPartnersAction,
  setProjectStatusAction,
  setSplitRuleActiveAction,
  setWarehouseDepartmentAction,
  type CcDepartment,
  type CcProject,
  type CcSplitRule,
  type CcWarehouse,
} from "../../actions/costCenters";

const KEY = ["cost-centers"] as const;
const STRUCTURE_PATH = "/employees/structure";

/**
 * CC-1 (COST_CENTERS): /settings/cost-centers, "Analitika ölçüləri". Şöbə is the org chart's unit list (read
 * here, edited in the structure page); each warehouse can name its default Şöbə; three switches say which
 * documents require a Şöbə; Layihə list with quick create; % split rules of shared costs. Admins and
 * can_manage_finance; the database checks again. Document forms do not use these yet (CC-2).
 */
export default function CostCentersPage() {
  const { t } = useI18n();
  const settingsV2 = useSettingsV2();
  const queryClient = useQueryClient();
  const refresh = (
    <>
      <Link href="/settings/cost-centers/assign" className={buttonClass("secondary", "md", "inline-flex items-center gap-1.5")}>
        <ListChecks className="h-4 w-4" aria-hidden />
        {t("costCenters.assign.open")}
      </Link>
      <Button variant="secondary" icon={RefreshCw} onClick={() => void queryClient.invalidateQueries({ queryKey: KEY })}>
        {t("costCenters.refresh")}
      </Button>
    </>
  );
  const body = (
    <ToastProvider closeLabel={t("common.close")}>
      <Body />
    </ToastProvider>
  );
  if (settingsV2) {
    return (
      <SettingsV2Page id="cost-centers" permission="can_manage_finance" actions={refresh}>
        {body}
      </SettingsV2Page>
    );
  }
  return (
    <PageLayout>
      <PermissionGuard permission="can_manage_finance">
        <div className="space-y-5 p-6">
          <PageHeader title={t("settingsNav.costCenters.title")} description={t("settingsNav.costCenters.description")} primary={refresh} />
          {body}
        </div>
      </PermissionGuard>
    </PageLayout>
  );
}

type Dialogs = { kind: "project" } | { kind: "rule"; rule: CcSplitRule | null } | null;

function Body() {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const c = (key: string, p?: Record<string, string | number>) => t(`costCenters.${key}`, p);
  const errText = (e: string) => (e.startsWith("costCenters.") ? t(e) : e);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await loadCostCentersAction();
      if (!r.success) throw new Error(errText(r.error));
      return r.data;
    },
  });
  const reload = () => void queryClient.invalidateQueries({ queryKey: KEY });

  const departments = useMemo(() => q.data?.departments ?? [], [q.data]);
  const warehouses = q.data?.warehouses ?? [];
  const projects = q.data?.projects ?? [];
  const rules = q.data?.rules ?? [];
  const required = q.data?.required;
  const depById = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const depOptions: ComboOption[] = useMemo(
    () => departments.filter((d) => d.active).map((d) => ({ value: d.id, label: d.name, hint: d.code })),
    [departments],
  );
  const depName = (id: string | null) => (id ? (depById.get(id)?.name ?? "—") : "—");

  const run = async (key: string, fn: () => Promise<{ success: boolean; error?: string }>, done: string) => {
    setBusy(key);
    const r = await fn();
    setBusy(null);
    if (!r.success) {
      toast(errText(r.error ?? "costCenters.errors.failed"), undefined, "error");
      return false;
    }
    toast(done, undefined, "success");
    reload();
    return true;
  };

  if (q.isError) return <ErrorState title={c("errors.loadTitle")} description={(q.error as Error).message} onRetry={reload} retryLabel={c("refresh")} />;

  const depColumns: StandardColumn<CcDepartment>[] = [
    { key: "code", header: c("columns.code"), type: "code", width: 110, cell: (d) => <span className="ds-mono">{d.code}</span>, sortValue: (d) => d.code },
    { key: "name", header: c("columns.name"), width: 240, cell: (d) => d.name, sortValue: (d) => d.name },
    { key: "parent", header: c("columns.parent"), width: 200, cell: (d) => depName(d.parentId) },
    { key: "status", header: c("columns.status"), width: 110, cell: (d) => <Chip tone={d.active ? "success" : "neutral"}>{d.active ? c("status.active") : c("status.closed")}</Chip> },
  ];

  const whColumns: StandardColumn<CcWarehouse>[] = [
    { key: "name", header: c("columns.warehouse"), width: 220, cell: (w) => w.name, sortValue: (w) => w.name },
    {
      key: "department",
      header: c("columns.defaultDepartment"),
      width: 280,
      cell: (w) => (
        <Combobox
          value={w.departmentId}
          options={depOptions}
          labels={comboboxLabels(t)}
          locale={locale}
          clearable
          disabled={busy === `wh:${w.id}`}
          aria-label={c("warehouses.pick", { name: w.name })}
          onChange={(v) => void run(`wh:${w.id}`, () => setWarehouseDepartmentAction(w.id, v), c("done.warehouse", { name: w.name }))}
        />
      ),
    },
  ];

  const projectColumns: StandardColumn<CcProject>[] = [
    { key: "code", header: c("columns.code"), type: "code", width: 120, cell: (p) => <span className="ds-mono">{p.code}</span>, sortValue: (p) => p.code },
    { key: "name", header: c("columns.name"), width: 220, cell: (p) => p.name, sortValue: (p) => p.name },
    { key: "partner", header: c("columns.partner"), width: 180, cell: (p) => p.partnerName ?? "—" },
    { key: "dates", header: c("columns.dates"), width: 190, cell: (p) => (p.startDate || p.endDate ? `${p.startDate ? formatGridDate(p.startDate) : "…"} – ${p.endDate ? formatGridDate(p.endDate) : "…"}` : "—") },
    { key: "status", header: c("columns.status"), width: 110, cell: (p) => <Chip tone={p.status === "open" ? "success" : "neutral"}>{c(`projectStatus.${p.status}`)}</Chip> },
  ];

  const ruleColumns: StandardColumn<CcSplitRule>[] = [
    { key: "name", header: c("columns.name"), width: 200, cell: (r) => r.name, sortValue: (r) => r.name },
    { key: "lines", header: c("columns.split"), width: 360, cell: (r) => r.lines.map((l) => `${depName(l.departmentId)} ${l.percent}%`).join(", ") || "—" },
    { key: "status", header: c("columns.status"), width: 110, cell: (r) => <Chip tone={r.isActive ? "success" : "neutral"}>{r.isActive ? c("status.active") : c("status.inactive")}</Chip> },
  ];

  const toggleGroup = (group: CcRequiredGroup, on: boolean) => {
    if (!required) return;
    void run(`req:${group}`, () => saveCostCenterSettingsAction(ccSetGroup(required, group, on)), c("done.settings"));
  };

  return (
    <div className="flex flex-col gap-5">
      <p className="ds-muted">{c("intro")}</p>
      <div className="grid gap-5 xl:grid-cols-2">
        <Section
          title={c("departments.title")}
          description={c("departments.description")}
          actions={
            <Link href={STRUCTURE_PATH} className={buttonClass("secondary", "md", "inline-flex items-center gap-1.5")}>
              <ExternalLink size={16} aria-hidden="true" />
              {c("departments.openStructure")}
            </Link>
          }
        >
          <div className="flex flex-col gap-4">
            <StandardGrid<CcDepartment> id="settings-cc-departments" label={c("departments.title")} columns={depColumns} rows={departments} rowKey={(d) => d.id} loading={q.isFetching} empty={c("empty.departments")} />
            <div className="flex flex-col gap-3" role="group" aria-label={c("required.title")}>
              <h3 className="ds-section-title">{c("required.title")}</h3>
              {CC_REQUIRED_GROUPS.map((g) => (
                <Switch
                  key={g.key}
                  checked={required ? ccGroupOn(required, g.key) : false}
                  onCheckedChange={(on) => toggleGroup(g.key, on)}
                  label={c(`required.${g.key}`)}
                  disabled={!required}
                  busy={busy === `req:${g.key}`}
                />
              ))}
            </div>
          </div>
        </Section>
        <Section title={c("warehouses.title")} description={c("warehouses.description")}>
          <StandardGrid<CcWarehouse> id="settings-cc-warehouses" label={c("warehouses.title")} columns={whColumns} rows={warehouses} rowKey={(w) => w.id} loading={q.isFetching} empty={c("empty.warehouses")} />
        </Section>
        <Section
          title={c("projects.title")}
          description={c("projects.description")}
          actions={
            <Button variant="secondary" icon={Plus} onClick={() => setDialog({ kind: "project" })}>
              {c("projects.add")}
            </Button>
          }
        >
          <StandardGrid<CcProject>
            id="settings-cc-projects"
            label={c("projects.title")}
            columns={projectColumns}
            rows={projects}
            rowKey={(p) => p.id}
            loading={q.isFetching}
            empty={c("empty.projects")}
            rowActions={(p) => (
              <RowActionsMenu
                label={c("actions.menu", { name: p.code })}
                items={[
                  p.status === "open"
                    ? { key: "close", label: c("actions.closeProject"), icon: <Lock size={16} />, onSelect: () => void run(`p:${p.id}`, () => setProjectStatusAction(p.id, "closed"), c("done.projectClosed", { code: p.code })) }
                    : { key: "open", label: c("actions.openProject"), icon: <Unlock size={16} />, onSelect: () => void run(`p:${p.id}`, () => setProjectStatusAction(p.id, "open"), c("done.projectOpened", { code: p.code })) },
                ]}
              />
            )}
          />
        </Section>
        <Section
          title={c("rules.title")}
          description={c("rules.description")}
          actions={
            <Button variant="secondary" icon={Plus} onClick={() => setDialog({ kind: "rule", rule: null })} disabled={depOptions.length === 0}>
              {c("rules.add")}
            </Button>
          }
        >
          <StandardGrid<CcSplitRule>
            id="settings-cc-rules"
            label={c("rules.title")}
            columns={ruleColumns}
            rows={rules}
            rowKey={(r) => r.id}
            loading={q.isFetching}
            empty={c("empty.rules")}
            rowActions={(r) => (
              <RowActionsMenu
                label={c("actions.menu", { name: r.name })}
                items={[
                  { key: "edit", label: c("actions.editRule"), icon: <Pencil size={16} />, onSelect: () => setDialog({ kind: "rule", rule: r }) },
                  r.isActive
                    ? { key: "off", label: c("actions.deactivate"), icon: <PowerOff size={16} />, onSelect: () => void run(`r:${r.id}`, () => setSplitRuleActiveAction(r.id, false), c("done.ruleOff", { name: r.name })) }
                    : { key: "on", label: c("actions.activate"), icon: <Power size={16} />, onSelect: () => void run(`r:${r.id}`, () => setSplitRuleActiveAction(r.id, true), c("done.ruleOn", { name: r.name })) },
                ]}
              />
            )}
          />
        </Section>
      </div>
      {dialog?.kind === "project" ? (
        <ProjectDialog
          existingCodes={projects.map((p) => p.code)}
          onClose={() => setDialog(null)}
          onDone={(code) => {
            setDialog(null);
            toast(c("done.projectAdded", { code }), undefined, "success");
            reload();
          }}
        />
      ) : null}
      {dialog?.kind === "rule" ? (
        <RuleDialog
          rule={dialog.rule}
          options={depOptions}
          depName={depName}
          onClose={() => setDialog(null)}
          onDone={(name) => {
            setDialog(null);
            toast(c("done.ruleSaved", { name }), undefined, "success");
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

function FormError({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
      {text}
    </p>
  ) : null;
}

function ProjectDialog({ existingCodes, onClose, onDone }: { existingCodes: string[]; onClose: () => void; onDone: (code: string) => void }) {
  const { t, locale } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`costCenters.${key}`, p);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [partner, setPartner] = useState<ComboOption | null>(null);
  const [startDate, setStartDate] = useState<string | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null);
  const [error, setError] = useState<{ field: "code" | "name" | "dates" | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const invalid = validateProject({ code, name, startDate, endDate }, existingCodes);
    if (invalid) {
      const field = invalid === "nameRequired" ? "name" : invalid === "dates" ? "dates" : "code";
      return setError({ field, text: c(`errors.${invalid}`) });
    }
    setBusy(true);
    const r = await createProjectAction({ code, name, partnerId: partner?.value ?? null, startDate, endDate });
    setBusy(false);
    if (!r.success) return setError({ field: null, text: r.error.startsWith("costCenters.") ? t(r.error) : r.error });
    onDone(code.trim());
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={c("projects.addTitle")}
      description={c("projects.addDescription")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {c("projects.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={c("columns.code")} required error={error?.field === "code" ? error.text : undefined}>
          {({ id, describedBy, invalid }) => (
            <input id={id} className="ds-input w-full" maxLength={40} value={code} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => { setCode(e.target.value); setError(null); }} />
          )}
        </Field>
        <Field label={c("columns.name")} required error={error?.field === "name" ? error.text : undefined}>
          {({ id, describedBy, invalid }) => (
            <input id={id} className="ds-input w-full" maxLength={200} value={name} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => { setName(e.target.value); setError(null); }} />
          )}
        </Field>
        <Field label={c("columns.partner")} hint={c("projects.partnerHint")}>
          {({ id, describedBy }) => (
            <Combobox
              id={id}
              aria-describedby={describedBy}
              value={partner?.value ?? null}
              selectedLabel={partner?.label}
              onChange={(_, option) => setPartner(option)}
              loadOptions={async (query) => {
                const r = await searchProjectPartnersAction(query);
                return r.success ? r.data.map((p) => ({ value: p.id, label: p.name })) : [];
              }}
              labels={comboboxLabels(t)}
              locale={locale}
              clearable
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={c("projects.start")} error={error?.field === "dates" ? error.text : undefined}>
            {({ id, describedBy }) => <DateField id={id} aria-describedby={describedBy} value={startDate} onChange={(v) => { setStartDate(v); setError(null); }} locale={locale} labels={dateFieldLabels(t)} />}
          </Field>
          <Field label={c("projects.end")}>
            {({ id, describedBy }) => <DateField id={id} aria-describedby={describedBy} value={endDate} onChange={(v) => { setEndDate(v); setError(null); }} locale={locale} labels={dateFieldLabels(t)} />}
          </Field>
        </div>
        <FormError text={error && error.field === null ? error.text : null} />
      </div>
    </Dialog>
  );
}

function RuleDialog({
  rule,
  options,
  depName,
  onClose,
  onDone,
}: {
  rule: CcSplitRule | null;
  options: ComboOption[];
  depName: (id: string | null) => string;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const { t, locale } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`costCenters.${key}`, p);
  const [name, setName] = useState(rule?.name ?? "");
  const [lines, setLines] = useState<SplitLineInput[]>(rule?.lines.length ? rule.lines.map((l) => ({ departmentId: l.departmentId, percent: String(l.percent) })) : [{ departmentId: null, percent: "" }]);
  const [shown, setShown] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = validateSplitRule(name, lines);
  // A Şöbə closed since the rule was made stays selectable on its own line.
  const optionsFor = (id: string | null) => (id && !options.some((o) => o.value === id) ? [...options, { value: id, label: depName(id) }] : options);

  const setLine = (i: number, patch: Partial<SplitLineInput>) => {
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
    setFormError(null);
  };

  const submit = async () => {
    setShown(true);
    if (!check.ok) return;
    setBusy(true);
    const r = await saveSplitRuleAction({ id: rule?.id ?? null, name, isActive: rule?.isActive ?? true, lines });
    setBusy(false);
    if (!r.success) return setFormError(r.error.startsWith("costCenters.") ? t(r.error) : r.error);
    onDone(name.trim());
  };

  const lineError = (e: string | null) => (e ? c(`errors.line.${e}`) : undefined);
  const totalOk = Math.round(check.total * 100) === 10000;

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="lg"
      title={rule ? c("rules.editTitle", { name: rule.name }) : c("rules.addTitle")}
      description={c("rules.dialogDescription")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {c("rules.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={c("columns.name")} required error={shown && check.form === "name" ? c("errors.nameRequired") : undefined}>
          {({ id, describedBy, invalid }) => (
            <input id={id} className="ds-input w-full" maxLength={120} value={name} placeholder={c("rules.namePlaceholder")} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => { setName(e.target.value); setFormError(null); }} />
          )}
        </Field>
        {lines.map((l, i) => (
          <div key={i} className="grid items-start gap-2" style={{ gridTemplateColumns: "minmax(0,1fr) 8rem 2.75rem" }}>
            <Field label={c("columns.department")} required error={shown && (check.lines[i] === "department" || check.lines[i] === "duplicate") ? lineError(check.lines[i]) : undefined}>
              {({ id, describedBy, invalid }) => (
                <Combobox id={id} aria-describedby={describedBy} invalid={invalid} value={l.departmentId} options={optionsFor(l.departmentId)} onChange={(v) => setLine(i, { departmentId: v })} labels={comboboxLabels(t)} locale={locale} />
              )}
            </Field>
            <Field label={c("columns.percent")} required error={shown && check.lines[i] === "percent" ? lineError("percent") : undefined}>
              {({ id, describedBy, invalid }) => (
                <input id={id} className="ds-input w-full text-right" inputMode="decimal" value={String(l.percent)} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => setLine(i, { percent: e.target.value })} />
              )}
            </Field>
            <div className="pt-7">
              <IconButton icon={<Trash2 size={16} />} label={c("rules.removeLine")} onClick={() => setLines(lines.filter((_, j) => j !== i))} disabled={lines.length === 1} />
            </div>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="secondary" icon={Plus} onClick={() => setLines([...lines, { departmentId: null, percent: "" }])}>
            {c("rules.addLine")}
          </Button>
          <span aria-live="polite" style={{ color: !totalOk && shown ? "var(--ds-danger-strong)" : undefined }} className="font-semibold">
            {c("rules.total", { total: formatQuantity(check.total, locale, 2) })}
          </span>
        </div>
        <FormError text={formError ?? (shown && check.form === "total" ? c("errors.splitTotal") : shown && check.form === "empty" ? c("errors.splitEmpty") : null)} />
      </div>
    </Dialog>
  );
}
