-- CC-4 (COST_CENTERS): give old posted documents a Şöbə / Layihə in bulk, with an audit trail and an undo per batch.
--
-- * _cc_doc_index: every posted expense, sale, purchase and payroll with its journal entries and its header facts
--   (number, date, partner, warehouse, employee, header Şöbə / Layihə) and a suggested Şöbə: the document's own,
--   else the warehouse's, else the employee's org-chart unit. Expenses and payrolls only where those tables exist.
-- * cc_unassigned_documents: the documents whose P&L journal lines (_cc_is_pnl_account, the posting rule of CC-2)
--   have no Şöbə, with their revenue / cost amounts, for the period and filters.
-- * cc_assign_documents / cc_assign_preview: set the Şöbə (or a split rule) and an optional Layihə on the P&L lines
--   of the chosen documents and on their headers. Only department_id / project_id change; a split rule may split a
--   line into parts that add up to it exactly (the same _cc_stamp_entry as posting). Amounts, accounts, dates and
--   every balance stay as they were. Lines that already have a Şöbə are kept unless "overwrite". Documents in a
--   closed accounting period are skipped. The preview runs the very same code and rolls it back.
-- * cost_center_assign_batches / cost_center_assign_log: who, when, which document and line, old and new values.
-- * cc_assign_undo: puts a batch's old values back from the log (a split part becomes a zero line: journal lines
--   are never deleted). Refused when a line changed since, or the period is closed.
-- * _cc_pl_lines (CC-3) skips zero lines, so an undone split does not show in the drill-down.
-- Admins and can_manage_finance only (_cc_can_manage); the server key too.

-- ─── 1. Audit tables ───────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cost_center_assign_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL,
  split_rule_id UUID REFERENCES public.cost_split_rules(id) ON DELETE SET NULL,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  per_document BOOLEAN NOT NULL DEFAULT false,
  overwrite BOOLEAN NOT NULL DEFAULT false,
  document_count INTEGER NOT NULL DEFAULT 0,
  line_count INTEGER NOT NULL DEFAULT 0,
  undone_at TIMESTAMPTZ,
  undone_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.cost_center_assign_log (
  id BIGSERIAL PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES public.cost_center_assign_batches(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('assign', 'undo')),
  target TEXT NOT NULL CHECK (target IN ('line', 'header')),
  document_kind TEXT NOT NULL CHECK (document_kind IN ('expense', 'sale', 'purchase', 'payroll')),
  document_id UUID NOT NULL,
  entry_id UUID,
  line_id UUID,
  inserted BOOLEAN NOT NULL DEFAULT false,
  old_department_id UUID,
  new_department_id UUID,
  old_project_id UUID,
  new_project_id UUID,
  old_split_rule_id UUID,
  new_split_rule_id UUID,
  old_debit NUMERIC(14,2),
  new_debit NUMERIC(14,2),
  old_credit NUMERIC(14,2),
  new_credit NUMERIC(14,2),
  changed_by UUID,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cost_center_assign_log_batch_idx ON public.cost_center_assign_log (batch_id);
CREATE INDEX IF NOT EXISTS cost_center_assign_log_document_idx ON public.cost_center_assign_log (document_kind, document_id);
CREATE INDEX IF NOT EXISTS cost_center_assign_batches_created_idx ON public.cost_center_assign_batches (created_at DESC);

ALTER TABLE public.cost_center_assign_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_center_assign_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cost_center_assign_batches_select ON public.cost_center_assign_batches;
CREATE POLICY cost_center_assign_batches_select ON public.cost_center_assign_batches
  FOR SELECT TO authenticated USING (public._cc_can_manage());
DROP POLICY IF EXISTS cost_center_assign_log_select ON public.cost_center_assign_log;
CREATE POLICY cost_center_assign_log_select ON public.cost_center_assign_log
  FOR SELECT TO authenticated USING (public._cc_can_manage());
-- Written only by the functions below: signed-in users read, never write.
REVOKE ALL ON public.cost_center_assign_batches FROM anon, authenticated;
REVOKE ALL ON public.cost_center_assign_log FROM anon, authenticated;
GRANT SELECT ON public.cost_center_assign_batches TO authenticated;
GRANT SELECT ON public.cost_center_assign_log TO authenticated;
GRANT ALL ON public.cost_center_assign_batches TO service_role;
GRANT ALL ON public.cost_center_assign_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.cost_center_assign_log_id_seq TO service_role;

-- ─── 2. Who may: admins, finance managers, the server ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_assign_allowed()
 RETURNS BOOLEAN
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT (auth.uid() IS NULL AND current_user IN ('postgres', 'service_role')) OR public._cc_can_manage();
$$;
REVOKE ALL ON FUNCTION public._cc_assign_allowed() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_assign_allowed() TO service_role;

-- ─── 3. The documents, their entries, their header facts and a suggested Şöbə ──────────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_doc_index()
 RETURNS TABLE (
   kind TEXT, doc_id UUID, entry_id UUID, doc_no TEXT, doc_date DATE,
   partner_id UUID, partner_name TEXT, warehouse_id UUID, warehouse_name TEXT,
   employee_id UUID, employee_name TEXT,
   head_department_id UUID, head_project_id UUID, head_split_rule_id UUID,
   sugg_department_id UUID, sugg_split_rule_id UUID, sugg_source TEXT
 )
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_sql TEXT;
BEGIN
  v_sql := $q$
    SELECT 'sale'::text, s.id, je.id, COALESCE(s.doc_no, s.invoice_number), COALESCE(s.doc_date, (s.created_at AT TIME ZONE 'Asia/Baku')::date),
           s.partner_id, COALESCE(pa.full_name, pa.company_name, pa.name, s.customer_name), s.warehouse_id, w.name,
           NULL::uuid, NULL::text,
           s.department_id, s.project_id, NULL::uuid,
           COALESCE(s.department_id, w.department_id), NULL::uuid,
           CASE WHEN s.department_id IS NOT NULL THEN 'document' WHEN w.department_id IS NOT NULL THEN 'warehouse' END
      FROM public.journal_entries je
      JOIN public.sales s ON s.id = je.document_id
      LEFT JOIN public.partners pa ON pa.id = s.partner_id
      LEFT JOIN public.warehouses w ON w.id = s.warehouse_id
     WHERE je.document_type IN ('invoice', 'sale', 'sale_cogs')
    UNION ALL
    SELECT 'purchase', p.id, je.id, p.invoice_number, COALESCE(p.doc_date, (p.created_at AT TIME ZONE 'Asia/Baku')::date),
           p.partner_id, COALESCE(pa.full_name, pa.company_name, pa.name), p.warehouse_id, w.name,
           NULL::uuid, NULL::text,
           p.department_id, p.project_id, NULL::uuid,
           COALESCE(p.department_id, w.department_id), NULL::uuid,
           CASE WHEN p.department_id IS NOT NULL THEN 'document' WHEN w.department_id IS NOT NULL THEN 'warehouse' END
      FROM public.journal_entries je
      JOIN public.purchases p ON p.id = je.document_id
      LEFT JOIN public.partners pa ON pa.id = p.partner_id
      LEFT JOIN public.warehouses w ON w.id = p.warehouse_id
     WHERE je.document_type IN ('bill', 'purchase')
  $q$;
  IF to_regclass('public.expenses') IS NOT NULL THEN
    v_sql := v_sql || $q$
    UNION ALL
    SELECT 'expense', x.id, je.id, x.code, COALESCE(x.expense_date, (x.created_at AT TIME ZONE 'Asia/Baku')::date),
           COALESCE(x.party_id, x.supplier_id), COALESCE(pa.full_name, pa.company_name, pa.name, x.payee), NULL::uuid, NULL::text,
           x.employee_id, e.full_name,
           x.department_id, x.project_id, x.split_rule_id,
           CASE WHEN x.split_rule_id IS NOT NULL THEN NULL
                ELSE COALESCE(x.department_id, public._cc_employee_department(x.employee_id, COALESCE(x.expense_date, (x.created_at AT TIME ZONE 'Asia/Baku')::date))) END,
           x.split_rule_id,
           CASE WHEN x.split_rule_id IS NOT NULL OR x.department_id IS NOT NULL THEN 'document'
                WHEN x.employee_id IS NOT NULL AND public._cc_employee_department(x.employee_id, COALESCE(x.expense_date, (x.created_at AT TIME ZONE 'Asia/Baku')::date)) IS NOT NULL THEN 'employee' END
      FROM public.journal_entries je
      JOIN public.expenses x ON x.id = je.document_id
      LEFT JOIN public.partners pa ON pa.id = COALESCE(x.party_id, x.supplier_id)
      LEFT JOIN public.employees e ON e.id = x.employee_id
     WHERE je.document_type = 'expense'
    $q$;
  END IF;
  IF to_regclass('public.payrolls') IS NOT NULL THEN
    v_sql := v_sql || $q$
    UNION ALL
    SELECT DISTINCT 'payroll', pr.id, je.id, e.full_name || ' ' || lpad(pr.period_month::text, 2, '0') || '.' || pr.period_year,
           (make_date(pr.period_year, pr.period_month, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date,
           NULL::uuid, NULL::text, NULL::uuid, NULL::text,
           pr.employee_id, e.full_name,
           NULL::uuid, NULL::uuid, NULL::uuid,
           public._cc_employee_department(pr.employee_id, (make_date(pr.period_year, pr.period_month, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date),
           NULL::uuid,
           CASE WHEN public._cc_employee_department(pr.employee_id, (make_date(pr.period_year, pr.period_month, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date) IS NOT NULL THEN 'employee' END
      FROM public.payrolls pr
      JOIN public.transactions t ON t.source_type = 'payroll' AND t.source_id = pr.id
      JOIN public.journal_entries je ON (je.document_type = 'cash_transaction' AND je.document_id = t.id) OR je.id = t.journal_entry_id
      LEFT JOIN public.employees e ON e.id = pr.employee_id
     WHERE pr.period_month BETWEEN 1 AND 12
    $q$;
  END IF;
  RETURN QUERY EXECUTE v_sql;
END;
$$;
REVOKE ALL ON FUNCTION public._cc_doc_index() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_doc_index() TO service_role;

-- ─── 4. Documents with P&L lines that have no Şöbə ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cc_unassigned_documents(
  p_start DATE, p_end DATE, p_kind TEXT DEFAULT NULL, p_partner UUID DEFAULT NULL, p_coa UUID DEFAULT NULL,
  p_warehouse UUID DEFAULT NULL, p_limit INTEGER DEFAULT 2000
)
 RETURNS TABLE (
   kind TEXT, document_id UUID, doc_no TEXT, doc_date DATE, partner_name TEXT, warehouse_name TEXT, employee_name TEXT,
   line_count INTEGER, revenue NUMERIC, cost NUMERIC, closed_period BOOLEAN,
   head_department_id UUID, head_project_id UUID,
   suggested_department_id UUID, suggested_split_rule_id UUID, suggestion_source TEXT
 )
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public._cc_assign_allowed() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.forbidden';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.period';
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('expense', 'sale', 'purchase', 'payroll') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.kind';
  END IF;
  RETURN QUERY
    WITH idx AS (
      SELECT * FROM public._cc_doc_index() i
       WHERE (p_kind IS NULL OR i.kind = p_kind)
         AND (p_partner IS NULL OR i.partner_id = p_partner)
         AND (p_warehouse IS NULL OR i.warehouse_id = p_warehouse)
    ), lines AS (
      SELECT i.kind, i.doc_id, l.debit, l.credit, c.account_type,
             public.is_accounting_period_closed(public.journal_entry_date(je)) AS closed
        FROM idx i
        JOIN public.journal_entries je ON je.id = i.entry_id
        JOIN public.journal_entry_lines l ON l.journal_entry_id = je.id
        JOIN public.chart_of_accounts c ON c.id = l.coa_id
       WHERE public.journal_entry_date(je) BETWEEN p_start AND p_end
         AND c.statement = 'pnl' AND c.account_type IN ('revenue', 'expense', 'contra')
         AND l.department_id IS NULL
         AND (l.debit <> 0 OR l.credit <> 0)
         AND (p_coa IS NULL OR l.coa_id = p_coa)
    ), agg AS (
      SELECT l.kind, l.doc_id, count(*)::int AS n,
             sum(CASE WHEN l.account_type = 'revenue' THEN l.credit - l.debit ELSE 0 END) AS rev,
             sum(CASE WHEN l.account_type = 'revenue' THEN 0 ELSE l.debit - l.credit END) AS cst,
             bool_or(l.closed) AS closed
        FROM lines l GROUP BY l.kind, l.doc_id
    ), head AS (
      SELECT DISTINCT ON (i.kind, i.doc_id) i.* FROM idx i ORDER BY i.kind, i.doc_id
    )
    SELECT a.kind, a.doc_id, h.doc_no, h.doc_date, h.partner_name, h.warehouse_name, h.employee_name,
           a.n, a.rev, a.cst, a.closed, h.head_department_id, h.head_project_id,
           h.sugg_department_id, h.sugg_split_rule_id, h.sugg_source
      FROM agg a JOIN head h ON h.kind = a.kind AND h.doc_id = a.doc_id
     ORDER BY h.doc_date DESC NULLS LAST, h.doc_no
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 2000), 1), 5000);
END;
$$;
REVOKE ALL ON FUNCTION public.cc_unassigned_documents(DATE, DATE, TEXT, UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_unassigned_documents(DATE, DATE, TEXT, UUID, UUID, UUID, INTEGER) TO authenticated, service_role;

-- ─── 5. The assignment itself (shared by apply and preview) ────────────────────────────────────────────────────
-- p_docs: [{"kind": "sale", "id": "…", "department_id": "…"?, "split_rule_id": "…"?}, …]. A document's own
-- department_id / split_rule_id (the suggestion) replace the batch's; p_project applies to every document.
CREATE OR REPLACE FUNCTION public._cc_assign_run(
  p_docs JSONB, p_department UUID, p_split_rule UUID, p_project UUID, p_overwrite BOOLEAN
)
 RETURNS JSONB
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_batch UUID;
  v_doc JSONB;
  v_kind TEXT;
  v_id UUID;
  v_dept UUID;
  v_rule UUID;
  v_per_doc BOOLEAN := false;
  v_entries UUID[];
  v_entry UUID;
  v_n_lines INT;
  v_n_new INT;
  v_amount NUMERIC;
  v_results JSONB := '[]'::jsonb;
  v_docs_done INT := 0;
  v_lines_done INT := 0;
  v_old RECORD;
  v_new RECORD;
  v_seen TEXT[] := '{}';
BEGIN
  IF p_docs IS NULL OR jsonb_typeof(p_docs) <> 'array' OR jsonb_array_length(p_docs) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.noDocuments';
  END IF;
  IF jsonb_array_length(p_docs) > 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.tooMany';
  END IF;
  IF p_department IS NOT NULL AND p_split_rule IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.oneTarget';
  END IF;
  IF p_project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project AND status = 'open') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.projectClosed';
  END IF;

  INSERT INTO public.cost_center_assign_batches (created_by, department_id, split_rule_id, project_id, overwrite)
  VALUES (v_uid, p_department, p_split_rule, p_project, COALESCE(p_overwrite, false))
  RETURNING id INTO v_batch;

  CREATE TEMP TABLE IF NOT EXISTS _cc_snap (
    line_id UUID PRIMARY KEY, entry_id UUID, department_id UUID, project_id UUID, debit NUMERIC(14,2), credit NUMERIC(14,2)
  ) ON COMMIT DROP;

  FOR v_doc IN SELECT * FROM jsonb_array_elements(p_docs) LOOP
    v_kind := v_doc->>'kind';
    BEGIN
      v_id := NULLIF(v_doc->>'id', '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_id := NULL;
    END;
    IF v_kind NOT IN ('expense', 'sale', 'purchase', 'payroll') OR v_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.noDocuments';
    END IF;
    IF (v_kind || ':' || v_id) = ANY (v_seen) THEN
      CONTINUE;
    END IF;
    v_seen := v_seen || (v_kind || ':' || v_id);

    IF NULLIF(v_doc->>'department_id', '') IS NOT NULL OR NULLIF(v_doc->>'split_rule_id', '') IS NOT NULL THEN
      v_dept := NULLIF(v_doc->>'department_id', '')::uuid;
      v_rule := NULLIF(v_doc->>'split_rule_id', '')::uuid;
      v_per_doc := true;
      IF v_dept IS NOT NULL AND v_rule IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.oneTarget';
      END IF;
    ELSE
      v_dept := p_department;
      v_rule := p_split_rule;
    END IF;
    IF v_dept IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.employee_departments d
       WHERE d.id = v_dept AND (d.closed_on IS NULL OR d.closed_on > CURRENT_DATE)
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.departmentClosed';
    END IF;
    IF v_rule IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.cost_split_rules r
       WHERE r.id = v_rule AND r.is_active AND EXISTS (SELECT 1 FROM public.cost_split_rule_lines rl WHERE rl.rule_id = r.id)
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.ruleInactive';
    END IF;

    IF v_dept IS NULL AND v_rule IS NULL AND p_project IS NULL THEN
      v_results := v_results || jsonb_build_object('kind', v_kind, 'id', v_id, 'status', 'nothing');
      CONTINUE;
    END IF;

    SELECT array_agg(DISTINCT i.entry_id) INTO v_entries FROM public._cc_doc_index() i WHERE i.kind = v_kind AND i.doc_id = v_id;
    IF v_entries IS NULL THEN
      v_results := v_results || jsonb_build_object('kind', v_kind, 'id', v_id, 'status', 'notFound');
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.journal_entries je
       WHERE je.id = ANY (v_entries) AND public.is_accounting_period_closed(public.journal_entry_date(je))
    ) THEN
      v_results := v_results || jsonb_build_object('kind', v_kind, 'id', v_id, 'status', 'periodClosed');
      CONTINUE;
    END IF;

    -- The P&L lines as they are now.
    DELETE FROM _cc_snap;
    INSERT INTO _cc_snap
      SELECT l.id, l.journal_entry_id, l.department_id, l.project_id, l.debit, l.credit
        FROM public.journal_entry_lines l
       WHERE l.journal_entry_id = ANY (v_entries) AND public._cc_is_pnl_account(l.coa_id);

    IF p_overwrite THEN
      UPDATE public.journal_entry_lines l
         SET department_id = CASE WHEN v_dept IS NOT NULL OR v_rule IS NOT NULL THEN NULL ELSE l.department_id END,
             project_id = CASE WHEN p_project IS NOT NULL THEN NULL ELSE l.project_id END
       WHERE l.id IN (SELECT s.line_id FROM _cc_snap s);
    END IF;
    -- The Şöbə (or split) of posting; the project comes after, so a line that keeps its own Şöbə is not touched.
    IF v_dept IS NOT NULL OR v_rule IS NOT NULL THEN
      FOREACH v_entry IN ARRAY v_entries LOOP
        PERFORM public._cc_stamp_entry(v_entry, v_dept, v_rule, NULL);
      END LOOP;
    END IF;
    IF p_project IS NOT NULL THEN
      UPDATE public.journal_entry_lines l
         SET project_id = p_project
       WHERE l.journal_entry_id = ANY (v_entries)
         AND public._cc_is_pnl_account(l.coa_id)
         AND l.project_id IS NULL
         AND (
           NOT EXISTS (SELECT 1 FROM _cc_snap s WHERE s.line_id = l.id)                           -- a split part
           OR EXISTS (SELECT 1 FROM _cc_snap s WHERE s.line_id = l.id AND (s.department_id IS NULL OR p_overwrite))
         );
    END IF;

    -- Audit: every line that changed, every part that was added.
    INSERT INTO public.cost_center_assign_log (
      batch_id, action, target, document_kind, document_id, entry_id, line_id, inserted,
      old_department_id, new_department_id, old_project_id, new_project_id, old_debit, new_debit, old_credit, new_credit, changed_by
    )
    SELECT v_batch, 'assign', 'line', v_kind, v_id, l.journal_entry_id, l.id, s.line_id IS NULL,
           s.department_id, l.department_id, s.project_id, l.project_id, s.debit, l.debit, s.credit, l.credit, v_uid
      FROM public.journal_entry_lines l
      LEFT JOIN _cc_snap s ON s.line_id = l.id
     WHERE l.journal_entry_id = ANY (v_entries)
       AND public._cc_is_pnl_account(l.coa_id)
       AND (s.line_id IS NULL
            OR s.department_id IS DISTINCT FROM l.department_id OR s.project_id IS DISTINCT FROM l.project_id
            OR s.debit <> l.debit OR s.credit <> l.credit);
    GET DIAGNOSTICS v_n_lines = ROW_COUNT;
    SELECT count(*) FILTER (WHERE inserted), COALESCE(sum(COALESCE(old_debit, 0) + COALESCE(old_credit, 0)) FILTER (WHERE NOT inserted), 0)
      INTO v_n_new, v_amount
      FROM public.cost_center_assign_log WHERE batch_id = v_batch AND document_kind = v_kind AND document_id = v_id;

    -- The document header.
    IF v_kind IN ('sale', 'purchase') THEN
      EXECUTE format(
        'SELECT department_id, project_id FROM public.%I WHERE id = $1', CASE v_kind WHEN 'sale' THEN 'sales' ELSE 'purchases' END
      ) INTO v_old USING v_id;
      EXECUTE format($u$
        UPDATE public.%I
           SET department_id = CASE WHEN $2 IS NOT NULL AND (department_id IS NULL OR $4) THEN $2 ELSE department_id END,
               project_id = CASE WHEN $3 IS NOT NULL AND (project_id IS NULL OR $4) THEN $3 ELSE project_id END
         WHERE id = $1
        RETURNING department_id, project_id
      $u$, CASE v_kind WHEN 'sale' THEN 'sales' ELSE 'purchases' END)
      INTO v_new USING v_id, v_dept, p_project, COALESCE(p_overwrite, false);
      IF v_old.department_id IS DISTINCT FROM v_new.department_id OR v_old.project_id IS DISTINCT FROM v_new.project_id THEN
        INSERT INTO public.cost_center_assign_log (
          batch_id, action, target, document_kind, document_id,
          old_department_id, new_department_id, old_project_id, new_project_id, changed_by
        ) VALUES (v_batch, 'assign', 'header', v_kind, v_id, v_old.department_id, v_new.department_id, v_old.project_id, v_new.project_id, v_uid);
      END IF;
    ELSIF v_kind = 'expense' THEN
      EXECUTE 'SELECT department_id, split_rule_id, project_id FROM public.expenses WHERE id = $1' INTO v_old USING v_id;
      EXECUTE $u$
        UPDATE public.expenses
           SET department_id = CASE
                 WHEN ($2 IS NOT NULL OR $3 IS NOT NULL) AND ((department_id IS NULL AND split_rule_id IS NULL) OR $5) THEN $2
                 ELSE department_id END,
               split_rule_id = CASE
                 WHEN ($2 IS NOT NULL OR $3 IS NOT NULL) AND ((department_id IS NULL AND split_rule_id IS NULL) OR $5) THEN $3
                 ELSE split_rule_id END,
               project_id = CASE WHEN $4 IS NOT NULL AND (project_id IS NULL OR $5) THEN $4 ELSE project_id END
         WHERE id = $1
        RETURNING department_id, split_rule_id, project_id
      $u$ INTO v_new USING v_id, v_dept, v_rule, p_project, COALESCE(p_overwrite, false);
      IF v_old.department_id IS DISTINCT FROM v_new.department_id OR v_old.split_rule_id IS DISTINCT FROM v_new.split_rule_id
         OR v_old.project_id IS DISTINCT FROM v_new.project_id THEN
        INSERT INTO public.cost_center_assign_log (
          batch_id, action, target, document_kind, document_id,
          old_department_id, new_department_id, old_split_rule_id, new_split_rule_id, old_project_id, new_project_id, changed_by
        ) VALUES (v_batch, 'assign', 'header', 'expense', v_id, v_old.department_id, v_new.department_id,
                  v_old.split_rule_id, v_new.split_rule_id, v_old.project_id, v_new.project_id, v_uid);
      END IF;
    END IF;

    IF v_n_lines > 0 THEN
      v_docs_done := v_docs_done + 1;
      v_lines_done := v_lines_done + v_n_lines;
    END IF;
    v_results := v_results || jsonb_build_object(
      'kind', v_kind, 'id', v_id, 'status', CASE WHEN v_n_lines > 0 THEN 'ok' ELSE 'nothing' END,
      'lines', v_n_lines - v_n_new, 'parts', v_n_new, 'amount', v_amount);
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM public.cost_center_assign_log WHERE batch_id = v_batch) THEN
    DELETE FROM public.cost_center_assign_batches WHERE id = v_batch;
    v_batch := NULL;
  ELSE
    UPDATE public.cost_center_assign_batches
       SET document_count = v_docs_done, line_count = v_lines_done, per_document = v_per_doc
     WHERE id = v_batch;
  END IF;
  RETURN jsonb_build_object('batch_id', v_batch, 'documents', v_docs_done, 'lines', v_lines_done, 'results', v_results);
END;
$$;
REVOKE ALL ON FUNCTION public._cc_assign_run(JSONB, UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_assign_run(JSONB, UUID, UUID, UUID, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.cc_assign_documents(
  p_docs JSONB, p_department UUID DEFAULT NULL, p_split_rule UUID DEFAULT NULL, p_project UUID DEFAULT NULL,
  p_overwrite BOOLEAN DEFAULT false
)
 RETURNS JSONB
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public._cc_assign_allowed() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.forbidden';
  END IF;
  RETURN public._cc_assign_run(p_docs, p_department, p_split_rule, p_project, p_overwrite);
END;
$$;
REVOKE ALL ON FUNCTION public.cc_assign_documents(JSONB, UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_assign_documents(JSONB, UUID, UUID, UUID, BOOLEAN) TO authenticated, service_role;

-- The preview runs the same code and throws it away: what it shows is exactly what "confirm" will do.
CREATE OR REPLACE FUNCTION public.cc_assign_preview(
  p_docs JSONB, p_department UUID DEFAULT NULL, p_split_rule UUID DEFAULT NULL, p_project UUID DEFAULT NULL,
  p_overwrite BOOLEAN DEFAULT false
)
 RETURNS JSONB
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF NOT public._cc_assign_allowed() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.forbidden';
  END IF;
  BEGIN
    v_result := public._cc_assign_run(p_docs, p_department, p_split_rule, p_project, p_overwrite);
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'cc_preview_rollback';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'cc_preview_rollback' THEN
      RAISE;
    END IF;
  END;
  RETURN v_result - 'batch_id';
END;
$$;
REVOKE ALL ON FUNCTION public.cc_assign_preview(JSONB, UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_assign_preview(JSONB, UUID, UUID, UUID, BOOLEAN) TO authenticated, service_role;

-- ─── 6. Undo a batch from its log ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cc_assign_undo(p_batch UUID)
 RETURNS JSONB
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_batch RECORD;
  v_lines INT;
  v_headers INT := 0;
  v_h RECORD;
  v_cur RECORD;
BEGIN
  IF NOT public._cc_assign_allowed() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.forbidden';
  END IF;
  SELECT * INTO v_batch FROM public.cost_center_assign_batches WHERE id = p_batch FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'costCenters.errors.notFound';
  END IF;
  IF v_batch.undone_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.alreadyUndone';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.cost_center_assign_log g JOIN public.journal_entries je ON je.id = g.entry_id
     WHERE g.batch_id = p_batch AND g.action = 'assign' AND public.is_accounting_period_closed(public.journal_entry_date(je))
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.periodClosed';
  END IF;
  -- Every line must still be as the batch left it.
  IF EXISTS (
    SELECT 1 FROM public.cost_center_assign_log g
      LEFT JOIN public.journal_entry_lines l ON l.id = g.line_id
     WHERE g.batch_id = p_batch AND g.action = 'assign' AND g.target = 'line'
       AND (l.id IS NULL OR l.department_id IS DISTINCT FROM g.new_department_id OR l.project_id IS DISTINCT FROM g.new_project_id
            OR l.debit <> g.new_debit OR l.credit <> g.new_credit)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'costCenters.errors.undoConflict';
  END IF;

  INSERT INTO public.cost_center_assign_log (
    batch_id, action, target, document_kind, document_id, entry_id, line_id, inserted,
    old_department_id, new_department_id, old_project_id, new_project_id, old_debit, new_debit, old_credit, new_credit, changed_by
  )
  SELECT g.batch_id, 'undo', 'line', g.document_kind, g.document_id, g.entry_id, g.line_id, g.inserted,
         g.new_department_id, CASE WHEN g.inserted THEN NULL ELSE g.old_department_id END,
         g.new_project_id, CASE WHEN g.inserted THEN NULL ELSE g.old_project_id END,
         g.new_debit, CASE WHEN g.inserted THEN 0 ELSE g.old_debit END,
         g.new_credit, CASE WHEN g.inserted THEN 0 ELSE g.old_credit END, v_uid
    FROM public.cost_center_assign_log g
   WHERE g.batch_id = p_batch AND g.action = 'assign' AND g.target = 'line';
  GET DIAGNOSTICS v_lines = ROW_COUNT;

  -- Lines back to their old values; a split part (journal lines are never deleted) becomes a zero line.
  UPDATE public.journal_entry_lines l
     SET department_id = CASE WHEN g.inserted THEN NULL ELSE g.old_department_id END,
         project_id = CASE WHEN g.inserted THEN NULL ELSE g.old_project_id END,
         debit = CASE WHEN g.inserted THEN 0 ELSE g.old_debit END,
         credit = CASE WHEN g.inserted THEN 0 ELSE g.old_credit END
    FROM public.cost_center_assign_log g
   WHERE g.batch_id = p_batch AND g.action = 'assign' AND g.target = 'line' AND g.line_id = l.id;

  FOR v_h IN
    SELECT * FROM public.cost_center_assign_log g WHERE g.batch_id = p_batch AND g.action = 'assign' AND g.target = 'header'
  LOOP
    IF v_h.document_kind IN ('sale', 'purchase') THEN
      EXECUTE format('SELECT department_id, project_id FROM public.%I WHERE id = $1',
                     CASE v_h.document_kind WHEN 'sale' THEN 'sales' ELSE 'purchases' END) INTO v_cur USING v_h.document_id;
      IF v_cur.department_id IS DISTINCT FROM v_h.new_department_id OR v_cur.project_id IS DISTINCT FROM v_h.new_project_id THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'costCenters.errors.undoConflict';
      END IF;
      EXECUTE format('UPDATE public.%I SET department_id = $2, project_id = $3 WHERE id = $1',
                     CASE v_h.document_kind WHEN 'sale' THEN 'sales' ELSE 'purchases' END)
        USING v_h.document_id, v_h.old_department_id, v_h.old_project_id;
    ELSIF v_h.document_kind = 'expense' THEN
      EXECUTE 'SELECT department_id, split_rule_id, project_id FROM public.expenses WHERE id = $1' INTO v_cur USING v_h.document_id;
      IF v_cur.department_id IS DISTINCT FROM v_h.new_department_id OR v_cur.split_rule_id IS DISTINCT FROM v_h.new_split_rule_id
         OR v_cur.project_id IS DISTINCT FROM v_h.new_project_id THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'costCenters.errors.undoConflict';
      END IF;
      EXECUTE 'UPDATE public.expenses SET department_id = $2, split_rule_id = $3, project_id = $4 WHERE id = $1'
        USING v_h.document_id, v_h.old_department_id, v_h.old_split_rule_id, v_h.old_project_id;
    END IF;
    INSERT INTO public.cost_center_assign_log (
      batch_id, action, target, document_kind, document_id,
      old_department_id, new_department_id, old_split_rule_id, new_split_rule_id, old_project_id, new_project_id, changed_by
    ) VALUES (p_batch, 'undo', 'header', v_h.document_kind, v_h.document_id, v_h.new_department_id, v_h.old_department_id,
              v_h.new_split_rule_id, v_h.old_split_rule_id, v_h.new_project_id, v_h.old_project_id, v_uid);
    v_headers := v_headers + 1;
  END LOOP;

  UPDATE public.cost_center_assign_batches SET undone_at = now(), undone_by = v_uid WHERE id = p_batch;
  RETURN jsonb_build_object('batch_id', p_batch, 'lines', v_lines, 'headers', v_headers);
END;
$$;
REVOKE ALL ON FUNCTION public.cc_assign_undo(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_assign_undo(UUID) TO authenticated, service_role;

-- ─── 7. CC-3's report lines skip zero lines (an undone split part) ─────────────────────────────────────────────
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
       AND (jel.debit <> 0 OR jel.credit <> 0)
       AND (v_scope IS NULL OR jel.department_id = ANY (v_scope))
       AND (v_units IS NULL OR jel.department_id = ANY (v_units))
       AND (p_project IS NULL OR jel.project_id = p_project);
END;
$$;
REVOKE ALL ON FUNCTION public._cc_pl_lines(DATE, DATE, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_pl_lines(DATE, DATE, UUID, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
