/**
 * CC-1 (COST_CENTERS): pure helpers of the analytic dimensions settings page. They mirror the checks of
 * 20270110100000_cost_centers.sql (cc_save_settings, cc_save_split_rule, projects) so the page can say what
 * is wrong before it asks the database. No React, Next or Supabase imports: `node --test` covers them.
 */

/** Documents that may require a Şöbə (system_settings 'cost_centers'.required). */
export const CC_DOC_TYPES = ["expense", "purchase", "sale", "cash", "bank"] as const;
export type CcDocType = (typeof CC_DOC_TYPES)[number];
export type CcRequired = Record<CcDocType, boolean>;

/** Del's decision: required in expense, purchase and sale; not in cash and bank. */
export const DEFAULT_CC_REQUIRED: CcRequired = { expense: true, purchase: true, sale: true, cash: false, bank: false };

/** The page shows three switches; each sets a group of document types. */
export const CC_REQUIRED_GROUPS = [
  { key: "expensePurchase", types: ["expense", "purchase"] },
  { key: "sale", types: ["sale"] },
  { key: "cashBank", types: ["cash", "bank"] },
] as const satisfies readonly { key: string; types: readonly CcDocType[] }[];
export type CcRequiredGroup = (typeof CC_REQUIRED_GROUPS)[number]["key"];

/** The stored setting ({required: {...}}) as a full map; anything missing keeps the default. */
export function parseCcSettings(value: unknown): CcRequired {
  const required = value && typeof value === "object" ? (value as { required?: unknown }).required : null;
  const out: CcRequired = { ...DEFAULT_CC_REQUIRED };
  if (!required || typeof required !== "object") return out;
  for (const k of CC_DOC_TYPES) {
    const v = (required as Record<string, unknown>)[k];
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

/** A group switch is on when every document type in it requires a Şöbə. */
export function ccGroupOn(required: CcRequired, group: CcRequiredGroup): boolean {
  const g = CC_REQUIRED_GROUPS.find((x) => x.key === group);
  return !!g && g.types.every((t) => required[t]);
}

export function ccSetGroup(required: CcRequired, group: CcRequiredGroup, on: boolean): CcRequired {
  const g = CC_REQUIRED_GROUPS.find((x) => x.key === group);
  if (!g) return required;
  const next = { ...required };
  for (const t of g.types) next[t] = on;
  return next;
}

export interface SplitLineInput {
  departmentId: string | null;
  /** As typed (comma or dot). */
  percent: string | number;
}

export type SplitLineError = "department" | "duplicate" | "percent";

export interface SplitValidation {
  ok: boolean;
  /** Sum of the valid percentages, 2 decimals. */
  total: number;
  lines: (SplitLineError | null)[];
  /** "name" missing, "empty" no lines, "total" not 100. */
  form: "name" | "empty" | "total" | null;
}

/** A percentage as typed: > 0, <= 100, at most 2 decimals; null when it is not one. */
export function parsePercent(v: string | number): number | null {
  const s = String(v ?? "").trim().replace(",", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= 100 ? n : null;
}

/** Name present, at least one line, each line a Şöbə (once) and a valid %, all adding up to exactly 100. */
export function validateSplitRule(name: string, lines: readonly SplitLineInput[]): SplitValidation {
  const seen = new Set<string>();
  let cents = 0;
  const lineErrors = lines.map((l): SplitLineError | null => {
    const p = parsePercent(l.percent);
    if (p !== null) cents += Math.round(p * 100);
    if (!l.departmentId) return "department";
    if (seen.has(l.departmentId)) return "duplicate";
    seen.add(l.departmentId);
    return p === null ? "percent" : null;
  });
  const total = cents / 100;
  const form = !name.trim() ? "name" : lines.length === 0 ? "empty" : cents !== 10000 ? "total" : null;
  return { ok: form === null && lineErrors.every((e) => e === null), total, lines: lineErrors, form };
}

export interface ProjectInput {
  code: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
}

export type ProjectError = "codeRequired" | "nameRequired" | "codeTaken" | "dates";

/** Code and name are required, the code is unique (case and spaces ignored), the end is not before the start. */
export function validateProject(p: ProjectInput, existingCodes: readonly string[]): ProjectError | null {
  const code = p.code.trim();
  if (!code) return "codeRequired";
  if (!p.name.trim()) return "nameRequired";
  const norm = code.toLowerCase();
  if (existingCodes.some((c) => c.trim().toLowerCase() === norm)) return "codeTaken";
  if (p.startDate && p.endDate && p.endDate < p.startDate) return "dates";
  return null;
}

/** The i18n key a database refusal carries (RAISE '%', 'costCenters.errors.x'), else null. */
export function costCentersErrorKey(message: string): string | null {
  const m = /costCenters\.errors\.[A-Za-z]+/.exec(message);
  if (m) return m[0];
  if (/cost_split_rules_name_key/i.test(message)) return "costCenters.errors.nameTaken";
  if (/cost_split_rule_lines_unique/i.test(message)) return "costCenters.errors.duplicateDepartment";
  if (/projects_code_key/i.test(message)) return "costCenters.errors.codeTaken";
  return null;
}

/**
 * CC-2: the Şöbə field of a document holds either a unit or a split rule (expense only). One string value for the
 * picker: a unit's id as it is, a rule as "rule:<id>".
 */
export interface CcDimensions {
  departmentId: string | null;
  splitRuleId: string | null;
  projectId: string | null;
}

export const EMPTY_CC_DIMENSIONS: CcDimensions = { departmentId: null, splitRuleId: null, projectId: null };

const RULE_PREFIX = "rule:";

export function encodeDepartmentChoice(d: Pick<CcDimensions, "departmentId" | "splitRuleId">): string | null {
  if (d.splitRuleId) return RULE_PREFIX + d.splitRuleId;
  return d.departmentId || null;
}

export function decodeDepartmentChoice(value: string | null | undefined): Pick<CcDimensions, "departmentId" | "splitRuleId"> {
  if (!value) return { departmentId: null, splitRuleId: null };
  if (value.startsWith(RULE_PREFIX)) return { departmentId: null, splitRuleId: value.slice(RULE_PREFIX.length) || null };
  return { departmentId: value, splitRuleId: null };
}

/**
 * Posting a document whose type requires a Şöbə (settings) without one: the i18n key of the error, else null.
 * A split rule counts as a Şöbə. Drafts are never checked; the caller passes posting = false for them.
 */
export function ccRequiredError(
  type: CcDocType,
  required: CcRequired,
  dims: Pick<CcDimensions, "departmentId" | "splitRuleId">,
  posting: boolean
): string | null {
  if (!posting || !required[type]) return null;
  if (dims.departmentId || dims.splitRuleId) return null;
  return "costCenters.errors.departmentRequired";
}

/** The rule's lines as the picker's sub-line: "Mebel 40% · Interyer 30%". Unknown units are left out. */
export function splitRuleSummary(
  lines: readonly { departmentId: string; percent: number }[],
  departmentName: (id: string) => string | undefined,
  formatPercent: (n: number) => string
): string {
  return [...lines]
    .sort((a, b) => b.percent - a.percent)
    .map((l) => {
      const name = departmentName(l.departmentId);
      return name ? `${name} ${formatPercent(l.percent)}%` : null;
    })
    .filter(Boolean)
    .join(" · ");
}

/** A quick-created project's code from its name: "PRJ-" + the first letters, made unique against the codes given. */
export function quickProjectCode(name: string, existingCodes: readonly string[]): string {
  const base =
    "PRJ-" +
    (name
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "")
      .toUpperCase()
      .slice(0, 6) || "X");
  const taken = new Set(existingCodes.map((c) => c.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const code = `${base}-${i}`;
    if (!taken.has(code.toLowerCase())) return code;
  }
  return `${base}-${Date.now()}`;
}
