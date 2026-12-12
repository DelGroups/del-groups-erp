-- ORG-1: the organisation chart (HR › Təşkilati struktur).
--   * employee_departments (Şöbə, the cost centre) are the units of the chart: one list. New columns parent_id
--     (unlimited nesting, no cycles), default_warehouse_id and closed_on.
--   * org_positions: the ştat table of a unit (title, headcount). One active head position per unit (is_head):
--     the head is whoever holds that position, so access follows the person.
--   * org_assignments: who holds a position from / to a date; is_acting = the deputy while the head is away.
--   * org_changes: every change, with its effective date (the future is allowed) and basis; append only.
--   * org_unit_head(unit, date): the acting deputy on that date, else the holder of the head position.
--   * org_apply_change(type, date, payload, basis, actor): the one way the chart changes; can_manage_hr.
-- Existing rows are not changed: one empty "Rəhbər" head position per active unit and one 'initial' change are
-- added. Safe to run twice.

ALTER TABLE public.employee_departments ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL;
ALTER TABLE public.employee_departments ADD COLUMN IF NOT EXISTS default_warehouse_id UUID REFERENCES public.warehouses(id) ON DELETE SET NULL;
ALTER TABLE public.employee_departments ADD COLUMN IF NOT EXISTS closed_on DATE;
CREATE INDEX IF NOT EXISTS idx_employee_departments_parent ON public.employee_departments (parent_id);
COMMENT ON COLUMN public.employee_departments.parent_id IS 'ORG-1: the unit above this one in the organisation chart (null: top level).';
COMMENT ON COLUMN public.employee_departments.closed_on IS 'ORG-1: the unit is closed (or merged into another) from this date.';

-- A unit can never end up under itself.
CREATE OR REPLACE FUNCTION public._org_unit_no_cycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $$
DECLARE
  v_at UUID := NEW.parent_id;
  v_depth INT := 0;
BEGIN
  WHILE v_at IS NOT NULL LOOP
    IF v_at = NEW.id THEN
      RAISE EXCEPTION '%', 'orgChart.errors.cycle' USING ERRCODE = '22023';
    END IF;
    v_depth := v_depth + 1;
    IF v_depth > 1000 THEN
      RAISE EXCEPTION '%', 'orgChart.errors.cycle' USING ERRCODE = '22023';
    END IF;
    SELECT parent_id INTO v_at FROM public.employee_departments WHERE id = v_at;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_org_unit_no_cycle ON public.employee_departments;
CREATE TRIGGER trg_org_unit_no_cycle
  BEFORE INSERT OR UPDATE OF parent_id ON public.employee_departments
  FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL)
  EXECUTE FUNCTION public._org_unit_no_cycle();

CREATE TABLE IF NOT EXISTS public.org_positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id UUID NOT NULL REFERENCES public.employee_departments(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (btrim(title) <> ''),
  is_head BOOLEAN NOT NULL DEFAULT FALSE,
  headcount INT NOT NULL DEFAULT 1 CHECK (headcount >= 0),
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_org_positions_department ON public.org_positions (department_id, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS org_positions_one_head ON public.org_positions (department_id) WHERE is_head AND is_active;

CREATE TABLE IF NOT EXISTS public.org_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  position_id UUID NOT NULL REFERENCES public.org_positions(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE,
  is_acting BOOLEAN NOT NULL DEFAULT FALSE,
  basis TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID,
  CONSTRAINT org_assignments_dates CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_org_assignments_position ON public.org_assignments (position_id, start_date);
CREATE INDEX IF NOT EXISTS idx_org_assignments_employee ON public.org_assignments (employee_id, start_date);

CREATE TABLE IF NOT EXISTS public.org_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  change_type TEXT NOT NULL CHECK (change_type IN (
    'initial', 'new_unit', 'rename_move', 'merge', 'close', 'head_assign',
    'position_change', 'employee_transfer', 'acting_assign')),
  effective_date DATE NOT NULL,
  department_id UUID REFERENCES public.employee_departments(id) ON DELETE SET NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  basis TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_org_changes_effective ON public.org_changes (effective_date DESC, created_at DESC);

-- The history is never edited or removed.
CREATE OR REPLACE FUNCTION public._org_changes_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $$
BEGIN
  RAISE EXCEPTION '%', 'orgChart.errors.historyReadOnly' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_org_changes_append_only ON public.org_changes;
CREATE TRIGGER trg_org_changes_append_only
  BEFORE UPDATE OR DELETE ON public.org_changes
  FOR EACH ROW EXECUTE FUNCTION public._org_changes_append_only();

ALTER TABLE public.org_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_changes ENABLE ROW LEVEL SECURITY;
SELECT public._apply_table_rls('org_positions', 'can_view_hr', 'can_manage_hr', 'can_manage_hr', 'can_manage_hr');
SELECT public._apply_table_rls('org_assignments', 'can_view_hr', 'can_manage_hr', 'can_manage_hr', 'can_manage_hr');
SELECT public._apply_table_rls('org_changes', 'can_view_hr', 'can_manage_hr', 'can_manage_hr', 'can_manage_hr');

-- The head of a unit on a date: the acting deputy first, else the holder of the head position. Null: vacant.
CREATE OR REPLACE FUNCTION public.org_unit_head(p_department UUID, p_at DATE DEFAULT CURRENT_DATE)
 RETURNS UUID
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT a.employee_id
    FROM public.org_assignments a
    JOIN public.org_positions p ON p.id = a.position_id
   WHERE p.department_id = p_department
     AND p.is_head
     AND a.start_date <= COALESCE(p_at, CURRENT_DATE)
     AND (a.end_date IS NULL OR a.end_date >= COALESCE(p_at, CURRENT_DATE))
   ORDER BY a.is_acting DESC, a.start_date DESC, a.created_at DESC
   LIMIT 1;
$$;

-- The unit's active head position, made on demand (units created before ORG-1 or by the Şöbə list).
CREATE OR REPLACE FUNCTION public._org_head_position(p_department UUID, p_title TEXT DEFAULT NULL)
 RETURNS UUID
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_id UUID;
BEGIN
  SELECT id INTO v_id FROM public.org_positions WHERE department_id = p_department AND is_head AND is_active;
  IF v_id IS NULL THEN
    INSERT INTO public.org_positions (department_id, title, is_head, headcount, sort_order)
    VALUES (p_department, COALESCE(NULLIF(btrim(p_title), ''), 'Rəhbər'), TRUE, 1, 0)
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$$;

-- Ends the employee's (non-acting) assignments that are open on p_from; refuses when one starts later.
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
  WITH ended AS (
    UPDATE public.org_assignments
       SET end_date = p_from - 1
     WHERE employee_id = p_employee AND NOT is_acting
       AND start_date < p_from AND (end_date IS NULL OR end_date >= p_from)
    RETURNING id, position_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assignment_id', id, 'position_id', position_id)), '[]'::jsonb)
    INTO v_ended FROM ended;
  RETURN v_ended;
END;
$$;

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
BEGIN
  -- Service-role callers (server actions) have already authorised the user.
  IF auth.uid() IS NOT NULL AND NOT (public.user_is_admin() OR public.has_permission('can_manage_hr')) THEN
    RAISE EXCEPTION '%', 'forbidden' USING ERRCODE = '42501';
  END IF;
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
      UPDATE public.employees SET department = v_target.code WHERE department = v_dept.code;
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
      WITH ended AS (
        UPDATE public.org_assignments SET end_date = p_effective_date - 1
         WHERE position_id = v_pos_id AND NOT is_acting AND employee_id <> v_emp
           AND start_date < p_effective_date AND (end_date IS NULL OR end_date >= p_effective_date)
        RETURNING employee_id
      ) SELECT jsonb_build_object('previous_holders', COALESCE(jsonb_agg(employee_id), '[]'::jsonb)) INTO v_record FROM ended;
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
    VALUES (v_pos.id, v_emp, p_effective_date, FALSE, p_basis, v_actor);
    IF v_today THEN
      UPDATE public.employees SET department = v_target.code, position = v_pos.title WHERE id = v_emp;
    END IF;
    v_dept_id := v_target.id;
    v_record := v_record || jsonb_build_object('employee_id', v_emp, 'position_id', v_pos.id, 'position_title', v_pos.title);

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
    VALUES (v_pos_id, v_emp, p_effective_date, v_end, TRUE, p_basis, v_actor);
    v_record := jsonb_build_object('employee_id', v_emp, 'position_id', v_pos_id, 'end_date', v_end);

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

  INSERT INTO public.org_changes (change_type, effective_date, department_id, payload, basis, created_by)
  VALUES (p_type, p_effective_date, COALESCE(v_dept_id, v_dept.id), v_payload || jsonb_build_object('result', v_record),
          NULLIF(btrim(COALESCE(p_basis, '')), ''), v_actor)
  RETURNING id INTO v_change_id;

  RETURN jsonb_build_object('change_id', v_change_id, 'department_id', COALESCE(v_dept_id, v_dept.id), 'result', v_record);
END;
$$;

REVOKE EXECUTE ON FUNCTION public._org_unit_no_cycle() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public._org_changes_append_only() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.org_unit_head(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_unit_head(UUID, DATE) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public._org_head_position(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._org_head_position(UUID, TEXT) TO service_role;
REVOKE EXECUTE ON FUNCTION public._org_end_employee(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._org_end_employee(UUID, DATE) TO service_role;
REVOKE EXECUTE ON FUNCTION public.org_apply_change(TEXT, DATE, JSONB, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_apply_change(TEXT, DATE, JSONB, TEXT, UUID) TO authenticated, service_role;

-- Seed: an empty head position in every active unit, and the start of the history. Idempotent.
INSERT INTO public.org_positions (department_id, title, is_head, headcount, sort_order)
SELECT d.id, 'Rəhbər', TRUE, 1, 0
  FROM public.employee_departments d
 WHERE d.is_active
   AND NOT EXISTS (SELECT 1 FROM public.org_positions p WHERE p.department_id = d.id AND p.is_head AND p.is_active);

INSERT INTO public.org_changes (change_type, effective_date, payload)
SELECT 'initial', CURRENT_DATE,
       jsonb_build_object('units', (SELECT count(*) FROM public.employee_departments WHERE is_active))
 WHERE NOT EXISTS (SELECT 1 FROM public.org_changes WHERE change_type = 'initial');

NOTIFY pgrst, 'reload schema';
