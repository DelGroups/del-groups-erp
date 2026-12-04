-- ============================================================================
-- COA-4: chart of accounts settings (page /settings/chart-of-accounts, behind the app flag COA_SETTINGS).
--
-- Read and write functions for the page. Every write is SECURITY DEFINER, checks the caller (an admin or
-- can_manage_finance) and leaves an audit_logs row. Only sub-accounts (XXX.NN) change: sections, groups
-- and the 3-digit national accounts stay read-only.
--
--   coa_settings_chart(as_of)              the chart with each account's GL balance as of a date, its line
--                                          count, roles and linked cash/bank accounts
--   coa_add_subaccount(parent, names)      next free XXX.NN under a 3-digit account, name in az / en / ru
--   coa_rename_subaccount(id, names)       new name in az / en / ru
--   coa_set_subaccount_active(id, active)  deactivate only with a zero balance, no role and no cash/bank
--                                          account on it; reactivate any time
--   coa_set_role_account(role, coa, why)   point a role at another active sub-account of the same type and
--                                          normal side
--
-- Remapping a sub-account (moving its lines) stays coa_remap_account (COA-3, admins only). Nothing here
-- touches a journal line. Needs 20261211100000_coa_national_chart.sql (COA-3). Safe to re-run.
-- ============================================================================

-- Who may change the chart: an admin or a finance manager.
CREATE OR REPLACE FUNCTION public._coa_settings_allowed()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.user_is_admin() OR public.require_permission('can_manage_finance');
$$;
REVOKE ALL ON FUNCTION public._coa_settings_allowed() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._coa_settings_check()
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public._coa_settings_allowed() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'coa_forbidden: Hesab planını yalnız administrator və ya maliyyə meneceri dəyişə bilər.';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public._coa_settings_check() FROM PUBLIC, anon, authenticated;

-- A sub-account of the national chart: XXX.NN, not a group.
CREATE OR REPLACE FUNCTION public._coa_is_subaccount(p_code TEXT, p_is_group BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(p_code ~ '^[1-9][0-9]{2}\.[0-9]{2}$' AND NOT COALESCE(p_is_group, false), false);
$$;
REVOKE ALL ON FUNCTION public._coa_is_subaccount(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._coa_is_subaccount(TEXT, BOOLEAN) TO authenticated, service_role;

-- Names from the page: {"az": ..., "en": ..., "ru": ...}; az is required, en / ru fall back to az.
CREATE OR REPLACE FUNCTION public._coa_names(p_names JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_az TEXT := NULLIF(btrim(COALESCE(p_names ->> 'az', '')), '');
BEGIN
  IF v_az IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_name_required: Hesabın adı (az) yazılmalıdır.';
  END IF;
  IF length(v_az) > 200 OR length(COALESCE(p_names ->> 'en', '')) > 200 OR length(COALESCE(p_names ->> 'ru', '')) > 200 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_name_too_long: Ad 200 simvoldan uzun ola bilməz.';
  END IF;
  RETURN jsonb_build_object(
    'az', v_az,
    'en', COALESCE(NULLIF(btrim(COALESCE(p_names ->> 'en', '')), ''), v_az),
    'ru', COALESCE(NULLIF(btrim(COALESCE(p_names ->> 'ru', '')), ''), v_az));
END;
$$;
REVOKE ALL ON FUNCTION public._coa_names(JSONB) FROM PUBLIC, anon, authenticated;

-- ─── Read ───────────────────────────────────────────────────────────────────
-- The whole chart; debit / credit are the account's own lines up to p_as_of (default: today in Baku).
CREATE OR REPLACE FUNCTION public.coa_settings_chart(p_as_of DATE DEFAULT NULL)
RETURNS TABLE (id UUID, code TEXT, name TEXT, name_i18n JSONB, account_type TEXT, normal_side TEXT, statement TEXT,
               legacy_code TEXT, parent_id UUID, is_group BOOLEAN, is_active BOOLEAN, is_system BOOLEAN,
               debit NUMERIC, credit NUMERIC, line_count BIGINT, roles TEXT[], cash_accounts TEXT[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_as_of DATE := COALESCE(p_as_of, public.document_today());
BEGIN
  PERFORM public._coa_settings_check();
  RETURN QUERY
  WITH lines AS (
    SELECT l.coa_id, SUM(l.debit) AS d, SUM(l.credit) AS c, COUNT(*) AS n
    FROM public.journal_entry_lines l
    JOIN public.journal_entries je ON je.id = l.journal_entry_id
    WHERE public.journal_entry_date(je) <= v_as_of
    GROUP BY l.coa_id
  ),
  all_lines AS (
    SELECT l.coa_id, COUNT(*) AS n FROM public.journal_entry_lines l GROUP BY l.coa_id
  )
  SELECT c.id, c.code, c.name, c.name_i18n, c.account_type, c.normal_side, c.statement,
         c.legacy_code, c.parent_id, c.is_group, COALESCE(c.is_active, true), c.is_system,
         COALESCE(ln.d, 0), COALESCE(ln.c, 0), COALESCE(al.n, 0),
         COALESCE((SELECT array_agg(r.role_key ORDER BY r.role_key) FROM public.gl_account_roles r WHERE r.coa_id = c.id), '{}'),
         COALESCE((SELECT array_agg(a.name ORDER BY a.name) FROM public.accounts a WHERE a.coa_id = c.id), '{}')
  FROM public.chart_of_accounts c
  LEFT JOIN lines ln ON ln.coa_id = c.id
  LEFT JOIN all_lines al ON al.coa_id = c.id
  ORDER BY c.code;
END;
$$;
REVOKE ALL ON FUNCTION public.coa_settings_chart(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_settings_chart(DATE) TO authenticated, service_role;

-- ─── Add a sub-account ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.coa_add_subaccount(p_parent UUID, p_names JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_parent public.chart_of_accounts%ROWTYPE;
  v_names JSONB;
  v_code TEXT;
  v_id UUID;
BEGIN
  PERFORM public._coa_settings_check();
  v_names := public._coa_names(p_names);
  SELECT * INTO v_parent FROM public.chart_of_accounts WHERE id = p_parent FOR UPDATE;
  IF v_parent.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'coa_not_found: Hesab tapılmadı.';
  END IF;
  IF v_parent.code !~ '^[1-9][0-9]{2}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_parent_not_account: Alt hesab yalnız 3 rəqəmli hesabın altında açılır.';
  END IF;
  IF NOT COALESCE(v_parent.is_active, true) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_parent_inactive: Əsas hesab aktiv deyil.';
  END IF;
  v_code := public._coa_next_subaccount_code(v_parent.code);
  IF v_code !~ '^[1-9][0-9]{2}\.[0-9]{2}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('coa_codes_full: %s altında boş kod qalmayıb.', v_parent.code);
  END IF;

  INSERT INTO public.chart_of_accounts (code, name, name_i18n, account_type, normal_side, statement, parent_id, is_group, is_active, is_system)
  VALUES (v_code, v_names ->> 'az', v_names, v_parent.account_type, v_parent.normal_side, v_parent.statement, v_parent.id, false, true, false)
  RETURNING id INTO v_id;
  -- The parent posts through its sub-accounts from now on.
  UPDATE public.chart_of_accounts SET is_group = true WHERE id = v_parent.id AND NOT is_group;

  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'CREATE', 'FINANCE', 'chart_of_accounts', v_id, NULL,
          jsonb_build_object('operation', 'coa_add_subaccount', 'code', v_code, 'parent', v_parent.code, 'name_i18n', v_names));
  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END;
$$;
REVOKE ALL ON FUNCTION public.coa_add_subaccount(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_add_subaccount(UUID, JSONB) TO authenticated, service_role;

-- ─── Rename a sub-account ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.coa_rename_subaccount(p_id UUID, p_names JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.chart_of_accounts%ROWTYPE;
  v_names JSONB;
BEGIN
  PERFORM public._coa_settings_check();
  v_names := public._coa_names(p_names);
  SELECT * INTO v_row FROM public.chart_of_accounts WHERE id = p_id FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'coa_not_found: Hesab tapılmadı.';
  END IF;
  IF NOT public._coa_is_subaccount(v_row.code, v_row.is_group) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_read_only: Bölmə, qrup və əsas hesablar dəyişdirilmir; yalnız alt hesablar.';
  END IF;
  UPDATE public.chart_of_accounts SET name = v_names ->> 'az', name_i18n = COALESCE(name_i18n, '{}'::jsonb) || v_names WHERE id = p_id;
  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'UPDATE', 'FINANCE', 'chart_of_accounts', p_id,
          jsonb_build_object('code', v_row.code, 'name', v_row.name, 'name_i18n', v_row.name_i18n),
          jsonb_build_object('operation', 'coa_rename_subaccount', 'code', v_row.code, 'name_i18n', v_names));
  RETURN jsonb_build_object('id', p_id, 'code', v_row.code);
END;
$$;
REVOKE ALL ON FUNCTION public.coa_rename_subaccount(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_rename_subaccount(UUID, JSONB) TO authenticated, service_role;

-- ─── Deactivate / reactivate a sub-account ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.coa_set_subaccount_active(p_id UUID, p_active BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.chart_of_accounts%ROWTYPE;
  v_balance NUMERIC;
  v_roles TEXT;
  v_cash TEXT;
BEGIN
  PERFORM public._coa_settings_check();
  IF p_active IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_invalid: Vəziyyət göndərilməyib.';
  END IF;
  SELECT * INTO v_row FROM public.chart_of_accounts WHERE id = p_id FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'coa_not_found: Hesab tapılmadı.';
  END IF;
  IF NOT public._coa_is_subaccount(v_row.code, v_row.is_group) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_read_only: Bölmə, qrup və əsas hesablar dəyişdirilmir; yalnız alt hesablar.';
  END IF;
  IF COALESCE(v_row.is_active, true) = p_active THEN
    RETURN jsonb_build_object('id', p_id, 'code', v_row.code, 'is_active', p_active, 'changed', false);
  END IF;

  IF NOT p_active THEN
    SELECT COALESCE(SUM(debit - credit), 0) INTO v_balance FROM public.journal_entry_lines WHERE coa_id = p_id;
    IF ROUND(v_balance, 2) <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('coa_has_balance: %s hesabının qalığı var (%s). Əvvəlcə qalığı sıfırlayın və ya yazılışları köçürün.', v_row.code, ROUND(v_balance, 2));
    END IF;
    SELECT string_agg(role_key, ', ' ORDER BY role_key) INTO v_roles FROM public.gl_account_roles WHERE coa_id = p_id;
    IF v_roles IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('coa_has_role: %s hesabı rollarda istifadə olunur (%s). Əvvəlcə rolu başqa hesaba keçirin.', v_row.code, v_roles);
    END IF;
    SELECT string_agg(name, ', ' ORDER BY name) INTO v_cash FROM public.accounts WHERE coa_id = p_id;
    IF v_cash IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('coa_has_cash_account: %s hesabına kassa/bank bağlıdır (%s).', v_row.code, v_cash);
    END IF;
  END IF;

  UPDATE public.chart_of_accounts SET is_active = p_active WHERE id = p_id;
  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'UPDATE', 'FINANCE', 'chart_of_accounts', p_id,
          jsonb_build_object('code', v_row.code, 'is_active', COALESCE(v_row.is_active, true)),
          jsonb_build_object('operation', 'coa_set_subaccount_active', 'code', v_row.code, 'is_active', p_active));
  RETURN jsonb_build_object('id', p_id, 'code', v_row.code, 'is_active', p_active, 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.coa_set_subaccount_active(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_set_subaccount_active(UUID, BOOLEAN) TO authenticated, service_role;

-- ─── Point a role at another account ────────────────────────────────────────
-- Only to an active sub-account with the same type and normal side as the role's account now.
CREATE OR REPLACE FUNCTION public.coa_set_role_account(p_role TEXT, p_coa_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.gl_account_roles%ROWTYPE;
  v_from public.chart_of_accounts%ROWTYPE;
  v_to public.chart_of_accounts%ROWTYPE;
  v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  PERFORM public._coa_settings_check();
  IF v_reason IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_reason_required: Səbəb yazılmalıdır.';
  END IF;
  SELECT * INTO v_role FROM public.gl_account_roles WHERE role_key = p_role FOR UPDATE;
  IF v_role.role_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'coa_role_not_found: Rol tapılmadı.';
  END IF;
  SELECT * INTO v_from FROM public.chart_of_accounts WHERE id = v_role.coa_id;
  SELECT * INTO v_to FROM public.chart_of_accounts WHERE id = p_coa_id;
  IF v_to.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'coa_not_found: Hesab tapılmadı.';
  END IF;
  IF v_to.id = v_role.coa_id THEN
    RETURN jsonb_build_object('role', p_role, 'code', v_to.code, 'changed', false);
  END IF;
  IF NOT public._coa_is_subaccount(v_to.code, v_to.is_group) OR NOT COALESCE(v_to.is_active, true) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'coa_role_target: Rol yalnız aktiv alt hesaba (XXX.NN) bağlana bilər.';
  END IF;
  IF v_from.id IS NOT NULL AND (v_to.account_type IS DISTINCT FROM v_from.account_type OR v_to.normal_side IS DISTINCT FROM v_from.normal_side) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('coa_role_type: %s %s / %s hesabıdır; seçilən %s isə %s / %s. Eyni növ hesab seçin.',
                       v_from.code, v_from.account_type, v_from.normal_side, v_to.code, v_to.account_type, v_to.normal_side);
  END IF;

  UPDATE public.gl_account_roles SET coa_id = v_to.id, updated_at = now(), updated_by = auth.uid() WHERE role_key = p_role;
  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'UPDATE', 'FINANCE', 'gl_account_roles', v_to.id,
          jsonb_build_object('role', p_role, 'coa_id', v_from.id, 'code', v_from.code),
          jsonb_build_object('operation', 'coa_set_role_account', 'role', p_role, 'coa_id', v_to.id, 'code', v_to.code, 'reason', v_reason));
  RETURN jsonb_build_object('role', p_role, 'from', v_from.code, 'code', v_to.code, 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.coa_set_role_account(TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_set_role_account(TEXT, UUID, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
