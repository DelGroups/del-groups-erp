-- CC-3 (COST_CENTERS): the profit and loss report by Şöbə (department) or Layihə (project).
--
-- * _cc_pl_section: the P&L section of an account, the SAME rule as get_gl_pl_summary (the existing P&L):
--   coa_statement_class() gives revenue / expense, and an expense is cost of sales when it is the 'cogs' /
--   'cogs_legacy' role account or in the cost-of-sales group of the national chart (coa_group_code, as there).
--   No new account codes: it only repeats that rule, so the report's total equals the existing P&L exactly
--   (supabase/tests/cost_centers_pl.sql compares them).
-- * _cc_pl_scope: who sees what. Admins, finance managers and financial-report viewers see everything; a unit head
--   sees the units they head and every unit under them (org_user_head_units); anyone else is refused.
-- * _cc_pl_lines: the P&L journal lines of a period, inside the caller's scope, with the unit / project filters
--   (a unit filter takes its child units too, via employee_departments.parent_id).
-- * cc_pl_by_dimension: amounts per section, account and Şöbə / Layihə (NULL = "not assigned").
-- * cc_pl_cell_lines: the journal lines behind one cell, for the drill-down.

-- ─── 1. Section of an account (the existing P&L's rule) ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_pl_section(p_code TEXT, p_account_type TEXT)
 RETURNS TEXT
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  SELECT CASE public.coa_statement_class(p_code, p_account_type)
    WHEN 'revenue' THEN 'revenue'
    WHEN 'expense' THEN
      CASE WHEN p_code IN ((SELECT public.gl_account_code_for_role('cogs')), (SELECT public.gl_account_code_for_role('cogs_legacy')))
                OR COALESCE(public.coa_group_code(p_code) = '70', false)
           THEN 'cogs' ELSE 'expense' END
  END;
$$;
REVOKE ALL ON FUNCTION public._cc_pl_section(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_pl_section(TEXT, TEXT) TO service_role;

-- ─── 2. Scope of the caller: NULL = everything, else the units they may see ──────────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_pl_scope()
 RETURNS UUID[]
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_units UUID[];
BEGIN
  -- The server key (service role) and the finance audience see the whole company.
  IF auth.uid() IS NULL AND current_user IN ('postgres', 'service_role') THEN
    RETURN NULL;
  END IF;
  IF public.user_is_admin()
     OR public.require_permission('can_view_financial_reports')
     OR public.require_permission('can_manage_finance') THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(u) INTO v_units FROM public.org_user_head_units(auth.uid(), CURRENT_DATE) AS u;
  IF v_units IS NULL OR cardinality(v_units) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.reportForbidden';
  END IF;
  RETURN v_units;
END;
$$;
REVOKE ALL ON FUNCTION public._cc_pl_scope() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_pl_scope() TO service_role;

-- ─── 3. The P&L lines of a period, in scope and filtered ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_pl_lines(p_start DATE, p_end DATE, p_unit UUID, p_project UUID)
 RETURNS TABLE (
   line_id UUID, entry_id UUID, section TEXT, coa_id UUID, coa_code TEXT, coa_name TEXT,
   department_id UUID, project_id UUID, debit NUMERIC, credit NUMERIC, amount NUMERIC
 )
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_scope UUID[] := public._cc_pl_scope();
  v_units UUID[];
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.period';
  END IF;
  IF p_unit IS NOT NULL THEN
    WITH RECURSIVE tree AS (
      SELECT d.id FROM public.employee_departments d WHERE d.id = p_unit
      UNION
      SELECT d.id FROM public.employee_departments d JOIN tree t ON d.parent_id = t.id
    )
    SELECT array_agg(id) INTO v_units FROM tree;
  END IF;
  RETURN QUERY
    SELECT jel.id, je.id, s.section, coa.id, coa.code, coa.name, jel.department_id, jel.project_id,
           jel.debit, jel.credit,
           CASE WHEN s.section = 'revenue' THEN jel.credit - jel.debit ELSE jel.debit - jel.credit END
      FROM public.journal_entry_lines jel
      JOIN public.journal_entries je ON je.id = jel.journal_entry_id
      JOIN public.chart_of_accounts coa ON coa.id = jel.coa_id
      CROSS JOIN LATERAL (SELECT public._cc_pl_section(coa.code, coa.account_type) AS section) s
     WHERE public.journal_entry_date(je) BETWEEN p_start AND p_end
       AND s.section IS NOT NULL
       AND (v_scope IS NULL OR jel.department_id = ANY (v_scope))
       AND (v_units IS NULL OR jel.department_id = ANY (v_units))
       AND (p_project IS NULL OR jel.project_id = p_project);
END;
$$;
REVOKE ALL ON FUNCTION public._cc_pl_lines(DATE, DATE, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_pl_lines(DATE, DATE, UUID, UUID) TO service_role;

-- ─── 4. The report: one row per section, account and dimension value ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cc_pl_by_dimension(
  p_start DATE, p_end DATE, p_dimension TEXT DEFAULT 'department', p_unit UUID DEFAULT NULL, p_project UUID DEFAULT NULL
)
 RETURNS TABLE (
   section TEXT, coa_id UUID, coa_code TEXT, coa_name TEXT, dimension_id UUID, dimension_name TEXT, amount NUMERIC
 )
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  IF p_dimension NOT IN ('department', 'project') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.dimension';
  END IF;
  RETURN QUERY
    SELECT l.section, l.coa_id, l.coa_code, l.coa_name,
           CASE WHEN p_dimension = 'project' THEN l.project_id ELSE l.department_id END AS dim,
           CASE WHEN p_dimension = 'project' THEN max(p.name) ELSE max(d.name) END,
           sum(l.amount)
      FROM public._cc_pl_lines(p_start, p_end, p_unit, p_project) l
      LEFT JOIN public.employee_departments d ON p_dimension = 'department' AND d.id = l.department_id
      LEFT JOIN public.projects p ON p_dimension = 'project' AND p.id = l.project_id
     GROUP BY l.section, l.coa_id, l.coa_code, l.coa_name, dim
     ORDER BY l.section, l.coa_code, dim NULLS LAST;
END;
$$;
REVOKE ALL ON FUNCTION public.cc_pl_by_dimension(DATE, DATE, TEXT, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_pl_by_dimension(DATE, DATE, TEXT, UUID, UUID) TO authenticated, service_role;

-- ─── 5. Drill-down: the journal lines of one cell ──────────────────────────────────────────────────────────────
-- p_dimension_id NULL with p_unassigned = true is the "not assigned" column; NULL with false is every column.
-- p_coa NULL with p_section is a section subtotal row; both NULL is the whole column.
CREATE OR REPLACE FUNCTION public.cc_pl_cell_lines(
  p_start DATE, p_end DATE, p_dimension TEXT, p_dimension_id UUID, p_unassigned BOOLEAN,
  p_section TEXT DEFAULT NULL, p_coa UUID DEFAULT NULL, p_unit UUID DEFAULT NULL, p_project UUID DEFAULT NULL,
  p_limit INTEGER DEFAULT 500
)
 RETURNS TABLE (
   line_id UUID, entry_id UUID, entry_no TEXT, entry_date DATE, document_type TEXT, document_id UUID,
   description TEXT, line_memo TEXT, coa_code TEXT, coa_name TEXT, department_name TEXT, project_name TEXT,
   debit NUMERIC, credit NUMERIC, amount NUMERIC
 )
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  IF p_dimension NOT IN ('department', 'project') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.dimension';
  END IF;
  RETURN QUERY
    SELECT l.line_id, l.entry_id, je.entry_no, public.journal_entry_date(je), je.document_type, je.document_id,
           COALESCE(je.description, je.memo), jel.line_memo, l.coa_code, l.coa_name, d.name, p.name,
           l.debit, l.credit, l.amount
      FROM public._cc_pl_lines(p_start, p_end, p_unit, p_project) l
      JOIN public.journal_entries je ON je.id = l.entry_id
      JOIN public.journal_entry_lines jel ON jel.id = l.line_id
      LEFT JOIN public.employee_departments d ON d.id = l.department_id
      LEFT JOIN public.projects p ON p.id = l.project_id
     WHERE (p_section IS NULL OR l.section = p_section)
       AND (p_coa IS NULL OR l.coa_id = p_coa)
       AND (
         (p_dimension_id IS NULL AND NOT COALESCE(p_unassigned, false))
         OR (p_dimension_id IS NULL AND p_unassigned
             AND (CASE WHEN p_dimension = 'project' THEN l.project_id ELSE l.department_id END) IS NULL)
         OR (p_dimension_id IS NOT NULL
             AND (CASE WHEN p_dimension = 'project' THEN l.project_id ELSE l.department_id END) = p_dimension_id)
       )
     ORDER BY public.journal_entry_date(je), je.entry_no, l.line_id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 500), 1), 2000);
END;
$$;
REVOKE ALL ON FUNCTION public.cc_pl_cell_lines(DATE, DATE, TEXT, UUID, BOOLEAN, TEXT, UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_pl_cell_lines(DATE, DATE, TEXT, UUID, BOOLEAN, TEXT, UUID, UUID, UUID, INTEGER) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
