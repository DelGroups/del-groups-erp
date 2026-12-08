-- PARTY-4: the counterparty (Tərəfdaş, public.partners) carries the current identity of its role rows.
-- Step 4 of docs/generalization/PARTY-unification-plan.md. Needs PARTY-2 (20261230100000) and PARTY-3
-- (20261231100000).
--
-- Today a partner keeps the name, VÖEN and phone its customer or supplier had when it was created; later
-- edits are not copied (the PARTY-1 report lists them as "partner_out_of_date").
--
-- Which record a partner takes its identity from:
--   * its customer (name, full_name, company_name, phone, address, voen, entity_type, code, director_name,
--     default_price_tier, custom_fields); a field the customer leaves empty comes from its supplier;
--   * else its supplier (the same, without director_name and default_price_tier);
--   * else the consignment shop linked to it (PARTY-3 party_id): name, company_name, phone, address, voen.
--   When its customer and supplier have two different VÖENs, the VÖEN is not changed and the partner is
--   listed as a conflict for a person to decide.
--
-- 1. _party_desired_identity(partner): that identity, column by column (read only).
-- 2. party_sync_identity(p_apply boolean DEFAULT false): the one-off copy. Lists every partner column that
--    differs (and every conflict); with true it copies them, logged in party_migration_log under one run_id.
-- 3. party_sync_identity_undo(p_run_id uuid, p_apply boolean DEFAULT false): puts a run back; a value
--    changed since is kept and listed as a conflict.
-- 4. Triggers: an edit of a customer, a supplier or a consignment shop is copied to its partner at once.
--    One way only: nothing copies partner edits back, so there is no loop. Only identity columns fire them
--    (not the stored balances, which change on every invoice).
--
-- Admins only when called by a signed-in user; the SQL editor (no user) and service_role may call them.
-- Safe to re-run.

-- ─── 1. Desired identity ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public._party_desired_identity(p_partner uuid)
RETURNS TABLE (col text, val jsonb, conflict text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_p jsonb;
  v_c jsonb;
  v_s jsonb;
  v_k jsonb;
  v_cv text;
  v_sv text;
BEGIN
  SELECT to_jsonb(p.*) INTO v_p FROM public.partners p WHERE p.id = p_partner;
  IF v_p IS NULL THEN RETURN; END IF;
  IF v_p ->> 'customer_id' IS NOT NULL THEN
    SELECT to_jsonb(c.*) INTO v_c FROM public.customers c WHERE c.id = (v_p ->> 'customer_id')::uuid;
  END IF;
  IF v_p ->> 'supplier_id' IS NOT NULL THEN
    SELECT to_jsonb(s.*) INTO v_s FROM public.suppliers s WHERE s.id = (v_p ->> 'supplier_id')::uuid;
  END IF;

  IF v_c IS NULL AND v_s IS NULL THEN
    -- A consignment shop's own party (consignment module, PARTY-3 party_id).
    IF to_regclass('public.consignment_partners') IS NOT NULL AND EXISTS (
         SELECT 1 FROM information_schema.columns ic
         WHERE ic.table_schema = 'public' AND ic.table_name = 'consignment_partners' AND ic.column_name = 'party_id') THEN
      EXECUTE 'SELECT to_jsonb(cp.*) FROM public.consignment_partners cp WHERE cp.party_id = $1
               ORDER BY cp.created_at, cp.id LIMIT 1' INTO v_k USING p_partner;
    END IF;
    IF v_k IS NULL THEN RETURN; END IF;
    RETURN QUERY VALUES
      ('name', to_jsonb(coalesce(nullif(btrim(v_k ->> 'company_name'), ''), nullif(btrim(v_k ->> 'name'), ''), 'Partner')), NULL::text),
      ('company_name', to_jsonb(nullif(btrim(v_k ->> 'company_name'), '')), NULL),
      ('phone', coalesce(v_k -> 'phone', 'null'::jsonb), NULL),
      ('address', coalesce(v_k -> 'address', 'null'::jsonb), NULL),
      ('voen', coalesce(v_k -> 'voen', 'null'::jsonb), NULL);
    RETURN;
  END IF;

  -- The customer leads; the supplier fills what the customer leaves empty.
  v_c := coalesce(v_c, v_s);
  v_s := CASE WHEN v_p ->> 'customer_id' IS NOT NULL THEN v_s END;

  RETURN QUERY VALUES
    ('name', to_jsonb(coalesce(nullif(btrim(v_c ->> 'full_name'), ''), nullif(btrim(v_c ->> 'name'), ''),
                               nullif(btrim(v_c ->> 'company_name'), ''), 'Partner')), NULL::text),
    ('full_name', coalesce(v_c -> 'full_name', 'null'::jsonb), NULL),
    ('company_name', to_jsonb(coalesce(nullif(btrim(v_c ->> 'company_name'), ''), nullif(btrim(v_s ->> 'company_name'), ''))), NULL),
    ('phone', to_jsonb(coalesce(nullif(btrim(v_c ->> 'phone'), ''), nullif(btrim(v_s ->> 'phone'), ''))), NULL),
    ('address', to_jsonb(coalesce(nullif(btrim(v_c ->> 'address'), ''), nullif(btrim(v_s ->> 'address'), ''))), NULL),
    ('entity_type', to_jsonb(coalesce(v_c ->> 'entity_type', v_p ->> 'entity_type')), NULL),
    ('code', to_jsonb(coalesce(nullif(btrim(v_c ->> 'code'), ''), nullif(btrim(v_s ->> 'code'), ''))), NULL),
    ('custom_fields', coalesce(v_c -> 'custom_fields', '{}'::jsonb), NULL);
  IF v_c ? 'director_name' THEN
    RETURN QUERY VALUES ('director_name', coalesce(v_c -> 'director_name', 'null'::jsonb), NULL::text),
                        ('default_price_tier', coalesce(v_c -> 'default_price_tier', 'null'::jsonb), NULL::text);
  END IF;

  v_cv := nullif(public.duplicate_digits(v_c ->> 'voen'), '');
  v_sv := nullif(public.duplicate_digits(v_s ->> 'voen'), '');
  IF v_cv IS NOT NULL AND v_sv IS NOT NULL AND v_cv <> v_sv THEN
    RETURN QUERY VALUES ('voen', NULL::jsonb, 'customer ' || (v_c ->> 'voen') || ', supplier ' || (v_s ->> 'voen'));
  ELSE
    RETURN QUERY VALUES ('voen', to_jsonb(coalesce(nullif(btrim(v_c ->> 'voen'), ''), nullif(btrim(v_s ->> 'voen'), ''))), NULL::text);
  END IF;
END;
$$;

-- Copies the desired identity to the partner (no log). Used by the triggers.
CREATE OR REPLACE FUNCTION public._party_apply_identity(p_partner uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d record;
  v_now jsonb;
  n integer := 0;
BEGIN
  FOR d IN SELECT * FROM public._party_desired_identity(p_partner) x WHERE x.conflict IS NULL LOOP
    EXECUTE format('SELECT to_jsonb(p.%I) FROM public.partners p WHERE p.id = $1', d.col) INTO v_now USING p_partner;
    CONTINUE WHEN coalesce(v_now, 'null'::jsonb) = coalesce(d.val, 'null'::jsonb);
    EXECUTE format('UPDATE public.partners SET %1$I = (jsonb_populate_record(NULL::public.partners, jsonb_build_object(%2$L, $1))).%1$I
                    WHERE id = $2', d.col, d.col)
      USING d.val, p_partner;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public._party_desired_identity(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._party_apply_identity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._party_desired_identity(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._party_apply_identity(uuid) TO service_role;

-- ─── 2. The one-off copy ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_sync_identity(p_apply boolean DEFAULT false)
RETURNS TABLE (run_id uuid, action text, partner_id uuid, column_name text, old_value jsonb, new_value jsonb, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
  v_run uuid := CASE WHEN p_apply THEN gen_random_uuid() END;
  p record;
  d record;
  v_now jsonb;
BEGIN
  IF v_uid IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;

  FOR p IN SELECT l.id, l.name FROM public.partners l WHERE l.is_deleted IS NOT TRUE ORDER BY l.created_at NULLS LAST, l.id LOOP
    FOR d IN SELECT * FROM public._party_desired_identity(p.id) LOOP
      EXECUTE format('SELECT to_jsonb(t.%I) FROM public.partners t WHERE t.id = $1', d.col) INTO v_now USING p.id;
      IF d.conflict IS NOT NULL THEN
        run_id := v_run; action := 'conflict'; partner_id := p.id; column_name := d.col;
        old_value := v_now; new_value := NULL; detail := p.name || ': ' || d.conflict;
        RETURN NEXT;
        CONTINUE;
      END IF;
      CONTINUE WHEN coalesce(v_now, 'null'::jsonb) = coalesce(d.val, 'null'::jsonb);
      IF p_apply THEN
        EXECUTE format('UPDATE public.partners SET %1$I = (jsonb_populate_record(NULL::public.partners, jsonb_build_object(%2$L, $1))).%1$I
                        WHERE id = $2', d.col, d.col)
          USING d.val, p.id;
        INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
        VALUES ('PARTY-4', v_run, 'partners', p.id, d.col, coalesce(v_now, 'null'::jsonb), coalesce(d.val, 'null'::jsonb), v_uid);
      END IF;
      run_id := v_run; action := 'update'; partner_id := p.id; column_name := d.col;
      old_value := v_now; new_value := d.val; detail := p.name;
      RETURN NEXT;
    END LOOP;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.party_sync_identity(boolean) IS
  'PARTY-4: copies the identity of each partner''s customer / supplier / consignment shop to it. Lists only unless p_apply; logged, undone by party_sync_identity_undo(run_id).';

-- ─── 3. Undo ────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_sync_identity_undo(p_run_id uuid, p_apply boolean DEFAULT false)
RETURNS TABLE (action text, partner_id uuid, column_name text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  l record;
  v_now jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  IF p_run_id IS NULL THEN
    RAISE EXCEPTION 'run_required: run_id seçin';
  END IF;

  FOR l IN
    SELECT * FROM public.party_migration_log m
    WHERE m.run_id = p_run_id AND m.step = 'PARTY-4' AND m.table_name = 'partners' AND m.undone_at IS NULL
    ORDER BY m.id DESC
  LOOP
    partner_id := l.row_id; column_name := l.column_name;
    EXECUTE format('SELECT to_jsonb(t.%I) FROM public.partners t WHERE t.id = $1', l.column_name) INTO v_now USING l.row_id;
    IF coalesce(v_now, 'null'::jsonb) IS DISTINCT FROM l.new_value THEN
      action := 'conflict'; detail := 'changed since: ' || coalesce(v_now::text, 'null');
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF p_apply THEN
      EXECUTE format('UPDATE public.partners SET %1$I = (jsonb_populate_record(NULL::public.partners, jsonb_build_object(%2$L, $1))).%1$I
                      WHERE id = $2', l.column_name, l.column_name)
        USING l.old_value, l.row_id;
      UPDATE public.party_migration_log SET undone_at = now() WHERE id = l.id;
    END IF;
    action := 'restore'; detail := l.new_value::text || ' -> ' || l.old_value::text;
    RETURN NEXT;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.party_sync_identity_undo(uuid, boolean) IS
  'PARTY-4: puts a party_sync_identity run back (lists only unless p_apply). Keeps values changed since.';

REVOKE ALL ON FUNCTION public.party_sync_identity(boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_sync_identity_undo(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.party_sync_identity(boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.party_sync_identity_undo(uuid, boolean) TO service_role;

-- ─── 4. Triggers: role-row edits reach the partner ──────────────────────────

CREATE OR REPLACE FUNCTION public.party_sync_from_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pid uuid;
BEGIN
  IF TG_TABLE_NAME = 'customers' THEN
    FOR v_pid IN SELECT p.id FROM public.partners p WHERE p.customer_id = NEW.id AND p.is_deleted IS NOT TRUE LOOP
      PERFORM public._party_apply_identity(v_pid);
    END LOOP;
  ELSIF TG_TABLE_NAME = 'suppliers' THEN
    FOR v_pid IN SELECT p.id FROM public.partners p WHERE p.supplier_id = NEW.id AND p.is_deleted IS NOT TRUE LOOP
      PERFORM public._party_apply_identity(v_pid);
    END LOOP;
  ELSIF TG_TABLE_NAME = 'consignment_partners' THEN
    -- Only a shop's own party: a party with a customer or supplier takes its identity from those.
    v_pid := (to_jsonb(NEW) ->> 'party_id')::uuid;
    IF v_pid IS NOT NULL THEN
      PERFORM public._party_apply_identity(v_pid);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.party_sync_from_role() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_party_sync_customer ON public.customers;
CREATE TRIGGER trg_party_sync_customer
  AFTER UPDATE OF full_name, name, company_name, phone, address, voen, entity_type, code, director_name,
                  default_price_tier, custom_fields ON public.customers
  FOR EACH ROW WHEN ((OLD.full_name, OLD.name, OLD.company_name, OLD.phone, OLD.address, OLD.voen, OLD.entity_type, OLD.code,
                      OLD.director_name, OLD.default_price_tier, OLD.custom_fields)
                     IS DISTINCT FROM (NEW.full_name, NEW.name, NEW.company_name, NEW.phone, NEW.address, NEW.voen,
                      NEW.entity_type, NEW.code, NEW.director_name, NEW.default_price_tier, NEW.custom_fields))
  EXECUTE FUNCTION public.party_sync_from_role();

DROP TRIGGER IF EXISTS trg_party_sync_supplier ON public.suppliers;
CREATE TRIGGER trg_party_sync_supplier
  AFTER UPDATE OF full_name, company_name, phone, address, voen, entity_type, code, custom_fields ON public.suppliers
  FOR EACH ROW WHEN ((OLD.full_name, OLD.company_name, OLD.phone, OLD.address, OLD.voen, OLD.entity_type, OLD.code,
                      OLD.custom_fields)
                     IS DISTINCT FROM (NEW.full_name, NEW.company_name, NEW.phone, NEW.address, NEW.voen, NEW.entity_type,
                      NEW.code, NEW.custom_fields))
  EXECUTE FUNCTION public.party_sync_from_role();

DO $party4$
BEGIN
  IF to_regclass('public.consignment_partners') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_party_sync_consignee ON public.consignment_partners';
    EXECUTE 'CREATE TRIGGER trg_party_sync_consignee AFTER UPDATE OF name, company_name, phone, address, voen, party_id
               ON public.consignment_partners
               FOR EACH ROW WHEN ((OLD.name, OLD.company_name, OLD.phone, OLD.address, OLD.voen, OLD.party_id)
                 IS DISTINCT FROM (NEW.name, NEW.company_name, NEW.phone, NEW.address, NEW.voen, NEW.party_id)) EXECUTE FUNCTION public.party_sync_from_role()';
  END IF;
END
$party4$;
