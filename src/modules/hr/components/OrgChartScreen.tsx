"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranchPlus, Network, PencilLine, Plus, Undo2, UserPlus, X } from "lucide-react";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Button, Chip, DateField, ErrorState, Field, IconButton, LoadingState, Section, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import { cancelOrgChangeAction, fetchOrgChartAction, type OrgChartData } from "../actions/orgChart";
import {
  ORG_CHART_QUERY_KEY,
  cancelledIds,
  pendingChanges,
  EMPTY_ORG_CHANGE,
  buildOrgTree,
  describeOrgChange,
  positionsAsOf,
  staffing,
  unitHeadAt,
  unitsAsOf,
  type OrgChange,
  type OrgChangeForm,
  type OrgTreeNode,
  type PositionRow,
  type OrgUnit,
} from "../lib/orgChart";
import OrgChangeDialog from "./OrgChangeDialog";

export { ORG_CHART_QUERY_KEY };

type Namer = (kind: "unit" | "employee" | "position", id: string | null) => string;

/** ORG-1: HR › organisation chart. The tree as of a date, a unit's panel, every change through one dated form. */
export default function OrgChartScreen() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const client = useQueryClient();
  const canManage = can("can_manage_hr");
  const states = stateLabels(t);
  const q = useQuery({
    queryKey: ORG_CHART_QUERY_KEY,
    queryFn: async () => {
      const r = await fetchOrgChartAction();
      if (!r.success) throw new Error(r.error);
      return r.data;
    },
  });
  const [asOf, setAsOf] = useState(() => bakuToday());
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<OrgChangeForm | null>(null);
  const open = (patch: Partial<OrgChangeForm>) => setForm({ ...EMPTY_ORG_CHANGE, date: bakuToday(), ...patch });

  const data = q.data;
  const view = useMemo(() => {
    if (!data) return null;
    const units = unitsAsOf(data.units, data.changes, asOf);
    const positions = positionsAsOf(data.positions, data.changes, asOf, units);
    return { units, positions, tree: buildOrgTree(units) };
  }, [data, asOf]);

  const name: Namer = useMemo(() => {
    const unit = new Map(data?.units.map((u) => [u.id, u.name]));
    const emp = new Map(data?.employees.map((e) => [e.id, e.full_name]));
    const pos = new Map(data?.positions.map((p) => [p.id, p.title]));
    return (kind, id) => (id ? ((kind === "unit" ? unit : kind === "employee" ? emp : pos).get(id) ?? "—") : "—");
  }, [data]);

  const unit = view?.units.find((u) => u.id === selected) ?? null;

  return (
    <>
      <DocumentPageHeader
        icon={<Network className="h-6 w-6 text-app-accent" />}
        title={t("orgChart.title")}
        description={t("orgChart.description")}
        backLink={{ href: "/employees", label: t("nav.items.employees") }}
        extraActions={
          canManage ? (
            <>
              <Button variant="secondary" icon={Plus} onClick={() => open({ type: "new_unit", parentId: selected })}>
                {t("orgChart.newUnit")}
              </Button>
              <Button variant="primary" icon={GitBranchPlus} onClick={() => open({ departmentId: selected })}>
                {t("orgChart.change")}
              </Button>
            </>
          ) : null
        }
      />
      <main className="app-page-content flex-1 space-y-4">
        {q.isError ? (
          <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />
        ) : !data || !view ? (
          <LoadingState label={states.loading} />
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Field label={t("orgChart.asOf")} className="w-[11rem]">
                {({ id }) => <DateField id={id} value={asOf} locale={locale} labels={dateFieldLabels(t)} onChange={(v) => setAsOf(v || bakuToday())} />}
              </Field>
              {asOf !== bakuToday() ? <Chip tone={asOf > bakuToday() ? "info" : "neutral"}>{t(asOf > bakuToday() ? "orgChart.future" : "orgChart.past")}</Chip> : null}
            </div>
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
              <Section title={t("orgChart.treeTitle")} className="min-w-0 flex-1">
                {view.tree.length === 0 ? (
                  <p className="text-[length:var(--ds-text-sm)]" style={{ color: "var(--ds-text-muted)" }}>
                    {t("orgChart.empty")}
                  </p>
                ) : (
                  <div className="overflow-x-auto pb-2">
                    <div className="flex min-w-max justify-center gap-6 px-2 py-1">
                      {view.tree.map((node) => (
                        <TreeNode key={node.unit.id} node={node} data={data} positions={view.positions} asOf={asOf} selected={selected} onSelect={setSelected} name={name} />
                      ))}
                    </div>
                  </div>
                )}
                {canManage ? (
                  <p className="mt-3 text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-text-muted)" }}>
                    {t("orgChart.treeHint")}
                  </p>
                ) : null}
              </Section>
              {unit ? <UnitPanel unit={unit} data={data} positions={view.positions} asOf={asOf} canManage={canManage} name={name} onClose={() => setSelected(null)} onChange={open} /> : null}
            </div>
            <Pending changes={data.changes} canManage={canManage} name={name} onCancelled={() => client.invalidateQueries({ queryKey: ORG_CHART_QUERY_KEY })} />
            <History changes={data.changes} users={data.users} name={name} />
            <WhereUsed />
          </>
        )}
      </main>
      {form && data ? (
        <OrgChangeDialog
          initial={form}
          data={data}
          name={name}
          onClose={() => setForm(null)}
          onSaved={async () => {
            setForm(null);
            await client.invalidateQueries({ queryKey: ORG_CHART_QUERY_KEY });
          }}
        />
      ) : null}
    </>
  );
}

function TreeNode({ node, data, positions, asOf, selected, onSelect, name }: { node: OrgTreeNode; data: OrgChartData; positions: ReturnType<typeof positionsAsOf>; asOf: string; selected: string | null; onSelect: (id: string) => void; name: Namer }) {
  const { t } = useI18n();
  const u = node.unit;
  const head = unitHeadAt(u.id, positions, data.assignments, asOf);
  const rows = staffing(u.id, positions, data.assignments, asOf);
  const people = rows.reduce((s, r) => s + r.filled, 0);
  const active = selected === u.id;
  const line = { background: "var(--ds-border-strong)" };
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        onClick={() => onSelect(u.id)}
        aria-pressed={active}
        className="flex w-[13rem] flex-col gap-0.5 rounded-[var(--ds-radius-lg)] border px-3 py-2 text-start transition-colors hover:bg-[var(--ds-surface-hover)]"
        style={{ borderColor: active ? "var(--ds-brand)" : "var(--ds-border)", borderWidth: active ? 2 : 1, background: active ? "var(--ds-brand-soft)" : "var(--ds-surface)" }}
      >
        <span className="truncate font-semibold text-[length:var(--ds-text-sm)]" title={u.name}>
          {u.name}
        </span>
        <span className="text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-text-muted)" }}>
          {rows.find((r) => r.position.is_head)?.position.title ?? t("orgChart.head")}
        </span>
        <span className="truncate text-[length:var(--ds-text-sm)]" style={{ color: head ? undefined : "var(--ds-warning)" }}>
          {head ? `${name("employee", head.employeeId)}${head.acting ? ` · ${t("orgChart.acting")}` : ""}` : t("orgChart.vacant")}
        </span>
        <span className="text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-text-muted)" }}>
          {t("orgChart.counts", { positions: rows.length, people })}
        </span>
      </button>
      {node.children.length ? (
        <>
          <div className="h-4 w-0.5" style={line} />
          <div className="relative flex gap-4">
            {node.children.length > 1 ? <div className="absolute top-0 h-0.5" style={{ ...line, insetInlineStart: "6.5rem", insetInlineEnd: "6.5rem" }} /> : null}
            {node.children.map((child) => (
              <div key={child.unit.id} className="flex flex-col items-center">
                <div className="h-4 w-0.5" style={line} />
                <TreeNode node={child} data={data} positions={positions} asOf={asOf} selected={selected} onSelect={onSelect} name={name} />
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function UnitPanel({ unit, data, positions, asOf, canManage, name, onClose, onChange }: { unit: OrgUnit; data: OrgChartData; positions: ReturnType<typeof positionsAsOf>; asOf: string; canManage: boolean; name: Namer; onClose: () => void; onChange: (patch: Partial<OrgChangeForm>) => void }) {
  const { t } = useI18n();
  const rows = staffing(unit.id, positions, data.assignments, asOf);
  const headRow = rows.find((r) => r.position.is_head);
  const acting = data.assignments.find((a) => a.is_acting && headRow && a.position_id === headRow.position.id && a.end_date && a.end_date >= asOf);
  const warehouse = data.warehouses.find((w) => w.id === unit.default_warehouse_id)?.name ?? "—";
  const fact = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-text-muted)" }}>
        {label}
      </dt>
      <dd className="truncate text-[length:var(--ds-text-sm)]">{value}</dd>
    </div>
  );
  return (
    <Section
      title={t("orgChart.unitTitle", { name: unit.name })}
      className="w-full shrink-0 xl:w-[30rem]"
      actions={
        <>
          {canManage ? (
            <IconButton label={t("orgChart.editUnit")} icon={<PencilLine className="h-4 w-4" aria-hidden />} size="sm" onClick={() => onChange({ type: "rename_move", departmentId: unit.id, name: unit.name, parentId: unit.parent_id, warehouseId: unit.default_warehouse_id })} />
          ) : null}
          <IconButton label={t("common.close")} icon={<X className="h-4 w-4" aria-hidden />} size="sm" onClick={onClose} />
        </>
      }
    >
      <dl className="grid grid-cols-2 gap-3">
        {fact(t("orgChart.fields.name"), unit.name)}
        {fact(t("orgChart.fields.parent"), name("unit", unit.parent_id))}
        {fact(t("orgChart.fields.headPosition"), headRow ? `${headRow.position.title} · ${headRow.holders.map((id) => name("employee", id)).join(", ") || t("orgChart.vacant")}` : t("orgChart.vacant"))}
        {fact(t("orgChart.fields.deputy"), acting ? `${name("employee", acting.employee_id)} (${formatGridDate(acting.start_date)}–${formatGridDate(acting.end_date)})` : "—")}
        {fact(t("orgChart.fields.costCenter"), `${unit.name} (${unit.code})`)}
        {fact(t("orgChart.fields.warehouse"), warehouse)}
      </dl>
      {canManage ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={UserPlus} onClick={() => onChange({ type: "head_assign", departmentId: unit.id })}>
            {t("orgChart.types.head_assign")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onChange({ type: "acting_assign", departmentId: unit.id })}>
            {t("orgChart.types.acting_assign")}
          </Button>
        </div>
      ) : null}
      <div className="mt-4">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="flex-1 font-semibold text-[length:var(--ds-text-sm)]">{t("orgChart.staffTitle")}</h3>
          {canManage ? (
            <Button size="sm" variant="secondary" icon={Plus} onClick={() => onChange({ type: "position_change", departmentId: unit.id })}>
              {t("orgChart.newPosition")}
            </Button>
          ) : null}
        </div>
        <StandardGrid
          id="org-chart-staff"
          label={t("orgChart.staffTitle")}
          rows={rows}
          rowKey={(r) => r.position.id}
          empty={t("orgChart.vacant")}
          columns={[
            {
              key: "position",
              header: t("orgChart.fields.position"),
              cell: (r: PositionRow) => (
                <>
                  {r.position.title} {r.position.is_head ? <Chip tone="success">{t("orgChart.head")}</Chip> : null}
                </>
              ),
            },
            { key: "staff", header: t("orgChart.fields.staff"), type: "number", cell: (r: PositionRow) => `${r.filled} / ${r.position.headcount}` },
            {
              key: "people",
              header: t("orgChart.fields.people"),
              cell: (r: PositionRow) => (
                <>
                  {r.holders.length
                    ? r.holders.map((id, i) => (
                        <span key={id}>
                          {i ? ", " : null}
                          <Link href={`/employees?record=${encodeURIComponent(id)}`} className="text-[var(--ds-brand)] hover:underline">
                            {name("employee", id)}
                          </Link>
                        </span>
                      ))
                    : "—"}
                  {r.vacant ? <span style={{ color: "var(--ds-warning)" }}>{` · ${t("orgChart.vacancies", { n: r.vacant })}`}</span> : null}
                </>
              ),
            },
          ]}
          rowActions={
            canManage
              ? (r: PositionRow) => (
                  <>
                    <IconButton label={t("orgChart.editPosition")} icon={<PencilLine className="h-4 w-4" aria-hidden />} size="sm" onClick={() => onChange({ type: "position_change", departmentId: unit.id, positionId: r.position.id, title: r.position.title, headcount: String(r.position.headcount) })} />
                    {!r.position.is_head && r.vacant ? (
                      <IconButton label={t("orgChart.assignPerson")} icon={<UserPlus className="h-4 w-4" aria-hidden />} size="sm" onClick={() => onChange({ type: "employee_transfer", departmentId: unit.id, positionId: r.position.id })} />
                    ) : null}
                  </>
                )
              : undefined
          }
          actionsWidth={72}
        />
      </div>
      <p className="mt-3 text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-text-muted)" }}>
        {t("orgChart.headNote", { date: formatGridDate(asOf) })}
      </p>
    </Section>
  );
}

/** One history / pending line, translated (a cancel names the type and date of what it cancelled). */
function useLine(name: Namer) {
  const { t } = useI18n();
  return (c: OrgChange) => {
    if (c.change_type === "cancel") {
      const type = typeof c.payload.cancelled_type === "string" ? c.payload.cancelled_type : "";
      const date = typeof c.payload.cancelled_date === "string" ? c.payload.cancelled_date : "";
      return t("orgChart.lines.cancelled", { type: type ? t(`orgChart.types.${type}`) : "—", date: formatGridDate(date) });
    }
    const line = describeOrgChange(c, name);
    return t(`orgChart.lines.${line.key}`, line.params);
  };
}

/** ORG-2: changes waiting for their date, with cancel (a new history row; nothing is deleted). */
function Pending({ changes, canManage, name, onCancelled }: { changes: OrgChange[]; canManage: boolean; name: Namer; onCancelled: () => void | Promise<unknown> }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const line = useLine(name);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = pendingChanges(changes);
  if (!rows.length) return null;
  const cancel = async (c: OrgChange) => {
    setBusy(c.id);
    const r = await cancelOrgChangeAction(c.id);
    setBusy(null);
    if (!r.success) {
      toast(t("common.error"), r.error, "error");
      return;
    }
    toast(t("orgChart.pending.cancelled"), undefined, "success");
    await onCancelled();
  };
  const columns: StandardColumn<OrgChange>[] = [
    { key: "date", header: t("orgChart.history.date"), type: "date", cell: (c) => formatGridDate(c.effective_date), sortValue: (c) => c.effective_date },
    { key: "type", header: t("orgChart.history.type"), type: "status", samples: [t("orgChart.types.position_change")], cell: (c) => t(`orgChart.types.${c.change_type}`) },
    {
      key: "content",
      header: t("orgChart.history.content"),
      cell: (c) => (
        <>
          {line(c)}
          {c.apply_error ? (
            <>
              {" "}
              <span title={c.apply_error}>
                <Chip tone="danger">{t("orgChart.pending.failed")}</Chip>
              </span>
            </>
          ) : null}
        </>
      ),
    },
  ];
  return (
    <Section title={t("orgChart.pending.title")} description={t("orgChart.pending.description")}>
      <StandardGrid
        id="org-chart-pending"
        label={t("orgChart.pending.title")}
        columns={columns}
        rows={rows}
        rowKey={(c) => c.id}
        empty={t("orgChart.pending.empty")}
        rowActions={
          canManage
            ? (c: OrgChange) => (
                <IconButton label={t("orgChart.pending.cancel")} icon={<Undo2 className="h-4 w-4" aria-hidden />} size="sm" disabled={busy !== null} onClick={() => void cancel(c)} />
              )
            : undefined
        }
        actionsWidth={48}
      />
    </Section>
  );
}

/** ORG-2: where the chart is used ("Strukturdan istifadə edən yerlər" in the mockup). */
function WhereUsed() {
  const { t } = useI18n();
  const items: { key: string; live: boolean }[] = [
    { key: "costCenter", live: true },
    { key: "employeeCard", live: true },
    { key: "reports", live: true },
    { key: "approvals", live: false },
    { key: "budget", live: false },
    { key: "access", live: false },
  ];
  return (
    <Section title={t("orgChart.whereUsed.title")} description={t("orgChart.whereUsed.description")}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((it) => (
          <div key={it.key} className="flex flex-col gap-1 rounded-[var(--ds-radius-md)] border px-3 py-2" style={{ borderColor: "var(--ds-border)" }}>
            <div className="flex items-center gap-2">
              <b className="flex-1 text-[length:var(--ds-text-sm)]">{t(`orgChart.whereUsed.${it.key}.title`)}</b>
              <Chip tone={it.live ? "success" : "neutral"}>{t(it.live ? "orgChart.whereUsed.live" : "orgChart.whereUsed.next")}</Chip>
            </div>
            <span className="text-[length:var(--ds-text-xs)]" style={{ color: "var(--ds-text-muted)" }}>
              {t(`orgChart.whereUsed.${it.key}.text`)}
            </span>
          </div>
        ))}
      </div>
    </Section>
  );
}

function History({ changes, users, name }: { changes: OrgChange[]; users: Record<string, string>; name: Namer }) {
  const { t } = useI18n();
  const today = bakuToday();
  const line = useLine(name);
  const cancelled = cancelledIds(changes);
  const columns: StandardColumn<OrgChange>[] = [
    { key: "date", header: t("orgChart.history.date"), type: "date", cell: (c) => formatGridDate(c.effective_date), sortValue: (c) => c.effective_date },
    { key: "type", header: t("orgChart.history.type"), type: "status", samples: [t("orgChart.types.position_change")], cell: (c) => t(`orgChart.types.${c.change_type}`), sortValue: (c) => c.change_type },
    {
      key: "content",
      header: t("orgChart.history.content"),
      cell: (c) => (
        <>
          {line(c)}
          {cancelled.has(c.id) ? (
            <>
              {" "}
              <Chip tone="neutral">{t("orgChart.pending.cancelledTag")}</Chip>
            </>
          ) : c.effective_date > today ? (
            <>
              {" "}
              <Chip tone="info">{t("orgChart.future")}</Chip>
            </>
          ) : null}
        </>
      ),
    },
    { key: "basis", header: t("orgChart.history.basis"), cell: (c) => c.basis ?? "—" },
    { key: "who", header: t("orgChart.history.who"), cell: (c) => (c.created_by ? users[c.created_by] || "—" : t("orgChart.history.system")) },
  ];
  return (
    <Section title={t("orgChart.history.title")}>
      <StandardGrid id="org-chart-history" label={t("orgChart.history.title")} columns={columns} rows={changes} rowKey={(c) => c.id} empty={t("orgChart.history.empty")} />
    </Section>
  );
}

export type { OrgUnit };
