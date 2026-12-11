"use client";

import { useMemo } from "react";
import { Building2, Check, Move, Plus, RotateCcw } from "lucide-react";
import { Button, Drawer } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { HOME_COLUMNS, WIDGET_CATEGORIES, widgetDef, type WidgetDef } from "@/lib/home/registry";
import type { HomeLayout, WidgetPlacement } from "@/lib/home/layout";
import { EditTools, type EditControls } from "./WidgetFrame";
import { WIDGET_COMPONENTS } from "./widgets";

/**
 * Customising the home page (opened by the button after the page title in the top bar): the widgets on
 * the page with the same tools as on the cards, and the widgets that can be added. Changes are a draft
 * until "Done"; "Arrange on the page" closes the panel to drag the cards themselves.
 */
export default function HomeCustomiseDrawer({
  open,
  layout,
  options,
  saving,
  onClose,
  onArrange,
  onDone,
  onCancel,
  onReset,
  onSaveCompany,
  savingCompany,
  onAdd,
  controlsFor,
}: {
  open: boolean;
  layout: HomeLayout;
  /** Widgets that are not on the page yet. */
  options: WidgetDef[];
  saving: boolean;
  /** Closed with ×, Escape or a click outside: unsaved changes stay on the page as a draft. */
  onClose: () => void;
  onArrange: () => void;
  onDone: () => void;
  onCancel: () => void;
  onReset: () => void;
  /** Admins: makes this layout the company's. */
  onSaveCompany?: () => void;
  savingCompany: boolean;
  onAdd: (id: string) => void;
  controlsFor: (placement: WidgetPlacement, column: EditControls["column"], index: number, count: number) => EditControls;
}) {
  const { t } = useI18n();
  const grouped = useMemo(() => WIDGET_CATEGORIES.map((c) => ({ category: c, items: options.filter((o) => o.category === c) })).filter((g) => g.items.length), [options]);
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={t("home.edit.customise")}
      labels={{ close: t("common.close") }}
      busy={saving}
      footer={
        <>
          <Button onClick={onCancel} disabled={saving}>{t("common.cancel")}</Button>
          <Button variant="primary" loading={saving} onClick={onDone}>
            <Check className="h-4 w-4" aria-hidden />
            {t("home.edit.done")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="ds-btn ds-btn-sm" onClick={onArrange}>
            <Move className="h-4 w-4" aria-hidden />
            {t("home.edit.arrange")}
          </button>
          <button type="button" className="ds-btn ds-btn-sm ds-btn-ghost" onClick={onReset}>
            <RotateCcw className="h-4 w-4" aria-hidden />
            {t("home.edit.reset")}
          </button>
          {onSaveCompany ? (
            <button type="button" className="ds-btn ds-btn-sm ds-btn-ghost" onClick={onSaveCompany} disabled={savingCompany}>
              <Building2 className="h-4 w-4" aria-hidden />
              {t("home.edit.saveCompany")}
            </button>
          ) : null}
        </div>

        <section aria-labelledby="home-on-page" className="flex flex-col gap-3">
          <h3 id="home-on-page" className="font-semibold">{t("home.edit.onPage")}</h3>
          {HOME_COLUMNS.map((column) => {
            const items = layout.columns[column];
            return (
              <div key={column} className="flex flex-col gap-1">
                <h4 className="text-[length:var(--ds-text-xs)] ds-muted">{t(`home.columns.${column}`)}</h4>
                <ul className="flex flex-col gap-1">
                  {items.map((p, index) => {
                    const def = widgetDef(p.id);
                    if (!def) return null;
                    const name = t(def.titleKey);
                    return (
                      <li key={p.id} className="flex min-w-0 items-center gap-2 py-1 pe-1 ps-3" style={{ background: "var(--ds-surface-sunken)", borderRadius: "var(--ds-radius-md)" }}>
                        <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
                        <EditTools def={def} name={name} size={p.size} controls={controlsFor(p, column, index, items.length)} />
                      </li>
                    );
                  })}
                  {items.length === 0 ? <li className="text-[length:var(--ds-text-sm)] ds-subtle">—</li> : null}
                </ul>
              </div>
            );
          })}
        </section>

        <section aria-labelledby="home-add" className="flex flex-col gap-3">
          <div>
            <h3 id="home-add" className="font-semibold">{t("home.add.title")}</h3>
            <p className="text-[length:var(--ds-text-xs)] ds-muted">{t("home.add.description")}</p>
          </div>
          {grouped.length === 0 ? <p className="ds-muted">{t("home.add.none")}</p> : null}
          {grouped.map((g) => (
            <section key={g.category} aria-labelledby={`add-${g.category}`} className="flex flex-col gap-2">
              <h4 id={`add-${g.category}`} className="text-[length:var(--ds-text-xs)] ds-muted">{t(`home.categories.${g.category}`)}</h4>
              <ul className="flex flex-col gap-2">
                {g.items.map((d) => {
                  const Preview = WIDGET_COMPONENTS[d.id];
                  return (
                    <li key={d.id} className="flex flex-col gap-2 p-3" style={{ border: "1px solid var(--ds-border)", borderRadius: "var(--ds-radius-lg)" }}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium">{t(d.titleKey)}</p>
                          <p className="text-[length:var(--ds-text-xs)] ds-muted">{t(d.descriptionKey)}</p>
                        </div>
                        <button type="button" className="ds-btn ds-btn-sm shrink-0" aria-label={`${t("home.add.add")}: ${t(d.titleKey)}`} onClick={() => onAdd(d.id)}>
                          <Plus className="h-4 w-4" aria-hidden />
                          {t("home.add.add")}
                        </button>
                      </div>
                      {/* A small, inert preview: no data is loaded for it. */}
                      <div className="pointer-events-none max-h-32 overflow-hidden opacity-80 [mask-image:linear-gradient(to_bottom,black_60%,transparent)]" aria-hidden inert>
                        {Preview ? <div className="origin-top-left scale-[0.8]" style={{ width: "125%" }}><Preview def={d} placement={{ id: d.id, size: d.defaultSize }} editing={false} preview setSettings={() => undefined} /></div> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </section>
      </div>
    </Drawer>
  );
}
