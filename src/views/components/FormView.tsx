"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check, Loader2, MoreHorizontal } from "lucide-react";
import { recordLayoutId, transitions } from "@/design-system/motion";
import { Combobox, DateField, useDesignScope, useUiStandard } from "@/design-system/components";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { changedValues, displayValue, fieldLabel, fieldMap, missingRequired, optionLabel, parseInput, type Formatter } from "../logic";
import type { FieldDef, ViewDefinition, ViewRecord } from "../types";
import { Cell } from "./ListView";
import { Chatter } from "../chatter/Chatter";
import { ACTION_PARAM, forgetRowAction, hasRowActionIntent, requestedAction, withoutAction } from "../rowActions";
import { chatterEnabledFor, type ChatterModel } from "../chatter/logic";

export interface FormAction {
  key: string;
  label: string;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
  icon?: React.ReactNode;
  /** In the "⋯" menu after the buttons instead of a button of its own (ACT-7). */
  menu?: boolean;
  /** Red, last in the menu after a separator (ACT-5). Menu only. */
  destructive?: boolean;
}

export interface FormTab {
  key: string;
  label: string;
  content: React.ReactNode;
}

export interface FormViewProps<R extends ViewRecord> {
  definition: ViewDefinition<R>;
  record: R;
  canWrite: boolean;
  fmt: Formatter;
  /** Saves the changed fields; resolves with an error message key on failure. */
  onSave?: (changes: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  /** Status bar click (the definition's statusField). */
  onStatusChange?: (value: string) => void;
  actions?: readonly FormAction[];
  /** Screen-specific tabs after the definition's tabs (related lists). */
  extraTabs?: readonly FormTab[];
  /** Right-hand column: the screen's own side content, shown above the record's chatter. */
  chatter?: React.ReactNode;
  /** The record's notes, messages and activities (phase 19); on by default for tables that carry chatter. */
  withChatter?: boolean;
}

/**
 * Form view: action buttons and the status bar on top, the record title, the main fields in
 * two columns, then tabs; a slot for Chatter on the right (below on narrow screens). Edits stay
 * in a draft until Save (or Ctrl/⌘+S); Discard restores the record. Required fields are checked.
 */
export function FormView<R extends ViewRecord>({ definition: def, record, canWrite, fmt, onSave, onStatusChange, actions = [], extraTabs = [], chatter, withChatter = true }: FormViewProps<R>) {
  const table = def.model.table;
  const showChatter = withChatter && chatterEnabledFor(table, record.id);
  const { t } = fmt;
  const fields = useMemo(() => fieldMap(def), [def]);
  const editable = canWrite && !!onSave;
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  // Bumped on save and discard: the inputs start again from the record.
  const [version, setVersion] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);

  // A list row's "…" menu opens the record with ?do=<action> (UI-5, views/rowActions.ts). Run it
  // once, only if the user just picked it in the menu (a bookmarked, shared or reloaded link never
  // runs anything) and this form offers it for this record. Some actions appear once the form's
  // data has loaded, so wait for them while the intent is fresh.
  const ranRequested = useRef(false);
  useEffect(() => {
    if (ranRequested.current) return;
    const { pathname, search, hash } = window.location;
    const key = new URLSearchParams(search).get(ACTION_PARAM);
    if (!key) return;
    const store = window.sessionStorage;
    const strip = () => window.history.replaceState(window.history.state, "", `${withoutAction(pathname, search)}${hash}`);
    if (!hasRowActionIntent(store, pathname, key, Date.now())) {
      ranRequested.current = true;
      strip();
      return;
    }
    const action = requestedAction(actions, key);
    if (!action) return;
    ranRequested.current = true;
    forgetRowAction(store);
    strip();
    action.onClick();
  }, [actions]);

  const current = useMemo(() => ({ ...record, ...draft }) as R, [record, draft]);
  const allFields = useMemo(() => [def.form.title, ...def.form.fields, ...(def.form.tabs ?? []).flatMap((tab) => tab.fields)].map((n) => fields.get(n)).filter((f): f is FieldDef => !!f), [def, fields]);
  const changes = useMemo(() => changedValues(allFields, record, draft), [allFields, record, draft]);
  const dirty = Object.keys(changes).length > 0;

  const save = async () => {
    if (!onSave || !dirty || saving) return;
    const missing = missingRequired(allFields, current);
    setErrors(missing);
    if (missing.length) {
      setMessage({ text: t("views.form.required", { fields: missing.map((n) => fieldLabel(fields.get(n)!, fmt)).join(", ") }), error: true });
      return;
    }
    setSaving(true);
    const result = await onSave(changes);
    setSaving(false);
    if (result.ok) {
      setDraft({});
      setVersion((v) => v + 1);
      setMessage({ text: t("views.form.saved"), error: false });
    } else setMessage({ text: result.error ? t(result.error) : t("views.form.saveFailed"), error: true });
  };

  const set = (field: FieldDef, value: unknown) => {
    setDraft((d) => ({ ...d, [field.name]: value }));
    setMessage(null);
  };

  const titleField = fields.get(def.form.title)!;
  const statusField = def.form.statusField ? fields.get(def.form.statusField) : undefined;
  const tabs: FormTab[] = [
    ...(def.form.tabs ?? []).map((tab) => ({
      key: tab.key,
      label: t(tab.labelKey),
      content: <FieldGrid key={version} names={tab.fields} fields={fields} record={current} editable={editable} errors={errors} onChange={set} fmt={fmt} />,
    })),
    ...extraTabs,
  ];

  // The side column (screen content and chatter) sits outside the record's <form>: the chatter
  // has forms of its own, and posting a note must never submit (save) the record.
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void save();
          }
        }}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {editable && dirty ? (
              <>
                <button type="submit" className="ds-btn ds-btn-sm ds-btn-primary" disabled={saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                  {t("common.save")}
                </button>
                <button type="button" className="ds-btn ds-btn-sm ds-btn-ghost" onClick={() => {
                    setDraft({});
                    setErrors([]);
                    setMessage(null);
                    setVersion((v) => v + 1);
                  }}>
                  {t("views.form.discard")}
                </button>
              </>
            ) : null}
            {actions.filter((a) => !a.menu).map((a) => (
              <button key={a.key} type="button" onClick={a.onClick} disabled={a.disabled || dirty} title={dirty ? t("views.form.saveFirst") : undefined} className={["ds-btn ds-btn-sm", a.primary ? "ds-btn-primary" : ""].join(" ")}>
                {a.icon}
                {a.label}
              </button>
            ))}
            <ActionMenu actions={actions.filter((a) => a.menu)} blocked={dirty} label={t("tradeUi.moreActions")} />
          </div>
          {statusField ? <StatusBar field={statusField} value={String(current[statusField.name] ?? "")} onChange={canWrite && onStatusChange && !dirty ? onStatusChange : undefined} fmt={fmt} /> : null}
        </div>

        <p role="status" aria-live="polite" className="min-h-[1.25rem] text-[length:var(--ds-text-xs)]" style={message?.error ? { color: "var(--ds-danger-strong)" } : { color: "var(--ds-text-muted)" }}>
          {message?.text ?? (dirty ? t("views.form.unsaved") : "")}
        </p>

        <motion.section layoutId={recordLayoutId(def.model.key, record.id)} transition={transitions.layout} className="ds-card ds-card-pad flex flex-col gap-5">
          <div>
            <span className="ds-label">{fieldLabel(titleField, fmt)}</span>
            {editable && !titleField.readonly ? (
              <input
                key={version}
                aria-label={fieldLabel(titleField, fmt)}
                className="mt-1 w-full bg-transparent text-[length:var(--ds-text-2xl)] font-semibold outline-none focus-visible:underline"
                value={String(current[titleField.name] ?? "")}
                aria-invalid={errors.includes(titleField.name) || undefined}
                onChange={(e) => set(titleField, parseInput(titleField, e.target.value))}
              />
            ) : (
              <h1 className="mt-1 text-[length:var(--ds-text-2xl)] font-semibold">{displayValue(titleField, current, fmt) || "—"}</h1>
            )}
          </div>
          <FieldGrid key={version} names={def.form.fields} fields={fields} record={current} editable={editable} errors={errors} onChange={set} fmt={fmt} />
          {tabs.length ? <Tabs tabs={tabs} label={t("views.form.tabs")} /> : null}
        </motion.section>
      </form>
      {chatter || showChatter ? (
        <aside className="flex min-w-0 flex-col gap-4">
          {chatter}
          {showChatter ? <Chatter model={table as ChatterModel} recordId={record.id} fmt={fmt} /> : null}
        </aside>
      ) : null}
    </div>
  );
}

/** The "⋯" menu of a form's actions (FormAction.menu); destructive ones last, after a separator. */
function ActionMenu({ actions, blocked, label }: { actions: readonly FormAction[]; blocked: boolean; label: string }) {
  const { portalContainer } = useDesignScope();
  if (!actions.length) return null;
  const danger = actions.filter((a) => a.destructive);
  const item = (a: FormAction) => (
    <Dropdown.Item key={a.key} className={["ds-menu-item", a.destructive ? "ds-menu-item-danger" : ""].join(" ")} disabled={a.disabled || blocked} onSelect={a.onClick}>
      {a.icon}
      <span className="truncate">{a.label}</span>
    </Dropdown.Item>
  );
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger className="ds-btn ds-btn-sm" aria-label={label} title={label}>
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Portal container={portalContainer ?? undefined}>
        <Dropdown.Content align="start" sideOffset={6} collisionPadding={8} className="ds-menu min-w-52">
          {actions.filter((a) => !a.destructive).map(item)}
          {danger.length ? <Dropdown.Separator className="ds-menu-sep" /> : null}
          {danger.map(item)}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/**
 * Status bar: the stages as steps, the current one highlighted. With a change handler they are
 * buttons (radio group, arrow keys move); otherwise a read-only list.
 */
export function StatusBar({ field, value, onChange, fmt }: { field: FieldDef; value: string; onChange?: (value: string) => void; fmt: Formatter }) {
  const options = field.options ?? [];
  const label = fieldLabel(field, fmt);
  const step = (o: (typeof options)[number], i: number) => {
    const active = o.value === value;
    const text = optionLabel(field, o.value, fmt) ?? o.value;
    const style: React.CSSProperties = {
      background: active ? (o.color ?? "var(--ds-brand)") : "var(--ds-surface-sunken)",
      color: active ? "#fff" : "var(--ds-text-muted)",
      clipPath: i === 0 ? "polygon(0 0, calc(100% - 8px) 0, 100% 50%, calc(100% - 8px) 100%, 0 100%)" : "polygon(0 0, calc(100% - 8px) 0, 100% 50%, calc(100% - 8px) 100%, 0 100%, 8px 50%)",
      textShadow: active ? "0 1px 1px rgb(0 0 0 / 0.25)" : undefined,
    };
    const cls = "inline-flex h-8 items-center whitespace-nowrap pl-4 pr-5 text-[length:var(--ds-text-xs)] font-semibold";
    if (!onChange) {
      return (
        <li key={o.value} aria-current={active ? "step" : undefined} className={cls} style={style}>
          {text}
        </li>
      );
    }
    return (
      <button
        key={o.value}
        type="button"
        role="radio"
        aria-checked={active}
        tabIndex={active || (!value && i === 0) ? 0 : -1}
        onClick={() => !active && onChange(o.value)}
        onKeyDown={(e) => {
          const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
          if (!dir) return;
          e.preventDefault();
          const buttons = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button[role=radio]") ?? [])];
          buttons[(i + dir + buttons.length) % buttons.length]?.focus();
        }}
        className={cls}
        style={style}
      >
        {text}
      </button>
    );
  };
  return onChange ? (
    <div role="radiogroup" aria-label={label} className="flex max-w-full overflow-x-auto">
      {options.map(step)}
    </div>
  ) : (
    <ol aria-label={label} className="flex max-w-full overflow-x-auto">
      {options.map(step)}
    </ol>
  );
}

function FieldGrid({ names, fields, record, editable, errors, onChange, fmt }: { names: readonly string[]; fields: Map<string, FieldDef>; record: ViewRecord; editable: boolean; errors: readonly string[]; onChange: (f: FieldDef, v: unknown) => void; fmt: Formatter }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 md:grid-cols-2">
      {names.map((name) => {
        const f = fields.get(name);
        if (!f) return null;
        return <FieldRow key={name} field={f} record={record} editable={editable && !f.readonly} invalid={errors.includes(name)} onChange={(v) => onChange(f, v)} fmt={fmt} />;
      })}
    </dl>
  );
}

function FieldRow({ field, record, editable, invalid, onChange, fmt }: { field: FieldDef; record: ViewRecord; editable: boolean; invalid: boolean; onChange: (v: unknown) => void; fmt: Formatter }) {
  const id = useId();
  const label = fieldLabel(field, fmt);
  const value = record[field.name];
  const wide = field.type === "text";
  const helpId = field.help ? `${id}-help` : undefined;
  // What the user typed ("12," while typing 12,5); the parsed value goes to the draft.
  const [text, setText] = useState(value === null || value === undefined ? "" : String(value));
  const type = (raw: string) => {
    setText(raw);
    onChange(parseInput(field, raw));
  };
  const common = { id, "aria-invalid": invalid || undefined, "aria-describedby": helpId, "aria-required": field.required || undefined };
  // UI_STANDARD: DateField and Combobox instead of the native date input and select.
  const standard = useUiStandard();
  let input: React.ReactNode;
  if (!editable) input = <Cell field={field} record={record} fmt={fmt} />;
  else if (standard && field.type === "date")
    input = (
      <DateField
        id={id}
        value={typeof value === "string" && value ? value.slice(0, 10) : null}
        onChange={(v) => onChange(v)}
        locale={fmt.locale}
        labels={dateFieldLabels(fmt.t)}
        invalid={invalid}
        required={field.required}
        aria-describedby={helpId}
        width="full"
      />
    );
  else if (standard && (field.type === "selection" || field.type === "many2one")) {
    const options = (field.options ?? []).map((o) => ({ value: String(o.value), label: o.label ?? (o.labelKey ? fmt.t(o.labelKey) : String(o.value)) }));
    input = (
      <Combobox
        id={id}
        value={value === null || value === undefined || value === "" ? null : String(value)}
        onChange={(v) => onChange(v)}
        options={options}
        // A value missing from the options (archived customer) still shows its name.
        selectedLabel={value ? displayValue(field, record, fmt) || String(value) : undefined}
        labels={comboboxLabels(fmt.t)}
        locale={fmt.locale}
        clearable={!field.required}
        invalid={invalid}
        required={field.required}
        aria-describedby={helpId}
        width="full"
      />
    );
  } else if (field.type === "boolean") input = <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  else if (field.type === "selection" || field.type === "many2one")
    input = (
      <select {...common} className="ds-input" value={value === null || value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">—</option>
        {/* A value missing from the options (archived customer) stays selectable. */}
        {value && !field.options?.some((o) => o.value === value) ? <option value={String(value)}>{displayValue(field, record, fmt) || String(value)}</option> : null}
        {(field.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label ?? (o.labelKey ? fmt.t(o.labelKey) : o.value)}
          </option>
        ))}
      </select>
    );
  else if (field.type === "text") input = <textarea {...common} className="ds-input min-h-24 py-2" value={text} onChange={(e) => type(e.target.value)} />;
  else
    input = (
      <input
        {...common}
        className="ds-input"
        type={field.type === "date" ? "date" : field.type === "url" ? "url" : "text"}
        inputMode={field.type === "integer" ? "numeric" : field.type === "float" || field.type === "monetary" ? "decimal" : undefined}
        value={text}
        onChange={(e) => type(e.target.value)}
      />
    );
  return (
    <div className={["flex flex-col gap-1", wide ? "md:col-span-2" : ""].join(" ")}>
      <dt>
        <label htmlFor={editable ? id : undefined} className="ds-label">
          {label}
          {editable && field.required ? <span aria-hidden> *</span> : null}
        </label>
      </dt>
      <dd className="min-h-[var(--ds-control-h)] content-center">
        {input}
        {field.help ? (
          <p id={helpId} className="mt-1 ds-muted text-[length:var(--ds-text-xs)]">
            {field.help}
          </p>
        ) : null}
      </dd>
    </div>
  );
}

/** Tabs (WAI-ARIA tabs pattern: arrow keys, Home/End). */
export function Tabs({ tabs, label }: { tabs: readonly FormTab[]; label: string }) {
  const [active, setActive] = useState(tabs[0]?.key);
  const base = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const current = tabs.find((tab) => tab.key === active) ?? tabs[0];
  const go = (i: number) => {
    const tab = tabs[(i + tabs.length) % tabs.length];
    setActive(tab.key);
    refs.current.get(tab.key)?.focus();
  };
  return (
    <div>
      <div role="tablist" aria-label={label} className="flex gap-4 overflow-x-auto border-b" style={{ borderColor: "var(--ds-border)" }}>
        {tabs.map((tab, i) => (
          <button
            key={tab.key}
            ref={(el) => {
              if (el) refs.current.set(tab.key, el);
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${tab.key}`}
            aria-controls={`${base}-panel-${tab.key}`}
            aria-selected={tab.key === current?.key}
            aria-current={tab.key === current?.key ? "page" : undefined}
            tabIndex={tab.key === current?.key ? 0 : -1}
            onClick={() => setActive(tab.key)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") go(i + 1);
              else if (e.key === "ArrowLeft") go(i - 1);
              else if (e.key === "Home") go(0);
              else if (e.key === "End") go(tabs.length - 1);
              else return;
              e.preventDefault();
            }}
            className="ds-tab"
          >
            {tab.label}
          </button>
        ))}
      </div>
      {current ? (
        <div role="tabpanel" id={`${base}-panel-${current.key}`} aria-labelledby={`${base}-tab-${current.key}`} tabIndex={0} className="pt-4 outline-none">
          {current.content}
        </div>
      ) : null}
    </div>
  );
}
