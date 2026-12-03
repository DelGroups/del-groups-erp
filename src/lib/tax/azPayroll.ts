/**
 * Azerbaijan statutory payroll deductions (private non-oil sector).
 *
 * Thin wrappers over calcPayroll() and the dated rate sets in ./payrollRules (PAY-FIX-1): the
 * rates live in the rules, not here. The deprecated tax_payroll_config payroll fields no longer
 * change any amount (see payrollConfig.ts).
 */

import type { TaxPayrollConfig } from "@/lib/tax/payrollConfig";
import { azRulesFor, calcPayroll, roundMoney, type PayrollRules } from "@/lib/tax/payrollRules";

export const AZ_PAYROLL_YEAR = 2026;

const RULES_2026 = azRulesFor(AZ_PAYROLL_YEAR);

export const AZ_DSMF_BAND_AZN = 200;
export const AZ_PIT_MID_AZN = 2500;
export const AZ_PIT_HIGH_AZN = 8000;
export const AZ_PIT_EXEMPT_AZN = RULES_2026.pit.exempt_amount;
export const AZ_MEDICAL_BAND_AZN = 2500;

export const AZ_DSMF_EE_LOW = RULES_2026.dsmf.employee[0].rate;
export const AZ_DSMF_EE_HIGH = RULES_2026.dsmf.employee[1].rate;
export const AZ_DSMF_ER_LOW = RULES_2026.dsmf.employer[0].rate;
export const AZ_DSMF_ER_HIGH = RULES_2026.dsmf.employer[1].rate;
export const AZ_DSMF_ER_OVER_8000 = RULES_2026.dsmf.employer[2].rate;

export const AZ_ITS_RATE = RULES_2026.unemployment.employee;
export const AZ_MEDICAL_LOW_RATE = RULES_2026.medical.employee[0].rate;
export const AZ_MEDICAL_HIGH_RATE = RULES_2026.medical.employee[1].rate;

export const AZ_PIT_LOW_RATE_2026 = RULES_2026.pit.brackets[0].rate;
export const AZ_PIT_MID_RATE = RULES_2026.pit.brackets[1].rate;
export const AZ_PIT_HIGH_RATE = RULES_2026.pit.brackets[2].rate;

export interface AzPayrollBreakdown {
  grossSalary: number;
  dsmfEmployee: number;
  dsmfEmployer: number;
  /** Unemployment insurance (İTŞ). */
  itsEmployee: number;
  itsEmployer: number;
  /** Compulsory medical insurance (icbari tibbi sığorta). */
  medicalEmployee: number;
  medicalEmployer: number;
  incomeTax: number;
  /** PIT base: gross minus the 200 AZN exemption when gross is up to 2500 AZN. */
  taxableIncome: number;
  employeeDeductions: number;
  employerCost: number;
  netSalary: number;
}

const money = (value: number) => (Number.isFinite(value) && value > 0 ? roundMoney(value) : 0);

function rulesOf(year?: number, month?: number, rules?: PayrollRules): PayrollRules {
  return rules ?? azRulesFor(year ?? new Date().getFullYear(), month ?? 1);
}

export function calcDsmf(
  gross: number,
  year = AZ_PAYROLL_YEAR
): { employee: number; employer: number } {
  const r = calcPayroll(gross, rulesOf(year));
  return { employee: r.dsmfEmployee, employer: r.dsmfEmployer };
}

export function calcIts(
  gross: number,
  year = AZ_PAYROLL_YEAR
): { employee: number; employer: number } {
  const r = calcPayroll(gross, rulesOf(year));
  return { employee: r.unemploymentEmployee, employer: r.unemploymentEmployer };
}

export function calcMedical(gross: number, year = AZ_PAYROLL_YEAR): { employee: number; employer: number } {
  const r = calcPayroll(gross, rulesOf(year));
  return { employee: r.medicalEmployee, employer: r.medicalEmployer };
}

/** PIT on a month's GROSS salary (the 200 AZN exemption is applied inside). */
export function calcIncomeTax(
  gross: number,
  year = AZ_PAYROLL_YEAR
): number {
  return calcPayroll(gross, rulesOf(year)).incomeTax;
}

export function calcAzPayroll(input: {
  baseSalary: number;
  bonusesCommissions?: number;
  advancesDeducted?: number;
  otherDeductions?: number;
  year?: number;
  month?: number;
  /** Rules of the period's rate set; defaults to the built-in set for year/month. */
  rules?: PayrollRules;
  /** @deprecated ignored: rates come from the rate set. */
  config?: TaxPayrollConfig;
}): AzPayrollBreakdown {
  const gross = money(Math.max(0, (Number(input.baseSalary) || 0) + (Number(input.bonusesCommissions) || 0)));
  const r = calcPayroll(gross, rulesOf(input.year, input.month, input.rules));
  const advances = money(Number(input.advancesDeducted) || 0);
  const other = money(Number(input.otherDeductions) || 0);
  return {
    grossSalary: r.gross,
    dsmfEmployee: r.dsmfEmployee,
    dsmfEmployer: r.dsmfEmployer,
    itsEmployee: r.unemploymentEmployee,
    itsEmployer: r.unemploymentEmployer,
    medicalEmployee: r.medicalEmployee,
    medicalEmployer: r.medicalEmployer,
    incomeTax: r.incomeTax,
    taxableIncome: r.pitBase,
    employeeDeductions: r.employeeDeductions,
    employerCost: r.employerCost,
    netSalary: money(Math.max(0, r.gross - r.employeeDeductions - advances - other)),
  };
}

/**
 * The breakdown of a stored payroll row. A row the database already calculated keeps its stored
 * amounts (rows made before the 2026 rate sets have no medical insurance and stay that way).
 */
export function payrollRunToBreakdown(
  row: {
    base_salary: number;
    bonuses_commissions: number;
    advances_deducted: number;
    other_deductions: number;
    net_salary: number;
    period_year?: number;
    period_month?: number;
    gross_salary?: number | null;
    dsmf_employee?: number | null;
    dsmf_employer?: number | null;
    its_employee?: number | null;
    its_employer?: number | null;
    medical_employee?: number | null;
    medical_employer?: number | null;
    income_tax?: number | null;
    taxable_income?: number | null;
  }
): AzPayrollBreakdown {
  const computed = calcAzPayroll({
    baseSalary: row.base_salary,
    bonusesCommissions: row.bonuses_commissions,
    advancesDeducted: row.advances_deducted,
    otherDeductions: row.other_deductions,
    year: row.period_year ?? AZ_PAYROLL_YEAR,
    month: row.period_month,
  });
  const storedGross = Number(row.gross_salary) || 0;
  const storedDsmf = Number(row.dsmf_employee) || 0;
  if (storedGross <= 0 && storedDsmf <= 0) {
    return { ...computed, netSalary: money(Number(row.net_salary) || computed.netSalary) };
  }

  const dsmfEmployee = money(Number(row.dsmf_employee) || 0);
  const dsmfEmployer = money(Number(row.dsmf_employer) || computed.dsmfEmployer);
  const itsEmployee = money(Number(row.its_employee) || 0);
  const itsEmployer = money(Number(row.its_employer) || computed.itsEmployer);
  const medicalEmployee = money(Number(row.medical_employee) || 0);
  const medicalEmployer = money(Number(row.medical_employer) || 0);
  const incomeTax = money(Number(row.income_tax) || 0);
  const grossSalary = storedGross || computed.grossSalary;

  return {
    grossSalary,
    dsmfEmployee,
    dsmfEmployer,
    itsEmployee,
    itsEmployer,
    medicalEmployee,
    medicalEmployer,
    incomeTax,
    taxableIncome: money(Number(row.taxable_income) || computed.taxableIncome),
    employeeDeductions: money(dsmfEmployee + itsEmployee + medicalEmployee + incomeTax),
    employerCost: money(grossSalary + dsmfEmployer + itsEmployer + medicalEmployer),
    netSalary: money(Number(row.net_salary) || computed.netSalary),
  };
}
