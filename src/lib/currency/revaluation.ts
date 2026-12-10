/** CUR-3: revaluation of foreign-currency accounts, the part without the database. */

export type RevaluationState = "ok" | "same" | "done" | "later" | "no_rate";

/** One account in the preview; amounts in AZN unless said otherwise. */
export interface RevaluationRow {
  accountId: string;
  accountName: string;
  currency: string;
  /** In the account's currency. */
  balanceFc: number;
  /** AZN per unit on the day, and the day that rate is of. */
  rate: number | null;
  rateDate: string | null;
  before: number;
  after: number | null;
  difference: number | null;
  state: RevaluationState;
}

const STATES: readonly string[] = ["ok", "same", "done", "later", "no_rate"];
const numOrNull = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

/** The rows of revaluation_preview. */
export function revaluationRows(data: unknown): RevaluationRow[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[])
    .filter((r) => STATES.includes(String(r.state)))
    .map((r) => ({
      accountId: String(r.account_id),
      accountName: String(r.account_name ?? ""),
      currency: String(r.currency_code ?? ""),
      balanceFc: numOrNull(r.balance_fc) ?? 0,
      rate: numOrNull(r.rate),
      rateDate: r.rate_date ? String(r.rate_date) : null,
      before: numOrNull(r.azn_before) ?? 0,
      after: numOrNull(r.azn_after),
      difference: numOrNull(r.difference),
      state: r.state as RevaluationState,
    }));
}

/** What posting would book: only the rows with a difference to post. */
export function revaluationTotals(rows: readonly RevaluationRow[]): { accounts: number; gain: number; loss: number; net: number } {
  const post = rows.filter((r) => r.state === "ok");
  const sum = (of: (d: number) => number) => Math.round(post.reduce((s, r) => s + of(r.difference ?? 0), 0) * 100) / 100;
  return { accounts: post.length, gain: sum((d) => Math.max(d, 0)), loss: sum((d) => Math.max(-d, 0)), net: sum((d) => d) };
}

/** The last day of the month before `day` (YYYY-MM-DD). */
export function previousMonthEnd(day: string): string {
  const [y, m] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

const ERRORS: Readonly<Record<string, string>> = {
  revaluation_date: "currency.errors.date",
  revaluation_future: "currency.revaluation.errors.future",
  revaluation_changed: "currency.revaluation.errors.changed",
  revaluation_reason: "currency.revaluation.errors.reason",
  revaluation_not_found: "currency.revaluation.errors.notFound",
  revaluation_later: "currency.revaluation.errors.later",
  period_closed: "currency.revaluation.errors.periodClosed",
};

/** The i18n key of a refusal of the revaluation functions ("code: text"), null for another error. */
export function revaluationError(message: string): string | null {
  const code = /^([a-z_]+)/.exec(message)?.[1] ?? "";
  return Object.hasOwn(ERRORS, code) ? ERRORS[code] : null;
}
