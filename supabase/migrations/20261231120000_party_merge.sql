-- PARTY-5: merge two counterparties (Tərəfdaş) into one, with a preview and an undo. Step 5 of
-- docs/generalization/PARTY-unification-plan.md. Needs PARTY-2 (20261230100000), PARTY-3 (20261231100000)
-- and PARTY-4 (20261231110000).
--
-- merge_parties(p_source, p_target, p_apply boolean DEFAULT false)
--   Lists (default) or does what a merge moves, table by table:
--   1. Customers. The source's customer and the target's customer become one: every row that points at the
--      source customer (sales, production, consignments, CRM deals, consignment shops, contracts...) is moved
--      to the target's. The source customer row is then removed, unless it carries an opening balance (it
--      stays, empty, as its own record; the statement shows its opening line). When the target has no
--      customer, the source's customer simply becomes the target's.
--   2. Suppliers, the same (purchases, expenses, imports, production, ratings, lots...).
--   3. Every row that points at the source partner (payments, sales and purchases partner_id, journal lines'
--      partner tags, founder transactions, contacts, consignment shops, calendar, documents, guard findings)
--      moves to the target. A contact that would be a second primary of its kind stays as a plain contact.
--   4. The target keeps its own details and takes the source's where it has none (VÖEN, phone, address,
--      company, director on the target's customer / supplier, so the PARTY-4 sync keeps them; e-mail, bank,
--      IBAN on the partner); roles are added together. Done first, so the role triggers find it done.
--   5. The source stays as a deleted record with merged_into_id = target, so old links still resolve.
--   6. Stored balances of the customers / suppliers involved are recalculated.
--   Every change is logged in party_migration_log (step PARTY-5) under one run_id.
-- unmerge_parties(p_run_id, p_apply boolean DEFAULT false)
--   Puts a merge back, newest change first. A value changed since (for example a payment re-assigned
--   after the merge) is kept and listed as a conflict; a removed customer / supplier row comes back.
-- party_merge_runs(p_limit): the latest merges (for the admin screen and the undo button).
--
-- Admins only when called by a signed-in user; the app calls them with the server client after its own
-- admin check (PARTY_MERGE flag); the SQL editor and service_role may call them. Safe to re-run.

-- ─── Which columns point at a partner, customer or supplier ─────────────────

CREATE OR REPLACE FUNCTION public._party_ref_columns(p_kind text)
RETURNS TABLE (tbl text, col text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  -- Foreign keys (the partners' own customer_id / supplier_id links are handled by the merge itself).
  SELECT c.conrelid::regclass::text, a.attname::text
  FROM pg_constraint c
  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
  WHERE c.contype = 'f' AND c.confrelid = ('public.' || p_kind)::regclass
    AND NOT (c.conrelid = 'public.partners'::regclass AND a.attname IN ('customer_id', 'supplier_id'))
  UNION
  -- Columns without a foreign key (plan §1.2). Ids are unique uuids, so an equal value is a reference.
  -- Some tables belong to modules (contracts): only columns that exist are listed.
  SELECT v.tbl, v.col
  FROM (VALUES
    ('partners', 'transactions', 'counterparty_id'), ('partners', 'stock_lot_movements', 'counterparty_id'),
    ('partners', 'document_requests', 'partner_id'), ('partners', 'calendar_attendees', 'partner_id'),
    ('partners', 'guard_findings', 'partner_id'), ('partners', 'contracts', 'party_id'),
    ('customers', 'production_contracts', 'customer_id'), ('customers', 'contracts', 'party_id'),
    ('customers', 'stock_lot_movements', 'counterparty_id'), ('customers', 'transactions', 'counterparty_id'),
    ('suppliers', 'stock_lots', 'supplier_id'), ('suppliers', 'contracts', 'party_id'),
    ('suppliers', 'stock_lot_movements', 'counterparty_id'), ('suppliers', 'transactions', 'counterparty_id')
  ) v(kind, tbl, col)
  WHERE v.kind = p_kind
    AND (v.tbl <> 'contracts' OR to_regclass('public.contracts') IS NOT NULL)
    AND EXISTS (SELECT 1 FROM information_schema.columns ic
                WHERE ic.table_schema = 'public' AND ic.table_name = v.tbl AND ic.column_name = v.col
                  AND ic.data_type = 'uuid')
    AND EXISTS (SELECT 1 FROM information_schema.columns ic
                WHERE ic.table_schema = 'public' AND ic.table_name = v.tbl AND ic.column_name = 'id' AND ic.data_type = 'uuid')
  ORDER BY 1, 2;
$$;

-- Moves every reference from one id to another (lists only unless p_apply; logs each moved row).
CREATE OR REPLACE FUNCTION public._party_move_refs(p_kind text, p_from uuid, p_to uuid, p_run uuid, p_apply boolean)
RETURNS TABLE (tbl text, col text, n bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  rc record;
  r record;
  v_n bigint;
BEGIN
  FOR rc IN SELECT * FROM public._party_ref_columns(p_kind) LOOP
    IF p_apply THEN
      v_n := 0;
      FOR r IN EXECUTE format('SELECT t.id FROM public.%I t WHERE t.%I = $1 ORDER BY t.id', rc.tbl, rc.col) USING p_from LOOP
        EXECUTE format('UPDATE public.%I SET %I = $1 WHERE id = $2', rc.tbl, rc.col) USING p_to, r.id;
        INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
        VALUES ('PARTY-5', p_run, rc.tbl, r.id, rc.col, to_jsonb(p_from), to_jsonb(p_to), auth.uid());
        v_n := v_n + 1;
      END LOOP;
    ELSE
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE t.%I = $1', rc.tbl, rc.col) INTO v_n USING p_from;
    END IF;
    IF v_n > 0 THEN
      tbl := rc.tbl; col := rc.col; n := v_n;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

-- One logged column change (used by the merge).
CREATE OR REPLACE FUNCTION public._party_set(p_table text, p_id uuid, p_col text, p_value jsonb, p_run uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old jsonb;
BEGIN
  EXECUTE format('SELECT to_jsonb(t.%I) FROM public.%I t WHERE t.id = $1', p_col, p_table) INTO v_old USING p_id;
  IF coalesce(v_old, 'null'::jsonb) = coalesce(p_value, 'null'::jsonb) THEN RETURN; END IF;
  EXECUTE format('UPDATE public.%1$I SET %2$I = (jsonb_populate_record(NULL::public.%1$I, jsonb_build_object(%3$L, $1))).%2$I
                  WHERE id = $2', p_table, p_col, p_col)
    USING p_value, p_id;
  INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
  VALUES ('PARTY-5', p_run, p_table, p_id, p_col, coalesce(v_old, 'null'::jsonb), coalesce(p_value, 'null'::jsonb), auth.uid());
END;
$$;

REVOKE ALL ON FUNCTION public._party_ref_columns(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._party_move_refs(text, uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._party_set(text, uuid, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._party_ref_columns(text) TO service_role;
GRANT EXECUTE ON FUNCTION public._party_move_refs(text, uuid, uuid, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public._party_set(text, uuid, text, jsonb, uuid) TO service_role;

-- ─── merge_parties ──────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.merge_parties(p_source uuid, p_target uuid, p_apply boolean DEFAULT false)
RETURNS TABLE (run_id uuid, step text, action text, table_name text, column_name text, rows bigint, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_run uuid := CASE WHEN p_apply THEN gen_random_uuid() END;
  s public.partners;
  t public.partners;
  m record;
  k text;
  v_src uuid;
  v_tgt uuid;
  v_row jsonb;
  v_opening numeric;
  v_refs bigint;
  fk record;
  n bigint;
  v_col text;
  v_mtbl text;
  v_mid uuid;
  v_ftbl text;
  v_fid uuid;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  IF p_source IS NULL OR p_target IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_ids_required: Hər iki tərəfdaş seçilməlidir';
  END IF;
  IF p_source = p_target THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'same_partner: Eyni tərəfdaş seçilə bilməz';
  END IF;
  SELECT * INTO s FROM public.partners p WHERE p.id = p_source AND p.is_deleted IS NOT TRUE
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'source_not_found: Mənbə tərəfdaş tapılmadı';
  END IF;
  SELECT * INTO t FROM public.partners p WHERE p.id = p_target AND p.is_deleted IS NOT TRUE
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'target_not_found: Hədəf tərəfdaş tapılmadı';
  END IF;

  -- 4 (first, so the role triggers that fire on the moves below find it done and the undo restores it).
  -- The target takes what it lacks; roles add up. Identity fields are filled on the record the partner takes
  -- its identity from (PARTY-4: the target's customer, else its supplier), so the sync keeps them; when the
  -- source's own customer / supplier moves over, it brings its details itself.
  IF t.customer_id IS NOT NULL THEN
    v_mtbl := 'customers'; v_mid := t.customer_id;
  ELSIF s.customer_id IS NOT NULL THEN
    v_mtbl := NULL;
  ELSIF t.supplier_id IS NOT NULL THEN
    v_mtbl := 'suppliers'; v_mid := t.supplier_id;
  ELSIF s.supplier_id IS NOT NULL THEN
    v_mtbl := NULL;
  ELSE
    v_mtbl := 'partners'; v_mid := p_target;
  END IF;
  IF v_mtbl IS NOT NULL THEN
    EXECUTE format('SELECT to_jsonb(x.*) FROM public.%I x WHERE x.id = $1', v_mtbl) INTO v_row USING v_mid;
  END IF;
  FOR v_col IN SELECT unnest(ARRAY['voen', 'phone', 'address', 'company_name', 'director_name', 'email', 'bank_name', 'iban'])
  LOOP
    CONTINUE WHEN nullif(btrim(to_jsonb(s) ->> v_col), '') IS NULL;
    IF v_col IN ('email', 'bank_name', 'iban') OR v_mtbl IS NOT NULL AND NOT (v_row ? v_col) THEN
      -- Kept on the partner only.
      CONTINUE WHEN nullif(btrim(to_jsonb(t) ->> v_col), '') IS NOT NULL;
      v_ftbl := 'partners'; v_fid := p_target;
    ELSIF v_mtbl IS NULL THEN
      CONTINUE;
    ELSE
      CONTINUE WHEN nullif(btrim(v_row ->> v_col), '') IS NOT NULL;
      v_ftbl := v_mtbl; v_fid := v_mid;
    END IF;
    IF p_apply THEN
      PERFORM public._party_set(v_ftbl, v_fid, v_col, to_jsonb(s) -> v_col, v_run);
    END IF;
    run_id := v_run; step := 'target'; action := 'fill'; table_name := v_ftbl; column_name := v_col; rows := 1;
    detail := to_jsonb(s) ->> v_col;
    RETURN NEXT;
  END LOOP;
  FOR v_col IN SELECT unnest(ARRAY['is_customer', 'is_supplier', 'is_consignee', 'is_owner', 'is_carrier', 'is_broker']) LOOP
    IF (to_jsonb(s) ->> v_col)::boolean AND NOT (to_jsonb(t) ->> v_col)::boolean THEN
      IF p_apply THEN
        PERFORM public._party_set('partners', p_target, v_col, 'true'::jsonb, v_run);
      END IF;
      run_id := v_run; step := 'target'; action := 'add_role'; table_name := 'partners'; column_name := v_col; rows := 1;
      detail := NULL;
      RETURN NEXT;
    END IF;
  END LOOP;

  -- 1-2. Customer and supplier rows.
  FOREACH k IN ARRAY ARRAY['customers', 'suppliers'] LOOP
    v_col := CASE k WHEN 'customers' THEN 'customer_id' ELSE 'supplier_id' END;
    v_src := CASE k WHEN 'customers' THEN s.customer_id ELSE s.supplier_id END;
    v_tgt := CASE k WHEN 'customers' THEN t.customer_id ELSE t.supplier_id END;
    CONTINUE WHEN v_src IS NULL;

    IF v_tgt IS NULL THEN
      -- The source's role row becomes the target's.
      IF p_apply THEN
        PERFORM public._party_set('partners', p_source, v_col, 'null'::jsonb, v_run);
        PERFORM public._party_set('partners', p_target, v_col, to_jsonb(v_src), v_run);
        PERFORM public._party_set('partners', p_target, CASE k WHEN 'customers' THEN 'is_customer' ELSE 'is_supplier' END,
                                  'true'::jsonb, v_run);
      END IF;
      run_id := v_run; step := k; action := 'relink'; table_name := 'partners'; column_name := v_col; rows := 1;
      detail := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    -- Both have one: everything that points at the source's row moves to the target's.
    FOR m IN SELECT * FROM public._party_move_refs(k, v_src, v_tgt, v_run, p_apply) LOOP
      run_id := v_run; step := k; action := 'move'; table_name := m.tbl; column_name := m.col; rows := m.n; detail := NULL;
      RETURN NEXT;
    END LOOP;

    -- The emptied source row is removed, unless it carries an opening balance.
    EXECUTE format('SELECT coalesce(t.opening_balance, 0) FROM public.%I t WHERE t.id = $1', k) INTO v_opening USING v_src;
    IF coalesce(v_opening, 0) <> 0 THEN
      run_id := v_run; step := k; action := 'keep_row'; table_name := k; column_name := NULL; rows := 1;
      detail := 'opening_balance ' || v_opening;
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF p_apply THEN
      PERFORM public._party_set('partners', p_source, v_col, 'null'::jsonb, v_run);
      v_refs := 0;
      FOR fk IN
        SELECT c.conrelid::regclass AS rel, a.attname AS att
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid = ('public.' || k)::regclass
      LOOP
        EXECUTE format('SELECT count(*) FROM %s x WHERE x.%I = $1', fk.rel, fk.att) INTO n USING v_src;
        v_refs := v_refs + n;
      END LOOP;
      IF v_refs > 0 THEN
        run_id := v_run; step := k; action := 'keep_row'; table_name := k; column_name := NULL; rows := 1;
        detail := v_refs || ' rows still point at it';
        RETURN NEXT;
        CONTINUE;
      END IF;
      EXECUTE format('SELECT to_jsonb(x.*) FROM public.%I x WHERE x.id = $1', k) INTO v_row USING v_src;
      EXECUTE format('DELETE FROM public.%I WHERE id = $1', k) USING v_src;
      INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
      VALUES ('PARTY-5', v_run, k, v_src, NULL, v_row, NULL, auth.uid());
    END IF;
    run_id := v_run; step := k; action := 'remove_row'; table_name := k; column_name := NULL; rows := 1; detail := NULL;
    RETURN NEXT;
  END LOOP;

  -- 3. Rows that point at the source partner. A second primary contact of a kind becomes a plain one.
  IF p_apply THEN
    FOR m IN
      SELECT c.id FROM public.party_contacts c
      WHERE c.partner_id = p_source AND c.is_primary
        AND EXISTS (SELECT 1 FROM public.party_contacts x WHERE x.partner_id = p_target AND x.kind = c.kind AND x.is_primary)
    LOOP
      PERFORM public._party_set('party_contacts', m.id, 'is_primary', 'false'::jsonb, v_run);
    END LOOP;
  END IF;
  FOR m IN SELECT * FROM public._party_move_refs('partners', p_source, p_target, v_run, p_apply) LOOP
    run_id := v_run; step := 'partners'; action := 'move'; table_name := m.tbl; column_name := m.col; rows := m.n; detail := NULL;
    RETURN NEXT;
  END LOOP;

  -- 5. The source stays as a deleted record pointing at the target.
  IF p_apply THEN
    PERFORM public._party_set('partners', p_source, 'merged_into_id', to_jsonb(p_target), v_run);
    PERFORM public._party_set('partners', p_source, 'deleted_at', to_jsonb(now()), v_run);
    PERFORM public._party_set('partners', p_source, 'is_deleted', 'true'::jsonb, v_run);
  END IF;
  run_id := v_run; step := 'source'; action := 'retire'; table_name := 'partners'; column_name := 'merged_into_id'; rows := 1;
  detail := s.name || ' -> ' || t.name;
  RETURN NEXT;

  -- 6. Stored balances.
  IF p_apply THEN
    PERFORM public.refresh_partner_linked_balances(p_target);
    IF s.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.customers c WHERE c.id = s.customer_id) THEN
      PERFORM public.refresh_customer_ar_balance(s.customer_id);
    END IF;
    IF s.supplier_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.suppliers x WHERE x.id = s.supplier_id) THEN
      PERFORM public.refresh_supplier_ap_balance(s.supplier_id);
    END IF;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.merge_parties(uuid, uuid, boolean) IS
  'PARTY-5: merges the source counterparty into the target (customers, suppliers, every reference, roles, details). Lists only unless p_apply; logged, undone by unmerge_parties(run_id).';

-- ─── unmerge_parties ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.unmerge_parties(p_run_id uuid, p_apply boolean DEFAULT false)
RETURNS TABLE (action text, table_name text, row_id uuid, column_name text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  l record;
  v_now jsonb;
  v_id uuid;
  v_exists boolean;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  IF p_run_id IS NULL THEN
    RAISE EXCEPTION 'run_required: run_id seçin';
  END IF;

  FOR l IN
    SELECT * FROM public.party_migration_log m
    WHERE m.run_id = p_run_id AND m.step = 'PARTY-5' AND m.undone_at IS NULL
    ORDER BY m.id DESC
  LOOP
    table_name := l.table_name; row_id := l.row_id; column_name := l.column_name; detail := NULL;
    IF to_regclass('public.' || l.table_name) IS NULL THEN
      action := 'conflict'; detail := 'table missing'; RETURN NEXT; CONTINUE;
    END IF;

    IF l.column_name IS NULL THEN
      -- A removed customer / supplier row comes back.
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I x WHERE x.id = $1)', l.table_name) INTO v_exists USING l.row_id;
      IF v_exists THEN
        action := 'conflict'; detail := 'row exists again'; RETURN NEXT; CONTINUE;
      END IF;
      IF p_apply THEN
        EXECUTE format('INSERT INTO public.%1$I SELECT * FROM jsonb_populate_record(NULL::public.%1$I, $1)', l.table_name)
          USING l.old_value;
        -- The create trigger has just made a new partner for it; its own partner (in this run) gets it back.
        IF l.table_name IN ('customers', 'suppliers') THEN
          EXECUTE format('DELETE FROM public.partners p WHERE p.%I = $1
                            AND NOT EXISTS (SELECT 1 FROM public.party_migration_log m WHERE m.run_id = $2 AND m.row_id = p.id)',
                         CASE l.table_name WHEN 'customers' THEN 'customer_id' ELSE 'supplier_id' END)
            USING l.row_id, p_run_id;
        END IF;
        UPDATE public.party_migration_log SET undone_at = now() WHERE id = l.id;
      END IF;
      action := 'restore_row'; RETURN NEXT; CONTINUE;
    END IF;

    EXECUTE format('SELECT to_jsonb(x.%I) FROM public.%I x WHERE x.id = $1', l.column_name, l.table_name) INTO v_now USING l.row_id;
    IF coalesce(v_now, 'null'::jsonb) <> l.new_value THEN
      action := 'conflict'; detail := 'changed since: ' || coalesce(v_now::text, 'row gone'); RETURN NEXT; CONTINUE;
    END IF;
    IF p_apply THEN
      EXECUTE format('UPDATE public.%1$I SET %2$I = (jsonb_populate_record(NULL::public.%1$I, jsonb_build_object(%3$L, $1))).%2$I
                      WHERE id = $2', l.table_name, l.column_name, l.column_name)
        USING l.old_value, l.row_id;
      UPDATE public.party_migration_log SET undone_at = now() WHERE id = l.id;
    END IF;
    action := 'restore'; detail := l.new_value::text || ' -> ' || l.old_value::text;
    RETURN NEXT;
  END LOOP;

  -- Stored balances of every customer / supplier the run touched.
  IF p_apply THEN
    FOR v_id IN
      SELECT DISTINCT x::uuid FROM (
        SELECT m.row_id::text AS x FROM public.party_migration_log m WHERE m.run_id = p_run_id
        UNION SELECT m.old_value #>> '{}' FROM public.party_migration_log m WHERE m.run_id = p_run_id AND jsonb_typeof(m.old_value) = 'string'
        UNION SELECT m.new_value #>> '{}' FROM public.party_migration_log m WHERE m.run_id = p_run_id AND jsonb_typeof(m.new_value) = 'string'
      ) ids
      WHERE x ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    LOOP
      IF EXISTS (SELECT 1 FROM public.customers c WHERE c.id = v_id) THEN PERFORM public.refresh_customer_ar_balance(v_id); END IF;
      IF EXISTS (SELECT 1 FROM public.suppliers c WHERE c.id = v_id) THEN PERFORM public.refresh_supplier_ap_balance(v_id); END IF;
    END LOOP;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.unmerge_parties(uuid, boolean) IS
  'PARTY-5: puts a merge_parties run back (lists only unless p_apply). Keeps values changed since; brings removed role rows back.';

-- ─── Latest merges (admin screen) ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_merge_runs(p_limit integer DEFAULT 20)
RETURNS TABLE (run_id uuid, merged_at timestamptz, source_id uuid, source_name text, target_id uuid, target_name text,
               changes bigint, undone bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  RETURN QUERY
  SELECT m.run_id, min(m.created_at),
         (array_agg(m.row_id) FILTER (WHERE m.column_name = 'merged_into_id'))[1],
         (SELECT p.name FROM public.partners p WHERE p.id = (array_agg(m.row_id) FILTER (WHERE m.column_name = 'merged_into_id'))[1]),
         ((array_agg(m.new_value) FILTER (WHERE m.column_name = 'merged_into_id'))[1] #>> '{}')::uuid,
         (SELECT p.name FROM public.partners p
          WHERE p.id = ((array_agg(m.new_value) FILTER (WHERE m.column_name = 'merged_into_id'))[1] #>> '{}')::uuid),
         count(*), count(m.undone_at)
  FROM public.party_migration_log m
  WHERE m.step = 'PARTY-5'
  GROUP BY m.run_id
  ORDER BY min(m.created_at) DESC
  LIMIT greatest(1, least(coalesce(p_limit, 20), 200));
END;
$$;

REVOKE ALL ON FUNCTION public.merge_parties(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unmerge_parties(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_merge_runs(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_parties(uuid, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.unmerge_parties(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.party_merge_runs(integer) TO service_role;
