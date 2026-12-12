-- ORG-2: dated changes, unit-head scope, approval routing and the employee link. Needs ORG-1
-- (20270108100000_org_structure.sql).
--   * A future rename / move, close, merge or ştat change no longer touches employee_departments / org_positions
--     before its date: org_changes keeps it pending (applied_at null) and org_apply_due_changes() applies it on
--     its date. Changes dated today or earlier still apply at once. A future appointment (head, deputy, transfer)
--     is a dated assignment row as before; the employee card follows on its date.
--   * cancel: a pending change can be cancelled by a new 'cancel' row (the history stays append-only).
--   * org_user_employee / org_user_head_units / org_is_unit_head: the units a user heads (or stands in for as the
--     deputy) on a date, with every unit under them. org_approver_for_employee: who approves for an employee.
--     Nothing uses them yet (budget, expenses and leave come later); no existing approval or RLS changes.
--   * employees.department_id / position_id, filled from the Şöbə code or name and the current assignment.
-- pg_cron is optional: where it exists a daily job runs at 00:05 Baku (20:05 UTC); everywhere, opening the chart
-- and every change apply what is due. Safe to run twice.

DO $$
BEGIN
  IF to_regclass('public.org_changes') IS NULL OR to_regprocedure('public._org_end_employee(uuid, date)') IS NULL THEN
    RAISE EXCEPTION 'Run supabase/migrations/20270108100000_org_structure.sql (ORG-1) before 20270109100000_org_scope.sql';
  END IF;
END
$$;

-- ─── 1. Pending changes in the history ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.org_changes ADD COLUMN IF NOT EXISTS apply_error TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'org_changes' AND column_name = 'applied_at') THEN
    ALTER TABLE public.org_changes ADD COLUMN applied_at TIMESTAMPTZ;
    -- Every ORG-1 change was applied when it was saved, except that the employee card of a future appointment
    -- still has to follow on its date.
    ALTER TABLE public.org_changes DISABLE TRIGGER trg_org_changes_append_only;
    UPDATE public.org_changes SET applied_at = created_at
     WHERE effective_date <= CURRENT_DATE OR change_type NOT IN ('head_assign', 'employee_transfer', 'acting_assign');
    ALTER TABLE public.org_changes ENABLE TRIGGER trg_org_changes_append_only;
  END IF;
END
$$;
COMMENT ON COLUMN public.org_changes.applied_at IS 'ORG-2: when the change took effect; null = pending (a future date).';
COMMENT ON COLUMN public.org_changes.apply_error IS 'ORG-2: why a due change could not be applied (it is tried again).';
CREATE INDEX IF NOT EXISTS idx_org_changes_pending ON public.org_changes (effective_date) WHERE applied_at IS NULL;

ALTER TABLE public.org_changes DROP CONSTRAINT IF EXISTS org_changes_change_type_check;
ALTER TABLE public.org_changes ADD CONSTRAINT org_changes_change_type_check CHECK (change_type IN (
  'initial', 'new_unit', 'rename_move', 'merge', 'close', 'head_assign',
  'position_change', 'employee_transfer', 'acting_assign', 'cancel'));

-- The history is never edited or removed; a pending row is marked applied once (its result or its error).
CREATE OR REPLACE FUNCTION public._org_changes_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.applied_at IS NULL
     AND NEW.id = OLD.id AND NEW.change_type = OLD.change_type AND NEW.effective_date = OLD.effective_date
     AND NEW.department_id IS NOT DISTINCT FROM OLD.department_id AND NEW.basis IS NOT DISTINCT FROM OLD.basis
     AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by AND NEW.created_at = OLD.created_at
     AND (NEW.payload - 'result') = (OLD.payload - 'result') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%', 'orgChart.errors.historyReadOnly' USING ERRCODE = '42501';
END;
$$;

-- ─── 2. The employee link ──────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS position_id UUID REFERENCES public.org_positions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_employees_department_id ON public.employees (department_id);
CREATE INDEX IF NOT EXISTS idx_employees_position_id ON public.employees (position_id);
COMMENT ON COLUMN public.employees.department_id IS 'ORG-2: the unit (Şöbə) of the employee; the text column department stays for old screens.';
COMMENT ON COLUMN public.employees.position_id IS 'ORG-2: the position held today (org_assignments is the source of truth).';

DO $$
DECLARE
  v_assigned INT;
  v_code INT;
  v_name INT;
  v_left INT;
BEGIN
  -- The current assignment first, then the Şöbə code, then the Şöbə name (only when one unit has it).
  WITH cur AS (
    SELECT DISTINCT ON (a.employee_id) a.employee_id, a.position_id, p.department_id
      FROM public.org_assignments a JOIN public.org_positions p ON p.id = a.position_id
     WHERE NOT a.is_acting AND a.start_date <= CURRENT_DATE AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
     ORDER BY a.employee_id, a.start_date DESC
  )
  UPDATE public.employees e SET position_id = cur.position_id, department_id = cur.department_id
    FROM cur WHERE cur.employee_id = e.id AND e.position_id IS NULL;
  GET DIAGNOSTICS v_assigned = ROW_COUNT;

  UPDATE public.employees e SET department_id = d.id
    FROM public.employee_departments d
   WHERE e.department_id IS NULL AND lower(d.code) = lower(btrim(e.department));
  GET DIAGNOSTICS v_code = ROW_COUNT;

  UPDATE public.employees e SET department_id = d.id
    FROM public.employee_departments d
   WHERE e.department_id IS NULL AND lower(btrim(d.name)) = lower(btrim(e.department))
     AND (SELECT count(*) FROM public.employee_departments x WHERE lower(btrim(x.name)) = lower(btrim(e.department))) = 1;
  GET DIAGNOSTICS v_name = ROW_COUNT;

  SELECT count(*) INTO v_left FROM public.employees WHERE department_id IS NULL;
  RAISE NOTICE 'ORG-2 employee link: % from assignments, % by Şöbə code, % by Şöbə name, % without a unit',
    v_assigned, v_code, v_name, v_left;
END
$$;

-- ─── 3. Applying a change (ORG-1 body, now also for pending rows) ──────────────────────────────────────────────
-- Ends the employee's (non-acting) assignments that are open on p_from; refuses when one starts later.
-- ORG-2: each ended row keeps its old end date (old_end), so a cancelled future change can give it back.
CREATE OR REPLACE FUNCTION public._org_end_employee(p_employee UUID, p_from DATE)
 RETURNS JSONB
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_ended JSONB;
BEGIN
  IF EXISTS (SELECT 1 FROM public.org_assignments
              WHERE employee_id = p_employee AND NOT is_acting AND start_date >= p_from) THEN
    RAISE EXCEPTION '%', 'orgChart.errors.laterChangeExists' USING ERRCODE = '22023';
  END IF;
  WITH prev AS (
    SELECT id, position_id, end_date FROM public.org_assignments
     WHERE employee_id = p_employee AND NOT is_acting
       AND start_date < p_from AND (end_date IS NULL OR end_date >= p_from)
  ), ended AS (
    UPDATE public.org_assignments a SET end_date = p_from - 1 FROM prev WHERE a.id = prev.id RETURNING a.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assignment_id', prev.id, 'position_id', prev.position_id, 'old_end', prev.end_date)), '[]'::jsonb)
    INTO v_ended FROM prev WHERE prev.id IN (SELECT id FROM ended);
  RETURN v_ended;
END;
$$;

CREATE OR REPLACE FUNCTION public._org_run_change(
  p_type TEXT,
  p_effective_date DATE,
  p_payload JSONB,
  p_basis TEXT,
  p_actor UUID,
  p_change_id UUID DEFAULT NULL
)
 RETURNS JSONB
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_actor UUID := COALESCE(auth.uid(), p_actor);
  v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
  v_dept public.employee_departments;
  v_target public.employee_departments;
  v_pos public.org_positions;
  v_dept_id UUID;
  v_pos_id UUID;
  v_emp UUID;
  v_name TEXT;
  v_code TEXT;
  v_title TEXT;
  v_count INT;
  v_end DATE;
  v_today BOOLEAN := p_effective_date <= CURRENT_DATE;
  v_record JSONB := '{}'::jsonb;
  v_change_id UUID;
  v_new UUID;
  v_applied TIMESTAMPTZ;
BEGIN
  -- No permission check here: org_apply_change and org_apply_due_changes call it after theirs.
  IF p_effective_date IS NULL THEN
    RAISE EXCEPTION '%', 'orgChart.errors.dateRequired' USING ERRCODE = '22023';
  END IF;

  IF p_type IN ('rename_move', 'merge', 'close', 'head_assign', 'acting_assign', 'position_change') THEN
    v_dept_id := NULLIF(v_payload->>'department_id', '')::uuid;
    SELECT * INTO v_dept FROM public.employee_departments WHERE id = v_dept_id FOR UPDATE;
    IF v_dept.id IS NULL THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitRequired' USING ERRCODE = '22023';
    END IF;
    IF v_dept.closed_on IS NOT NULL AND v_dept.closed_on <= p_effective_date THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitClosed' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_type = 'new_unit' THEN
    v_name := btrim(COALESCE(v_payload->>'name', ''));
    IF v_name = '' THEN
      RAISE EXCEPTION '%', 'orgChart.errors.nameRequired' USING ERRCODE = '22023';
    END IF;
    v_code := lower(regexp_replace(COALESCE(NULLIF(v_payload->>'code', ''), 'unit'), '[^a-z0-9_]+', '_', 'gi'));
    v_code := btrim(v_code, '_');
    IF v_code = '' THEN v_code := 'unit'; END IF;
    IF EXISTS (SELECT 1 FROM public.employee_departments WHERE code = v_code) THEN
      v_code := v_code || '_' || substr(md5(gen_random_uuid()::text), 1, 6);
    END IF;
    INSERT INTO public.employee_departments (code, name, sort_order, is_active, parent_id, default_warehouse_id)
    VALUES (v_code, v_name,
            COALESCE((SELECT max(sort_order) FROM public.employee_departments), 0) + 10, TRUE,
            NULLIF(v_payload->>'parent_id', '')::uuid, NULLIF(v_payload->>'default_warehouse_id', '')::uuid)
    RETURNING id INTO v_dept_id;
    v_pos_id := public._org_head_position(v_dept_id, v_payload->>'head_title');
    v_record := jsonb_build_object('name', v_name, 'code', v_code, 'parent_id', v_payload->'parent_id',
                                   'default_warehouse_id', v_payload->'default_warehouse_id', 'head_position_id', v_pos_id);

  ELSIF p_type = 'rename_move' THEN
    v_record := jsonb_build_object('before', jsonb_build_object(
      'name', v_dept.name, 'parent_id', v_dept.parent_id, 'default_warehouse_id', v_dept.default_warehouse_id));
    v_name := CASE WHEN v_payload ? 'name' THEN btrim(COALESCE(v_payload->>'name', '')) ELSE v_dept.name END;
    IF v_name = '' THEN
      RAISE EXCEPTION '%', 'orgChart.errors.nameRequired' USING ERRCODE = '22023';
    END IF;
    UPDATE public.employee_departments
       SET name = v_name,
           parent_id = CASE WHEN v_payload ? 'parent_id' THEN NULLIF(v_payload->>'parent_id', '')::uuid ELSE parent_id END,
           default_warehouse_id = CASE WHEN v_payload ? 'default_warehouse_id'
                                       THEN NULLIF(v_payload->>'default_warehouse_id', '')::uuid ELSE default_warehouse_id END,
           updated_at = NOW()
     WHERE id = v_dept.id
     RETURNING * INTO v_target;
    v_record := v_record || jsonb_build_object('after', jsonb_build_object(
      'name', v_target.name, 'parent_id', v_target.parent_id, 'default_warehouse_id', v_target.default_warehouse_id));

  ELSIF p_type = 'merge' THEN
    SELECT * INTO v_target FROM public.employee_departments WHERE id = NULLIF(v_payload->>'target_id', '')::uuid FOR UPDATE;
    IF v_target.id IS NULL OR v_target.id = v_dept.id THEN
      RAISE EXCEPTION '%', 'orgChart.errors.targetRequired' USING ERRCODE = '22023';
    END IF;
    IF v_target.closed_on IS NOT NULL AND v_target.closed_on <= p_effective_date THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitClosed' USING ERRCODE = '22023';
    END IF;
    -- The units under it and its positions (with their people) move to the target; its head position closes.
    WITH moved AS (
      UPDATE public.employee_departments SET parent_id = v_target.id, updated_at = NOW()
       WHERE parent_id = v_dept.id AND id <> v_target.id RETURNING id
    ) SELECT COALESCE(jsonb_agg(id), '[]'::jsonb) INTO v_record FROM moved;
    v_record := jsonb_build_object('target_id', v_target.id, 'units_moved', v_record);
    WITH moved AS (
      UPDATE public.org_positions SET department_id = v_target.id, updated_at = NOW()
       WHERE department_id = v_dept.id AND NOT is_head RETURNING id
    ) SELECT v_record || jsonb_build_object('positions_moved', COALESCE(jsonb_agg(id), '[]'::jsonb)) INTO v_record FROM moved;
    UPDATE public.org_assignments a SET end_date = p_effective_date - 1
      FROM public.org_positions p
     WHERE p.id = a.position_id AND p.department_id = v_dept.id AND p.is_head
       AND a.start_date < p_effective_date AND (a.end_date IS NULL OR a.end_date >= p_effective_date);
    UPDATE public.org_positions SET is_active = FALSE, updated_at = NOW() WHERE department_id = v_dept.id AND is_head;
    UPDATE public.employee_departments
       SET closed_on = p_effective_date, is_active = CASE WHEN v_today THEN FALSE ELSE is_active END, updated_at = NOW()
     WHERE id = v_dept.id;
    IF v_today THEN
      UPDATE public.employees SET department = v_target.code, department_id = v_target.id
       WHERE department_id = v_dept.id OR (department_id IS NULL AND department = v_dept.code);
    END IF;

  ELSIF p_type = 'close' THEN
    IF EXISTS (SELECT 1 FROM public.employee_departments
                WHERE parent_id = v_dept.id AND (closed_on IS NULL OR closed_on > p_effective_date)) THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitHasUnits' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.org_assignments a JOIN public.org_positions p ON p.id = a.position_id
                WHERE p.department_id = v_dept.id AND (a.end_date IS NULL OR a.end_date >= p_effective_date)) THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitHasPeople' USING ERRCODE = '22023';
    END IF;
    UPDATE public.org_positions SET is_active = FALSE, updated_at = NOW() WHERE department_id = v_dept.id;
    UPDATE public.employee_departments
       SET closed_on = p_effective_date, is_active = CASE WHEN v_today THEN FALSE ELSE is_active END, updated_at = NOW()
     WHERE id = v_dept.id;

  ELSIF p_type IN ('head_assign', 'employee_transfer') THEN
    v_emp := NULLIF(v_payload->>'employee_id', '')::uuid;
    IF v_emp IS NULL OR NOT EXISTS (SELECT 1 FROM public.employees WHERE id = v_emp) THEN
      RAISE EXCEPTION '%', 'orgChart.errors.employeeRequired' USING ERRCODE = '22023';
    END IF;
    IF p_type = 'head_assign' THEN
      v_pos_id := public._org_head_position(v_dept.id);
      -- The holder until now steps down the day before.
      IF EXISTS (SELECT 1 FROM public.org_assignments
                  WHERE position_id = v_pos_id AND NOT is_acting AND start_date >= p_effective_date) THEN
        RAISE EXCEPTION '%', 'orgChart.errors.laterChangeExists' USING ERRCODE = '22023';
      END IF;
      -- ORG-2: the old end date is kept, so a cancelled future appointment gives it back.
      WITH prev AS (
        SELECT id, employee_id, end_date FROM public.org_assignments
         WHERE position_id = v_pos_id AND NOT is_acting AND employee_id <> v_emp
           AND start_date < p_effective_date AND (end_date IS NULL OR end_date >= p_effective_date)
      ), ended AS (
        UPDATE public.org_assignments a SET end_date = p_effective_date - 1 FROM prev WHERE a.id = prev.id RETURNING a.id
      ) SELECT jsonb_build_object(
          'previous_holders', COALESCE(jsonb_agg(prev.employee_id), '[]'::jsonb),
          'previous', COALESCE(jsonb_agg(jsonb_build_object('assignment_id', prev.id, 'old_end', prev.end_date)), '[]'::jsonb))
          INTO v_record FROM prev WHERE prev.id IN (SELECT id FROM ended);
    ELSE
      v_pos_id := NULLIF(v_payload->>'position_id', '')::uuid;
    END IF;
    SELECT * INTO v_pos FROM public.org_positions WHERE id = v_pos_id AND is_active FOR UPDATE;
    IF v_pos.id IS NULL THEN
      RAISE EXCEPTION '%', 'orgChart.errors.positionRequired' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_target FROM public.employee_departments WHERE id = v_pos.department_id;
    IF v_target.closed_on IS NOT NULL AND v_target.closed_on <= p_effective_date THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitClosed' USING ERRCODE = '22023';
    END IF;
    v_record := v_record || jsonb_build_object('ended', public._org_end_employee(v_emp, p_effective_date));
    SELECT count(*) INTO v_count FROM public.org_assignments
     WHERE position_id = v_pos.id AND NOT is_acting
       AND start_date <= p_effective_date AND (end_date IS NULL OR end_date >= p_effective_date);
    IF v_count >= v_pos.headcount THEN
      RAISE EXCEPTION '%', 'orgChart.errors.positionFull' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.org_assignments (position_id, employee_id, start_date, is_acting, basis, created_by)
    VALUES (v_pos.id, v_emp, p_effective_date, FALSE, p_basis, v_actor)
    RETURNING id INTO v_new;
    IF v_today THEN
      UPDATE public.employees
         SET department = v_target.code, department_id = v_target.id, position = v_pos.title, position_id = v_pos.id
       WHERE id = v_emp;
    END IF;
    v_dept_id := v_target.id;
    v_record := v_record || jsonb_build_object('employee_id', v_emp, 'position_id', v_pos.id, 'position_title', v_pos.title,
                                               'assignment_id', v_new);

  ELSIF p_type = 'acting_assign' THEN
    v_emp := NULLIF(v_payload->>'employee_id', '')::uuid;
    IF v_emp IS NULL OR NOT EXISTS (SELECT 1 FROM public.employees WHERE id = v_emp) THEN
      RAISE EXCEPTION '%', 'orgChart.errors.employeeRequired' USING ERRCODE = '22023';
    END IF;
    v_end := NULLIF(v_payload->>'end_date', '')::date;
    IF v_end IS NULL OR v_end < p_effective_date THEN
      RAISE EXCEPTION '%', 'orgChart.errors.endDateRequired' USING ERRCODE = '22023';
    END IF;
    v_pos_id := public._org_head_position(v_dept.id);
    IF EXISTS (SELECT 1 FROM public.org_assignments
                WHERE position_id = v_pos_id AND is_acting
                  AND start_date <= v_end AND (end_date IS NULL OR end_date >= p_effective_date)) THEN
      RAISE EXCEPTION '%', 'orgChart.errors.actingOverlaps' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.org_assignments (position_id, employee_id, start_date, end_date, is_acting, basis, created_by)
    VALUES (v_pos_id, v_emp, p_effective_date, v_end, TRUE, p_basis, v_actor)
    RETURNING id INTO v_new;
    v_record := jsonb_build_object('employee_id', v_emp, 'position_id', v_pos_id, 'end_date', v_end, 'assignment_id', v_new);

  ELSIF p_type = 'position_change' THEN
    v_pos_id := NULLIF(v_payload->>'position_id', '')::uuid;
    v_title := btrim(COALESCE(v_payload->>'title', ''));
    v_count := NULLIF(v_payload->>'headcount', '')::int;
    IF v_count IS NOT NULL AND v_count < 0 THEN
      RAISE EXCEPTION '%', 'orgChart.errors.headcountInvalid' USING ERRCODE = '22023';
    END IF;
    IF v_pos_id IS NULL THEN
      IF v_title = '' THEN
        RAISE EXCEPTION '%', 'orgChart.errors.titleRequired' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.org_positions (department_id, title, headcount, sort_order)
      VALUES (v_dept.id, v_title, COALESCE(v_count, 1),
              COALESCE((SELECT max(sort_order) FROM public.org_positions WHERE department_id = v_dept.id), 0) + 10)
      RETURNING id INTO v_pos_id;
      v_record := jsonb_build_object('position_id', v_pos_id, 'created', TRUE, 'after', jsonb_build_object('title', v_title, 'headcount', COALESCE(v_count, 1)));
    ELSE
      SELECT * INTO v_pos FROM public.org_positions WHERE id = v_pos_id AND department_id = v_dept.id FOR UPDATE;
      IF v_pos.id IS NULL THEN
        RAISE EXCEPTION '%', 'orgChart.errors.positionRequired' USING ERRCODE = '22023';
      END IF;
      IF v_pos.is_head AND v_count IS NOT NULL AND v_count <> 1 THEN
        RAISE EXCEPTION '%', 'orgChart.errors.headcountHead' USING ERRCODE = '22023';
      END IF;
      IF (v_payload->>'is_active') = 'false' THEN
        IF v_pos.is_head THEN
          RAISE EXCEPTION '%', 'orgChart.errors.headcountHead' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM public.org_assignments
                    WHERE position_id = v_pos.id AND (end_date IS NULL OR end_date >= p_effective_date)) THEN
          RAISE EXCEPTION '%', 'orgChart.errors.positionHasPeople' USING ERRCODE = '22023';
        END IF;
      END IF;
      IF v_count IS NOT NULL THEN
        IF (SELECT count(*) FROM public.org_assignments
             WHERE position_id = v_pos.id AND NOT is_acting
               AND start_date <= p_effective_date AND (end_date IS NULL OR end_date >= p_effective_date)) > v_count THEN
          RAISE EXCEPTION '%', 'orgChart.errors.headcountBelowFilled' USING ERRCODE = '22023';
        END IF;
      END IF;
      v_record := jsonb_build_object('position_id', v_pos.id,
        'before', jsonb_build_object('title', v_pos.title, 'headcount', v_pos.headcount, 'is_active', v_pos.is_active));
      UPDATE public.org_positions
         SET title = CASE WHEN v_title <> '' THEN v_title ELSE title END,
             headcount = COALESCE(v_count, headcount),
             is_active = CASE WHEN (v_payload->>'is_active') = 'false' THEN FALSE ELSE is_active END,
             updated_at = NOW()
       WHERE id = v_pos.id
       RETURNING * INTO v_pos;
      v_record := v_record || jsonb_build_object('after', jsonb_build_object('title', v_pos.title, 'headcount', v_pos.headcount, 'is_active', v_pos.is_active));
    END IF;

  ELSE
    RAISE EXCEPTION '%', 'orgChart.errors.unknownType' USING ERRCODE = '22023';
  END IF;

  IF p_change_id IS NOT NULL THEN
    -- A pending change reached its date (org_apply_due_changes): its row gets the result, once.
    UPDATE public.org_changes
       SET payload = payload || jsonb_build_object('result', v_record), applied_at = NOW(), apply_error = NULL
     WHERE id = p_change_id;
    v_change_id := p_change_id;
  ELSE
    -- A future appointment is already in the assignments; the employee card follows on its date.
    v_applied := CASE WHEN p_type IN ('head_assign', 'employee_transfer', 'acting_assign') AND NOT v_today THEN NULL ELSE NOW() END;
    INSERT INTO public.org_changes (change_type, effective_date, department_id, payload, basis, created_by, applied_at)
    VALUES (p_type, p_effective_date, COALESCE(v_dept_id, v_dept.id), v_payload || jsonb_build_object('result', v_record),
            NULLIF(btrim(COALESCE(p_basis, '')), ''), v_actor, v_applied)
    RETURNING id INTO v_change_id;
  END IF;

  RETURN jsonb_build_object('change_id', v_change_id, 'department_id', COALESCE(v_dept_id, v_dept.id), 'result', v_record);
END;
$$;

-- Applies every pending change whose date has come (oldest first); a change that fails keeps its error and is
-- tried again next time. Returns how many were applied. Idempotent.
CREATE OR REPLACE FUNCTION public.org_apply_due_changes()
 RETURNS INT
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  r public.org_changes;
  v_pos public.org_positions;
  v_dept public.employee_departments;
  v_emp UUID;
  v_n INT := 0;
BEGIN
  FOR r IN
    SELECT c.* FROM public.org_changes c
     WHERE c.applied_at IS NULL AND c.effective_date <= CURRENT_DATE AND c.change_type <> 'cancel'
       AND NOT EXISTS (SELECT 1 FROM public.org_changes x
                        WHERE x.change_type = 'cancel' AND x.payload->>'change_id' = c.id::text)
     ORDER BY c.effective_date, c.created_at
  LOOP
    BEGIN
      IF r.change_type IN ('rename_move', 'merge', 'close', 'position_change') THEN
        PERFORM public._org_run_change(r.change_type, r.effective_date, r.payload, r.basis, r.created_by, r.id);
      ELSE
        IF r.change_type IN ('head_assign', 'employee_transfer') THEN
          v_emp := NULLIF(r.payload->>'employee_id', '')::uuid;
          SELECT * INTO v_pos FROM public.org_positions WHERE id = NULLIF(r.payload->'result'->>'position_id', '')::uuid;
          IF v_emp IS NOT NULL AND v_pos.id IS NOT NULL AND EXISTS (
               SELECT 1 FROM public.org_assignments
                WHERE employee_id = v_emp AND position_id = v_pos.id AND NOT is_acting
                  AND start_date <= CURRENT_DATE AND (end_date IS NULL OR end_date >= CURRENT_DATE)) THEN
            SELECT * INTO v_dept FROM public.employee_departments WHERE id = v_pos.department_id;
            UPDATE public.employees
               SET department = v_dept.code, department_id = v_dept.id, position = v_pos.title, position_id = v_pos.id
             WHERE id = v_emp;
          END IF;
        END IF;
        UPDATE public.org_changes SET applied_at = NOW(), apply_error = NULL WHERE id = r.id;
      END IF;
      v_n := v_n + 1;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.org_changes SET apply_error = SQLERRM WHERE id = r.id;
      RAISE WARNING 'org_apply_due_changes: % % not applied: %', r.change_type, r.id, SQLERRM;
    END;
  END LOOP;
  RETURN v_n;
END;
$$;

-- The one way the chart changes (can_manage_hr). ORG-2: applies what is due first; a future rename / move,
-- close, merge or ştat change is checked now and kept pending; 'cancel' cancels a pending change.
CREATE OR REPLACE FUNCTION public.org_apply_change(
  p_type TEXT,
  p_effective_date DATE,
  p_payload JSONB DEFAULT '{}'::jsonb,
  p_basis TEXT DEFAULT NULL,
  p_actor UUID DEFAULT NULL
)
 RETURNS JSONB
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_actor UUID := COALESCE(auth.uid(), p_actor);
  v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
  v_dept public.employee_departments;
  v_target public.employee_departments;
  v_pos public.org_positions;
  v_change public.org_changes;
  v_parent UUID;
  v_count INT;
  v_id UUID;
  v_assignment UUID;
BEGIN
  -- Service-role callers (server actions) have already authorised the user.
  IF auth.uid() IS NOT NULL AND NOT (public.user_is_admin() OR public.has_permission('can_manage_hr')) THEN
    RAISE EXCEPTION '%', 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_effective_date IS NULL THEN
    RAISE EXCEPTION '%', 'orgChart.errors.dateRequired' USING ERRCODE = '22023';
  END IF;
  PERFORM public.org_apply_due_changes();

  IF p_type = 'cancel' THEN
    SELECT * INTO v_change FROM public.org_changes WHERE id = NULLIF(v_payload->>'change_id', '')::uuid FOR UPDATE;
    IF v_change.id IS NULL OR v_change.applied_at IS NOT NULL OR v_change.change_type IN ('initial', 'new_unit', 'cancel') THEN
      RAISE EXCEPTION '%', 'orgChart.errors.notPending' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.org_changes WHERE change_type = 'cancel' AND payload->>'change_id' = v_change.id::text) THEN
      RAISE EXCEPTION '%', 'orgChart.errors.notPending' USING ERRCODE = '22023';
    END IF;
    IF v_change.change_type IN ('head_assign', 'employee_transfer', 'acting_assign') THEN
      -- The future assignment goes away and the assignments it ended get their old end date back.
      v_assignment := COALESCE(NULLIF(v_change.payload->'result'->>'assignment_id', '')::uuid, (
        SELECT a.id FROM public.org_assignments a
         WHERE a.employee_id = NULLIF(v_change.payload->>'employee_id', '')::uuid
           AND a.position_id = NULLIF(v_change.payload->'result'->>'position_id', '')::uuid
           AND a.start_date = v_change.effective_date AND a.is_acting = (v_change.change_type = 'acting_assign')
         ORDER BY a.created_at DESC LIMIT 1));
      DELETE FROM public.org_assignments WHERE id = v_assignment;
      UPDATE public.org_assignments a SET end_date = NULLIF(e->>'old_end', '')::date
        FROM jsonb_array_elements(COALESCE(v_change.payload->'result'->'ended', '[]'::jsonb)
                                  || COALESCE(v_change.payload->'result'->'previous', '[]'::jsonb)) e
       WHERE a.id = NULLIF(e->>'assignment_id', '')::uuid AND a.end_date = v_change.effective_date - 1;
    END IF;
    INSERT INTO public.org_changes (change_type, effective_date, department_id, payload, basis, created_by, applied_at)
    VALUES ('cancel', CURRENT_DATE, v_change.department_id,
            jsonb_build_object('change_id', v_change.id, 'cancelled_type', v_change.change_type,
                               'cancelled_date', v_change.effective_date, 'assignment_id', v_assignment),
            NULLIF(btrim(COALESCE(p_basis, '')), ''), v_actor, NOW())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('change_id', v_id, 'department_id', v_change.department_id,
                              'result', jsonb_build_object('cancelled', v_change.id));
  END IF;

  IF p_type IN ('rename_move', 'merge', 'close', 'position_change') AND p_effective_date > CURRENT_DATE THEN
    -- Checked now with what is known today, applied on its date (checked again then).
    SELECT * INTO v_dept FROM public.employee_departments WHERE id = NULLIF(v_payload->>'department_id', '')::uuid;
    IF v_dept.id IS NULL THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitRequired' USING ERRCODE = '22023';
    END IF;
    IF v_dept.closed_on IS NOT NULL AND v_dept.closed_on <= p_effective_date THEN
      RAISE EXCEPTION '%', 'orgChart.errors.unitClosed' USING ERRCODE = '22023';
    END IF;
    IF p_type = 'rename_move' THEN
      IF v_payload ? 'name' AND btrim(COALESCE(v_payload->>'name', '')) = '' THEN
        RAISE EXCEPTION '%', 'orgChart.errors.nameRequired' USING ERRCODE = '22023';
      END IF;
      v_parent := NULLIF(v_payload->>'parent_id', '')::uuid;
      IF v_parent IS NOT NULL AND (v_parent = v_dept.id OR v_parent IN (
           WITH RECURSIVE below AS (
             SELECT id FROM public.employee_departments WHERE parent_id = v_dept.id
             UNION SELECT d.id FROM public.employee_departments d JOIN below b ON d.parent_id = b.id)
           SELECT id FROM below)) THEN
        RAISE EXCEPTION '%', 'orgChart.errors.cycle' USING ERRCODE = '22023';
      END IF;
    ELSIF p_type = 'merge' THEN
      SELECT * INTO v_target FROM public.employee_departments WHERE id = NULLIF(v_payload->>'target_id', '')::uuid;
      IF v_target.id IS NULL OR v_target.id = v_dept.id THEN
        RAISE EXCEPTION '%', 'orgChart.errors.targetRequired' USING ERRCODE = '22023';
      END IF;
      IF v_target.closed_on IS NOT NULL AND v_target.closed_on <= p_effective_date THEN
        RAISE EXCEPTION '%', 'orgChart.errors.unitClosed' USING ERRCODE = '22023';
      END IF;
    ELSIF p_type = 'position_change' THEN
      v_count := NULLIF(v_payload->>'headcount', '')::int;
      IF v_count IS NOT NULL AND v_count < 0 THEN
        RAISE EXCEPTION '%', 'orgChart.errors.headcountInvalid' USING ERRCODE = '22023';
      END IF;
      IF NULLIF(v_payload->>'position_id', '') IS NULL THEN
        IF btrim(COALESCE(v_payload->>'title', '')) = '' THEN
          RAISE EXCEPTION '%', 'orgChart.errors.titleRequired' USING ERRCODE = '22023';
        END IF;
      ELSE
        SELECT * INTO v_pos FROM public.org_positions
         WHERE id = (v_payload->>'position_id')::uuid AND department_id = v_dept.id;
        IF v_pos.id IS NULL THEN
          RAISE EXCEPTION '%', 'orgChart.errors.positionRequired' USING ERRCODE = '22023';
        END IF;
        IF v_pos.is_head AND v_count IS NOT NULL AND v_count <> 1 THEN
          RAISE EXCEPTION '%', 'orgChart.errors.headcountHead' USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;
    INSERT INTO public.org_changes (change_type, effective_date, department_id, payload, basis, created_by, applied_at)
    VALUES (p_type, p_effective_date, v_dept.id, v_payload, NULLIF(btrim(COALESCE(p_basis, '')), ''), v_actor, NULL)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('change_id', v_id, 'department_id', v_dept.id, 'pending', TRUE);
  END IF;

  RETURN public._org_run_change(p_type, p_effective_date, v_payload, p_basis, v_actor, NULL);
END;
$$;

-- ─── 4. Scope of a unit head ───────────────────────────────────────────────────────────────────────────────────
-- The employee card of a user (profiles.employee_id). Others' cards only for HR and admins.
CREATE OR REPLACE FUNCTION public.org_user_employee(p_uid UUID DEFAULT auth.uid())
 RETURNS UUID
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT p.employee_id FROM public.profiles p
   WHERE p.id = p_uid
     AND (auth.uid() IS NULL OR p_uid = auth.uid() OR public.user_is_admin() OR public.has_permission('can_view_hr'));
$$;

-- The units the user heads on a date (holder of the head position, or the deputy within the deputy's dates),
-- with every unit under them, closed units left out.
CREATE OR REPLACE FUNCTION public.org_user_head_units(p_uid UUID DEFAULT auth.uid(), p_at DATE DEFAULT CURRENT_DATE)
 RETURNS SETOF UUID
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  WITH RECURSIVE me AS (
    SELECT public.org_user_employee(p_uid) AS employee_id
  ), heads AS (
    SELECT DISTINCT p.department_id AS id
      FROM me
      JOIN public.org_assignments a ON a.employee_id = me.employee_id
      JOIN public.org_positions p ON p.id = a.position_id AND p.is_head
     WHERE a.start_date <= COALESCE(p_at, CURRENT_DATE)
       AND (a.end_date IS NULL OR a.end_date >= COALESCE(p_at, CURRENT_DATE))
  ), tree AS (
    SELECT id FROM heads
    UNION
    SELECT d.id FROM public.employee_departments d JOIN tree t ON d.parent_id = t.id
  )
  SELECT t.id FROM tree t JOIN public.employee_departments d ON d.id = t.id
   WHERE d.closed_on IS NULL OR d.closed_on > COALESCE(p_at, CURRENT_DATE);
$$;

-- Does the user head this unit (or a unit above it) on the date?
CREATE OR REPLACE FUNCTION public.org_is_unit_head(p_uid UUID, p_unit UUID, p_at DATE DEFAULT CURRENT_DATE)
 RETURNS BOOLEAN
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT EXISTS (SELECT 1 FROM public.org_user_head_units(p_uid, p_at) u WHERE u = p_unit);
$$;

-- Who approves for an employee on a date: the head of the employee's unit; when the employee is that head (or the
-- head position is empty), the head of the unit above, and so on. Null at the top: the screen then asks the
-- director / an admin. For the employee, HR and admins.
CREATE OR REPLACE FUNCTION public.org_approver_for_employee(p_employee UUID, p_at DATE DEFAULT CURRENT_DATE)
 RETURNS UUID
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_at DATE := COALESCE(p_at, CURRENT_DATE);
  v_unit UUID;
  v_head UUID;
  v_depth INT := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT (public.user_is_admin() OR public.has_permission('can_view_hr')
                                     OR p_employee = public.org_user_employee(auth.uid())) THEN
    RETURN NULL;
  END IF;
  SELECT p.department_id INTO v_unit
    FROM public.org_assignments a JOIN public.org_positions p ON p.id = a.position_id
   WHERE a.employee_id = p_employee AND NOT a.is_acting
     AND a.start_date <= v_at AND (a.end_date IS NULL OR a.end_date >= v_at)
   ORDER BY a.start_date DESC
   LIMIT 1;
  IF v_unit IS NULL THEN
    SELECT department_id INTO v_unit FROM public.employees WHERE id = p_employee;
  END IF;
  WHILE v_unit IS NOT NULL AND v_depth < 100 LOOP
    v_head := public.org_unit_head(v_unit, v_at);
    IF v_head IS NOT NULL AND v_head <> p_employee THEN
      RETURN v_head;
    END IF;
    SELECT parent_id INTO v_unit FROM public.employee_departments WHERE id = v_unit;
    v_depth := v_depth + 1;
  END LOOP;
  RETURN NULL;
END;
$$;

-- ─── 5. Grants ─────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE EXECUTE ON FUNCTION public._org_end_employee(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._org_end_employee(UUID, DATE) TO service_role;
REVOKE EXECUTE ON FUNCTION public._org_run_change(TEXT, DATE, JSONB, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._org_run_change(TEXT, DATE, JSONB, TEXT, UUID, UUID) TO service_role;
REVOKE EXECUTE ON FUNCTION public.org_apply_due_changes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_apply_due_changes() TO service_role;
REVOKE EXECUTE ON FUNCTION public.org_apply_change(TEXT, DATE, JSONB, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_apply_change(TEXT, DATE, JSONB, TEXT, UUID) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.org_user_employee(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_user_employee(UUID) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.org_user_head_units(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_user_head_units(UUID, DATE) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.org_is_unit_head(UUID, UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_is_unit_head(UUID, UUID, DATE) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.org_approver_for_employee(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_approver_for_employee(UUID, DATE) TO authenticated, service_role;

-- ─── 6. The daily job (only where pg_cron exists) ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'pg_cron is not installed: due org changes apply when the chart is opened or changed. After enabling pg_cron, run this file again.';
    RETURN;
  END IF;
  EXECUTE $q$SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'org-apply-due'$q$;
  EXECUTE format('SELECT cron.schedule(%L, %L, %L)', 'org-apply-due', '5 20 * * *', 'SELECT public.org_apply_due_changes()');
END
$$;

SELECT public.org_apply_due_changes();

NOTIFY pgrst, 'reload schema';
