"use client";

import { useMemo, useState } from "react";
import { EntityLookup } from "@/components/lookups";
import { Button, Combobox, DateField, Dialog, Field, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { formatGridDate } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import { applyOrgChangeAction, type OrgChartData } from "../actions/orgChart";
import { ORG_CHANGE_TYPES, descendants, orgChangePreview, positionsAsOf, unitsAsOf, validateOrgChange, type OrgChangeForm, type OrgChangeType, type OrgFormField } from "../lib/orgChart";

type Namer = (kind: "unit" | "employee" | "position", id: string | null) => string;

/** ORG-1: "Struktur dəyişikliyi", the one form every change to the chart goes through. */
export default function OrgChangeDialog({ initial, data, name, onClose, onSaved }: { initial: OrgChangeForm; data: OrgChartData; name: Namer; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const [form, setForm] = useState<OrgChangeForm>(initial);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<OrgChangeForm>) => setForm((f) => ({ ...f, ...patch }));
  const cb = comboboxLabels(t);

  // Units and positions as they will be on the change's date.
  const at = /^\d{4}-\d{2}-\d{2}$/.test(form.date) ? form.date : bakuToday();
  const units = useMemo(() => unitsAsOf(data.units, data.changes, at), [data, at]);
  const positions = useMemo(() => positionsAsOf(data.positions, data.changes, at, units), [data, at, units]);
  const unitOptions = (exclude: Set<string> = new Set()) => units.filter((u) => !exclude.has(u.id)).map((u) => ({ value: u.id, label: u.name, hint: u.code }));
  const errors = validateOrgChange(form, units);
  const err = (f: OrgFormField) => (tried && errors[f] ? t(`orgChart.errors.${errors[f]}`) : null);
  const type = form.type;

  const submit = async () => {
    setTried(true);
    if (Object.keys(errors).length) return;
    setBusy(true);
    const r = await applyOrgChangeAction(form);
    setBusy(false);
    if (!r.success) {
      toast(t("common.error"), r.error, "error");
      return;
    }
    toast(t("orgChart.saved"), undefined, "success");
    await onSaved();
  };

  const pickType = (v: string | null) => {
    const next = (v as OrgChangeType | null) ?? null;
    const unit = units.find((u) => u.id === form.departmentId);
    set({ type: next, ...(next === "rename_move" && unit ? { name: unit.name, parentId: unit.parent_id, warehouseId: unit.default_warehouse_id } : {}) });
  };

  const unitField = (label = t("orgChart.fields.unit")) => (
    <Field label={label} required error={err("department")}>
      {({ id, describedBy, invalid }) => (
        <Combobox id={id} value={form.departmentId} labels={cb} invalid={invalid} aria-describedby={describedBy} options={unitOptions()} onChange={(v) => {
            const u = units.find((x) => x.id === v);
            set({ departmentId: v, positionId: null, ...(type === "rename_move" && u ? { name: u.name, parentId: u.parent_id, warehouseId: u.default_warehouse_id } : {}) });
          }} />
      )}
    </Field>
  );
  const employeeField = (label = t("orgChart.fields.employee")) => (
    <Field label={label} required error={err("employee")}>
      {({ id, describedBy, invalid }) => (
        <EntityLookup id={id} entity="employee" value={form.employeeId} selectedLabel={form.employeeId ? name("employee", form.employeeId) : undefined} invalid={invalid} aria-describedby={describedBy} onChange={(v) => set({ employeeId: v })} />
      )}
    </Field>
  );
  const parentField = () => (
    <Field label={t("orgChart.fields.parent")} error={err("parent")}>
      {({ id, describedBy, invalid }) => (
        <Combobox
          id={id}
          value={form.parentId}
          labels={cb}
          clearable
          invalid={invalid}
          aria-describedby={describedBy}
          options={unitOptions(form.departmentId ? new Set([form.departmentId, ...descendants(form.departmentId, units)]) : undefined)}
          onChange={(v) => set({ parentId: v })}
        />
      )}
    </Field>
  );
  const warehouseField = () => (
    <Field label={t("orgChart.fields.warehouse")}>
      {({ id }) => <EntityLookup id={id} entity="warehouse" value={form.warehouseId} selectedLabel={data.warehouses.find((w) => w.id === form.warehouseId)?.name} clearable onChange={(v) => set({ warehouseId: v })} />}
    </Field>
  );
  const nameField = () => (
    <Field label={t("orgChart.fields.name")} required error={err("name")}>
      {({ id, describedBy, invalid }) => <input id={id} className="ds-input w-full" value={form.name} aria-invalid={invalid} aria-describedby={describedBy} onChange={(e) => set({ name: e.target.value })} />}
    </Field>
  );
  const positionOptions = positions
    .filter((p) => p.department_id === form.departmentId && (type !== "employee_transfer" || !p.is_head))
    .map((p) => ({ value: p.id, label: p.title, meta: `${p.headcount}` }));

  const preview = type && Object.keys(errors).length === 0 ? orgChangePreview(form, name) : [];

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={t("orgChart.change")}
      description={t("orgChart.changeDescription")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("orgChart.fields.type")} required error={err("type")}>
          {({ id, describedBy, invalid }) => (
            <Combobox id={id} value={type} labels={cb} invalid={invalid} aria-describedby={describedBy} options={ORG_CHANGE_TYPES.map((k) => ({ value: k, label: t(`orgChart.types.${k}`) }))} onChange={pickType} />
          )}
        </Field>
        <Field label={t("orgChart.fields.date")} required error={err("date")}>
          {({ id, describedBy, invalid }) => <DateField id={id} value={form.date} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => set({ date: v || "" })} />}
        </Field>

        {type === "new_unit" ? (
          <>
            {nameField()}
            {parentField()}
            {warehouseField()}
          </>
        ) : null}
        {type === "rename_move" ? (
          <>
            {unitField()}
            {nameField()}
            {parentField()}
            {warehouseField()}
          </>
        ) : null}
        {type === "merge" ? (
          <>
            {unitField(t("orgChart.fields.mergeFrom"))}
            <Field label={t("orgChart.fields.mergeInto")} required error={err("target")}>
              {({ id, describedBy, invalid }) => (
                <Combobox id={id} value={form.targetId} labels={cb} invalid={invalid} aria-describedby={describedBy} options={unitOptions(new Set(form.departmentId ? [form.departmentId] : []))} onChange={(v) => set({ targetId: v })} />
              )}
            </Field>
          </>
        ) : null}
        {type === "close" ? unitField() : null}
        {type === "head_assign" ? (
          <>
            {unitField()}
            {employeeField(t("orgChart.fields.headEmployee"))}
          </>
        ) : null}
        {type === "acting_assign" ? (
          <>
            {unitField()}
            {employeeField(t("orgChart.fields.deputy"))}
            <Field label={t("orgChart.fields.endDate")} required error={err("endDate")}>
              {({ id, describedBy, invalid }) => <DateField id={id} value={form.endDate} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => set({ endDate: v || "" })} />}
            </Field>
          </>
        ) : null}
        {type === "position_change" ? (
          <>
            {unitField()}
            <Field label={t("orgChart.fields.position")} hint={form.positionId ? undefined : t("orgChart.newPositionHint")}>
              {({ id }) => (
                <Combobox
                  id={id}
                  value={form.positionId}
                  labels={cb}
                  clearable
                  options={positionOptions}
                  onChange={(v) => {
                    const p = positions.find((x) => x.id === v);
                    set({ positionId: v, title: p?.title ?? "", headcount: p ? String(p.headcount) : "1" });
                  }}
                />
              )}
            </Field>
            <Field label={t("orgChart.fields.title")} required={!form.positionId} error={err("title")}>
              {({ id, describedBy, invalid }) => <input id={id} className="ds-input w-full" value={form.title} aria-invalid={invalid} aria-describedby={describedBy} onChange={(e) => set({ title: e.target.value })} />}
            </Field>
            <Field label={t("orgChart.fields.staff")} required error={err("headcount")}>
              {({ id, describedBy, invalid }) => <input id={id} inputMode="numeric" className="ds-input w-24 text-end tabular-nums" value={form.headcount} aria-invalid={invalid} aria-describedby={describedBy} onChange={(e) => set({ headcount: e.target.value })} />}
            </Field>
          </>
        ) : null}
        {type === "employee_transfer" ? (
          <>
            {employeeField()}
            {unitField(t("orgChart.fields.toUnit"))}
            <Field label={t("orgChart.fields.position")} required error={err("position")}>
              {({ id, describedBy, invalid }) => <Combobox id={id} value={form.positionId} labels={cb} invalid={invalid} aria-describedby={describedBy} options={positionOptions} onChange={(v) => set({ positionId: v })} />}
            </Field>
          </>
        ) : null}

        {type ? (
          <Field label={t("orgChart.fields.basis")} span={2}>
            {({ id }) => <input id={id} className="ds-input w-full" value={form.basis} placeholder={t("orgChart.basisPlaceholder")} onChange={(e) => set({ basis: e.target.value })} />}
          </Field>
        ) : null}
      </div>
      {preview.length ? (
        <div className="mt-3 flex flex-col gap-1 rounded-[var(--ds-radius-md)] border px-3 py-2 text-[length:var(--ds-text-sm)]" style={{ borderColor: "var(--ds-border)", background: "var(--ds-surface-sunken)" }}>
          <b>{t("orgChart.previewTitle", { date: formatGridDate(form.date) })}</b>
          {preview.map((line) => (
            <span key={line.key}>{`· ${t(`orgChart.lines.${line.key}`, line.params)}`}</span>
          ))}
        </div>
      ) : null}
    </Dialog>
  );
}
