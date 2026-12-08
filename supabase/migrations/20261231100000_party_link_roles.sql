-- PARTY-3: link every role row to its counterparty (Tərəfdaş, public.partners). Step 3 of
-- docs/generalization/PARTY-unification-plan.md. Needs PARTY-2 (20261230100000: role columns, party_migration_log).
--
-- 1. consignment_partners.party_id (consignment module; added only where the module is installed).
-- 2. party_link_roles(p_apply boolean DEFAULT false): the one-off backfill.
--      * a partner for every customer and supplier that has none (as the create triggers make it);
--        a customer / supplier whose only partner was merged away (deleted) is listed, not changed;
--      * is_customer / is_supplier set on a partner that has the link but not the flag;
--      * every consignment shop gets a party: its settlement customer's partner, else the one partner with
--        its VÖEN (the oldest when several, listed as "ambiguous"), else a new partner; that partner gets
--        is_consignee;
--      * is_owner on every partner a founder transaction points at.
--    With p_apply = false (the default) it only lists what it would do. With true it does it, writes every
--    change to party_migration_log under one run_id and returns that run_id on every row.
-- 3. party_link_roles_undo(p_run_id uuid, p_apply boolean DEFAULT false): puts a run back, newest change
--    first. A value someone changed since is left as it is (listed as "conflict"); a partner the run created
--    is deleted only while nothing points at it (else listed as "kept_referenced").
-- 4. Triggers keep new rows linked: a new consignment shop (or a new settlement customer) gets its party the
--    same way; a founder transaction sets is_owner. New customers and suppliers already get a partner from
--    the existing create triggers.
--
-- Admins only when called by a signed-in user; the SQL editor (no user) and service_role may call them.
-- Nothing changes until Del runs: SELECT * FROM public.party_link_roles(true);
-- Safe to re-run: a second run finds nothing left to do.

-- ─── 1. consignment_partners.party_id ───────────────────────────────────────

DO $party3$
BEGIN
  IF to_regclass('public.consignment_partners') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.consignment_partners ADD COLUMN IF NOT EXISTS party_id uuid';
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'consignment_partners_party_id_fkey') THEN
      EXECUTE 'ALTER TABLE public.consignment_partners ADD CONSTRAINT consignment_partners_party_id_fkey
                 FOREIGN KEY (party_id) REFERENCES public.partners(id) ON DELETE SET NULL';
    END IF;
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_consignment_partners_party ON public.consignment_partners(party_id)';
    EXECUTE $c$COMMENT ON COLUMN public.consignment_partners.party_id IS
      'PARTY-3: the counterparty (partners row) this consignment shop is. Filled by party_link_roles() and a trigger.'$c$;
  END IF;
END
$party3$;

-- ─── Helpers ────────────────────────────────────────────────────────────────

-- The live partner a consignment shop belongs to: its settlement customer's partner, else the partner with
-- its VÖEN (a customer first, then the oldest). p_ambiguous = how many partners share that VÖEN.
CREATE OR REPLACE FUNCTION public._party_for_consignee(p_customer_id uuid, p_voen text, OUT o_partner uuid, OUT o_how text,
                                                       OUT o_ambiguous integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_digits text := public.duplicate_digits(p_voen);
BEGIN
  o_ambiguous := 0;
  IF p_customer_id IS NOT NULL THEN
    SELECT p.id INTO o_partner FROM public.partners p
    WHERE p.customer_id = p_customer_id AND p.is_deleted IS NOT TRUE;
    IF o_partner IS NOT NULL THEN o_how := 'customer'; RETURN; END IF;
  END IF;
  IF length(v_digits) >= 7 THEN
    SELECT count(*) INTO o_ambiguous FROM public.partners p
    WHERE p.is_deleted IS NOT TRUE AND public.duplicate_digits(p.voen) = v_digits;
    SELECT p.id INTO o_partner FROM public.partners p
    WHERE p.is_deleted IS NOT TRUE AND public.duplicate_digits(p.voen) = v_digits
    ORDER BY p.is_customer DESC, p.created_at NULLS LAST, p.id
    LIMIT 1;
    IF o_partner IS NOT NULL THEN o_how := 'voen'; RETURN; END IF;
  END IF;
  o_how := 'none';
END;
$$;

-- A new partner for a consignment shop that has none.
CREATE OR REPLACE FUNCTION public._party_create_consignee(p_name text, p_company text, p_phone text, p_address text,
                                                          p_voen text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.partners (name, full_name, company_name, phone, address, voen, entity_type, is_customer, is_supplier,
                               is_consignee)
  VALUES (coalesce(nullif(btrim(p_company), ''), nullif(btrim(p_name), ''), 'Partner'), NULL, nullif(btrim(p_company), ''),
          p_phone, p_address, p_voen, 'legal', false, false, true)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public._party_for_consignee(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._party_create_consignee(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._party_for_consignee(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public._party_create_consignee(text, text, text, text, text) TO service_role;

-- ─── 2. The backfill ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_link_roles(p_apply boolean DEFAULT false)
RETURNS TABLE (run_id uuid, action text, table_name text, row_id uuid, partner_id uuid, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_run uuid := CASE WHEN p_apply THEN gen_random_uuid() END;
  v_uid uuid := auth.uid();
  r record;
  v_pid uuid;
  v_new jsonb;
  f record;
  v_has_cons boolean := to_regclass('public.consignment_partners') IS NOT NULL
    AND EXISTS (SELECT 1 FROM information_schema.columns c
                WHERE c.table_schema = 'public' AND c.table_name = 'consignment_partners' AND c.column_name = 'party_id');
BEGIN
  IF v_uid IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;

  -- a. Customers without any partner row: made as the create trigger makes them.
  FOR r IN
    SELECT c.* FROM public.customers c
    WHERE NOT EXISTS (SELECT 1 FROM public.partners p WHERE p.customer_id = c.id)
    ORDER BY c.created_at NULLS LAST, c.id
  LOOP
    v_pid := NULL;
    IF p_apply THEN
      INSERT INTO public.partners (name, full_name, company_name, phone, address, voen, entity_type, code,
                                   is_customer, is_supplier, customer_id)
      VALUES (coalesce(nullif(btrim(r.full_name), ''), nullif(btrim(r.name), ''), nullif(btrim(r.company_name), ''), 'Partner'),
              r.full_name, r.company_name, r.phone, r.address, r.voen, coalesce(r.entity_type, 'physical'), r.code,
              true, false, r.id)
      RETURNING to_jsonb(partners.*) INTO v_new;
      v_pid := (v_new ->> 'id')::uuid;
      INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, new_value, created_by)
      VALUES ('PARTY-3', v_run, 'partners', v_pid, v_new, v_uid);
    END IF;
    run_id := v_run; action := 'create_partner'; table_name := 'customers'; row_id := r.id; partner_id := v_pid;
    detail := coalesce(nullif(btrim(r.full_name), ''), r.name);
    RETURN NEXT;
  END LOOP;

  -- Customers whose only partner was merged away: listed for a person to decide.
  FOR r IN
    SELECT c.id, coalesce(nullif(btrim(c.full_name), ''), c.name) AS n, p.id AS pid, p.merged_into_id
    FROM public.customers c JOIN public.partners p ON p.customer_id = c.id
    WHERE p.is_deleted IS TRUE
  LOOP
    run_id := v_run; action := 'skip_deleted_partner'; table_name := 'customers'; row_id := r.id;
    partner_id := coalesce(r.merged_into_id, r.pid); detail := r.n;
    RETURN NEXT;
  END LOOP;

  -- b. Suppliers, the same.
  FOR r IN
    SELECT s.* FROM public.suppliers s
    WHERE NOT EXISTS (SELECT 1 FROM public.partners p WHERE p.supplier_id = s.id)
    ORDER BY s.created_at NULLS LAST, s.id
  LOOP
    v_pid := NULL;
    IF p_apply THEN
      INSERT INTO public.partners (name, full_name, company_name, phone, address, voen, entity_type, code,
                                   is_customer, is_supplier, supplier_id)
      VALUES (coalesce(nullif(btrim(r.full_name), ''), nullif(btrim(r.company_name), ''), 'Partner'),
              r.full_name, r.company_name, r.phone, r.address, r.voen, coalesce(r.entity_type, 'physical'), r.code,
              false, true, r.id)
      RETURNING to_jsonb(partners.*) INTO v_new;
      v_pid := (v_new ->> 'id')::uuid;
      INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, new_value, created_by)
      VALUES ('PARTY-3', v_run, 'partners', v_pid, v_new, v_uid);
    END IF;
    run_id := v_run; action := 'create_partner'; table_name := 'suppliers'; row_id := r.id; partner_id := v_pid;
    detail := coalesce(nullif(btrim(r.full_name), ''), r.company_name);
    RETURN NEXT;
  END LOOP;

  FOR r IN
    SELECT s.id, coalesce(nullif(btrim(s.full_name), ''), s.company_name) AS n, p.id AS pid, p.merged_into_id
    FROM public.suppliers s JOIN public.partners p ON p.supplier_id = s.id
    WHERE p.is_deleted IS TRUE
  LOOP
    run_id := v_run; action := 'skip_deleted_partner'; table_name := 'suppliers'; row_id := r.id;
    partner_id := coalesce(r.merged_into_id, r.pid); detail := r.n;
    RETURN NEXT;
  END LOOP;

  -- c. Role flags a linked partner lacks.
  FOR f IN
    SELECT p.id, 'is_customer' AS col FROM public.partners p
    WHERE p.is_deleted IS NOT TRUE AND p.customer_id IS NOT NULL AND p.is_customer IS NOT TRUE
    UNION ALL
    SELECT p.id, 'is_supplier' FROM public.partners p
    WHERE p.is_deleted IS NOT TRUE AND p.supplier_id IS NOT NULL AND p.is_supplier IS NOT TRUE
    UNION ALL
    SELECT DISTINCT p.id, 'is_owner' FROM public.partners p JOIN public.owner_transactions o ON o.owner_id = p.id
    WHERE p.is_deleted IS NOT TRUE AND p.is_owner IS NOT TRUE
    ORDER BY 2, 1
  LOOP
    IF p_apply THEN
      EXECUTE format('UPDATE public.partners SET %I = true WHERE id = $1', f.col) USING f.id;
      INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
      VALUES ('PARTY-3', v_run, 'partners', f.id, f.col, 'false'::jsonb, 'true'::jsonb, v_uid);
    END IF;
    run_id := v_run; action := 'set_' || substr(f.col, 4); table_name := 'partners'; row_id := f.id; partner_id := f.id;
    detail := NULL;
    RETURN NEXT;
  END LOOP;

  -- d. Consignment shops (module): link each to its party, making one when there is none.
  IF v_has_cons THEN
    FOR r IN EXECUTE
      'SELECT cp.id, cp.customer_id, cp.name, cp.company_name, cp.phone, cp.address, cp.voen
       FROM public.consignment_partners cp WHERE cp.party_id IS NULL ORDER BY cp.created_at, cp.id'
    LOOP
      SELECT x.o_partner, x.o_how, x.o_ambiguous INTO f FROM public._party_for_consignee(r.customer_id, r.voen) x;
      v_pid := f.o_partner;
      IF p_apply THEN
        IF v_pid IS NULL THEN
          v_pid := public._party_create_consignee(r.name, r.company_name, r.phone, r.address, r.voen);
          INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, new_value, created_by)
          SELECT 'PARTY-3', v_run, 'partners', v_pid, to_jsonb(p.*), v_uid FROM public.partners p WHERE p.id = v_pid;
        ELSIF NOT (SELECT p.is_consignee FROM public.partners p WHERE p.id = v_pid) THEN
          UPDATE public.partners SET is_consignee = true WHERE id = v_pid;
          INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
          VALUES ('PARTY-3', v_run, 'partners', v_pid, 'is_consignee', 'false'::jsonb, 'true'::jsonb, v_uid);
        END IF;
        EXECUTE 'UPDATE public.consignment_partners SET party_id = $1 WHERE id = $2' USING v_pid, r.id;
        INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
        VALUES ('PARTY-3', v_run, 'consignment_partners', r.id, 'party_id', 'null'::jsonb, to_jsonb(v_pid), v_uid);
      END IF;
      run_id := v_run;
      action := CASE f.o_how WHEN 'customer' THEN 'link_consignee_customer'
                             WHEN 'voen' THEN 'link_consignee_voen'
                             ELSE 'create_partner' END;
      table_name := 'consignment_partners'; row_id := r.id; partner_id := v_pid;
      detail := coalesce(nullif(btrim(r.company_name), ''), r.name)
                || CASE WHEN f.o_ambiguous > 1 THEN ' (ambiguous: ' || f.o_ambiguous || ' partners with this VÖEN)' ELSE '' END;
      RETURN NEXT;
    END LOOP;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.party_link_roles(boolean) IS
  'PARTY-3: links every customer, supplier, consignment shop and founder to a partner. Lists only unless p_apply; a run is logged in party_migration_log and undone by party_link_roles_undo(run_id).';

-- ─── 3. Undo ────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_link_roles_undo(p_run_id uuid, p_apply boolean DEFAULT false)
RETURNS TABLE (action text, table_name text, row_id uuid, column_name text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  l record;
  fk record;
  v_now jsonb;
  v_refs bigint;
  n bigint;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  IF p_run_id IS NULL THEN
    RAISE EXCEPTION 'run_required: run_id seçin';
  END IF;

  FOR l IN
    SELECT * FROM public.party_migration_log m
    WHERE m.run_id = p_run_id AND m.step = 'PARTY-3' AND m.undone_at IS NULL
    ORDER BY m.id DESC
  LOOP
    table_name := l.table_name; row_id := l.row_id; column_name := l.column_name; detail := NULL;

    IF l.column_name IS NOT NULL THEN
      -- A changed value: put the old one back only while it still holds what the run wrote.
      IF l.table_name NOT IN ('partners', 'consignment_partners') OR to_regclass('public.' || l.table_name) IS NULL THEN
        action := 'conflict'; detail := 'table missing'; RETURN NEXT; CONTINUE;
      END IF;
      EXECUTE format('SELECT to_jsonb(t.%I) FROM public.%I t WHERE t.id = $1', l.column_name, l.table_name)
        INTO v_now USING l.row_id;
      IF v_now IS DISTINCT FROM l.new_value THEN
        action := 'conflict'; detail := 'changed since: ' || coalesce(v_now::text, 'row gone'); RETURN NEXT; CONTINUE;
      END IF;
      IF p_apply THEN
        EXECUTE format('UPDATE public.%1$I t SET %2$I = (jsonb_populate_record(NULL::public.%1$I, jsonb_build_object(%3$L, $1))).%2$I
                        WHERE t.id = $2', l.table_name, l.column_name, l.column_name)
          USING l.old_value, l.row_id;
        UPDATE public.party_migration_log SET undone_at = now() WHERE id = l.id;
      END IF;
      action := 'restore'; detail := l.new_value::text || ' -> ' || coalesce(l.old_value::text, 'null');
      RETURN NEXT;
    ELSE
      -- A partner the run created: delete it only while nothing points at it.
      v_refs := 0;
      FOR fk IN
        SELECT c.conrelid::regclass AS tbl, a.attname AS col
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid = 'public.partners'::regclass
      LOOP
        -- Later undo steps of this run have already cleared consignment links; in a dry run they are still set.
        CONTINUE WHEN NOT p_apply AND fk.tbl = 'public.consignment_partners'::regclass AND EXISTS (
          SELECT 1 FROM public.party_migration_log m2 WHERE m2.run_id = p_run_id AND m2.table_name = 'consignment_partners'
            AND m2.column_name = 'party_id' AND m2.new_value = to_jsonb(l.row_id) AND m2.undone_at IS NULL);
        EXECUTE format('SELECT count(*) FROM %s t WHERE t.%I = $1', fk.tbl, fk.col) INTO n USING l.row_id;
        v_refs := v_refs + n;
      END LOOP;
      -- References without a foreign key (plan §1.2); some tables belong to modules.
      FOR fk IN
        SELECT * FROM (VALUES ('contracts', 'party_id'), ('transactions', 'counterparty_id'),
                              ('stock_lot_movements', 'counterparty_id'), ('document_requests', 'partner_id'),
                              ('calendar_attendees', 'partner_id'), ('guard_findings', 'partner_id')) v(tbl, col)
        WHERE (v.tbl <> 'contracts' OR to_regclass('public.contracts') IS NOT NULL)
          AND EXISTS (SELECT 1 FROM information_schema.columns ic
                      WHERE ic.table_schema = 'public' AND ic.table_name = v.tbl AND ic.column_name = v.col)
      LOOP
        EXECUTE format('SELECT count(*) FROM public.%I t WHERE t.%I::text = $1', fk.tbl, fk.col) INTO n USING l.row_id::text;
        v_refs := v_refs + n;
      END LOOP;

      IF v_refs > 0 THEN
        action := 'kept_referenced'; detail := v_refs || ' rows point at it'; RETURN NEXT; CONTINUE;
      END IF;
      IF p_apply THEN
        DELETE FROM public.partners p WHERE p.id = l.row_id;
        UPDATE public.party_migration_log SET undone_at = now() WHERE id = l.id;
      END IF;
      action := 'delete_partner'; detail := l.new_value ->> 'name';
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.party_link_roles_undo(uuid, boolean) IS
  'PARTY-3: puts a party_link_roles run back (lists only unless p_apply). Keeps values changed since and partners something points at.';

REVOKE ALL ON FUNCTION public.party_link_roles(boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_link_roles_undo(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.party_link_roles(boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.party_link_roles_undo(uuid, boolean) TO service_role;

-- ─── 4. Triggers that keep new rows linked ──────────────────────────────────

-- A new consignment shop, or a new settlement customer: its party, as the backfill finds or makes it.
CREATE OR REPLACE FUNCTION public.party_link_consignee()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  f record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.customer_id IS NOT DISTINCT FROM OLD.customer_id OR NEW.customer_id IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT x.o_partner, x.o_how INTO f FROM public._party_for_consignee(NEW.customer_id, NULL) x;
    IF f.o_partner IS NULL THEN RETURN NEW; END IF;
    NEW.party_id := f.o_partner;
  ELSIF NEW.party_id IS NULL THEN
    SELECT x.o_partner, x.o_how INTO f FROM public._party_for_consignee(NEW.customer_id, NEW.voen) x;
    NEW.party_id := coalesce(f.o_partner,
      public._party_create_consignee(NEW.name, NEW.company_name, NEW.phone, NEW.address, NEW.voen));
  END IF;
  UPDATE public.partners SET is_consignee = true WHERE id = NEW.party_id AND is_consignee IS NOT TRUE;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.party_link_consignee() FROM PUBLIC, anon, authenticated;

DO $party3t$
BEGIN
  IF to_regclass('public.consignment_partners') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_party_link_consignee ON public.consignment_partners';
    EXECUTE 'CREATE TRIGGER trg_party_link_consignee BEFORE INSERT OR UPDATE OF customer_id ON public.consignment_partners
               FOR EACH ROW EXECUTE FUNCTION public.party_link_consignee()';
  END IF;
END
$party3t$;

-- A founder transaction: its partner is an owner.
CREATE OR REPLACE FUNCTION public.party_mark_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.partners SET is_owner = true WHERE id = NEW.owner_id AND is_owner IS NOT TRUE;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.party_mark_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_party_mark_owner ON public.owner_transactions;
CREATE TRIGGER trg_party_mark_owner
  AFTER INSERT OR UPDATE OF owner_id ON public.owner_transactions
  FOR EACH ROW EXECUTE FUNCTION public.party_mark_owner();
