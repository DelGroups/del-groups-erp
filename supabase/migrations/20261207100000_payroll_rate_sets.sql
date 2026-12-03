-- ============================================================================
-- PAY-FIX-1: 2026 Azerbaijan payroll deductions from dated rate sets.
--
-- Before: the drafts had no compulsory medical insurance, and income tax was charged on
-- gross - DSMF - unemployment instead of gross - 200 AZN.
--
-- 1. payroll_rate_sets: one row per (country, sector, effective_from) with every band as data in
--    rules jsonb. A period uses the set with the latest effective_from on or before its first day.
--    Seeded: AZ private non-oil 2026-01-01, 2027-01-01, 2028-01-01.
--      pit           {exempt_amount, exempt_up_to, brackets: [{from, to, fixed, rate}]}
--                    bracket chosen by gross (from < gross <= to); base = gross - exempt_amount
--                    when gross <= exempt_up_to; tax = fixed + rate * (base - from)
--      dsmf          {employee: [bands], employer: [bands]}     band = {from, to, rate}, marginal
--      unemployment  {employee, employer}                       flat rate on gross
--      medical       {employee: [bands], employer: [bands]}
-- 2. payroll_calc(gross, rules): the one SQL calculation (twin of calcPayroll in
--    src/lib/tax/payrollRules.ts; both are tested on the same examples).
-- 3. payrolls gets medical_employee, medical_employer and rate_set_id. its_employee/its_employer
--    already are unemployment insurance (İTŞ), so no new unemployment columns.
--    The new columns are NULL on rows that already exist: nothing recalculates or changes them.
-- 4. calculate_monthly_payroll_drafts uses the period's rate set and stores the full breakdown.
--    It still only overwrites DRAFT rows. az_payroll_statutory (older helper) uses the same rules.
--
-- The payroll fields of system_settings.tax_payroll_config (dsmf_*_rate, its_rate,
-- non_taxable_salary_limit) no longer change any amount; they are left in place and deprecated.
-- Safe to re-run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.payroll_rate_sets (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country        TEXT NOT NULL DEFAULT 'AZ',
  sector         TEXT NOT NULL DEFAULT 'private_non_oil',
  effective_from DATE NOT NULL,
  name           TEXT NOT NULL,
  rules          JSONB NOT NULL,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by     UUID DEFAULT auth.uid(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payroll_rate_sets_unique UNIQUE (country, sector, effective_from),
  CONSTRAINT payroll_rate_sets_rules_shape CHECK (
    jsonb_typeof(rules) = 'object'
    AND jsonb_typeof(rules -> 'pit' -> 'brackets') = 'array'
    AND jsonb_typeof(rules -> 'dsmf' -> 'employee') = 'array'
    AND jsonb_typeof(rules -> 'dsmf' -> 'employer') = 'array'
    AND jsonb_typeof(rules -> 'unemployment') = 'object'
    AND jsonb_typeof(rules -> 'medical' -> 'employee') = 'array'
    AND jsonb_typeof(rules -> 'medical' -> 'employer') = 'array'
  )
);

CREATE OR REPLACE FUNCTION public.payroll_rate_sets_touch()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.payroll_rate_sets_touch() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payroll_rate_sets_touch ON public.payroll_rate_sets;
CREATE TRIGGER trg_payroll_rate_sets_touch BEFORE UPDATE ON public.payroll_rate_sets
  FOR EACH ROW EXECUTE FUNCTION public.payroll_rate_sets_touch();

ALTER TABLE public.payroll_rate_sets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_rate_sets_select ON public.payroll_rate_sets;
CREATE POLICY payroll_rate_sets_select ON public.payroll_rate_sets FOR SELECT TO authenticated
  USING (public.is_active_user());
DROP POLICY IF EXISTS payroll_rate_sets_insert ON public.payroll_rate_sets;
CREATE POLICY payroll_rate_sets_insert ON public.payroll_rate_sets FOR INSERT TO authenticated
  WITH CHECK (public.is_admin() OR public.require_permission('can_manage_hr'));
DROP POLICY IF EXISTS payroll_rate_sets_update ON public.payroll_rate_sets;
CREATE POLICY payroll_rate_sets_update ON public.payroll_rate_sets FOR UPDATE TO authenticated
  USING (public.is_admin() OR public.require_permission('can_manage_hr'))
  WITH CHECK (public.is_admin() OR public.require_permission('can_manage_hr'));
DROP POLICY IF EXISTS payroll_rate_sets_delete ON public.payroll_rate_sets;
CREATE POLICY payroll_rate_sets_delete ON public.payroll_rate_sets FOR DELETE TO authenticated
  USING (public.is_admin() OR public.require_permission('can_manage_hr'));
REVOKE ALL ON public.payroll_rate_sets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_rate_sets TO authenticated;
GRANT ALL ON public.payroll_rate_sets TO service_role;

-- Seed: Azerbaijan, private non-oil sector. DSMF, unemployment and medical are the same in all
-- three; PIT changes its low rate (3% / 5% / 7%) and the fixed parts that follow from it.
INSERT INTO public.payroll_rate_sets (country, sector, effective_from, name, rules, notes)
SELECT 'AZ', 'private_non_oil', s.effective_from::date, s.name,
       jsonb_build_object(
         'pit', jsonb_build_object(
           'exempt_amount', 200,
           'exempt_up_to', 2500,
           'brackets', jsonb_build_array(
             jsonb_build_object('from', 0,    'to', 2500, 'fixed', 0,          'rate', s.pit_low),
             jsonb_build_object('from', 2500, 'to', 8000, 'fixed', s.mid_fixed, 'rate', 0.10),
             jsonb_build_object('from', 8000, 'to', NULL, 'fixed', s.high_fixed, 'rate', 0.14))),
         'dsmf', jsonb_build_object(
           'employee', jsonb_build_array(
             jsonb_build_object('from', 0,   'to', 200,  'rate', 0.03),
             jsonb_build_object('from', 200, 'to', NULL, 'rate', 0.10)),
           'employer', jsonb_build_array(
             jsonb_build_object('from', 0,    'to', 200,  'rate', 0.22),
             jsonb_build_object('from', 200,  'to', 8000, 'rate', 0.15),
             jsonb_build_object('from', 8000, 'to', NULL, 'rate', 0.11))),
         'unemployment', jsonb_build_object('employee', 0.005, 'employer', 0.005),
         'medical', jsonb_build_object(
           'employee', jsonb_build_array(
             jsonb_build_object('from', 0,    'to', 2500, 'rate', 0.02),
             jsonb_build_object('from', 2500, 'to', NULL, 'rate', 0.005)),
           'employer', jsonb_build_array(
             jsonb_build_object('from', 0,    'to', 2500, 'rate', 0.02),
             jsonb_build_object('from', 2500, 'to', NULL, 'rate', 0.005)))),
       s.notes
  FROM (VALUES
    ('2026-01-01', 'AZ private non-oil 2026',  0.03, 75,  625, 'PIT 3% of (gross - 200) up to 2500; 75 + 10% to 8000; 625 + 14% above.'),
    ('2027-01-01', 'AZ private non-oil 2027',  0.05, 125, 675, 'PIT 5% of (gross - 200) up to 2500; 125 + 10% to 8000; 675 + 14% above.'),
    ('2028-01-01', 'AZ private non-oil 2028+', 0.07, 175, 725, 'PIT 7% of (gross - 200) up to 2500; 175 + 10% to 8000; 725 + 14% above.')
  ) AS s(effective_from, name, pit_low, mid_fixed, high_fixed, notes)
ON CONFLICT (country, sector, effective_from) DO NOTHING;

-- Sum of rate * (part of gross inside each band).
CREATE OR REPLACE FUNCTION public.payroll_bands_amount(p_gross NUMERIC, p_bands JSONB)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT ROUND(COALESCE(SUM(
           GREATEST(0, LEAST(GREATEST(COALESCE(p_gross, 0), 0),
                             COALESCE((b ->> 'to')::numeric, GREATEST(COALESCE(p_gross, 0), 0)))
                       - COALESCE((b ->> 'from')::numeric, 0))
           * COALESCE((b ->> 'rate')::numeric, 0)), 0), 2)
    FROM jsonb_array_elements(COALESCE(p_bands, '[]'::jsonb)) AS b;
$$;

-- Every statutory amount for one month's gross under one rule set.
CREATE OR REPLACE FUNCTION public.payroll_calc(p_gross NUMERIC, p_rules JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_gross NUMERIC := ROUND(GREATEST(COALESCE(p_gross, 0), 0), 2);
  v_pit JSONB := COALESCE(p_rules -> 'pit', '{}'::jsonb);
  v_exempt_up_to NUMERIC := (v_pit ->> 'exempt_up_to')::numeric;
  v_base NUMERIC;
  v_bracket JSONB;
  v_tax NUMERIC := 0;
  v_dsmf_ee NUMERIC;
  v_dsmf_er NUMERIC;
  v_unemp_ee NUMERIC;
  v_unemp_er NUMERIC;
  v_med_ee NUMERIC;
  v_med_er NUMERIC;
  v_ee NUMERIC;
  v_er NUMERIC;
BEGIN
  v_dsmf_ee := public.payroll_bands_amount(v_gross, p_rules -> 'dsmf' -> 'employee');
  v_dsmf_er := public.payroll_bands_amount(v_gross, p_rules -> 'dsmf' -> 'employer');
  v_unemp_ee := ROUND(v_gross * COALESCE((p_rules -> 'unemployment' ->> 'employee')::numeric, 0), 2);
  v_unemp_er := ROUND(v_gross * COALESCE((p_rules -> 'unemployment' ->> 'employer')::numeric, 0), 2);
  v_med_ee := public.payroll_bands_amount(v_gross, p_rules -> 'medical' -> 'employee');
  v_med_er := public.payroll_bands_amount(v_gross, p_rules -> 'medical' -> 'employer');

  v_base := GREATEST(0, v_gross - CASE
    WHEN v_exempt_up_to IS NULL OR v_gross <= v_exempt_up_to THEN COALESCE((v_pit ->> 'exempt_amount')::numeric, 0)
    ELSE 0 END);

  IF v_gross > 0 THEN
    SELECT b INTO v_bracket
      FROM jsonb_array_elements(COALESCE(v_pit -> 'brackets', '[]'::jsonb)) AS b
     WHERE v_gross > COALESCE((b ->> 'from')::numeric, 0)
       AND (b ->> 'to' IS NULL OR v_gross <= (b ->> 'to')::numeric)
     ORDER BY COALESCE((b ->> 'from')::numeric, 0) DESC
     LIMIT 1;
    IF v_bracket IS NOT NULL THEN
      v_tax := ROUND(COALESCE((v_bracket ->> 'fixed')::numeric, 0)
                     + COALESCE((v_bracket ->> 'rate')::numeric, 0)
                       * GREATEST(0, v_base - COALESCE((v_bracket ->> 'from')::numeric, 0)), 2);
    END IF;
  END IF;

  v_ee := v_dsmf_ee + v_unemp_ee + v_med_ee + v_tax;
  v_er := v_dsmf_er + v_unemp_er + v_med_er;
  RETURN jsonb_build_object(
    'gross', v_gross,
    'dsmf_employee', v_dsmf_ee,
    'dsmf_employer', v_dsmf_er,
    'unemployment_employee', v_unemp_ee,
    'unemployment_employer', v_unemp_er,
    'medical_employee', v_med_ee,
    'medical_employer', v_med_er,
    'pit_base', ROUND(v_base, 2),
    'income_tax', v_tax,
    'employee_deductions', v_ee,
    'employer_contributions', v_er,
    'employer_cost', v_gross + v_er,
    'net', GREATEST(0, v_gross - v_ee)
  );
END;
$$;

-- The rate set in force on a date (latest effective_from on or before it), or NULL.
CREATE OR REPLACE FUNCTION public.payroll_rate_set_for(
  p_period DATE,
  p_country TEXT DEFAULT 'AZ',
  p_sector TEXT DEFAULT 'private_non_oil'
)
RETURNS public.payroll_rate_sets
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT rs.*
    FROM public.payroll_rate_sets rs
   WHERE rs.country = p_country
     AND rs.sector = p_sector
     AND rs.effective_from <= p_period
   ORDER BY rs.effective_from DESC
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.payroll_bands_amount(NUMERIC, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.payroll_calc(NUMERIC, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.payroll_rate_set_for(DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_bands_amount(NUMERIC, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.payroll_calc(NUMERIC, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.payroll_rate_set_for(DATE, TEXT, TEXT) TO authenticated, service_role;

-- The older helper keeps its signature and now answers from the rate set of the year's January.
-- its_* = unemployment; taxable_income = the PIT base. It has no medical columns: use payroll_calc.
CREATE OR REPLACE FUNCTION public.az_payroll_statutory(p_gross numeric, p_year integer DEFAULT 2026)
 RETURNS TABLE(dsmf_employee numeric, dsmf_employer numeric, its_employee numeric, its_employer numeric, income_tax numeric, taxable_income numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rules JSONB;
  v_calc JSONB;
BEGIN
  SELECT rs.rules INTO v_rules
    FROM public.payroll_rate_set_for(make_date(COALESCE(p_year, 2026), 1, 1)) rs;
  IF v_rules IS NULL THEN
    RAISE EXCEPTION 'payroll_rate_set_missing' USING ERRCODE = 'P0002';
  END IF;
  v_calc := public.payroll_calc(p_gross, v_rules);
  RETURN QUERY SELECT (v_calc ->> 'dsmf_employee')::numeric,
                      (v_calc ->> 'dsmf_employer')::numeric,
                      (v_calc ->> 'unemployment_employee')::numeric,
                      (v_calc ->> 'unemployment_employer')::numeric,
                      (v_calc ->> 'income_tax')::numeric,
                      (v_calc ->> 'pit_base')::numeric;
END;
$function$;
REVOKE ALL ON FUNCTION public.az_payroll_statutory(numeric, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.az_payroll_statutory(numeric, integer) TO authenticated, service_role;

-- Payroll module (skipped on a tenant without it).
DO $migration$
BEGIN
  IF to_regclass('public.payrolls') IS NOT NULL AND to_regclass('public.employee_advances') IS NOT NULL THEN
    ALTER TABLE public.payrolls ADD COLUMN IF NOT EXISTS medical_employee NUMERIC(15,2);
    ALTER TABLE public.payrolls ADD COLUMN IF NOT EXISTS medical_employer NUMERIC(15,2);
    ALTER TABLE public.payrolls ADD COLUMN IF NOT EXISTS rate_set_id UUID;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'payrolls_rate_set_id_fkey' AND conrelid = 'public.payrolls'::regclass) THEN
      ALTER TABLE public.payrolls ADD CONSTRAINT payrolls_rate_set_id_fkey
        FOREIGN KEY (rate_set_id) REFERENCES public.payroll_rate_sets (id) ON DELETE RESTRICT;
    END IF;
    COMMENT ON COLUMN public.payrolls.its_employee IS 'Unemployment insurance (İTŞ), employee part.';
    COMMENT ON COLUMN public.payrolls.its_employer IS 'Unemployment insurance (İTŞ), employer part.';
    COMMENT ON COLUMN public.payrolls.medical_employee IS 'Compulsory medical insurance, employee part. NULL on rows calculated before 20261207100000.';
    COMMENT ON COLUMN public.payrolls.medical_employer IS 'Compulsory medical insurance, employer part. NULL on rows calculated before 20261207100000.';
    COMMENT ON COLUMN public.payrolls.taxable_income IS 'PIT base: gross minus the exemption of the rate set (from 20261207100000).';
    COMMENT ON COLUMN public.payrolls.rate_set_id IS 'The payroll_rate_sets row the amounts were calculated with.';

    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION public.calculate_monthly_payroll_drafts(p_month integer, p_year integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_emp RECORD;
  v_rate_set public.payroll_rate_sets;
  v_has_commissions BOOLEAN := to_regclass('public.sales_commissions') IS NOT NULL;
  v_commissions NUMERIC;
  v_advances NUMERIC;
  v_leave_deduction NUMERIC;
  v_gross NUMERIC;
  v_calc JSONB;
  v_net NUMERIC;
  v_count INT := 0;
BEGIN
  IF NOT public.require_permission('can_manage_hr') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_month IS NULL OR p_month < 1 OR p_month > 12 OR p_year IS NULL THEN
    RAISE EXCEPTION 'invalid_month' USING ERRCODE = '22023';
  END IF;

  v_rate_set := public.payroll_rate_set_for(make_date(p_year, p_month, 1));
  IF v_rate_set.id IS NULL THEN
    RAISE EXCEPTION 'payroll_rate_set_missing' USING ERRCODE = 'P0002';
  END IF;

  FOR v_emp IN
    SELECT id, COALESCE(base_salary, salary, 0) AS base_salary
      FROM public.employees
     WHERE COALESCE(status, 'active') = 'active'
  LOOP
    v_commissions := 0;
    IF v_has_commissions THEN
      EXECUTE 'SELECT COALESCE(SUM(commission_amount), 0) FROM public.sales_commissions
                WHERE employee_id = $1 AND status = ''pending'''
         INTO v_commissions USING v_emp.id;
    END IF;

    SELECT COALESCE(SUM(amount), 0)
      INTO v_advances
      FROM public.employee_advances
     WHERE employee_id = v_emp.id
       AND status = 'PAID'
       AND EXTRACT(YEAR FROM COALESCE(request_date, created_at)::date) = p_year
       AND EXTRACT(MONTH FROM COALESCE(request_date, created_at)::date) = p_month;

    v_leave_deduction := public.hr_unpaid_leave_deduction(v_emp.id, p_month, p_year, v_emp.base_salary);

    v_gross := GREATEST(0, COALESCE(v_emp.base_salary, 0) + COALESCE(v_commissions, 0));
    v_calc := public.payroll_calc(v_gross, v_rate_set.rules);

    v_net := GREATEST(
      0,
      (v_calc ->> 'net')::numeric
      - COALESCE(v_advances, 0)
      - COALESCE(v_leave_deduction, 0)
    );

    INSERT INTO public.payrolls (
      period_month, period_year, employee_id,
      base_salary, bonuses_commissions, advances_deducted, other_deductions,
      gross_salary, dsmf_employee, dsmf_employer, its_employee, its_employer,
      medical_employee, medical_employer, income_tax, taxable_income,
      rate_set_id, net_salary, status
    )
    VALUES (
      p_month, p_year, v_emp.id,
      COALESCE(v_emp.base_salary, 0), COALESCE(v_commissions, 0), COALESCE(v_advances, 0), COALESCE(v_leave_deduction, 0),
      (v_calc ->> 'gross')::numeric,
      (v_calc ->> 'dsmf_employee')::numeric,
      (v_calc ->> 'dsmf_employer')::numeric,
      (v_calc ->> 'unemployment_employee')::numeric,
      (v_calc ->> 'unemployment_employer')::numeric,
      (v_calc ->> 'medical_employee')::numeric,
      (v_calc ->> 'medical_employer')::numeric,
      (v_calc ->> 'income_tax')::numeric,
      (v_calc ->> 'pit_base')::numeric,
      v_rate_set.id,
      v_net,
      'DRAFT'
    )
    ON CONFLICT (period_year, period_month, employee_id) DO UPDATE
      SET
        base_salary = EXCLUDED.base_salary,
        bonuses_commissions = EXCLUDED.bonuses_commissions,
        advances_deducted = EXCLUDED.advances_deducted,
        other_deductions = EXCLUDED.other_deductions,
        gross_salary = EXCLUDED.gross_salary,
        dsmf_employee = EXCLUDED.dsmf_employee,
        dsmf_employer = EXCLUDED.dsmf_employer,
        its_employee = EXCLUDED.its_employee,
        its_employer = EXCLUDED.its_employer,
        medical_employee = EXCLUDED.medical_employee,
        medical_employer = EXCLUDED.medical_employer,
        income_tax = EXCLUDED.income_tax,
        taxable_income = EXCLUDED.taxable_income,
        rate_set_id = EXCLUDED.rate_set_id,
        net_salary = EXCLUDED.net_salary,
        updated_at = NOW()
      WHERE payrolls.status = 'DRAFT';

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$function$;
$ddl$;
    REVOKE ALL ON FUNCTION public.calculate_monthly_payroll_drafts(integer, integer) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.calculate_monthly_payroll_drafts(integer, integer) TO authenticated, service_role;
  END IF;
END
$migration$;
