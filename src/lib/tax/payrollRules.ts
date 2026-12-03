/**
 * Dated payroll rate sets (PAY-FIX-1).
 *
 * A rate set holds every statutory band as data (table public.payroll_rate_sets, migration
 * 20261207100000). calcPayroll() is the only place that turns a gross salary and a rule set
 * into deductions; a new year or country is a new row, not new code. The SQL twin is
 * public.payroll_calc(numeric, jsonb) and both are tested against the same examples.
 *
 * AZ_RATE_SETS mirrors the rows the migration seeds, for screens that preview a payroll before
 * a draft exists. Stored payroll rows always keep the amounts the database calculated.
 */

/** A marginal band: rate applies to the part of gross between from and to (to null = no cap). */
export type PayrollBand = { from: number; to: number | null; rate: number };

/** A PIT bracket, chosen by gross (from < gross <= to): tax = fixed + rate * (base - from). */
export type PitBracket = { from: number; to: number | null; fixed: number; rate: number };

export type PayrollRules = {
  pit: {
    /** Amount taken off gross before tax, when gross <= exempt_up_to. */
    exempt_amount: number;
    exempt_up_to: number | null;
    brackets: PitBracket[];
  };
  dsmf: { employee: PayrollBand[]; employer: PayrollBand[] };
  unemployment: { employee: number; employer: number };
  medical: { employee: PayrollBand[]; employer: PayrollBand[] };
};

export type PayrollRateSet = {
  id?: string;
  country: string;
  sector: string;
  effective_from: string;
  name: string;
  rules: PayrollRules;
};

export type PayrollCalc = {
  gross: number;
  dsmfEmployee: number;
  dsmfEmployer: number;
  unemploymentEmployee: number;
  unemploymentEmployer: number;
  medicalEmployee: number;
  medicalEmployer: number;
  /** Income the PIT is charged on (gross minus the exemption when it applies). */
  pitBase: number;
  incomeTax: number;
  employeeDeductions: number;
  employerContributions: number;
  employerCost: number;
  net: number;
};

/** Round to cents, half away from zero (the same as SQL round(numeric, 2)). */
export function roundMoney(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(n) * 100 + 1e-7)) / 100;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Sum of rate * (part of gross inside each band). */
export function bandsAmount(gross: number, bands: readonly PayrollBand[] | null | undefined): number {
  const g = Math.max(0, num(gross));
  let total = 0;
  for (const band of bands ?? []) {
    const from = num(band.from);
    const to = band.to == null ? Infinity : num(band.to);
    const part = Math.min(g, to) - from;
    if (part > 0) total += part * num(band.rate);
  }
  return roundMoney(total);
}

export function pitAmount(gross: number, pit: PayrollRules["pit"]): { base: number; tax: number } {
  const g = Math.max(0, num(gross));
  const exemptUpTo = pit.exempt_up_to == null ? Infinity : num(pit.exempt_up_to);
  const base = Math.max(0, g - (g <= exemptUpTo ? num(pit.exempt_amount) : 0));
  if (g <= 0) return { base: 0, tax: 0 };
  const bracket =
    pit.brackets.find((b) => g > num(b.from) && (b.to == null || g <= num(b.to))) ??
    pit.brackets.find((b) => num(b.from) <= 0);
  if (!bracket) return { base: roundMoney(base), tax: 0 };
  const tax = num(bracket.fixed) + num(bracket.rate) * Math.max(0, base - num(bracket.from));
  return { base: roundMoney(base), tax: roundMoney(tax) };
}

/** Every statutory amount for one month's gross salary under one rule set. */
export function calcPayroll(gross: number, rules: PayrollRules): PayrollCalc {
  const g = roundMoney(Math.max(0, num(gross)));
  const dsmfEmployee = bandsAmount(g, rules.dsmf.employee);
  const dsmfEmployer = bandsAmount(g, rules.dsmf.employer);
  const unemploymentEmployee = roundMoney(g * num(rules.unemployment.employee));
  const unemploymentEmployer = roundMoney(g * num(rules.unemployment.employer));
  const medicalEmployee = bandsAmount(g, rules.medical.employee);
  const medicalEmployer = bandsAmount(g, rules.medical.employer);
  const { base: pitBase, tax: incomeTax } = pitAmount(g, rules.pit);
  const employeeDeductions = roundMoney(dsmfEmployee + unemploymentEmployee + medicalEmployee + incomeTax);
  const employerContributions = roundMoney(dsmfEmployer + unemploymentEmployer + medicalEmployer);
  return {
    gross: g,
    dsmfEmployee,
    dsmfEmployer,
    unemploymentEmployee,
    unemploymentEmployer,
    medicalEmployee,
    medicalEmployer,
    pitBase,
    incomeTax,
    employeeDeductions,
    employerContributions,
    employerCost: roundMoney(g + employerContributions),
    net: roundMoney(Math.max(0, g - employeeDeductions)),
  };
}

function azRules(pitLowRate: number, midFixed: number, highFixed: number): PayrollRules {
  return {
    pit: {
      exempt_amount: 200,
      exempt_up_to: 2500,
      brackets: [
        { from: 0, to: 2500, fixed: 0, rate: pitLowRate },
        { from: 2500, to: 8000, fixed: midFixed, rate: 0.1 },
        { from: 8000, to: null, fixed: highFixed, rate: 0.14 },
      ],
    },
    dsmf: {
      employee: [
        { from: 0, to: 200, rate: 0.03 },
        { from: 200, to: null, rate: 0.1 },
      ],
      employer: [
        { from: 0, to: 200, rate: 0.22 },
        { from: 200, to: 8000, rate: 0.15 },
        { from: 8000, to: null, rate: 0.11 },
      ],
    },
    unemployment: { employee: 0.005, employer: 0.005 },
    medical: {
      employee: [
        { from: 0, to: 2500, rate: 0.02 },
        { from: 2500, to: null, rate: 0.005 },
      ],
      employer: [
        { from: 0, to: 2500, rate: 0.02 },
        { from: 2500, to: null, rate: 0.005 },
      ],
    },
  };
}

/** The rate sets migration 20261207100000 seeds (Azerbaijan, private non-oil sector). */
export const AZ_RATE_SETS: readonly PayrollRateSet[] = [
  { country: "AZ", sector: "private_non_oil", effective_from: "2026-01-01", name: "AZ private non-oil 2026", rules: azRules(0.03, 75, 625) },
  { country: "AZ", sector: "private_non_oil", effective_from: "2027-01-01", name: "AZ private non-oil 2027", rules: azRules(0.05, 125, 675) },
  { country: "AZ", sector: "private_non_oil", effective_from: "2028-01-01", name: "AZ private non-oil 2028+", rules: azRules(0.07, 175, 725) },
];

/** The set in force for a period: the latest effective_from on or before the period start. */
export function rateSetFor<T extends Pick<PayrollRateSet, "effective_from">>(
  sets: readonly T[],
  periodStart: string
): T | null {
  let best: T | null = null;
  for (const set of sets) {
    if (set.effective_from <= periodStart && (!best || set.effective_from > best.effective_from)) best = set;
  }
  return best;
}

export function periodStart(year: number, month = 1): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

/** Rules for a payroll period from the built-in sets (earliest set before 2026). */
export function azRulesFor(year: number, month = 1): PayrollRules {
  return (rateSetFor(AZ_RATE_SETS, periodStart(year, month)) ?? AZ_RATE_SETS[0]).rules;
}

/** Percentages for the rate hints on the payroll and finance screens. */
export function rateHintParams(rules: PayrollRules) {
  const pct = (rate: number) => roundMoney(num(rate) * 10000) / 100;
  const low = rules.pit.brackets[0];
  return {
    dsmfEmployee: pct(rules.dsmf.employee[0]?.rate ?? 0),
    dsmfEmployer: pct(rules.dsmf.employer[0]?.rate ?? 0),
    its: pct(rules.unemployment.employee),
    medical: pct(rules.medical.employee[0]?.rate ?? 0),
    medicalHigh: pct(rules.medical.employee[1]?.rate ?? 0),
    medicalBand: num(rules.medical.employee[0]?.to ?? 0),
    limit: num(rules.pit.exempt_amount),
    pitLow: pct(low?.rate ?? 0),
    pitBand: num(low?.to ?? 0),
  };
}
