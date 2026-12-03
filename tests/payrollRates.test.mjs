// PAY-FIX-1: 2026 Azerbaijan payroll (private non-oil) from dated rate sets.
//   npm test
// The database twin (payroll_calc + calculate_monthly_payroll_drafts) is checked by
// supabase/tests/payroll_rate_sets.sql on the same examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AZ_RATE_SETS, azRulesFor, calcPayroll, rateSetFor, rateHintParams } from "../src/lib/tax/payrollRules.ts";
import { calcAzPayroll, calcIncomeTax, payrollRunToBreakdown } from "../src/lib/tax/azPayroll.ts";

const MIGRATION = "supabase/migrations/20261207100000_payroll_rate_sets.sql";
const sql = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

// gross -> [dsmf, unemployment, medical, pit, net] (employee side), agreed with Del Groups payslips.
const EXAMPLES_2026 = [
  [400, 26, 2, 8, 6, 358],
  [1000, 86, 5, 20, 24, 865],
  [1500, 136, 7.5, 30, 39, 1287.5],
  [2500, 236, 12.5, 50, 69, 2132.5],
  [3000, 286, 15, 52.5, 125, 2521.5],
  [8000, 786, 40, 77.5, 625, 6471.5],
  [10000, 986, 50, 87.5, 905, 7971.5],
];

test("2026: every agreed gross -> net example", () => {
  const rules = azRulesFor(2026);
  for (const [gross, dsmf, unemp, medical, pit, net] of EXAMPLES_2026) {
    const r = calcPayroll(gross, rules);
    assert.deepEqual(
      [r.dsmfEmployee, r.unemploymentEmployee, r.medicalEmployee, r.incomeTax, r.net],
      [dsmf, unemp, medical, pit, net],
      `gross ${gross}`
    );
    assert.equal(r.employeeDeductions, Math.round((dsmf + unemp + medical + pit) * 100) / 100);
  }
});

test("2027 and 2028: only the PIT changes", () => {
  assert.equal(calcPayroll(1000, azRulesFor(2027)).net, 849);
  assert.equal(calcPayroll(1000, azRulesFor(2028)).net, 833);
  assert.equal(calcPayroll(1000, azRulesFor(2031)).net, 833, "the 2028 set stays in force");
  // Fixed parts: 125 / 675 in 2027, 175 / 725 from 2028, plus 10% / 14% of the excess.
  assert.equal(calcPayroll(3000, azRulesFor(2027)).incomeTax, 175);
  assert.equal(calcPayroll(10000, azRulesFor(2028)).incomeTax, 1005);
});

test("employer side includes medical insurance", () => {
  const r = calcPayroll(400, azRulesFor(2026));
  assert.deepEqual([r.dsmfEmployer, r.unemploymentEmployer, r.medicalEmployer, r.employerCost], [74, 2, 8, 484]);
  const high = calcPayroll(10000, azRulesFor(2026));
  assert.deepEqual([high.dsmfEmployer, high.medicalEmployer, high.employerCost], [1434, 87.5, 11571.5]);
});

test("PIT: 200 AZN exemption only up to 2500 gross; nothing at or below 200", () => {
  const rules = azRulesFor(2026);
  assert.equal(calcPayroll(200, rules).incomeTax, 0);
  assert.equal(calcPayroll(2500, rules).pitBase, 2300);
  assert.equal(calcPayroll(2500.01, rules).pitBase, 2500.01);
  assert.equal(calcPayroll(0, rules).net, 0);
});

test("rate set lookup: latest effective_from on or before the period start", () => {
  assert.equal(rateSetFor(AZ_RATE_SETS, "2026-12-01").effective_from, "2026-01-01");
  assert.equal(rateSetFor(AZ_RATE_SETS, "2027-01-01").effective_from, "2027-01-01");
  assert.equal(rateSetFor(AZ_RATE_SETS, "2025-12-01"), null);
});

test("azPayroll wrappers use the engine", () => {
  const b = calcAzPayroll({ baseSalary: 300, bonusesCommissions: 100, advancesDeducted: 50, year: 2026 });
  assert.deepEqual([b.grossSalary, b.medicalEmployee, b.incomeTax, b.taxableIncome, b.netSalary], [400, 8, 6, 200, 308]);
  assert.equal(b.employerCost, 484);
  assert.equal(calcIncomeTax(1000, 2027), 40);
});

test("a stored row keeps its amounts (old rows have no medical insurance)", () => {
  const old = payrollRunToBreakdown({
    base_salary: 1000, bonuses_commissions: 0, advances_deducted: 0, other_deductions: 0, net_salary: 881.73,
    period_year: 2026, gross_salary: 1000, dsmf_employee: 86, dsmf_employer: 164, its_employee: 5, its_employer: 5,
    income_tax: 27.27, taxable_income: 909, medical_employee: null, medical_employer: null,
  });
  assert.deepEqual([old.medicalEmployee, old.incomeTax, old.netSalary, old.employerCost], [0, 27.27, 881.73, 1169]);
  const fresh = payrollRunToBreakdown({
    base_salary: 400, bonuses_commissions: 0, advances_deducted: 0, other_deductions: 0, net_salary: 358,
    period_year: 2026, gross_salary: 400, dsmf_employee: 26, dsmf_employer: 74, its_employee: 2, its_employer: 2,
    income_tax: 6, taxable_income: 200, medical_employee: 8, medical_employer: 8,
  });
  assert.deepEqual([fresh.employeeDeductions, fresh.employerCost], [42, 484]);
});

test("rate hint numbers come from the rules", () => {
  assert.deepEqual(rateHintParams(azRulesFor(2026)), {
    dsmfEmployee: 3, dsmfEmployer: 22, its: 0.5, medical: 2, medicalHigh: 0.5, medicalBand: 2500, limit: 200, pitLow: 3, pitBand: 2500,
  });
});

test("the migration seeds the same rate sets as AZ_RATE_SETS", () => {
  const rows = [...sql.matchAll(/\('(\d{4}-\d{2}-\d{2})', '([^']+)',\s+([\d.]+), (\d+),\s+(\d+),/g)];
  assert.equal(rows.length, AZ_RATE_SETS.length);
  for (const [, from, name, low, mid, high] of rows) {
    const set = AZ_RATE_SETS.find((s) => s.effective_from === from);
    assert.ok(set, from);
    assert.equal(set.name, name);
    assert.deepEqual(
      set.rules.pit.brackets.map((b) => [b.fixed, b.rate]),
      [[0, Number(low)], [Number(mid), 0.1], [Number(high), 0.14]]
    );
  }
  const r = AZ_RATE_SETS[0].rules;
  assert.match(sql, /'exempt_amount', 200/);
  assert.match(sql, /'exempt_up_to', 2500/);
  assert.equal(r.pit.exempt_amount, 200);
  assert.match(sql, /'unemployment', jsonb_build_object\('employee', 0\.005, 'employer', 0\.005\)/);
  assert.match(sql, /jsonb_build_object\('from', 0,\s+'to', 2500, 'rate', 0\.02\)/);
  assert.match(sql, /jsonb_build_object\('from', 8000, 'to', NULL, 'rate', 0\.11\)/);
});

test("migration: no anon access, RLS write needs admin or can_manage_hr, drafts only overwrite DRAFT", () => {
  assert.doesNotMatch(sql, /\bTO\s+(anon|public)\b/i);
  assert.match(sql, /ALTER TABLE public\.payroll_rate_sets ENABLE ROW LEVEL SECURITY;/);
  for (const op of ["insert", "update", "delete"]) {
    assert.match(sql, new RegExp(`CREATE POLICY payroll_rate_sets_${op}[\\s\\S]*?public\\.is_admin\\(\\) OR public\\.require_permission\\('can_manage_hr'\\)`));
  }
  assert.match(sql, /REVOKE ALL ON public\.payroll_rate_sets FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /WHERE payrolls\.status = 'DRAFT';/);
  assert.match(sql, /IF to_regclass\('public\.payrolls'\) IS NOT NULL AND to_regclass\('public\.employee_advances'\) IS NOT NULL THEN/);
  // Nothing updates or recalculates stored payroll rows in the migration itself.
  assert.doesNotMatch(sql.replace(/EXECUTE \$ddl\$[\s\S]*?\$ddl\$;/, ""), /UPDATE public\.payrolls/i);
});
