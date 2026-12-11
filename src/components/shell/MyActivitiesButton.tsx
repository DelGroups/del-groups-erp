"use client";

import { useState } from "react";
import Link from "next/link";
import * as Popover from "@radix-ui/react-popover";
import { CalendarClock, ChevronDown } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { useDesignScope } from "@/design-system/components";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import { useMyDueTasks } from "@/modules/todo";
import { useActivityTypes, useMyActivities, useNow } from "@/views/chatter/data";
import { activityState, activityTypeLabel, counts, recordHref, type ActivityState } from "@/views/chatter/logic";
import { markShellNavigation } from "./useShell";

/** Marks a to-do task in the merged list (not an activity type code). */
const TASK_TYPE = "__todo_task";

const STATE_COLOR: Record<ActivityState, string> = { overdue: "var(--ds-danger-strong)", today: "var(--ds-warning)", planned: "var(--ds-success)", done: "var(--ds-text-subtle)" };

function useMyActivityList() {
  const { t } = useI18n();
  const { user } = useAuth();
  const now = useNow();
  const { isEnabled } = useEnabledModules();
  const mine = useMyActivities(user?.id ?? null);
  const tasks = useMyDueTasks(user?.id ?? null, isEnabled("todo"));
  const list = [
    ...(mine.data ?? []),
    ...(tasks.data ?? []).map((task) => ({ id: `task-${task.id}`, activity_type: TASK_TYPE, summary: task.title, due_date: task.due_date, done_at: null, res_model: "todo_tasks", res_id: task.id })),
  ].sort((a, b) => a.due_date.localeCompare(b.due_date));
  const c = counts(list, now);
  const label = t("views.chatter.mine.button", { overdue: c.overdue, today: c.today, planned: c.planned });
  return { list, c, urgent: c.overdue + c.today, label, now, loading: mine.isLoading };
}

type MyList = ReturnType<typeof useMyActivityList>;

function UrgentCount({ c, urgent, className }: Pick<MyList, "c" | "urgent"> & { className?: string }) {
  if (!urgent) return null;
  return (
    <span
      className={`grid h-4 min-w-4 place-items-center rounded-full px-1 text-[10px] font-semibold ${className ?? ""}`}
      style={{ background: c.overdue ? "var(--ds-danger-strong)" : "var(--ds-warning)", color: "var(--ds-on-brand, #fff)" }}
      aria-hidden
    >
      {urgent > 99 ? "99+" : urgent}
    </span>
  );
}

function MyActivitiesList({ list, c, now, loading, onNavigate }: MyList & { onNavigate: () => void }) {
  const { t } = useI18n();
  const types = useActivityTypes().data ?? [];
  return (
    <>
      <p className="flex gap-2 px-2 pb-2 text-[length:var(--ds-text-xs)]">
        {(["overdue", "today", "planned"] as const).map((s) => (
          <span key={s} style={{ color: STATE_COLOR[s] }}>
            {t(`views.chatter.mine.${s}`, { count: c[s] })}
          </span>
        ))}
      </p>
      {loading ? (
        <p className="px-2 py-3 ds-muted">{t("common.loading")}</p>
      ) : list.length ? (
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {list.map((a) => {
            const state = activityState(a, now);
            const href = recordHref(a.res_model, a.res_id);
            const body = (
              <>
                <span className="block truncate font-medium">{a.summary}</span>
                <span className="block text-[length:var(--ds-text-xs)]">
                  <span style={{ color: STATE_COLOR[state] }}>{a.due_date}</span>
                  <span className="ds-muted">{a.activity_type === TASK_TYPE ? ` · ${t("todo.task")}` : ` · ${activityTypeLabel(a.activity_type, types, t)} · ${t(`views.chatter.models.${a.res_model}`)}`}</span>
                </span>
              </>
            );
            return (
              <li key={a.id}>
                {href ? (
                  <Link
                    href={href}
                    onClick={() => {
                      markShellNavigation();
                      onNavigate();
                    }}
                    className="block rounded-[var(--ds-radius-sm)] p-2 hover:bg-[color:var(--ds-surface-sunken)]"
                  >
                    {body}
                  </Link>
                ) : (
                  <div className="p-2">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-2 py-4 text-center ds-muted">{t("views.chatter.mine.empty")}</p>
      )}
    </>
  );
}

/**
 * "My activities" in the new shell's top bar (phase 19): open activities assigned to the user,
 * and (phase 22) the user's open to-do tasks with a due date, with overdue / today / planned
 * counts, each linking to its record where the record has a screen in the new UI. Row level
 * security limits the list to records the user can read.
 */
export function MyActivitiesButton() {
  const { t } = useI18n();
  const { portalContainer } = useDesignScope();
  const mine = useMyActivityList();
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="ds-icon-btn relative" aria-label={mine.label}>
        <CalendarClock className="h-5 w-5" aria-hidden />
        <UrgentCount c={mine.c} urgent={mine.urgent} className="absolute -right-0.5 -top-0.5" />
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content align="end" sideOffset={8} className="ds-menu w-80 p-2">
          <p className="px-2 pb-1 pt-1 font-semibold">{t("views.chatter.mine.title")}</p>
          <MyActivitiesList {...mine} onNavigate={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The same list in the phone menu drawer (the top bar of phones has no activities button). */
export function MyActivitiesDrawerRow({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useI18n();
  const mine = useMyActivityList();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="ds-menu-item w-full justify-between text-[length:var(--ds-text-base)]" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex items-center gap-3">
          <CalendarClock className="h-5 w-5" aria-hidden /> {t("views.chatter.mine.title")}
          <UrgentCount c={mine.c} urgent={mine.urgent} />
        </span>
        <ChevronDown className="h-4 w-4 transition-transform" style={{ transform: open ? "rotate(180deg)" : undefined }} aria-hidden />
      </button>
      {open ? <MyActivitiesList {...mine} onNavigate={onNavigate} /> : null}
    </>
  );
}
