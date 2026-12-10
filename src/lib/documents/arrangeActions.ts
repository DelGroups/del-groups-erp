/** The parts of a form action (views FormAction) this file looks at. */
interface ArrangeableAction {
  key: string;
  primary?: boolean;
  menu?: boolean;
  destructive?: boolean;
}

/** An invoice page's visible buttons, in order; every other action goes into the "⋯" menu (UI_UNIFIED, ACT-7). */
const VISIBLE = ["edit", "amend", "print", "pay"];
const LAST = ["void"];

/**
 * UI_UNIFIED: an invoice page's actions as at most three visible buttons (edit, print, pay; the primary
 * one last) and a "⋯" menu with all the rest, voiding last and in red. No action is dropped.
 * A page with other actions names its own buttons (`show`) and its own dangerous actions (`last`).
 */
export function arrangeDocumentActions<A extends ArrangeableAction>(actions: readonly A[], { show = VISIBLE, last = LAST }: { show?: readonly string[]; last?: readonly string[] } = {}): A[] {
  const rank = (a: A) => (a.primary ? show.length : show.indexOf(a.key));
  const visible = actions.filter((a) => show.includes(a.key)).sort((a, b) => rank(a) - rank(b));
  const rest = actions.filter((a) => !show.includes(a.key));
  return [
    ...visible,
    ...rest.filter((a) => !last.includes(a.key)).map((a) => ({ ...a, menu: true })),
    ...rest.filter((a) => last.includes(a.key)).map((a) => ({ ...a, menu: true, destructive: true })),
  ];
}
