export type TrialBalanceRow = {
  accountId: string;
  code: string;
  name: string;
  accountType: string;
  /** Code before the move to the national chart (COA-3), shown during the transition. */
  legacyCode: string | null;
  /** National section (first digit) and group (first two digits); null for an old code. */
  section: string | null;
  groupCode: string | null;
  /** "account" for a ledger account; "section" / "group" for a subtotal line (trialBalanceDisplayRows). */
  kind: "account" | "section" | "group";
  initialDebit: number;
  initialCredit: number;
  periodDebit: number;
  periodCredit: number;
  closingDebit: number;
  closingCredit: number;
};

export type TrialBalanceTotals = {
  initialDebit: number;
  initialCredit: number;
  periodDebit: number;
  periodCredit: number;
  closingDebit: number;
  closingCredit: number;
};

export type TrialBalanceGroup = {
  code: string;
  name: string;
  nameI18n: Record<string, string>;
};

export type TrialBalanceReport = {
  startDate: string;
  endDate: string;
  rows: TrialBalanceRow[];
  /** Names of the national sections and groups the rows fall in. */
  groups: TrialBalanceGroup[];
  totals: TrialBalanceTotals;
};

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function toAmount(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mapTrialBalance(payload: unknown): TrialBalanceReport {
  const data = (payload || {}) as Record<string, unknown>;
  const rowsRaw = Array.isArray(data.rows) ? data.rows : [];
  const totalsRaw = (data.totals || {}) as Record<string, unknown>;

  const rows: TrialBalanceRow[] = rowsRaw.map((row) => {
    const item = row as Record<string, unknown>;
    return {
      accountId: String(item.account_id || ""),
      code: String(item.code || ""),
      name: String(item.name || ""),
      accountType: String(item.account_type || ""),
      legacyCode: text(item.legacy_code),
      section: text(item.section),
      groupCode: text(item.group_code),
      kind: "account",
      initialDebit: toAmount(item.initial_debit),
      initialCredit: toAmount(item.initial_credit),
      periodDebit: toAmount(item.period_debit),
      periodCredit: toAmount(item.period_credit),
      closingDebit: toAmount(item.closing_debit),
      closingCredit: toAmount(item.closing_credit),
    };
  });

  const groups: TrialBalanceGroup[] = (Array.isArray(data.groups) ? data.groups : []).map((g) => {
    const item = g as Record<string, unknown>;
    const i18n = item.name_i18n && typeof item.name_i18n === "object" ? (item.name_i18n as Record<string, unknown>) : {};
    return {
      code: String(item.code || ""),
      name: String(item.name || ""),
      nameI18n: Object.fromEntries(Object.entries(i18n).filter(([, v]) => typeof v === "string")) as Record<string, string>,
    };
  });

  return {
    startDate: String(data.start_date || ""),
    endDate: String(data.end_date || ""),
    rows,
    groups,
    totals: {
      initialDebit: toAmount(totalsRaw.initial_debit),
      initialCredit: toAmount(totalsRaw.initial_credit),
      periodDebit: toAmount(totalsRaw.period_debit),
      periodCredit: toAmount(totalsRaw.period_credit),
      closingDebit: toAmount(totalsRaw.closing_debit),
      closingCredit: toAmount(totalsRaw.closing_credit),
    },
  };
}

export function isZeroTrialBalanceRow(row: TrialBalanceRow): boolean {
  return (
    row.initialDebit === 0 &&
    row.initialCredit === 0 &&
    row.periodDebit === 0 &&
    row.periodCredit === 0 &&
    row.closingDebit === 0 &&
    row.closingCredit === 0
  );
}

const AMOUNT_KEYS = ["initialDebit", "initialCredit", "periodDebit", "periodCredit", "closingDebit", "closingCredit"] as const;

/**
 * The rows with a subtotal line before each national section (first digit) and group (first two
 * digits), as the national chart groups them (COA-3). Subtotals add up the account rows given, so
 * they follow the zero / search filters. Rows on an old code (no section) stay as they are, after.
 */
export function trialBalanceDisplayRows(
  rows: TrialBalanceRow[],
  groups: TrialBalanceGroup[],
  locale: string
): TrialBalanceRow[] {
  const accounts = rows.filter((r) => r.kind === "account");
  const national = accounts.filter((r) => r.section && r.groupCode).sort((a, b) => a.code.localeCompare(b.code));
  const other = accounts.filter((r) => !(r.section && r.groupCode));
  const nameOf = (code: string) => {
    const g = groups.find((x) => x.code === code);
    return g ? g.nameI18n[locale] || g.name : code;
  };
  const subtotal = (kind: "section" | "group", code: string, members: TrialBalanceRow[]): TrialBalanceRow => {
    const row: TrialBalanceRow = {
      accountId: `${kind}:${code}`,
      code,
      name: nameOf(code),
      accountType: "",
      legacyCode: null,
      section: code.slice(0, 1),
      groupCode: kind === "group" ? code : null,
      kind,
      initialDebit: 0,
      initialCredit: 0,
      periodDebit: 0,
      periodCredit: 0,
      closingDebit: 0,
      closingCredit: 0,
    };
    for (const m of members) for (const k of AMOUNT_KEYS) row[k] = Math.round((row[k] + m[k]) * 100) / 100;
    return row;
  };
  const out: TrialBalanceRow[] = [];
  let section: string | null = null;
  let group: string | null = null;
  for (const r of national) {
    if (r.section !== section) {
      section = r.section;
      out.push(subtotal("section", section!, national.filter((x) => x.section === section)));
    }
    if (r.groupCode !== group) {
      group = r.groupCode;
      out.push(subtotal("group", group!, national.filter((x) => x.groupCode === group)));
    }
    out.push(r);
  }
  return [...out, ...other];
}
