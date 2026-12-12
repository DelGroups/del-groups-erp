-- B1 (BUDGET): the yearly budget cycle. Finance opens a cycle for a year with a deadline; every org unit (Şöbə,
-- employee_departments) gets one request; the unit head (org chart, org_user_head_units) fills a grid of P&L accounts
-- × 12 months next to last year's actuals of the unit (journal lines with that Şöbə, the CC-3 P&L sections) and sends it;
-- the CEO (admin or can_approve_budget) approves it, cuts amounts (the original is kept) or returns it with a reason.
-- Every action is written to budget_request_history. Versions are stored (v1 now; B4 adds revisions). Monthly control
-- settings per account (display / warn / block, monthly / yearly) are stored here and enforced in B3.
--
-- Rights:
-- * finance (_budget_can_manage: admin or can_manage_finance): opens cycles, moves their status, edits any request,
--   control settings, revenue targets on/off per request;
-- * CEO (_budget_can_approve: admin or can_approve_budget): sees every request, approves, cuts, returns;
-- * unit head: sees and edits only the requests of the units they head (and the units under them).
-- Tables are read through RLS with those rules and written only by the SECURITY DEFINER functions below.
-- No automatic carry-over from the previous year.

-- ─── 1. Tables ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.budget_cycles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_year INTEGER NOT NULL UNIQUE CHECK (fiscal_year BETWEEN 2000 AND 2200),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'collecting', 'review', 'approved', 'locked')),
  request_deadline DATE,
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status_changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.budget_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id UUID NOT NULL REFERENCES public.budget_cycles(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL CHECK (version_no >= 1),
  label TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'superseded')),
  is_current BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  UNIQUE (cycle_id, version_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS budget_versions_current_idx ON public.budget_versions (cycle_id) WHERE is_current;

CREATE TABLE IF NOT EXISTS public.budget_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id UUID NOT NULL REFERENCES public.budget_cycles(id) ON DELETE CASCADE,
  version_id UUID NOT NULL REFERENCES public.budget_versions(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES public.employee_departments(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'returned', 'approved')),
  revenue_targets BOOLEAN NOT NULL DEFAULT false,
  return_reason TEXT,
  submitted_at TIMESTAMPTZ,
  submitted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  decided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  UNIQUE (version_id, department_id)
);
CREATE INDEX IF NOT EXISTS budget_requests_cycle_idx ON public.budget_requests (cycle_id);

CREATE TABLE IF NOT EXISTS public.budget_request_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.budget_requests(id) ON DELETE CASCADE,
  coa_id UUID NOT NULL REFERENCES public.chart_of_accounts(id),
  section TEXT NOT NULL CHECK (section IN ('revenue', 'cogs', 'expense')),
  amounts NUMERIC(14,2)[] NOT NULL
    CHECK (array_length(amounts, 1) = 12 AND array_position(amounts, NULL) IS NULL AND 0 <= ALL (amounts)),
  -- What the head asked for, kept when the CEO cuts the line.
  original_amounts NUMERIC(14,2)[]
    CHECK (original_amounts IS NULL OR (array_length(original_amounts, 1) = 12 AND array_position(original_amounts, NULL) IS NULL)),
  comment TEXT,
  UNIQUE (request_id, coa_id)
);

CREATE TABLE IF NOT EXISTS public.budget_request_history (
  id BIGSERIAL PRIMARY KEY,
  cycle_id UUID NOT NULL REFERENCES public.budget_cycles(id) ON DELETE CASCADE,
  request_id UUID REFERENCES public.budget_requests(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('cycle_opened', 'cycle_status', 'submitted', 'approved', 'cut', 'returned')),
  old_status TEXT,
  new_status TEXT,
  reason TEXT,
  old_total NUMERIC(16,2),
  new_total NUMERIC(16,2),
  actor UUID,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS budget_request_history_request_idx ON public.budget_request_history (request_id, at);
CREATE INDEX IF NOT EXISTS budget_request_history_cycle_idx ON public.budget_request_history (cycle_id, at);

-- B3 enforces these; B1 only stores them. No row = display, yearly.
CREATE TABLE IF NOT EXISTS public.budget_control_settings (
  coa_id UUID PRIMARY KEY REFERENCES public.chart_of_accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'display' CHECK (mode IN ('display', 'warn', 'block')),
  period TEXT NOT NULL DEFAULT 'yearly' CHECK (period IN ('monthly', 'yearly')),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── 2. Rights ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._budget_is_server()
 RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT auth.uid() IS NULL AND current_user IN ('postgres', 'service_role'); $$;

CREATE OR REPLACE FUNCTION public._budget_can_manage()
 RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT public._budget_is_server() OR public.user_is_admin() OR public.require_permission('can_manage_finance'); $$;

CREATE OR REPLACE FUNCTION public._budget_can_approve()
 RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT public._budget_is_server() OR public.user_is_admin() OR public.require_permission('can_approve_budget'); $$;

CREATE OR REPLACE FUNCTION public._budget_head_units()
 RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT COALESCE(array_agg(u), '{}') FROM public.org_user_head_units(auth.uid(), CURRENT_DATE) u WHERE auth.uid() IS NOT NULL;
$$;

-- Edit = finance, or the head of the unit; view = that, or the CEO.
CREATE OR REPLACE FUNCTION public._budget_can_edit_unit(p_department UUID)
 RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT public._budget_can_manage() OR p_department = ANY (public._budget_head_units()); $$;

CREATE OR REPLACE FUNCTION public._budget_can_view_unit(p_department UUID)
 RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT public._budget_can_approve() OR public._budget_can_edit_unit(p_department); $$;

CREATE OR REPLACE FUNCTION public._budget_any_access()
 RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT public._budget_can_manage() OR public._budget_can_approve() OR cardinality(public._budget_head_units()) > 0; $$;

-- ─── 3. RLS: read by the rules above, written only by the functions ────────────────────────────────────────────
ALTER TABLE public.budget_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_request_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_request_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_control_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS budget_cycles_select ON public.budget_cycles;
CREATE POLICY budget_cycles_select ON public.budget_cycles FOR SELECT TO authenticated USING (public._budget_any_access());
DROP POLICY IF EXISTS budget_versions_select ON public.budget_versions;
CREATE POLICY budget_versions_select ON public.budget_versions FOR SELECT TO authenticated USING (public._budget_any_access());
DROP POLICY IF EXISTS budget_requests_select ON public.budget_requests;
CREATE POLICY budget_requests_select ON public.budget_requests FOR SELECT TO authenticated
  USING (public._budget_can_view_unit(department_id));
DROP POLICY IF EXISTS budget_request_lines_select ON public.budget_request_lines;
CREATE POLICY budget_request_lines_select ON public.budget_request_lines FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.budget_requests r WHERE r.id = request_id AND public._budget_can_view_unit(r.department_id)));
DROP POLICY IF EXISTS budget_request_history_select ON public.budget_request_history;
CREATE POLICY budget_request_history_select ON public.budget_request_history FOR SELECT TO authenticated
  USING (CASE WHEN request_id IS NULL THEN public._budget_any_access()
              ELSE EXISTS (SELECT 1 FROM public.budget_requests r WHERE r.id = request_id AND public._budget_can_view_unit(r.department_id)) END);
DROP POLICY IF EXISTS budget_control_settings_select ON public.budget_control_settings;
CREATE POLICY budget_control_settings_select ON public.budget_control_settings FOR SELECT TO authenticated
  USING (public._budget_any_access());

REVOKE ALL ON public.budget_cycles, public.budget_versions, public.budget_requests, public.budget_request_lines,
              public.budget_request_history, public.budget_control_settings FROM anon, authenticated;
GRANT SELECT ON public.budget_cycles, public.budget_versions, public.budget_requests, public.budget_request_lines,
                public.budget_request_history, public.budget_control_settings TO authenticated;
GRANT ALL ON public.budget_cycles, public.budget_versions, public.budget_requests, public.budget_request_lines,
             public.budget_request_history, public.budget_control_settings TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.budget_request_history_id_seq TO service_role;

-- ─── 4. Helpers: categories, last year's actuals, totals ──────────────────────────────────────────────────────
-- The P&L accounts a request may hold: cost of sales and expenses, plus revenue for a unit with revenue targets.
CREATE OR REPLACE FUNCTION public._budget_categories(p_revenue BOOLEAN)
 RETURNS TABLE (coa_id UUID, code TEXT, name TEXT, section TEXT, sort_order INTEGER)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT c.id, c.code, c.name, s.section, c.sort_order
    FROM public.chart_of_accounts c
    CROSS JOIN LATERAL (SELECT public._cc_pl_section(c.code, c.account_type) AS section) s
   WHERE c.is_active AND NOT COALESCE(c.is_group, false)
     AND (s.section IN ('cogs', 'expense') OR (p_revenue AND s.section = 'revenue'));
$$;

-- Last year's P&L of one unit per account and month: journal lines with that Şöbə, sections and signs as CC-3
-- (_cc_pl_lines): revenue = credit − debit, cost of sales and expenses = debit − credit; zero lines skipped.
CREATE OR REPLACE FUNCTION public._budget_actuals(p_department UUID, p_year INTEGER)
 RETURNS TABLE (coa_id UUID, section TEXT, month INTEGER, amount NUMERIC)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT coa.id, s.section, extract(month FROM public.journal_entry_date(je))::int,
         sum(CASE WHEN s.section = 'revenue' THEN jel.credit - jel.debit ELSE jel.debit - jel.credit END)
    FROM public.journal_entry_lines jel
    JOIN public.journal_entries je ON je.id = jel.journal_entry_id
    JOIN public.chart_of_accounts coa ON coa.id = jel.coa_id
    CROSS JOIN LATERAL (SELECT public._cc_pl_section(coa.code, coa.account_type) AS section) s
   WHERE jel.department_id = p_department
     AND public.journal_entry_date(je) BETWEEN make_date(p_year, 1, 1) AND make_date(p_year, 12, 31)
     AND s.section IS NOT NULL
     AND (jel.debit <> 0 OR jel.credit <> 0)
   GROUP BY coa.id, s.section, extract(month FROM public.journal_entry_date(je));
$$;

CREATE OR REPLACE FUNCTION public._budget_sum(p_amounts NUMERIC[])
 RETURNS NUMERIC LANGUAGE sql IMMUTABLE
AS $$ SELECT COALESCE(sum(x), 0) FROM unnest(p_amounts) x; $$;

CREATE OR REPLACE FUNCTION public._budget_request_total(p_request UUID, p_revenue BOOLEAN DEFAULT false)
 RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT COALESCE(sum(public._budget_sum(l.amounts)), 0)
    FROM public.budget_request_lines l
   WHERE l.request_id = p_request AND ((l.section = 'revenue') = p_revenue);
$$;

CREATE OR REPLACE FUNCTION public._budget_log(
  p_cycle UUID, p_request UUID, p_action TEXT, p_old_status TEXT, p_new_status TEXT, p_reason TEXT,
  p_old_total NUMERIC, p_new_total NUMERIC
) RETURNS VOID LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
  INSERT INTO public.budget_request_history (cycle_id, request_id, action, old_status, new_status, reason, old_total, new_total, actor)
  VALUES (p_cycle, p_request, p_action, p_old_status, p_new_status, NULLIF(btrim(p_reason), ''), p_old_total, p_new_total, auth.uid());
$$;

-- A request with its cycle, locked for the change; raises when it does not exist.
CREATE OR REPLACE FUNCTION public._budget_lock_request(p_request UUID)
 RETURNS TABLE (id UUID, cycle_id UUID, department_id UUID, status TEXT, revenue_targets BOOLEAN, cycle_status TEXT)
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
    SELECT r.id, r.cycle_id, r.department_id, r.status, r.revenue_targets, c.status
      FROM public.budget_requests r JOIN public.budget_cycles c ON c.id = r.cycle_id
     WHERE r.id = p_request
       FOR UPDATE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'budget.errors.notFound';
  END IF;
END;
$$;

-- ─── 5. Who am I ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.budget_access()
 RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object(
    'can_manage', public._budget_can_manage(),
    'can_approve', public._budget_can_approve(),
    'head_units', to_jsonb(public._budget_head_units()));
$$;

-- ─── 6. Cycles ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.budget_cycles_list()
 RETURNS TABLE (
   id UUID, fiscal_year INTEGER, name TEXT, status TEXT, request_deadline DATE, note TEXT, version_no INTEGER,
   requests INTEGER, submitted INTEGER, approved INTEGER, returned INTEGER, created_at TIMESTAMPTZ
 )
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public._budget_any_access() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  RETURN QUERY
    SELECT c.id, c.fiscal_year, c.name, c.status, c.request_deadline, c.note, v.version_no,
           count(r.id)::int,
           count(r.id) FILTER (WHERE r.status = 'submitted')::int,
           count(r.id) FILTER (WHERE r.status = 'approved')::int,
           count(r.id) FILTER (WHERE r.status = 'returned')::int,
           c.created_at
      FROM public.budget_cycles c
      LEFT JOIN public.budget_versions v ON v.cycle_id = c.id AND v.is_current
      LEFT JOIN public.budget_requests r ON r.version_id = v.id AND public._budget_can_view_unit(r.department_id)
     GROUP BY c.id, v.version_no
     ORDER BY c.fiscal_year DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.budget_open_cycle(p_year INTEGER, p_deadline DATE DEFAULT NULL, p_name TEXT DEFAULT NULL, p_note TEXT DEFAULT NULL)
 RETURNS UUID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_cycle UUID;
BEGIN
  IF NOT public._budget_can_manage() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  IF p_year IS NULL OR p_year NOT BETWEEN 2000 AND 2200 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.year';
  END IF;
  IF EXISTS (SELECT 1 FROM public.budget_cycles WHERE fiscal_year = p_year) THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'budget.errors.yearTaken';
  END IF;
  INSERT INTO public.budget_cycles (fiscal_year, name, request_deadline, note, created_by, status_changed_by)
  VALUES (p_year, COALESCE(NULLIF(btrim(p_name), ''), p_year::text), p_deadline, NULLIF(btrim(p_note), ''), auth.uid(), auth.uid())
  RETURNING id INTO v_cycle;
  INSERT INTO public.budget_versions (cycle_id, version_no, label, created_by) VALUES (v_cycle, 1, 'v1', auth.uid());
  PERFORM public._budget_log(v_cycle, NULL, 'cycle_opened', NULL, 'draft', NULL, NULL, NULL);
  RETURN v_cycle;
END;
$$;

CREATE OR REPLACE FUNCTION public.budget_update_cycle(p_cycle UUID, p_deadline DATE, p_name TEXT, p_note TEXT DEFAULT NULL)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public._budget_can_manage() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  UPDATE public.budget_cycles
     SET request_deadline = p_deadline, name = COALESCE(NULLIF(btrim(p_name), ''), name), note = NULLIF(btrim(p_note), '')
   WHERE id = p_cycle AND status <> 'locked';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.cycleLocked';
  END IF;
END;
$$;

-- draft → collecting → review → approved → locked; review → collecting and approved → review to reopen.
-- Collecting creates a draft request for every open unit; approving needs every request with lines approved.
CREATE OR REPLACE FUNCTION public.budget_set_cycle_status(p_cycle UUID, p_status TEXT)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_old TEXT;
  v_year INTEGER;
  v_version UUID;
BEGIN
  IF NOT public._budget_can_manage() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  SELECT c.status, c.fiscal_year INTO v_old, v_year FROM public.budget_cycles c WHERE c.id = p_cycle FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'budget.errors.notFound';
  END IF;
  IF NOT ((v_old, p_status) IN (('draft', 'collecting'), ('collecting', 'review'), ('review', 'collecting'),
                                ('review', 'approved'), ('approved', 'review'), ('approved', 'locked'))) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.transition';
  END IF;
  SELECT v.id INTO v_version FROM public.budget_versions v WHERE v.cycle_id = p_cycle AND v.is_current;

  IF p_status = 'collecting' AND v_old = 'draft' THEN
    INSERT INTO public.budget_requests (cycle_id, version_id, department_id, revenue_targets, updated_by)
    SELECT p_cycle, v_version, d.id,
           EXISTS (SELECT 1 FROM public._budget_actuals(d.id, v_year - 1) a WHERE a.section = 'revenue'),
           auth.uid()
      FROM public.employee_departments d
     WHERE COALESCE(d.is_active, true) AND (d.closed_on IS NULL OR d.closed_on > CURRENT_DATE)
    ON CONFLICT (version_id, department_id) DO NOTHING;
  END IF;
  IF p_status = 'approved' THEN
    IF EXISTS (SELECT 1 FROM public.budget_requests r
                WHERE r.version_id = v_version AND r.status <> 'approved'
                  AND (r.status <> 'draft' OR EXISTS (SELECT 1 FROM public.budget_request_lines l WHERE l.request_id = r.id))) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notAllApproved';
    END IF;
    UPDATE public.budget_versions SET status = 'approved', approved_at = now(), approved_by = auth.uid() WHERE id = v_version;
  ELSIF v_old = 'approved' AND p_status = 'review' THEN
    UPDATE public.budget_versions SET status = 'draft', approved_at = NULL, approved_by = NULL WHERE id = v_version;
  END IF;

  UPDATE public.budget_cycles SET status = p_status, status_changed_at = now(), status_changed_by = auth.uid() WHERE id = p_cycle;
  PERFORM public._budget_log(p_cycle, NULL, 'cycle_status', v_old, p_status, NULL, NULL, NULL);
END;
$$;

-- ─── 7. Requests: the list and one request ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.budget_cycle_requests(p_cycle UUID)
 RETURNS TABLE (
   request_id UUID, department_id UUID, department_name TEXT, head_name TEXT, status TEXT, revenue_targets BOOLEAN,
   expense_total NUMERIC, revenue_total NUMERIC, last_year_expense NUMERIC, last_year_revenue NUMERIC,
   submitted_at TIMESTAMPTZ, decided_at TIMESTAMPTZ, return_reason TEXT, can_edit BOOLEAN
 )
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_year INTEGER;
BEGIN
  IF NOT public._budget_any_access() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  SELECT c.fiscal_year INTO v_year FROM public.budget_cycles c WHERE c.id = p_cycle;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'budget.errors.notFound';
  END IF;
  RETURN QUERY
    SELECT r.id, d.id, d.name, e.full_name, r.status, r.revenue_targets,
           public._budget_request_total(r.id, false), public._budget_request_total(r.id, true),
           COALESCE((SELECT sum(a.amount) FROM public._budget_actuals(d.id, v_year - 1) a WHERE a.section <> 'revenue'), 0),
           COALESCE((SELECT sum(a.amount) FROM public._budget_actuals(d.id, v_year - 1) a WHERE a.section = 'revenue'), 0),
           r.submitted_at, r.decided_at, r.return_reason, public._budget_can_edit_unit(d.id)
      FROM public.budget_requests r
      JOIN public.budget_versions v ON v.id = r.version_id AND v.is_current
      JOIN public.employee_departments d ON d.id = r.department_id
      LEFT JOIN public.employees e ON e.id = public.org_unit_head(d.id, CURRENT_DATE)
     WHERE r.cycle_id = p_cycle AND public._budget_can_view_unit(d.id)
     ORDER BY d.sort_order NULLS LAST, d.name;
END;
$$;

CREATE OR REPLACE FUNCTION public.budget_request_detail(p_request UUID)
 RETURNS JSONB
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
  v_rows JSONB;
  v_history JSONB;
BEGIN
  SELECT q.*, c.fiscal_year, c.status AS cycle_status, c.request_deadline, c.name AS cycle_name,
         d.name AS department_name, e.full_name AS head_name
    INTO r
    FROM public.budget_requests q
    JOIN public.budget_cycles c ON c.id = q.cycle_id
    JOIN public.employee_departments d ON d.id = q.department_id
    LEFT JOIN public.employees e ON e.id = public.org_unit_head(d.id, CURRENT_DATE)
   WHERE q.id = p_request;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'budget.errors.notFound';
  END IF;
  IF NOT public._budget_can_view_unit(r.department_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;

  WITH act AS (
    SELECT a.coa_id, a.section, a.month, a.amount FROM public._budget_actuals(r.department_id, r.fiscal_year - 1) a
  ), keys AS (
    SELECT c.coa_id FROM public._budget_categories(r.revenue_targets) c
    UNION SELECT l.coa_id FROM public.budget_request_lines l WHERE l.request_id = p_request
    UNION SELECT act.coa_id FROM act
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'coa_id', coa.id, 'code', coa.code, 'name', coa.name, 'name_i18n', coa.name_i18n,
           'section', COALESCE(l.section, public._cc_pl_section(coa.code, coa.account_type)),
           'amounts', to_jsonb(l.amounts), 'original', to_jsonb(l.original_amounts), 'comment', l.comment,
           'actual', (SELECT to_jsonb(array_agg(COALESCE((SELECT act.amount FROM act WHERE act.coa_id = coa.id AND act.month = m), 0) ORDER BY m))
                        FROM generate_series(1, 12) m))
           ORDER BY coa.sort_order NULLS LAST, coa.code), '[]'::jsonb)
    INTO v_rows
    FROM keys
    JOIN public.chart_of_accounts coa ON coa.id = keys.coa_id
    LEFT JOIN public.budget_request_lines l ON l.request_id = p_request AND l.coa_id = coa.id
   WHERE public._cc_pl_section(coa.code, coa.account_type) IS NOT NULL;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', h.id, 'action', h.action, 'old_status', h.old_status, 'new_status', h.new_status, 'reason', h.reason,
           'old_total', h.old_total, 'new_total', h.new_total, 'at', h.at, 'actor_name', p.full_name) ORDER BY h.at DESC, h.id DESC), '[]'::jsonb)
    INTO v_history
    FROM public.budget_request_history h
    LEFT JOIN public.profiles p ON p.id = h.actor
   WHERE h.request_id = p_request;

  RETURN jsonb_build_object(
    'request', jsonb_build_object(
      'id', r.id, 'cycle_id', r.cycle_id, 'cycle_name', r.cycle_name, 'fiscal_year', r.fiscal_year,
      'cycle_status', r.cycle_status, 'deadline', r.request_deadline,
      'department_id', r.department_id, 'department_name', r.department_name, 'head_name', r.head_name,
      'status', r.status, 'revenue_targets', r.revenue_targets, 'return_reason', r.return_reason,
      'can_edit', public._budget_can_edit_unit(r.department_id) AND r.cycle_status IN ('collecting', 'review') AND r.status IN ('draft', 'returned'),
      'can_decide', public._budget_can_approve() AND r.cycle_status IN ('collecting', 'review') AND r.status = 'submitted',
      'can_return', public._budget_can_approve() AND r.cycle_status IN ('collecting', 'review') AND r.status IN ('submitted', 'approved'),
      'can_manage', public._budget_can_manage()),
    'rows', v_rows,
    'history', v_history);
END;
$$;

-- ─── 8. The head: save and send ────────────────────────────────────────────────────────────────────────────────
-- p_lines: [{"coa_id": "…", "amounts": [12 numbers ≥ 0], "comment": "…"}]. Replaces the lines of the request; rows
-- that are all zero and have no comment are not kept.
CREATE OR REPLACE FUNCTION public.budget_save_request(p_request UUID, p_lines JSONB)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
  v_line JSONB;
  v_coa UUID;
  v_amounts NUMERIC[];
  v_section TEXT;
  v_comment TEXT;
BEGIN
  SELECT * INTO r FROM public._budget_lock_request(p_request);
  IF NOT public._budget_can_edit_unit(r.department_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  IF r.cycle_status NOT IN ('collecting', 'review') OR r.status NOT IN ('draft', 'returned') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notEditable';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.lines';
  END IF;

  DELETE FROM public.budget_request_lines WHERE request_id = p_request;
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    BEGIN
      v_coa := (v_line->>'coa_id')::uuid;
      SELECT array_agg(round(x::numeric, 2) ORDER BY o) INTO v_amounts
        FROM jsonb_array_elements_text(v_line->'amounts') WITH ORDINALITY AS t(x, o);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.lines';
    END;
    IF v_coa IS NULL OR v_amounts IS NULL OR array_length(v_amounts, 1) <> 12 OR array_position(v_amounts, NULL) IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.lines';
    END IF;
    IF NOT (0 <= ALL (v_amounts)) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.negative';
    END IF;
    SELECT c.section INTO v_section FROM public._budget_categories(r.revenue_targets) c WHERE c.coa_id = v_coa;
    IF v_section IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.account';
    END IF;
    v_comment := NULLIF(btrim(v_line->>'comment'), '');
    IF public._budget_sum(v_amounts) = 0 AND v_comment IS NULL THEN
      CONTINUE;
    END IF;
    INSERT INTO public.budget_request_lines (request_id, coa_id, section, amounts, comment)
    VALUES (p_request, v_coa, v_section, v_amounts, left(v_comment, 500))
    ON CONFLICT (request_id, coa_id) DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.duplicateAccount';
    END IF;
  END LOOP;
  UPDATE public.budget_requests SET updated_at = now(), updated_by = auth.uid() WHERE id = p_request;
END;
$$;

CREATE OR REPLACE FUNCTION public.budget_submit_request(p_request UUID)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
  v_total NUMERIC;
BEGIN
  SELECT * INTO r FROM public._budget_lock_request(p_request);
  IF NOT public._budget_can_edit_unit(r.department_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  IF r.cycle_status NOT IN ('collecting', 'review') OR r.status NOT IN ('draft', 'returned') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notEditable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.budget_request_lines WHERE request_id = p_request) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.empty';
  END IF;
  v_total := public._budget_request_total(p_request, false);
  UPDATE public.budget_requests
     SET status = 'submitted', submitted_at = now(), submitted_by = auth.uid(), return_reason = NULL,
         updated_at = now(), updated_by = auth.uid()
   WHERE id = p_request;
  PERFORM public._budget_log(r.cycle_id, p_request, 'submitted', r.status, 'submitted', NULL, v_total, v_total);
END;
$$;

-- ─── 9. The CEO: approve, cut, return ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.budget_approve_request(p_request UUID)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
  v_total NUMERIC;
BEGIN
  IF NOT public._budget_can_approve() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  SELECT * INTO r FROM public._budget_lock_request(p_request);
  IF r.cycle_status NOT IN ('collecting', 'review') OR r.status <> 'submitted' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notSubmitted';
  END IF;
  v_total := public._budget_request_total(p_request, false);
  UPDATE public.budget_requests SET status = 'approved', decided_at = now(), decided_by = auth.uid() WHERE id = p_request;
  PERFORM public._budget_log(r.cycle_id, p_request, 'approved', 'submitted', 'approved', NULL, v_total, v_total);
END;
$$;

-- p_lines: [{"coa_id": "…", "amounts": [12]}] for the lines to lower; each month can only go down (to ≥ 0). What the
-- head asked for stays in original_amounts. The request is approved with the lower amounts.
CREATE OR REPLACE FUNCTION public.budget_cut_request(p_request UUID, p_lines JSONB, p_reason TEXT DEFAULT NULL)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
  v_line JSONB;
  v_coa UUID;
  v_new NUMERIC[];
  v_cur NUMERIC[];
  v_old_total NUMERIC;
  v_new_total NUMERIC;
  v_changed BOOLEAN := false;
BEGIN
  IF NOT public._budget_can_approve() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  SELECT * INTO r FROM public._budget_lock_request(p_request);
  IF r.cycle_status NOT IN ('collecting', 'review') OR r.status <> 'submitted' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notSubmitted';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.lines';
  END IF;
  v_old_total := public._budget_request_total(p_request, false);

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    BEGIN
      v_coa := (v_line->>'coa_id')::uuid;
      SELECT array_agg(round(x::numeric, 2) ORDER BY o) INTO v_new
        FROM jsonb_array_elements_text(v_line->'amounts') WITH ORDINALITY AS t(x, o);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.lines';
    END;
    SELECT l.amounts INTO v_cur FROM public.budget_request_lines l WHERE l.request_id = p_request AND l.coa_id = v_coa FOR UPDATE;
    IF v_cur IS NULL OR v_new IS NULL OR array_length(v_new, 1) <> 12 OR array_position(v_new, NULL) IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.lines';
    END IF;
    IF NOT (0 <= ALL (v_new)) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.negative';
    END IF;
    IF EXISTS (SELECT 1 FROM generate_series(1, 12) m WHERE v_new[m] > v_cur[m]) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.cutIncrease';
    END IF;
    IF v_new <> v_cur THEN
      UPDATE public.budget_request_lines
         SET original_amounts = COALESCE(original_amounts, amounts), amounts = v_new
       WHERE request_id = p_request AND coa_id = v_coa;
      v_changed := true;
    END IF;
  END LOOP;
  IF NOT v_changed THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.nothingCut';
  END IF;
  v_new_total := public._budget_request_total(p_request, false);
  UPDATE public.budget_requests SET status = 'approved', decided_at = now(), decided_by = auth.uid() WHERE id = p_request;
  PERFORM public._budget_log(r.cycle_id, p_request, 'cut', 'submitted', 'approved', p_reason, v_old_total, v_new_total);
END;
$$;

CREATE OR REPLACE FUNCTION public.budget_return_request(p_request UUID, p_reason TEXT)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
  v_total NUMERIC;
BEGIN
  IF NOT public._budget_can_approve() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  IF NULLIF(btrim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.reasonRequired';
  END IF;
  SELECT * INTO r FROM public._budget_lock_request(p_request);
  IF r.cycle_status NOT IN ('collecting', 'review') OR r.status NOT IN ('submitted', 'approved') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notSubmitted';
  END IF;
  v_total := public._budget_request_total(p_request, false);
  UPDATE public.budget_requests
     SET status = 'returned', return_reason = left(btrim(p_reason), 1000), decided_at = now(), decided_by = auth.uid()
   WHERE id = p_request;
  PERFORM public._budget_log(r.cycle_id, p_request, 'returned', r.status, 'returned', p_reason, v_total, v_total);
END;
$$;

-- Finance: revenue target rows on or off for one request (off drops its revenue lines).
CREATE OR REPLACE FUNCTION public.budget_set_request_revenue(p_request UUID, p_on BOOLEAN)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  r RECORD;
BEGIN
  IF NOT public._budget_can_manage() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  SELECT * INTO r FROM public._budget_lock_request(p_request);
  IF r.cycle_status NOT IN ('draft', 'collecting', 'review') OR r.status NOT IN ('draft', 'returned') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.notEditable';
  END IF;
  UPDATE public.budget_requests SET revenue_targets = COALESCE(p_on, false), updated_at = now(), updated_by = auth.uid() WHERE id = p_request;
  IF NOT COALESCE(p_on, false) THEN
    DELETE FROM public.budget_request_lines WHERE request_id = p_request AND section = 'revenue';
  END IF;
END;
$$;

-- ─── 10. Control settings (stored now, enforced in B3) ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.budget_control_list()
 RETURNS TABLE (coa_id UUID, code TEXT, name TEXT, section TEXT, mode TEXT, period TEXT, updated_at TIMESTAMPTZ)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT (public._budget_can_manage() OR public._budget_can_approve()) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  RETURN QUERY
    SELECT c.coa_id, c.code, c.name, c.section, COALESCE(s.mode, 'display'), COALESCE(s.period, 'yearly'), s.updated_at
      FROM public._budget_categories(false) c
      LEFT JOIN public.budget_control_settings s ON s.coa_id = c.coa_id
     ORDER BY c.sort_order NULLS LAST, c.code;
END;
$$;

CREATE OR REPLACE FUNCTION public.budget_set_control(p_coa UUID, p_mode TEXT, p_period TEXT)
 RETURNS VOID
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public._budget_can_manage() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'budget.errors.forbidden';
  END IF;
  IF p_mode NOT IN ('display', 'warn', 'block') OR p_period NOT IN ('monthly', 'yearly') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.control';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public._budget_categories(false) c WHERE c.coa_id = p_coa) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'budget.errors.account';
  END IF;
  INSERT INTO public.budget_control_settings (coa_id, mode, period, updated_by)
  VALUES (p_coa, p_mode, p_period, auth.uid())
  ON CONFLICT (coa_id) DO UPDATE SET mode = EXCLUDED.mode, period = EXCLUDED.period, updated_by = EXCLUDED.updated_by, updated_at = now();
END;
$$;

-- ─── 11. Grants ────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public._budget_is_server()', 'public._budget_can_manage()', 'public._budget_can_approve()', 'public._budget_head_units()',
    'public._budget_can_edit_unit(uuid)',
    'public._budget_categories(boolean)', 'public._budget_actuals(uuid,integer)', 'public._budget_sum(numeric[])',
    'public._budget_request_total(uuid,boolean)', 'public._budget_log(uuid,uuid,text,text,text,text,numeric,numeric)',
    'public._budget_lock_request(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  -- The RLS policies call these two as the signed-in user: they only answer about that user.
  FOREACH f IN ARRAY ARRAY[
    'public._budget_can_view_unit(uuid)', 'public._budget_any_access()',
    'public.budget_access()', 'public.budget_cycles_list()', 'public.budget_open_cycle(integer,date,text,text)',
    'public.budget_update_cycle(uuid,date,text,text)', 'public.budget_set_cycle_status(uuid,text)',
    'public.budget_cycle_requests(uuid)', 'public.budget_request_detail(uuid)', 'public.budget_save_request(uuid,jsonb)',
    'public.budget_submit_request(uuid)', 'public.budget_approve_request(uuid)', 'public.budget_cut_request(uuid,jsonb,text)',
    'public.budget_return_request(uuid,text)', 'public.budget_set_request_revenue(uuid,boolean)',
    'public.budget_control_list()', 'public.budget_set_control(uuid,text,text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
