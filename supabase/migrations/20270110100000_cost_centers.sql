-- CC-1: cost centres (analitika ölçüləri), the data model only. Behind COST_CENTERS (off); no document form changes.
--   * journal_entry_lines.department_id (Şöbə = employee_departments, the org chart units: one list) and
--     journal_entry_lines.project_id (Layihə). Both optional.
--   * projects: Layihə list (code, name, partner, open/closed, dates).
--   * cost_split_rules + cost_split_rule_lines: % split of a shared cost over Şöbə; the lines of a rule add up to 100.
--   * warehouses.department_id: the default Şöbə of documents of that warehouse. Left NULL; Del fills it.
--   * system_settings 'cost_centers': which document types require a Şöbə (expense, purchase, sale: yes; cash, bank: no).
--   * cc_resolve_department(warehouse, employee, explicit): explicit > warehouse > employee's unit > null.
--
-- Existing data: only the P&L (expense account) lines of posted expense documents that have a department get
-- that department, together with the lines of their storno journals. Nothing else is written to journal_entry_lines.
-- Debit, credit, account and line count are not touched, so the trial balance is unchanged. journal_entry_lines
-- has no update lock (only the balance check after update, the no-delete trigger and a before-insert trigger), so
-- the backfill is a plain UPDATE of the new column. Safe to run twice.

-- ─── 1. Projects ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  partner_id UUID REFERENCES public.partners(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  start_date DATE,
  end_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID DEFAULT auth.uid(),
  CONSTRAINT projects_code_not_blank CHECK (length(btrim(code)) > 0),
  CONSTRAINT projects_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT projects_dates CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS projects_code_key ON public.projects (lower(btrim(code)));
CREATE INDEX IF NOT EXISTS idx_projects_partner ON public.projects (partner_id);
COMMENT ON TABLE public.projects IS 'CC-1: Layihə, an analytic dimension of journal lines (a customer order or a site).';

-- ─── 2. Journal line dimensions ───────────────────────────────────────────────
ALTER TABLE public.journal_entry_lines
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entry_lines_department ON public.journal_entry_lines (department_id) WHERE department_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entry_lines_project ON public.journal_entry_lines (project_id) WHERE project_id IS NOT NULL;
COMMENT ON COLUMN public.journal_entry_lines.department_id IS 'CC-1: Şöbə (cost centre) of the line; null = not assigned.';
COMMENT ON COLUMN public.journal_entry_lines.project_id IS 'CC-1: Layihə of the line; null = none.';

-- ─── 3. Split rules ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cost_split_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS cost_split_rules_name_key ON public.cost_split_rules (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.cost_split_rule_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id UUID NOT NULL REFERENCES public.cost_split_rules(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES public.employee_departments(id) ON DELETE RESTRICT,
  percent NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  CONSTRAINT cost_split_rule_lines_unique UNIQUE (rule_id, department_id)
);
CREATE INDEX IF NOT EXISTS idx_cost_split_rule_lines_department ON public.cost_split_rule_lines (department_id);

-- The lines of a rule add up to exactly 100 (checked at commit, so lines can be replaced in one transaction).
CREATE OR REPLACE FUNCTION public._cost_split_rule_total()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $$
DECLARE
  v_rule UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD.rule_id ELSE NEW.rule_id END;
  v_total NUMERIC;
  v_count INT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cost_split_rules WHERE id = v_rule) THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(SUM(percent), 0), COUNT(*) INTO v_total, v_count
    FROM public.cost_split_rule_lines WHERE rule_id = v_rule;
  IF v_count > 0 AND v_total <> 100 THEN
    RAISE EXCEPTION '%', 'costCenters.errors.splitTotal' USING ERRCODE = '23514', DETAIL = v_total::text;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_cost_split_rule_total ON public.cost_split_rule_lines;
CREATE CONSTRAINT TRIGGER trg_cost_split_rule_total
  AFTER INSERT OR UPDATE OR DELETE ON public.cost_split_rule_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public._cost_split_rule_total();

-- ─── 4. Warehouse default Şöbə ────────────────────────────────────────────────
ALTER TABLE public.warehouses
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL;
COMMENT ON COLUMN public.warehouses.department_id IS 'CC-1: default Şöbə (cost centre) of documents of this warehouse; null = none.';

-- ─── 5. Row level security ────────────────────────────────────────────────────
-- Read: anyone who sees finance or sales (master data on documents). Write: admins and can_manage_finance.
CREATE OR REPLACE FUNCTION public._cc_can_view()
 RETURNS BOOLEAN
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT public.user_is_admin()
      OR public.require_permission('can_manage_finance')
      OR public.require_permission('can_view_finance')
      OR public.require_permission('can_view_financials')
      OR public.require_permission('can_view_sales')
      OR public.require_permission('can_view_purchases')
      OR public.require_permission('can_view_expenses')
      OR public.require_permission('can_manage_expenses')
      OR public.require_permission('can_create_purchase');
$$;

CREATE OR REPLACE FUNCTION public._cc_can_manage()
 RETURNS BOOLEAN
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT public.user_is_admin() OR public.require_permission('can_manage_finance');
$$;

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_split_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_split_rule_lines ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects', 'cost_split_rules', 'cost_split_rule_lines'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public._cc_can_view())', t || '_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public._cc_can_manage())', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public._cc_can_manage()) WITH CHECK (public._cc_can_manage())', t || '_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_delete', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public._cc_can_manage())', t || '_delete', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END;
$$;

-- ─── 6. Settings: which documents require a Şöbə ──────────────────────────────
INSERT INTO public.system_settings (key, value, updated_at)
VALUES ('cost_centers', jsonb_build_object('required', jsonb_build_object(
  'expense', true, 'purchase', true, 'sale', true, 'cash', false, 'bank', false)), NOW())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.cc_save_settings(p_required JSONB)
 RETURNS JSONB
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_required JSONB := '{}'::jsonb;
  k TEXT;
BEGIN
  IF NOT public._cc_can_manage() THEN
    RAISE EXCEPTION '%', 'costCenters.errors.forbidden' USING ERRCODE = '42501';
  END IF;
  FOREACH k IN ARRAY ARRAY['expense', 'purchase', 'sale', 'cash', 'bank'] LOOP
    v_required := v_required || jsonb_build_object(k, COALESCE(p_required -> k = 'true'::jsonb, false));
  END LOOP;
  INSERT INTO public.system_settings (key, value, updated_at)
  VALUES ('cost_centers', jsonb_build_object('required', v_required), NOW())
  ON CONFLICT (key) DO UPDATE
    SET value = COALESCE(public.system_settings.value, '{}'::jsonb) || jsonb_build_object('required', v_required),
        updated_at = NOW();
  RETURN v_required;
END;
$$;

CREATE OR REPLACE FUNCTION public.cc_set_warehouse_department(p_warehouse UUID, p_department UUID)
 RETURNS VOID
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public._cc_can_manage() THEN
    RAISE EXCEPTION '%', 'costCenters.errors.forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_department IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employee_departments WHERE id = p_department) THEN
    RAISE EXCEPTION '%', 'costCenters.errors.notFound' USING ERRCODE = '22023';
  END IF;
  UPDATE public.warehouses SET department_id = p_department WHERE id = p_warehouse;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%', 'costCenters.errors.notFound' USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Creates or edits a split rule and replaces its lines ([{department_id, percent}]); they must add up to 100.
CREATE OR REPLACE FUNCTION public.cc_save_split_rule(p_id UUID, p_name TEXT, p_is_active BOOLEAN, p_lines JSONB)
 RETURNS UUID
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_id UUID := p_id;
  v_total NUMERIC;
BEGIN
  IF NOT public._cc_can_manage() THEN
    RAISE EXCEPTION '%', 'costCenters.errors.forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_name IS NULL OR length(btrim(p_name)) = 0 THEN
    RAISE EXCEPTION '%', 'costCenters.errors.nameRequired' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(COALESCE(p_lines, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION '%', 'costCenters.errors.splitEmpty' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(SUM((l ->> 'percent')::numeric), 0) INTO v_total FROM jsonb_array_elements(p_lines) l;
  IF v_total <> 100 THEN
    RAISE EXCEPTION '%', 'costCenters.errors.splitTotal' USING ERRCODE = '23514', DETAIL = v_total::text;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.cost_split_rules (name, is_active) VALUES (btrim(p_name), COALESCE(p_is_active, true))
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cost_split_rules
       SET name = btrim(p_name), is_active = COALESCE(p_is_active, is_active), updated_at = NOW()
     WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '%', 'costCenters.errors.notFound' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.cost_split_rule_lines WHERE rule_id = v_id;
  END IF;

  INSERT INTO public.cost_split_rule_lines (rule_id, department_id, percent)
  SELECT v_id, (l ->> 'department_id')::uuid, (l ->> 'percent')::numeric
    FROM jsonb_array_elements(p_lines) l;
  RETURN v_id;
END;
$$;

-- ─── 7. Default Şöbə of a document line ───────────────────────────────────────
-- explicit > the warehouse's Şöbə > the employee's unit (org chart) > null. Closed or inactive units are skipped.
CREATE OR REPLACE FUNCTION public.cc_resolve_department(p_warehouse UUID, p_employee UUID, p_explicit UUID)
 RETURNS UUID
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    p_explicit,
    (SELECT w.department_id FROM public.warehouses w
       JOIN public.employee_departments d ON d.id = w.department_id
      WHERE w.id = p_warehouse AND d.is_active AND (d.closed_on IS NULL OR d.closed_on > CURRENT_DATE)),
    (SELECT e.department_id FROM public.employees e
       JOIN public.employee_departments d ON d.id = e.department_id
      WHERE e.id = p_employee AND d.is_active AND (d.closed_on IS NULL OR d.closed_on > CURRENT_DATE))
  );
$$;

REVOKE ALL ON FUNCTION public._cost_split_rule_total() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cc_can_view() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._cc_can_view() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public._cc_can_manage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._cc_can_manage() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.cc_save_settings(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_save_settings(JSONB) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.cc_set_warehouse_department(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_set_warehouse_department(UUID, UUID) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.cc_save_split_rule(UUID, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_save_split_rule(UUID, TEXT, BOOLEAN, JSONB) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.cc_resolve_department(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_resolve_department(UUID, UUID, UUID) TO authenticated, service_role;

-- ─── 8. Existing expenses: their P&L lines get the expense's Şöbə ─────────────
-- Only lines on expense accounts, only where no Şöbə is set yet; the storno journal of a cancelled expense too, so
-- the Şöbə nets to zero. Returns how many lines were set. Server only (run by this migration).
CREATE OR REPLACE FUNCTION public.cc_backfill_expense_departments()
 RETURNS INTEGER
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_count INT;
BEGIN
  -- A tenant without the expenses module has nothing to backfill.
  IF to_regclass('public.expenses') IS NULL THEN
    RETURN 0;
  END IF;
  WITH src AS (
    SELECT DISTINCT ON (l.id) l.id AS line_id, e.department_id
      FROM public.expenses e
      JOIN public.journal_entries je
        ON je.id = e.journal_entry_id
        OR (e.journal_entry_id IS NOT NULL AND je.reversal_of = e.journal_entry_id)
        OR (je.document_type = 'expense' AND je.document_id = e.id)
      JOIN public.journal_entry_lines l ON l.journal_entry_id = je.id
      JOIN public.chart_of_accounts c ON c.id = l.coa_id
     WHERE e.department_id IS NOT NULL
       AND c.account_type = 'expense'
       AND l.department_id IS NULL
     ORDER BY l.id, e.created_at DESC
  )
  UPDATE public.journal_entry_lines l
     SET department_id = src.department_id
    FROM src
   WHERE l.id = src.line_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.cc_backfill_expense_departments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cc_backfill_expense_departments() TO service_role;

DO $$
BEGIN
  RAISE NOTICE 'CC-1: % expense journal lines got their Şöbə', public.cc_backfill_expense_departments();
END;
$$;

NOTIFY pgrst, 'reload schema';
