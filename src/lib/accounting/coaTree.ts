/**
 * COA-4: the chart of accounts settings page as pure functions (no React, no Supabase), so
 * `node --test` covers them. The database (coa_settings_chart in 20261214100000_coa_settings.sql)
 * returns one flat row per account; this file builds the tree by parent, rolls the balances up to
 * the sections, flattens it for the grid with an expanded set and a search, and checks the forms
 * before they reach the RPCs (which check everything again).
 */

export type CoaLocale = "az" | "en" | "ru";
export const COA_LOCALES: readonly CoaLocale[] = ["az", "en", "ru"];
export const COA_NAME_MAX = 200;

/** Where an account sits in the national chart: section (1 digit), group (2), account (3), sub-account (XXX.NN). */
export type CoaKind = "section" | "group" | "account" | "subaccount" | "other";

export interface CoaChartRow {
  id: string;
  code: string;
  name: string;
  name_i18n: Partial<Record<CoaLocale, string>> | null;
  account_type: string | null;
  normal_side: string | null;
  statement: string | null;
  legacy_code: string | null;
  parent_id: string | null;
  is_group: boolean;
  is_active: boolean;
  is_system: boolean;
  debit: number;
  credit: number;
  line_count: number;
  roles: string[];
  cash_accounts: string[];
}

export interface CoaNode {
  row: CoaChartRow;
  kind: CoaKind;
  depth: number;
  children: CoaNode[];
  /** Debit minus credit of the account and everything under it, as of the page's date. */
  balance: number;
  /** Lines of the account and everything under it (all dates). */
  lineCount: number;
}

export interface CoaFlatRow {
  node: CoaNode;
  hasChildren: boolean;
  expanded: boolean;
}

const SUB_RE = /^[1-9][0-9]{2}\.[0-9]{2}$/;

export function coaKind(code: string, isGroup: boolean): CoaKind {
  if (SUB_RE.test(code)) return isGroup ? "other" : "subaccount";
  if (/^[0-9]$/.test(code)) return "section";
  if (/^[0-9]{2}$/.test(code)) return "group";
  if (/^[0-9]{3}$/.test(code)) return "account";
  return "other";
}

/** Only XXX.NN posting sub-accounts can be renamed, switched off or picked for a role (the RPCs say the same). */
export function isEditableSubaccount(row: Pick<CoaChartRow, "code" | "is_group">): boolean {
  return coaKind(row.code, row.is_group) === "subaccount";
}

/** A 3-digit active account takes new sub-accounts. */
export function canAddSubaccount(row: Pick<CoaChartRow, "code" | "is_group" | "is_active">): boolean {
  return coaKind(row.code, row.is_group) === "account" && row.is_active;
}

/** The name in the user's language: name_i18n, then az, then the stored name. */
export function coaName(row: Pick<CoaChartRow, "name" | "name_i18n">, locale: string): string {
  const names = row.name_i18n ?? {};
  const own = names[locale as CoaLocale];
  return (own && own.trim()) || (names.az && names.az.trim()) || row.name;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const byCode = (a: CoaNode, b: CoaNode) => a.row.code.localeCompare(b.row.code, "en", { numeric: true });

/** Builds the tree by parent_id (rows without a known parent are roots), sorted by code, with rolled-up balances. */
export function buildCoaTree(rows: readonly CoaChartRow[]): CoaNode[] {
  const nodes = new Map<string, CoaNode>();
  for (const row of rows) {
    nodes.set(row.id, { row, kind: coaKind(row.code, row.is_group), depth: 0, children: [], balance: 0, lineCount: 0 });
  }
  const roots: CoaNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.row.parent_id ? nodes.get(node.row.parent_id) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  const seen = new Set<CoaNode>();
  const walk = (node: CoaNode, depth: number) => {
    // A cycle in parent_id would loop forever; each node is visited once.
    if (seen.has(node)) return;
    seen.add(node);
    node.depth = depth;
    node.children.sort(byCode);
    let balance = Number(node.row.debit) - Number(node.row.credit);
    let lines = Number(node.row.line_count);
    for (const child of node.children) {
      walk(child, depth + 1);
      balance += child.balance;
      lines += child.lineCount;
    }
    node.balance = round2(balance);
    node.lineCount = lines;
  };
  roots.sort(byCode);
  for (const root of roots) walk(root, 0);
  return roots;
}

export interface CoaFlattenOptions {
  /** Ids of the open nodes; ignored while searching (every match shows with its ancestors). */
  expanded: ReadonlySet<string>;
  search?: string;
  showInactive?: boolean;
  locale: string;
}

const fold = (s: string, locale: string) => s.toLocaleLowerCase(locale);

function matches(node: CoaNode, needle: string, locale: string): boolean {
  const row = node.row;
  const names = [row.name, ...Object.values(row.name_i18n ?? {})].filter((v): v is string => typeof v === "string");
  return [row.code, row.legacy_code ?? "", ...names].some((v) => fold(v, locale).includes(needle));
}

/** The rows the grid shows, in tree order. */
export function flattenCoaTree(roots: readonly CoaNode[], options: CoaFlattenOptions): CoaFlatRow[] {
  const needle = fold((options.search ?? "").trim(), options.locale);
  const out: CoaFlatRow[] = [];
  const visible = (node: CoaNode) => options.showInactive || node.row.is_active;
  // While searching: keep a node if it or a descendant matches.
  const keep = new Map<CoaNode, boolean>();
  const mark = (node: CoaNode): boolean => {
    let any = visible(node) && matches(node, needle, options.locale);
    for (const child of node.children) if (mark(child)) any = true;
    keep.set(node, any);
    return any;
  };
  if (needle) for (const root of roots) mark(root);
  const push = (node: CoaNode) => {
    if (!visible(node) && !(needle && keep.get(node))) return;
    if (needle && !keep.get(node)) return;
    const kids = node.children.filter((c) => (needle ? keep.get(c) : visible(c)));
    const expanded = needle ? kids.length > 0 : options.expanded.has(node.row.id);
    out.push({ node, hasChildren: kids.length > 0, expanded });
    if (expanded) for (const child of kids) push(child);
  };
  for (const root of roots) push(root);
  return out;
}

/** Every node id that has children: the "expand all" set. */
export function allCoaParentIds(roots: readonly CoaNode[]): Set<string> {
  const ids = new Set<string>();
  const walk = (node: CoaNode) => {
    if (node.children.length) ids.add(node.row.id);
    node.children.forEach(walk);
  };
  roots.forEach(walk);
  return ids;
}

export type CoaNameError = "required" | "tooLong";

/** Names of a new or renamed sub-account: az required, each at most 200 characters; en/ru fall back to az. */
export function validateCoaNames(names: Partial<Record<CoaLocale, string>>): { ok: true; names: Record<CoaLocale, string> } | { ok: false; field: CoaLocale; error: CoaNameError } {
  const az = (names.az ?? "").trim();
  if (!az) return { ok: false, field: "az", error: "required" };
  const out = {} as Record<CoaLocale, string>;
  for (const locale of COA_LOCALES) {
    const value = (names[locale] ?? "").trim() || az;
    if (value.length > COA_NAME_MAX) return { ok: false, field: locale, error: "tooLong" };
    out[locale] = value;
  }
  return { ok: true, names: out };
}

/**
 * Accounts a role may move to: active posting sub-accounts with the same type and normal side as the
 * role's current account (coa_set_role_account refuses the rest), other than the current one.
 */
export function roleTargetOptions(rows: readonly CoaChartRow[], current: Pick<CoaChartRow, "id" | "account_type" | "normal_side"> | null): CoaChartRow[] {
  return rows
    .filter((r) => r.is_active && isEditableSubaccount(r))
    .filter((r) => !current || (r.id !== current.id && r.account_type === current.account_type && r.normal_side === current.normal_side))
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

/** Accounts lines may be remapped to: active posting accounts (not groups), other than the source. */
export function remapTargetOptions(rows: readonly CoaChartRow[], fromId: string): CoaChartRow[] {
  return rows
    .filter((r) => r.is_active && !r.is_group && r.id !== fromId)
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

/** Why a sub-account cannot be switched off, checked before asking the database (which checks again). */
export function deactivateBlocker(node: Pick<CoaNode, "row" | "balance">): "hasBalance" | "hasRole" | "hasCashAccount" | null {
  if (round2(node.balance) !== 0) return "hasBalance";
  if (node.row.roles.length) return "hasRole";
  if (node.row.cash_accounts.length) return "hasCashAccount";
  return null;
}

/** The i18n key of a refusal: "coa_has_role: ..." from an RPC becomes coaSettings.errors.coa_has_role. */
export function coaErrorKey(message: string): string | null {
  const m = /\b(coa_[a-z_]+):/.exec(message);
  return m ? `coaSettings.errors.${m[1]}` : null;
}

export const COA_ERROR_CODES = [
  "coa_forbidden",
  "coa_name_required",
  "coa_name_too_long",
  "coa_not_found",
  "coa_parent_not_account",
  "coa_parent_inactive",
  "coa_codes_full",
  "coa_read_only",
  "coa_invalid",
  "coa_has_balance",
  "coa_has_role",
  "coa_has_cash_account",
  "coa_reason_required",
  "coa_role_not_found",
  "coa_role_target",
  "coa_role_type",
] as const;

/**
 * The code the next sub-account under `parentCode` gets, as _coa_next_subaccount_code picks it: one past
 * the highest .NN in the chart and in the old → new map. Shown in the dialog; the database decides.
 */
export function nextSubaccountCode(parentCode: string, codes: readonly string[]): string {
  let max = 0;
  const prefix = `${parentCode}.`;
  for (const code of codes) {
    if (!code.startsWith(prefix)) continue;
    const n = Number.parseInt(code.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(2, "0")}`;
}
