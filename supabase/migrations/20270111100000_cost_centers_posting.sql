-- CC-2 (COST_CENTERS): Şöbə (department) and Layihə (project) on documents, posted to journal_entry_lines.
--
-- * expenses get split_rule_id + project_id; sales and purchases get department_id + project_id (header level).
-- * ONE shared helper stamps a new journal entry: _cc_stamp_entry(entry, department, split_rule, project).
--   Only P&L lines are touched (chart_of_accounts.statement = 'pnl' and account_type revenue/expense/contra, no
--   account codes); balance-sheet and cash lines keep no dimension. With a split rule each P&L line is split by the
--   rule's percentages and the last part takes the rounding, so every amount (and the entry's totals) stays exactly
--   what it was. A line that already has its own Şöbə is left alone.
-- * create_journal_entry calls it at the end: the dimensions come from the payload (department_id / split_rule_id /
--   project_id) or else from the source document (_cc_document_dims): expense, sales invoice (+COGS), purchase
--   invoice, and the payroll payment (the employee's org-chart unit at the end of the payroll month).
-- * reverse_journal_entry copies department_id / project_id, so a storno nets to zero per Şöbə.
-- * record_expense_atomic stores split_rule_id / project_id; cc_set_document_dims sets the header of a sales or
--   purchase draft.
-- Bodies of create_journal_entry / reverse_journal_entry / record_expense_atomic are the live ones (identical to
-- production by md5) with only the CC-2 lines added.

-- ─── 1. Columns ───────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL;
ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL;

DO $cc2$
BEGIN
  IF to_regclass('public.expenses') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.expenses
    ADD COLUMN IF NOT EXISTS split_rule_id UUID REFERENCES public.cost_split_rules(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL;
END
$cc2$;

-- ─── 2. Is this a P&L line? (no account codes: the chart's own statement and type) ─────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_is_pnl_account(p_coa UUID)
 RETURNS BOOLEAN
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.chart_of_accounts c
     WHERE c.id = p_coa AND c.statement = 'pnl' AND c.account_type IN ('revenue', 'expense', 'contra')
  );
$$;
REVOKE ALL ON FUNCTION public._cc_is_pnl_account(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_is_pnl_account(UUID) TO service_role;

-- ─── 3. The employee's unit on a date (org chart first, then the employee card) ───────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_employee_department(p_employee UUID, p_on DATE)
 RETURNS UUID
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT p.department_id
       FROM public.org_assignments a
       JOIN public.org_positions p ON p.id = a.position_id
      WHERE a.employee_id = p_employee
        AND a.start_date <= p_on
        AND (a.end_date IS NULL OR a.end_date >= p_on)
      ORDER BY a.is_acting, a.start_date DESC
      LIMIT 1),
    (SELECT e.department_id FROM public.employees e WHERE e.id = p_employee)
  );
$$;
REVOKE ALL ON FUNCTION public._cc_employee_department(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_employee_department(UUID, DATE) TO service_role;

-- ─── 4. The dimensions of a source document ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._cc_document_dims(
  p_doc_type TEXT, p_doc_id UUID,
  OUT department_id UUID, OUT split_rule_id UUID, OUT project_id UUID
)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_employee UUID;
  v_year INT;
  v_month INT;
  v_warehouse UUID;
BEGIN
  IF p_doc_id IS NULL OR p_doc_type IS NULL THEN
    RETURN;
  END IF;
  IF p_doc_type = 'expense' THEN
    -- A tenant without the expenses module has no expense documents.
    IF to_regclass('public.expenses') IS NULL THEN
      RETURN;
    END IF;
    EXECUTE 'SELECT department_id, split_rule_id, project_id, employee_id FROM public.expenses WHERE id = $1'
      INTO department_id, split_rule_id, project_id, v_employee USING p_doc_id;
    IF split_rule_id IS NULL THEN
      department_id := public.cc_resolve_department(NULL, v_employee, department_id);
    END IF;
  ELSIF p_doc_type IN ('invoice', 'sale', 'sale_cogs') THEN
    SELECT s.department_id, s.project_id, s.warehouse_id INTO department_id, project_id, v_warehouse
      FROM public.sales s WHERE s.id = p_doc_id;
    department_id := public.cc_resolve_department(v_warehouse, NULL, department_id);
  ELSIF p_doc_type IN ('bill', 'purchase') THEN
    SELECT p.department_id, p.project_id, p.warehouse_id INTO department_id, project_id, v_warehouse
      FROM public.purchases p WHERE p.id = p_doc_id;
    department_id := public.cc_resolve_department(v_warehouse, NULL, department_id);
  ELSIF p_doc_type = 'cash_transaction' THEN
    -- The payroll payment: salary expense goes to the employee's unit at the end of the payroll month.
    IF to_regclass('public.payrolls') IS NULL THEN
      RETURN;
    END IF;
    EXECUTE $q$
      SELECT pr.employee_id, pr.period_year, pr.period_month
        FROM public.transactions t
        JOIN public.payrolls pr ON pr.id = t.source_id
       WHERE t.id = $1 AND t.source_type = 'payroll'
    $q$ INTO v_employee, v_year, v_month USING p_doc_id;
    IF v_employee IS NOT NULL AND v_year IS NOT NULL AND v_month BETWEEN 1 AND 12 THEN
      department_id := public._cc_employee_department(
        v_employee, (make_date(v_year, v_month, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date);
    END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public._cc_document_dims(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_document_dims(TEXT, UUID) TO service_role;

-- ─── 5. THE shared helper: stamp the P&L lines of one entry ────────────────────────────────────────────────────
-- Never changes an amount in total: a split line keeps its sum exactly (the last part takes the rounding).
CREATE OR REPLACE FUNCTION public._cc_stamp_entry(p_entry UUID, p_department UUID, p_split_rule UUID, p_project UUID)
 RETURNS INTEGER
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_line RECORD;
  v_part RECORD;
  v_parts INT;
  v_i INT;
  v_left_debit NUMERIC(14,2);
  v_left_credit NUMERIC(14,2);
  v_debit NUMERIC(14,2);
  v_credit NUMERIC(14,2);
  v_count INT := 0;
  v_rule UUID;
BEGIN
  IF p_entry IS NULL OR (p_department IS NULL AND p_split_rule IS NULL AND p_project IS NULL) THEN
    RETURN 0;
  END IF;
  -- Only an active rule with lines splits; otherwise the plain Şöbə (if any) is used.
  SELECT r.id INTO v_rule FROM public.cost_split_rules r
   WHERE r.id = p_split_rule AND r.is_active
     AND EXISTS (SELECT 1 FROM public.cost_split_rule_lines rl WHERE rl.rule_id = r.id);
  SELECT count(*) INTO v_parts FROM public.cost_split_rule_lines WHERE rule_id = v_rule;

  FOR v_line IN
    SELECT l.* FROM public.journal_entry_lines l
     WHERE l.journal_entry_id = p_entry AND public._cc_is_pnl_account(l.coa_id)
     ORDER BY l.id
  LOOP
    IF v_line.department_id IS NOT NULL THEN
      -- A line with its own Şöbə keeps it; it may still get the project.
      IF p_project IS NOT NULL AND v_line.project_id IS NULL THEN
        UPDATE public.journal_entry_lines SET project_id = p_project WHERE id = v_line.id;
        v_count := v_count + 1;
      END IF;
      CONTINUE;
    END IF;

    IF v_rule IS NULL OR v_parts < 2 THEN
      UPDATE public.journal_entry_lines
         SET department_id = COALESCE(
               p_department,
               (SELECT rl.department_id FROM public.cost_split_rule_lines rl WHERE rl.rule_id = v_rule LIMIT 1)),
             project_id = COALESCE(project_id, p_project)
       WHERE id = v_line.id;
      v_count := v_count + 1;
      CONTINUE;
    END IF;

    v_left_debit := v_line.debit;
    v_left_credit := v_line.credit;
    v_i := 0;
    FOR v_part IN
      SELECT rl.department_id, rl.percent FROM public.cost_split_rule_lines rl
       WHERE rl.rule_id = v_rule
       ORDER BY rl.percent DESC, rl.department_id
    LOOP
      v_i := v_i + 1;
      IF v_i = v_parts THEN
        v_debit := v_left_debit;
        v_credit := v_left_credit;
      ELSE
        v_debit := round(v_line.debit * v_part.percent / 100, 2);
        v_credit := round(v_line.credit * v_part.percent / 100, 2);
      END IF;
      v_left_debit := v_left_debit - v_debit;
      v_left_credit := v_left_credit - v_credit;
      IF v_i = 1 THEN
        UPDATE public.journal_entry_lines
           SET debit = v_debit, credit = v_credit, department_id = v_part.department_id,
               project_id = COALESCE(project_id, p_project)
         WHERE id = v_line.id;
      ELSIF v_debit <> 0 OR v_credit <> 0 THEN
        INSERT INTO public.journal_entry_lines (
          journal_entry_id, coa_id, debit, credit, partner_type, partner_id, account_id, line_memo,
          department_id, project_id
        ) VALUES (
          v_line.journal_entry_id, v_line.coa_id, v_debit, v_credit, v_line.partner_type, v_line.partner_id,
          v_line.account_id, v_line.line_memo, v_part.department_id, COALESCE(v_line.project_id, p_project)
        );
      END IF;
      v_count := v_count + 1;
    END LOOP;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public._cc_stamp_entry(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_stamp_entry(UUID, UUID, UUID, UUID) TO service_role;

-- Called by create_journal_entry: payload dimensions first, else the source document's.
CREATE OR REPLACE FUNCTION public._cc_stamp_new_entry(p_entry UUID, p_payload JSONB, p_doc_type TEXT, p_doc_id UUID)
 RETURNS VOID
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_department UUID := NULLIF(p_payload->>'department_id', '')::uuid;
  v_rule UUID := NULLIF(p_payload->>'split_rule_id', '')::uuid;
  v_project UUID := NULLIF(p_payload->>'project_id', '')::uuid;
  v_dims RECORD;
BEGIN
  IF v_department IS NULL AND v_rule IS NULL AND v_project IS NULL THEN
    SELECT * INTO v_dims FROM public._cc_document_dims(p_doc_type, p_doc_id);
    v_department := v_dims.department_id;
    v_rule := v_dims.split_rule_id;
    v_project := v_dims.project_id;
  END IF;
  PERFORM public._cc_stamp_entry(p_entry, v_department, v_rule, v_project);
END;
$$;
REVOKE ALL ON FUNCTION public._cc_stamp_new_entry(UUID, JSONB, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cc_stamp_new_entry(UUID, JSONB, TEXT, UUID) TO service_role;

-- ─── 6. Header of a sales / purchase draft (the forms call it after saving the draft, before posting) ─────────
CREATE OR REPLACE FUNCTION public.cc_set_document_dims(p_kind TEXT, p_id UUID, p_department UUID, p_project UUID)
 RETURNS VOID
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_status TEXT;
BEGIN
  IF p_kind = 'sale' THEN
    IF NOT (public.require_permission('can_edit_sales') OR public.require_permission('can_create_invoice')
            OR public.require_permission('can_manage_finance')) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.documentForbidden';
    END IF;
    SELECT status INTO v_status FROM public.sales WHERE id = p_id FOR UPDATE;
  ELSIF p_kind = 'purchase' THEN
    IF NOT (public.require_permission('can_edit_purchases') OR public.require_permission('can_create_purchase')
            OR public.require_permission('can_manage_finance')) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'costCenters.errors.documentForbidden';
    END IF;
    SELECT status INTO v_status FROM public.purchases WHERE id = p_id FOR UPDATE;
  ELSE
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.failed';
  END IF;
  IF v_status IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'costCenters.errors.failed';
  END IF;
  -- A posted document keeps the dimensions its journal was posted with.
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.posted';
  END IF;
  IF p_department IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.employee_departments d
     WHERE d.id = p_department AND d.is_active AND (d.closed_on IS NULL OR d.closed_on > CURRENT_DATE)) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.departmentClosed';
  END IF;
  IF p_project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project AND status = 'open') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'costCenters.errors.projectClosed';
  END IF;
  IF p_kind = 'sale' THEN
    UPDATE public.sales SET department_id = p_department, project_id = p_project WHERE id = p_id;
  ELSE
    UPDATE public.purchases SET department_id = p_department, project_id = p_project WHERE id = p_id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.cc_set_document_dims(TEXT, UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cc_set_document_dims(TEXT, UUID, UUID, UUID) TO authenticated, service_role;

-- ─── 7. create_journal_entry: lines may carry department_id / project_id; then the shared helper ─────────────
CREATE OR REPLACE FUNCTION public.create_journal_entry(p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lines JSONB;
  v_line JSONB;
  v_entry_id UUID;
  v_entry_no TEXT;
  v_idempotency TEXT;
  v_total_debit NUMERIC := 0;
  v_total_credit NUMERIC := 0;
  v_account_id UUID;
  v_account_code TEXT;
  v_line_account_id UUID;
  v_cash_account_id UUID;
  v_debit NUMERIC;
  v_credit NUMERIC;
  v_idx INT := 0;
  v_document_type TEXT;
  v_document_id UUID;
  v_description TEXT;
  v_date TIMESTAMPTZ;
  v_entry_date DATE;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Journal payload tələb olunur';
  END IF;
  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');
  IF v_idempotency IS NOT NULL THEN
    SELECT id INTO v_entry_id
    FROM public.journal_entries
    WHERE idempotency_key = v_idempotency
    LIMIT 1;
    IF FOUND THEN
      RETURN v_entry_id;
    END IF;
  END IF;
  v_lines := COALESCE(p_payload->'lines', '[]'::jsonb);
  IF jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Journal sətirləri tələb olunur';
  END IF;
  FOR v_idx IN 0 .. jsonb_array_length(v_lines) - 1 LOOP
    v_line := v_lines->v_idx;
    v_debit := COALESCE((v_line->>'debit')::numeric, 0);
    v_credit := COALESCE((v_line->>'credit')::numeric, 0);
    IF v_debit < 0 OR v_credit < 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Debet və kredit mənfi ola bilməz';
    END IF;
    IF v_debit > 0 AND v_credit > 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Eyni sətirdə debet və kredit eyni vaxtda ola bilməz';
    END IF;
    v_total_debit := v_total_debit + v_debit;
    v_total_credit := v_total_credit + v_credit;
  END LOOP;
  IF abs(v_total_debit - v_total_credit) > 0.0001 THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = format('Journal balanssızdir (debet=%s, kredit=%s)', v_total_debit, v_total_credit);
  END IF;
  v_document_type := COALESCE(
    NULLIF(trim(p_payload->>'document_type'), ''),
    NULLIF(trim(p_payload->>'source_type'), ''),
    'manual'
  );
  v_document_id := COALESCE(
    NULLIF(p_payload->>'document_id', '')::uuid,
    NULLIF(p_payload->>'source_id', '')::uuid
  );
  v_description := COALESCE(
    NULLIF(trim(p_payload->>'description'), ''),
    NULLIF(trim(p_payload->>'memo'), '')
  );
  v_date := COALESCE(
    NULLIF(p_payload->>'date', '')::timestamptz,
    NULLIF(p_payload->>'entry_date', '')::date::timestamptz,
    NOW()
  );
  v_entry_date := COALESCE(
    NULLIF(p_payload->>'entry_date', '')::date,
    (NULLIF(p_payload->>'date', '')::timestamptz AT TIME ZONE 'Asia/Baku')::date,
    public.document_today()
  );
  v_entry_no := COALESCE(
    NULLIF(trim(p_payload->>'entry_no'), ''),
    -- A counter, never repeated (4 random digits gave only 9,000 numbers a day and collided).
    'JE-' || to_char(v_entry_date, 'YYYYMMDD') || '-' || lpad(nextval('public.journal_entry_no_seq')::text, 6, '0')
  );
  INSERT INTO public.journal_entries (
    entry_no,
    entry_date,
    date,
    source_type,
    source_id,
    document_type,
    document_id,
    description,
    idempotency_key,
    memo,
    created_by
  )
  VALUES (
    v_entry_no,
    v_entry_date,
    v_date,
    v_document_type,
    v_document_id,
    v_document_type,
    v_document_id,
    v_description,
    v_idempotency,
    v_description,
    auth.uid()
  )
  RETURNING id INTO v_entry_id;
  FOR v_idx IN 0 .. jsonb_array_length(v_lines) - 1 LOOP
    v_line := v_lines->v_idx;
    v_line_account_id := NULLIF(v_line->>'account_id', '')::uuid;
    v_cash_account_id := NULLIF(v_line->>'cash_account_id', '')::uuid;
    v_account_id := NULLIF(v_line->>'coa_id', '')::uuid;
    v_account_code := COALESCE(
      NULLIF(trim(v_line->>'account_code'), ''),
      NULLIF(trim(v_line->>'coa_code'), '')
    );
    IF v_account_id IS NULL AND v_account_code IS NOT NULL THEN
      v_account_id := public.resolve_gl_account_id(v_account_code);
    END IF;
    IF v_account_id IS NULL AND v_line_account_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE id = v_line_account_id) THEN
      v_account_id := v_line_account_id;
    END IF;
    IF v_cash_account_id IS NULL AND v_line_account_id IS NOT NULL
       AND v_line_account_id IS DISTINCT FROM v_account_id
       AND EXISTS (SELECT 1 FROM public.accounts WHERE id = v_line_account_id) THEN
      v_cash_account_id := v_line_account_id;
    END IF;
    IF v_account_id IS NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0002',
        MESSAGE = format(
          'Hesab tapılmadı: %s',
          COALESCE(v_account_code, v_line->>'coa_id', v_line->>'account_id')
        );
    END IF;
    INSERT INTO public.journal_entry_lines (
      journal_entry_id,
      coa_id,
      debit,
      credit,
      partner_type,
      partner_id,
      account_id,
      line_memo,
      department_id,
      project_id
    )
    VALUES (
      v_entry_id,
      v_account_id,
      COALESCE((v_line->>'debit')::numeric, 0),
      COALESCE((v_line->>'credit')::numeric, 0),
      NULLIF(trim(v_line->>'partner_type'), ''),
      NULLIF(v_line->>'partner_id', '')::uuid,
      v_cash_account_id,
      COALESCE(
        NULLIF(trim(v_line->>'line_memo'), ''),
        NULLIF(trim(v_line->>'memo'), '')
      ),
      -- CC-2: a line may carry its own department / project.
      NULLIF(v_line->>'department_id', '')::uuid,
      NULLIF(v_line->>'project_id', '')::uuid
    );
  END LOOP;
  -- CC-2: department / project on the P&L lines (payload or source document); totals never change.
  PERFORM public._cc_stamp_new_entry(v_entry_id, p_payload, v_document_type, v_document_id);
  RETURN v_entry_id;
END;
$function$;

-- ─── 8. reverse_journal_entry: the storno keeps department_id / project_id ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.reverse_journal_entry(p_entry_id uuid, p_reason text DEFAULT NULL::text, p_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_src    RECORD;
  v_new_id UUID;
  v_date   DATE;
BEGIN
  SELECT * INTO v_src FROM public.journal_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'entry_not_found: Müxabirləşmə tapılmadı';
  END IF;
  IF v_src.reversed_by IS NOT NULL THEN
    RETURN v_src.reversed_by;           -- idempotent
  END IF;
  IF v_src.reversal_of IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'already_a_reversal: Storno sənədi yenidən stornolana bilməz';
  END IF;
  -- Reverse into the original period when it is open, otherwise today.
  v_date := COALESCE(p_date, v_src.entry_date, public.document_today());
  IF public.is_accounting_period_closed(v_date) THEN
    v_date := public.document_today();
  END IF;
  INSERT INTO public.journal_entries (
    entry_no, entry_date, date, source_type, source_id,
    document_type, document_id, memo, description,
    idempotency_key, reversal_of, reversal_reason, created_by
  )
  VALUES (
    'STORNO-' || v_src.entry_no,
    v_date,
    v_date::timestamptz,
    v_src.source_type,
    v_src.source_id,
    v_src.document_type,
    v_src.document_id,
    'STORNO: ' || COALESCE(v_src.memo, v_src.entry_no),
    COALESCE(p_reason, 'Storno: ' || COALESCE(v_src.description, v_src.entry_no)),
    'storno:' || p_entry_id::text,
    p_entry_id,
    p_reason,
    auth.uid()
  )
  RETURNING id INTO v_new_id;
  -- Swap debit and credit, keep account and analytics.
  INSERT INTO public.journal_entry_lines (
    journal_entry_id, coa_id, debit, credit, partner_type, partner_id, account_id, line_memo,
    department_id, project_id
  )
  SELECT v_new_id, l.coa_id, l.credit, l.debit, l.partner_type, l.partner_id, l.account_id,
         'STORNO: ' || COALESCE(l.line_memo, ''),
         l.department_id, l.project_id
  FROM public.journal_entry_lines l
  WHERE l.journal_entry_id = p_entry_id;
  UPDATE public.journal_entries SET reversed_by = v_new_id WHERE id = p_entry_id;
  RETURN v_new_id;
END;
$function$;

-- ─── 9. record_expense_atomic stores split_rule_id / project_id (expenses module only) ─────────────────────
DO $cc2$
BEGIN
  IF to_regclass('public.expenses') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.record_expense_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id          UUID := NULLIF(p_payload->>'id', '')::uuid;
  v_existing    public.expenses%ROWTYPE;
  v_date        DATE := COALESCE(NULLIF(p_payload->>'expense_date', '')::date, public.document_today());
  v_cat_id      UUID := NULLIF(p_payload->>'category_id', '')::uuid;
  v_mode        TEXT := COALESCE(NULLIF(trim(p_payload->>'payment_mode'), ''), 'company');
  v_employee    UUID := NULLIF(p_payload->>'employee_id', '')::uuid;
  v_account     UUID := NULLIF(p_payload->>'account_id', '')::uuid;
  v_vat_account UUID := NULLIF(p_payload->>'vat_account_id', '')::uuid;
  v_cat_label   TEXT;
  v_net         NUMERIC(14,2) := round(COALESCE(NULLIF(p_payload->>'net_amount', '')::numeric, 0), 2);
  v_vat_rate    NUMERIC(5,2)  := round(COALESCE(NULLIF(p_payload->>'vat_rate', '')::numeric, 0), 2);
  v_vat         NUMERIC(14,2);
  v_total       NUMERIC(14,2);
  v_post        BOOLEAN := COALESCE((p_payload->>'post')::boolean, false);
  v_submit      BOOLEAN := COALESCE((p_payload->>'submit')::boolean, false);
  v_code        TEXT;
  v_tx_id       UUID;
  v_status      TEXT;
  -- CUR-6: the document's currency and its rate. The amounts of the payload and of the row are AZN.
  v_currency    TEXT := upper(COALESCE(NULLIF(btrim(p_payload->>'currency'), ''), 'AZN'));
  v_rate        NUMERIC;
  v_total_fc    NUMERIC;
  v_pay_rate    NUMERIC := NULLIF(p_payload->>'payment_rate', '')::numeric;
BEGIN
  IF NOT public.require_permission('can_manage_expenses') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Xərc yazmaq üçün icazəniz yoxdur';
  END IF;
  IF v_mode NOT IN ('company', 'employee') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş üsulu düzgün deyil';
  END IF;
  IF v_mode = 'employee' THEN
    IF v_employee IS NULL OR NOT EXISTS (SELECT 1 FROM public.employees WHERE id = v_employee) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Xərci ödəyən işçini seçin';
    END IF;
    IF v_post THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'İşçinin ödədiyi xərc birbaşa ödənilmir — təsdiqə göndərin';
    END IF;
    v_account := NULL;
    v_vat_account := NULL;
  ELSE
    v_employee := NULL;
  END IF;
  IF v_net <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
  END IF;
  IF v_vat_rate < 0 OR v_vat_rate > 100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV dərəcəsi 0–100 arasında olmalıdır';
  END IF;
  v_vat := round(COALESCE(NULLIF(p_payload->>'vat_amount', '')::numeric, v_net * v_vat_rate / 100), 2);
  IF v_vat < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV məbləği mənfi ola bilməz';
  END IF;
  v_total := v_net + v_vat;
  v_rate := public._document_rate(v_currency, NULLIF(p_payload->>'exchange_rate', '')::numeric);
  v_total_fc := public._document_total_fc(v_currency, v_rate, v_total, p_payload->>'total_fc', 0);
  IF v_mode = 'employee' OR v_pay_rate <= 0 THEN
    v_pay_rate := NULL;
  END IF;
  IF v_vat = 0 THEN
    v_vat_account := NULL;
  END IF;
  IF v_vat_account IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_vat_account) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ƏDV hesabı tapılmadı';
    END IF;
    IF v_vat_account = v_account THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV hesabı əsas hesabdan fərqli olmalıdır';
    END IF;
  END IF;
  SELECT CASE WHEN p.name IS NOT NULL THEN p.name || ' / ' || c.name ELSE c.name END
  INTO v_cat_label
  FROM public.financial_categories c
  LEFT JOIN public.financial_categories p ON p.id = c.parent_id
  WHERE c.id = v_cat_id AND c.type = 'EXPENSE';
  IF v_cat_label IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Xərc kateqoriyası seçilməlidir';
  END IF;
  IF v_id IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.expenses WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Xərc sənədi tapılmadı';
    END IF;
    IF v_existing.status NOT IN ('draft', 'submitted') THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'Təsdiqlənmiş xərc dəyişdirilə bilməz — əvvəlcə ləğv edin';
    END IF;
    UPDATE public.expenses
    SET expense_date        = v_date,
        category_id         = v_cat_id,
        category            = left(v_cat_label, 100),
        payment_mode        = v_mode,
        employee_id         = v_employee,
        account_id          = v_account,
        vat_account_id      = v_vat_account,
        supplier_id         = NULLIF(p_payload->>'supplier_id', '')::uuid,
        payee               = NULLIF(trim(p_payload->>'payee'), ''),
        reference_no        = NULLIF(trim(p_payload->>'reference_no'), ''),
        description         = NULLIF(trim(p_payload->>'description'), ''),
        notes               = NULLIF(trim(p_payload->>'notes'), ''),
        department_id       = NULLIF(p_payload->>'department_id', '')::uuid,
        split_rule_id       = NULLIF(p_payload->>'split_rule_id', '')::uuid,
        project_id          = NULLIF(p_payload->>'project_id', '')::uuid,
        production_order_id = NULLIF(p_payload->>'production_order_id', '')::uuid,
        net_amount          = v_net,
        vat_rate            = v_vat_rate,
        vat_amount          = v_vat,
        amount              = v_total,
        currency            = v_currency,
        exchange_rate       = v_rate,
        total_fc            = v_total_fc,
        payment_rate        = v_pay_rate,
        updated_at          = NOW()
    WHERE id = v_id;
    v_code := v_existing.code;
    v_status := v_existing.status;
  ELSE
    v_code := public.next_expense_doc_no(v_date);
    INSERT INTO public.expenses (
      code, expense_date, category_id, category, payment_mode, employee_id, account_id, vat_account_id,
      supplier_id, payee, reference_no, description, notes, department_id, split_rule_id, project_id, production_order_id,
      net_amount, vat_rate, vat_amount, amount, status, created_by,
      currency, exchange_rate, total_fc, payment_rate
    )
    VALUES (
      v_code, v_date, v_cat_id, left(v_cat_label, 100), v_mode, v_employee, v_account, v_vat_account,
      NULLIF(p_payload->>'supplier_id', '')::uuid,
      NULLIF(trim(p_payload->>'payee'), ''),
      NULLIF(trim(p_payload->>'reference_no'), ''),
      NULLIF(trim(p_payload->>'description'), ''),
      NULLIF(trim(p_payload->>'notes'), ''),
      NULLIF(p_payload->>'department_id', '')::uuid,
      NULLIF(p_payload->>'split_rule_id', '')::uuid,
      NULLIF(p_payload->>'project_id', '')::uuid,
      NULLIF(p_payload->>'production_order_id', '')::uuid,
      v_net, v_vat_rate, v_vat, v_total, 'draft', auth.uid(),
      v_currency, v_rate, v_total_fc, v_pay_rate
    )
    RETURNING id INTO v_id;
    v_status := 'draft';
  END IF;
  IF v_post THEN
    v_tx_id := public.post_expense_internal(v_id);
    v_status := 'posted';
  ELSIF v_submit AND v_status = 'draft' THEN
    UPDATE public.expenses
    SET status = 'submitted', submitted_at = NOW(), submitted_by = auth.uid(),
        rejected_at = NULL, rejected_by = NULL, rejected_reason = NULL, updated_at = NOW()
    WHERE id = v_id;
    v_status := 'submitted';
  END IF;
  RETURN jsonb_build_object('id', v_id, 'code', v_code, 'status', v_status, 'transaction_id', v_tx_id);
END;
$function$;
  $def$;
END
$cc2$;

NOTIFY pgrst, 'reload schema';
