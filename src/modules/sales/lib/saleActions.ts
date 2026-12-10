import type { FormAction } from "@/views";

/** The invoice page's visible buttons, in order; every other action goes into the "⋯" menu (UI_UNIFIED, ACT-7). */
const VISIBLE = ["edit", "amend", "print", "pay"];
const LAST = "void";

/**
 * UI_UNIFIED: the invoice page's actions as at most three visible buttons (edit, print, pay; the primary
 * one last) and a "⋯" menu with all the rest, voiding last and in red. No action is dropped.
 */
export function arrangeSaleActions(actions: readonly FormAction[]): FormAction[] {
  const rank = (a: FormAction) => (a.primary ? VISIBLE.length : VISIBLE.indexOf(a.key));
  const visible = actions.filter((a) => VISIBLE.includes(a.key)).sort((a, b) => rank(a) - rank(b));
  const rest = actions.filter((a) => !VISIBLE.includes(a.key));
  return [
    ...visible,
    ...rest.filter((a) => a.key !== LAST).map((a) => ({ ...a, menu: true })),
    ...rest.filter((a) => a.key === LAST).map((a) => ({ ...a, menu: true, destructive: true })),
  ];
}
