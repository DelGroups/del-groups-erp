"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2 } from "lucide-react";
import { usePartyScreen } from "@/components/partners/PartyScreenFlag";
import { useI18n } from "@/i18n/I18nProvider";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/cn";
import {
  DUPLICATE_DEBOUNCE_MS,
  DUPLICATE_LIMIT,
  duplicateCandidateHref,
  duplicateDismissKey,
  duplicateLookupInput,
  formatDuplicateAmount,
  hasStrongDuplicate,
  parseDuplicateCandidates,
  type DuplicateCandidate,
  type DuplicateEntity,
  type DuplicateInput,
} from "@/lib/duplicates/duplicateCandidates";

const DuplicateWarningContext = createContext(false);

// Plain token classes: the panel also sits in classic forms outside the design-system scope ([data-ds]).
const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--erp-color-primary)]";
const useButtonClass = cn(
  "inline-flex min-h-7 items-center gap-1 rounded-[var(--erp-radius-sm,0.375rem)] border border-[color:var(--erp-color-primary)] px-2 font-semibold text-[color:var(--erp-color-primary)] hover:bg-[color:var(--erp-color-primary)]/10 disabled:opacity-60",
  focusRing
);
const anywayButtonClass = cn(
  "inline-flex min-h-7 items-center rounded-[var(--erp-radius-sm,0.375rem)] px-2 font-semibold text-app-muted underline-offset-2 hover:underline",
  focusRing
);

/** Carries DUPLICATE_WARNING (server env, DUP-1) to the create forms. */
export function DuplicateWarningProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <DuplicateWarningContext.Provider value={enabled}>{children}</DuplicateWarningContext.Provider>;
}

export function useDuplicateWarningEnabled(): boolean {
  return useContext(DuplicateWarningContext);
}

export interface DuplicateCheck {
  /** The flag is on (the panel replaces the older same-name warning). */
  enabled: boolean;
  candidates: DuplicateCandidate[];
  checking: boolean;
  /** Changes with what was typed; "Create anyway" hides the panel for this key only. */
  dismissKey: string;
}

/**
 * DUP-1: existing records that look like the one being typed, 300 ms after the last keystroke
 * (public.find_duplicate_candidates, row level security applies). Nothing while DUPLICATE_WARNING is off,
 * `active` is false or there is too little to look for.
 */
export function useDuplicateCandidates(
  entity: DuplicateEntity,
  input: DuplicateInput,
  options: { excludeId?: string | null; active?: boolean } = {}
): DuplicateCheck {
  const enabled = useDuplicateWarningEnabled();
  const active = enabled && options.active !== false;
  const lookup = active ? duplicateLookupInput(entity, input) : null;
  const key = duplicateDismissKey(entity, lookup) + `|${options.excludeId ?? ""}`;
  const excludeId = options.excludeId ?? null;
  const [found, setFound] = useState<{ key: string; rows: DuplicateCandidate[] } | null>(null);

  const name = lookup?.name ?? "";
  const voen = lookup?.voen ?? null;
  const phone = lookup?.phone ?? null;
  const hasLookup = lookup !== null;

  useEffect(() => {
    if (!hasLookup) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const { data, error } = await supabase.rpc("find_duplicate_candidates", {
          p_entity: entity,
          p_name: name,
          p_voen: voen ?? undefined,
          p_phone: phone ?? undefined,
          p_exclude_id: excludeId ?? undefined,
          p_limit: DUPLICATE_LIMIT,
        });
        // A database without the function yet (migration not applied) simply shows nothing.
        if (alive) setFound({ key, rows: error ? [] : parseDuplicateCandidates(data) });
      })();
    }, DUPLICATE_DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [entity, excludeId, hasLookup, key, name, phone, voen]);

  const current = hasLookup && found?.key === key ? found.rows : [];
  return { enabled, candidates: current, checking: hasLookup && found?.key !== key, dismissKey: key };
}

export interface DuplicateCandidatesPanelProps {
  entity: DuplicateEntity;
  check: DuplicateCheck;
  /** Selects the existing record instead of creating a new one (quick-create, or edit it on a list page). */
  onUse?: (candidate: DuplicateCandidate) => void;
  /** The id being taken over by onUse (shows a spinner on its button). */
  usingId?: string | null;
  className?: string;
}

/**
 * DUP-1: the existing records that look like the new one, each with its code, stock or balance and why it
 * matched, "Use this one" (or "Open" in a new tab) and one "Create anyway" that hides the list for what
 * was typed. A warning, never a block (OVL-3): saving stays possible.
 */
export function DuplicateCandidatesPanel({ entity, check, onUse, usingId, className }: DuplicateCandidatesPanelProps) {
  const { t } = useI18n();
  const partyScreen = usePartyScreen();
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!check.enabled || check.candidates.length === 0 || dismissed === check.dismissKey) return null;
  const strong = hasStrongDuplicate(check.candidates);
  const amountKey = entity === "product" ? "duplicates.stock" : "duplicates.balance";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="duplicate-candidates"
      className={cn(
        "rounded-[var(--erp-radius-md)] border px-3 py-2 text-xs text-[color:var(--erp-text-main)]",
        strong
          ? "border-[color:var(--erp-color-warning)]/40 bg-[color:var(--erp-color-warning)]/10"
          : "border-[color:var(--erp-border-color,var(--gt-border-color))] bg-[color:var(--erp-color-warning)]/5",
        className
      )}
    >
      <p className="flex items-start gap-1.5 font-semibold">
        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-[color:var(--erp-color-warning)]" aria-hidden />
        {t(strong ? `duplicates.title.strong.${entity}` : `duplicates.title.similar.${entity}`, {
          count: check.candidates.length,
        })}
      </p>
      <ul className="mt-1.5 space-y-1.5 ps-5">
        {check.candidates.map((candidate) => {
          const amount = formatDuplicateAmount(candidate.amount);
          const href = onUse ? null : duplicateCandidateHref(entity, candidate.id, partyScreen);
          return (
            <li key={candidate.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold">{candidate.name}</span>
              {candidate.code ? <span className="font-mono text-app-muted">{candidate.code}</span> : null}
              {candidate.detail ? <span className="text-app-muted">{candidate.detail}</span> : null}
              {amount !== null ? <span className="tabular-nums text-app-muted">{t(amountKey, { amount })}</span> : null}
              <span className="rounded-full bg-[color:var(--erp-color-warning)]/15 px-1.5 py-px text-[length:var(--ds-text-xs)]">
                {t(`duplicates.match.${candidate.match}`)}
              </span>
              {onUse ? (
                <button
                  type="button"
                  className={useButtonClass}
                  onClick={() => onUse(candidate)}
                  disabled={Boolean(usingId)}
                  aria-busy={usingId === candidate.id || undefined}
                  aria-label={t("duplicates.useThisNamed", { name: candidate.name })}
                >
                  {usingId === candidate.id ? <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                  {t("duplicates.useThis")}
                </button>
              ) : href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-sm font-semibold text-app-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--erp-color-primary)]"
                >
                  {t("duplicates.open")}
                  <ExternalLink className="h-3 w-3" aria-hidden />
                  <span className="sr-only">{t("duplicates.newTab")}</span>
                </a>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2 ps-5">
        <span className="text-app-muted">{t("duplicates.body")}</span>
        <button type="button" className={anywayButtonClass} onClick={() => setDismissed(check.dismissKey)}>
          {t("duplicates.createAnyway")}
        </button>
      </div>
    </div>
  );
}
