"use client";

import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { MotionConfig, Reorder, useDragControls } from "motion/react";
import { Check, Settings2, SlidersHorizontal } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import { DesignScope, ToastProvider, useDesignScope, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { useTheme } from "@/theme/ThemeProvider";
import { useNewUi } from "@/components/shell/NewUiProvider";
import {
  addable,
  addWidget,
  findWidget,
  moveWidget,
  readingOrder,
  removeWidget,
  resizeWidget,
  sameLayout,
  setWidgetSettings,
  type HomeLayout,
  type WidgetPlacement,
} from "@/lib/home/layout";
import { HOME_COLUMNS, widgetDef, type HomeColumn, type WidgetDef } from "@/lib/home/registry";
import { cleanCity } from "@/lib/home/weather";
import { HOME_CUSTOMISE_EVENT } from "@/lib/shell/shell";
import HomeCustomiseDrawer from "./HomeCustomiseDrawer";
import { WIDGET_COMPONENTS } from "./widgets";
import { useHomeLayout } from "./useHomeLayout";

/** The widget home page (prompt 24b, NEW_HOME): full width, three columns, customisable. */
export default function HomeDashboard() {
  const { theme } = useTheme();
  const { brand } = useNewUi();
  const { t } = useI18n();
  return (
    <PageLayout permission={null}>
      <DesignScope theme={theme === "daylight" ? "light" : "dark"} brand={brand} className="ds-scope-transparent w-full">
        <ToastProvider closeLabel={t("common.close")}>
          <MotionConfig reducedMotion="user">
            <Home />
          </MotionConfig>
        </ToastProvider>
      </DesignScope>
    </PageLayout>
  );
}

const COLUMN_CLASS: Record<HomeColumn, string> = {
  // md: the centre (apps) spans both columns on top; xl: start 3/12, centre 6/12, end 3/12.
  start: "xl:col-span-3 xl:order-1",
  centre: "md:col-span-2 md:order-first xl:col-span-6 xl:order-2",
  end: "xl:col-span-3 xl:order-3",
};

function Home() {
  const { t } = useI18n();
  const { toast } = useToast();
  const home = useHomeLayout();
  const [draft, setDraft] = useState<HomeLayout | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const editing = draft !== null;
  const layout = draft ?? home.layout;
  const name = (id: string) => t(widgetDef(id)?.titleKey ?? id);

  const update = (next: HomeLayout, message?: string) => {
    if (editing) setDraft(next);
    else void home.save.mutateAsync(next).catch(() => toast(t("home.edit.saveFailed"), undefined, "error"));
    if (message) setAnnounce(message);
  };

  const moveTo = (id: string, column: HomeColumn, index: number) => {
    const next = moveWidget(layout, id, column, index);
    const at = findWidget(next, id);
    update(next, at ? t("home.edit.moved", { name: name(id), column: t(`home.columns.${at.column}`), position: at.index + 1 }) : undefined);
  };

  const removeFrom = (id: string) => update(removeWidget(layout, id), t("home.edit.removed", { name: name(id) }));
  const resizeTo = (id: string, size: WidgetPlacement["size"]) =>
    update(resizeWidget(layout, id, size), t("home.edit.resized", { name: name(id), size: t(`home.edit.size${size}`) }));

  const dirty = editing && !sameLayout(draft, home.layout);

  /** "Done": saves the changes, if any, and ends editing. */
  const done = async () => {
    if (!draft) return;
    if (!dirty) {
      setPanelOpen(false);
      setDraft(null);
      return;
    }
    try {
      await home.save.mutateAsync(draft);
      setPanelOpen(false);
      setDraft(null);
      toast(t("home.edit.saved"), undefined, "success");
    } catch {
      toast(t("home.edit.saveFailed"), undefined, "error");
    }
  };

  const saveCompany = async () => {
    if (!draft) return;
    try {
      await home.saveCompanyDefault.mutateAsync(draft);
      toast(t("home.edit.companySaved"), undefined, "success");
    } catch {
      toast(t("home.edit.saveFailed"), undefined, "error");
    }
  };

  const resetToDefault = () => {
    setDraft(home.defaultLayout);
    setAnnounce(t("home.edit.resetDone"));
  };

  // The button after the page title in the top bar (NewShell).
  const { ready, layout: savedLayout } = home;
  useEffect(() => {
    if (!ready) return;
    const onCustomise = () => {
      setDraft((d) => d ?? savedLayout);
      setPanelOpen(true);
    };
    window.addEventListener(HOME_CUSTOMISE_EVENT, onCustomise);
    return () => window.removeEventListener(HOME_CUSTOMISE_EVENT, onCustomise);
  }, [ready, savedLayout]);

  // Escape leaves edit mode without saving.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      // An Escape that closed a panel, dialog or menu was prevented by it.
      if (e.key === "Escape" && !e.defaultPrevented && !panelOpen && !settingsFor && !document.querySelector("[data-radix-menu-content]")) setDraft(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, panelOpen, settingsFor]);

  if (!home.ready) {
    return (
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-12" aria-busy>
        {HOME_COLUMNS.map((c) => (
          <div key={c} className={`flex flex-col gap-3 ${COLUMN_CLASS[c]}`}>
            {[0, 1, 2].map((i) => <div key={i} className="ds-card ds-skeleton h-36" />)}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="sr-only" aria-live="polite">{announce}</p>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-12">
        {HOME_COLUMNS.map((column) => (
          <ColumnView
            key={column}
            column={column}
            items={layout.columns[column]}
            layout={layout}
            editing={editing}
            onReorder={(items) => setDraft({ ...layout, columns: { ...layout.columns, [column]: items } })}
            onMove={moveTo}
            onRemove={removeFrom}
            onResize={resizeTo}
            onSettings={(id) => setSettingsFor(id)}
            setSettings={(id, s) => update(setWidgetSettings(layout, id, s))}
          />
        ))}
      </div>

      {/* Arranging on the page: the drawer is closed, so the tools float over the page's bottom edge. */}
      {editing && !panelOpen ? (
        <div className="ds-home-editbar">
          <p className="sr-only ds-muted sm:not-sr-only" role="status">{t("home.edit.hint")}</p>
          <button type="button" className="ds-btn ds-btn-sm ds-btn-ghost" onClick={() => setPanelOpen(true)}>
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            {t("home.edit.customise")}
          </button>
          <button type="button" className="ds-btn ds-btn-sm" onClick={() => setDraft(null)}>{t("common.cancel")}</button>
          <button type="button" className="ds-btn ds-btn-sm ds-btn-primary" onClick={() => void done()} disabled={home.save.isPending}>
            <Check className="h-4 w-4" aria-hidden />
            {t("home.edit.done")}
          </button>
        </div>
      ) : null}

      <HomeCustomiseDrawer
        open={editing && panelOpen}
        layout={layout}
        options={addable(layout, home.ctx)}
        saving={home.save.isPending}
        onClose={() => {
          setPanelOpen(false);
          if (!dirty) setDraft(null);
        }}
        onArrange={() => setPanelOpen(false)}
        onDone={() => void done()}
        onCancel={() => {
          setPanelOpen(false);
          setDraft(null);
        }}
        onReset={resetToDefault}
        onSaveCompany={home.isAdmin ? () => void saveCompany() : undefined}
        savingCompany={home.saveCompanyDefault.isPending}
        onAdd={(id) => update(addWidget(layout, id, home.ctx), t("home.edit.added", { name: name(id) }))}
        controlsFor={(p, column, index, count) => ({
          column,
          index,
          count,
          onMove: (c, i) => moveTo(p.id, c, i),
          onRemove: widgetDef(p.id)?.pinned ? undefined : () => removeFrom(p.id),
          onResize: (size) => resizeTo(p.id, size),
          onSettings: HAS_SETTINGS.has(p.id) ? () => setSettingsFor(p.id) : undefined,
        })}
      />
      <WidgetSettingsDialog
        id={settingsFor}
        placement={settingsFor ? readingOrder(layout).find((p) => p.id === settingsFor) ?? null : null}
        onClose={() => setSettingsFor(null)}
        onSave={(id, s) => {
          update(setWidgetSettings(layout, id, s));
          setSettingsFor(null);
        }}
      />
    </div>
  );
}

/** Widgets with settings (see WidgetSettingsDialog). */
const HAS_SETTINGS = new Set(["weather", "clock"]);

function ColumnView({
  column,
  items,
  layout,
  editing,
  onReorder,
  onMove,
  onRemove,
  onResize,
  onSettings,
  setSettings,
}: {
  column: HomeColumn;
  items: WidgetPlacement[];
  layout: HomeLayout;
  editing: boolean;
  onReorder: (items: WidgetPlacement[]) => void;
  onMove: (id: string, column: HomeColumn, index: number) => void;
  onRemove: (id: string) => void;
  onResize: (id: string, size: WidgetPlacement["size"]) => void;
  onSettings: (id: string) => void;
  setSettings: (id: string, s: Record<string, string>) => void;
}) {
  const { t } = useI18n();
  return (
    <section aria-label={t(`home.columns.${column}`)} className={`flex min-w-0 flex-col ${COLUMN_CLASS[column]}`} data-home-column={column}>
      <Reorder.Group
        axis="y"
        values={items}
        onReorder={onReorder}
        as="ul"
        className="grid min-h-16 grid-cols-2 content-start gap-3"
        style={editing ? { outline: "1.5px dashed var(--ds-border)", outlineOffset: 6, borderRadius: "var(--ds-radius-lg)" } : undefined}
      >
        {items.map((p, index) => (
          <WidgetItem
            key={p.id}
            placement={p}
            column={column}
            index={index}
            count={items.length}
            layout={layout}
            editing={editing}
            onMove={onMove}
            onRemove={onRemove}
            onResize={onResize}
            onSettings={onSettings}
            setSettings={setSettings}
          />
        ))}
        {editing && !items.length ? <li className="col-span-2 grid h-16 place-items-center text-[length:var(--ds-text-sm)] ds-subtle">{t("home.edit.dropHere")}</li> : null}
      </Reorder.Group>
    </section>
  );
}

/** Where a drag ended: the column under the pointer and the position among its widgets. */
function dropTarget(x: number, y: number): { column: HomeColumn; index: number } | null {
  const el = document.elementFromPoint(x, y)?.closest("[data-home-column]") as HTMLElement | null;
  const column = el?.dataset.homeColumn as HomeColumn | undefined;
  if (!el || !column) return null;
  const cards = [...el.querySelectorAll<HTMLElement>("[data-home-widget]")];
  const index = cards.filter((c) => {
    const r = c.getBoundingClientRect();
    return r.top + r.height / 2 < y;
  }).length;
  return { column, index };
}

function WidgetItem({
  placement,
  column,
  index,
  count,
  editing,
  onMove,
  onRemove,
  onResize,
  onSettings,
  setSettings,
}: {
  placement: WidgetPlacement;
  column: HomeColumn;
  index: number;
  count: number;
  layout: HomeLayout;
  editing: boolean;
  onMove: (id: string, column: HomeColumn, index: number) => void;
  onRemove: (id: string) => void;
  onResize: (id: string, size: WidgetPlacement["size"]) => void;
  onSettings: (id: string) => void;
  setSettings: (id: string, s: Record<string, string>) => void;
}) {
  const controls = useDragControls();
  const def = widgetDef(placement.id) as WidgetDef;
  const Component = WIDGET_COMPONENTS[placement.id];
  if (!def || !Component) return null;
  const span = placement.size === "S" ? "col-span-1" : "col-span-2";
  return (
    <Reorder.Item
      value={placement}
      dragListener={false}
      dragControls={controls}
      className={`${span} min-w-0 list-none`}
      data-home-widget={placement.id}
      onDragEnd={(event) => {
        // Dropped over another column: move it there (Reorder only sorts inside one column).
        const e = event as PointerEvent;
        const target = typeof e.clientX === "number" ? dropTarget(e.clientX, e.clientY) : null;
        if (target && target.column !== column) onMove(placement.id, target.column, target.index);
      }}
      whileDrag={{ scale: 1.02, zIndex: "var(--ds-z-raised)" as unknown as number, boxShadow: "var(--ds-elevation-3, 0 12px 32px rgba(0,0,0,.18))" }}
    >
      <Component
        def={def}
        placement={placement}
        editing={editing}
        setSettings={(s) => setSettings(placement.id, s)}
        controls={
          editing
            ? {
                column,
                index,
                count,
                onMove: (c, i) => onMove(placement.id, c, i),
                onRemove: def.pinned ? undefined : () => onRemove(placement.id),
                onResize: (size) => onResize(placement.id, size),
                onSettings: HAS_SETTINGS.has(placement.id) ? () => onSettings(placement.id) : undefined,
                onHandlePointerDown: (e) => controls.start(e),
              }
            : undefined
        }
      />
    </Reorder.Item>
  );
}

// ── Widget settings (weather city, clock face and time zone) ────────────

const TIME_ZONES = ["Asia/Baku", "Europe/Istanbul", "Europe/Moscow", "Asia/Dubai", "Europe/London", "Europe/Berlin", "America/New_York", "Asia/Tbilisi"];

function WidgetSettingsDialog({ id, placement, onClose, onSave }: { id: string | null; placement: WidgetPlacement | null; onClose: () => void; onSave: (id: string, settings: Record<string, string>) => void }) {
  return id && placement ? <SettingsForm id={id} placement={placement} onClose={onClose} onSave={onSave} /> : null;
}

function SettingsForm({ id, placement, onClose, onSave }: { id: string; placement: WidgetPlacement; onClose: () => void; onSave: (id: string, settings: Record<string, string>) => void }) {
  const { t } = useI18n();
  const { portalContainer } = useDesignScope();
  const [city, setCity] = useState(placement.settings?.city ?? "");
  const [face, setFace] = useState(placement.settings?.face ?? "digital");
  const [timeZone, setTimeZone] = useState(placement.settings?.timeZone ?? "Asia/Baku");
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const submit = () => {
    if (id === "weather") {
      if (city.trim() && !cleanCity(city)) {
        setError(t("home.settings.cityInvalid"));
        return;
      }
      onSave(id, { ...(placement.settings ?? {}), city: cleanCity(city) ?? "" });
    } else {
      onSave(id, { ...(placement.settings ?? {}), face, timeZone });
    }
  };
  return (
    <Dialog.Root open onOpenChange={(o) => (o ? undefined : onClose())}>
      <Dialog.Portal container={portalContainer ?? undefined}>
        <Dialog.Overlay className="ds-overlay" />
        <Dialog.Content className="ds-panel fixed left-1/2 top-1/2 z-[var(--ds-z-modal-content)] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 p-5" onOpenAutoFocus={(e) => { e.preventDefault(); first.current?.focus(); }}>
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <Dialog.Title className="flex items-center gap-2 font-semibold">
              <Settings2 className="h-4 w-4" aria-hidden />
              {t("home.settings.title", { name: t(`home.widgets.${id}.title`) })}
            </Dialog.Title>
            <Dialog.Description className="sr-only">{t("home.settings.title", { name: t(`home.widgets.${id}.title`) })}</Dialog.Description>
            {id === "weather" ? (
              <label className="flex flex-col gap-1.5">
                <span className="ds-label">{t("home.settings.city")}</span>
                <input ref={(el) => { first.current = el; }} className="ds-input" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Baku" maxLength={60} />
                <span className="text-[length:var(--ds-text-xs)] ds-subtle">{t("home.settings.cityHint")}</span>
              </label>
            ) : (
              <>
                <label className="flex flex-col gap-1.5">
                  <span className="ds-label">{t("home.settings.face")}</span>
                  <select ref={(el) => { first.current = el; }} className="ds-input" value={face} onChange={(e) => setFace(e.target.value)}>
                    <option value="digital">{t("home.settings.digital")}</option>
                    <option value="analogue">{t("home.settings.analogue")}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="ds-label">{t("home.settings.timeZone")}</span>
                  <select className="ds-input" value={timeZone} onChange={(e) => setTimeZone(e.target.value)}>
                    {TIME_ZONES.map((z) => <option key={z} value={z}>{z.replace("_", " ")}</option>)}
                  </select>
                </label>
              </>
            )}
            {error ? <p role="alert" className="text-[length:var(--ds-text-sm)]" style={{ color: "var(--ds-danger-strong)" }}>{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild><button type="button" className="ds-btn">{t("common.cancel")}</button></Dialog.Close>
              <button type="submit" className="ds-btn ds-btn-primary">{t("common.save")}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

