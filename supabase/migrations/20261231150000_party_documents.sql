-- PARTY-9: documents point at the counterparty (row 10 of docs/generalization/PARTY-unification-plan.md).
-- Needs PARTY-3 (20261231100000: consignment_partners.party_id, party_migration_log) and PARTY-5
-- (20261231120000: merge_parties).
--
-- Sales and purchases already carry partner_id. The other documents know only a customer, a supplier or a
-- consignment shop. Each gets a column that points at the counterparty (Tərəfdaş, public.partners):
--   expenses, import_cost_lines, import_payables, import_prepayments, production_outsourcing: party_id (supplier)
--   import_shipments: party_id (supplier), carrier_party_id (carrier)
--   production_orders: customer_party_id, supplier_party_id, subcontractor_party_id
--   production_contracts, deals, consignments: party_id (customer)
--   contracts: counterparty_id (its party_id already holds a customer's or supplier's id)
--   consignment_dispatches / _inventory / _monthly_reports / _returns: party_id (the shop's counterparty)
-- Tables of modules that are not installed are left out.
--
-- 1. The columns (empty), their foreign keys and indexes.
-- 2. Triggers: a new document, or one whose customer / supplier / shop is changed, gets the column filled.
--    A shop that moves to another counterparty takes its consignment documents along.
-- 3. party_fill_documents(p_apply boolean DEFAULT false): the one-off backfill of the existing documents.
--    Lists counts; with true it fills, logging every row in party_migration_log under one run_id.
--      fill = the column was empty; correct = it pointed at another counterparty;
--      unresolved = the customer / supplier / shop has no live counterparty (run party_link_roles first);
--      failed = another rule refused the update of those rows (left as they were).
--    Rows of expenses and production_outsourcing filled by it also get an audit-log line.
-- 4. party_fill_documents_undo(p_run_id, p_apply boolean DEFAULT false): puts a run back; a value changed
--    since is kept (conflict).
-- 5. _party_ref_columns (PARTY-5): a merge no longer lists the consignment documents' party_id, because the
--    shop's own move already carries them (listing both would make the undo see false conflicts).
--
-- This file fills nothing. Admins only when called by a signed-in user; the SQL editor (no user) and
-- service_role may call the functions. Safe to re-run.

-- ─── Which document column comes from which record ──────────────────────────

-- p_src holds the id of a customer / supplier ('any') or of a consignment shop ('consignee').
CREATE OR REPLACE FUNCTION public._party_document_columns()
RETURNS TABLE (tbl text, src text, role text, dst text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.tbl, v.src, v.role, v.dst
  FROM (VALUES
    ('expenses', 'supplier_id', 'any', 'party_id'),
    ('import_shipments', 'supplier_id', 'any', 'party_id'),
    ('import_shipments', 'carrier_id', 'any', 'carrier_party_id'),
    ('import_cost_lines', 'partner_id', 'any', 'party_id'),
    ('import_payables', 'partner_id', 'any', 'party_id'),
    ('import_prepayments', 'partner_id', 'any', 'party_id'),
    ('production_orders', 'customer_id', 'any', 'customer_party_id'),
    ('production_orders', 'supplier_id', 'any', 'supplier_party_id'),
    ('production_orders', 'subcontractor_id', 'any', 'subcontractor_party_id'),
    ('production_outsourcing', 'supplier_id', 'any', 'party_id'),
    ('production_contracts', 'customer_id', 'any', 'party_id'),
    ('deals', 'client_id', 'any', 'party_id'),
    ('contracts', 'party_id', 'any', 'counterparty_id'),
    ('consignments', 'customer_id', 'any', 'party_id'),
    ('consignment_dispatches', 'partner_id', 'consignee', 'party_id'),
    ('consignment_inventory', 'partner_id', 'consignee', 'party_id'),
    ('consignment_monthly_reports', 'partner_id', 'consignee', 'party_id'),
    ('consignment_returns', 'partner_id', 'consignee', 'party_id')
  ) v(tbl, src, role, dst)
  WHERE EXISTS (SELECT 1 FROM information_schema.columns ic
                WHERE ic.table_schema = 'public' AND ic.table_name = v.tbl AND ic.column_name = v.src
                  AND ic.data_type = 'uuid')
    AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('public.' || v.tbl) AND c.relkind IN ('r', 'p'))
  ORDER BY 1, 4;
$$;

-- ─── 1. Columns ─────────────────────────────────────────────────────────────

DO $party9$
DECLARE
  c record;
  v_fk text;
BEGIN
  FOR c IN SELECT * FROM public._party_document_columns() LOOP
    v_fk := c.tbl || '_' || c.dst || '_party_fkey';
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS %I uuid', c.tbl, c.dst);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conname = v_fk
                     AND k.conrelid = to_regclass('public.' || c.tbl)) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.partners(id) ON DELETE SET NULL',
                     c.tbl, v_fk, c.dst);
    END IF;
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (%I)', 'idx_' || c.tbl || '_' || c.dst, c.tbl, c.dst);
    EXECUTE format('COMMENT ON COLUMN public.%I.%I IS %L', c.tbl, c.dst,
                   'PARTY-9: the counterparty (partners row) of ' || c.src || '. Kept filled by a trigger.');
  END LOOP;
END
$party9$;

-- ─── Resolving ──────────────────────────────────────────────────────────────

-- The live counterparty of a customer, supplier or consignment shop id; a merged card leads to the one it was
-- merged into. NULL when there is none.
CREATE OR REPLACE FUNCTION public._party_for_document(p_role text, p_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_deleted boolean;
  v_next uuid;
  i integer;
BEGIN
  IF p_id IS NULL THEN RETURN NULL; END IF;
  IF p_role = 'consignee' THEN
    IF to_regclass('public.consignment_partners') IS NULL THEN RETURN NULL; END IF;
    EXECUTE 'SELECT k.party_id FROM public.consignment_partners k WHERE k.id = $1' INTO v_id USING p_id;
  ELSE
    SELECT p.id INTO v_id FROM public.partners p
    WHERE p.customer_id = p_id OR p.supplier_id = p_id
    ORDER BY (p.is_deleted IS TRUE), p.created_at NULLS LAST, p.id
    LIMIT 1;
  END IF;
  FOR i IN 1..20 LOOP
    EXIT WHEN v_id IS NULL;
    SELECT p.is_deleted, p.merged_into_id INTO v_deleted, v_next FROM public.partners p WHERE p.id = v_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF v_deleted IS NOT TRUE THEN RETURN v_id; END IF;
    v_id := v_next;
  END LOOP;
  RETURN NULL;
END;
$$;

-- ─── 2. Triggers ────────────────────────────────────────────────────────────

-- Arguments: source column, role, column to fill.
CREATE OR REPLACE FUNCTION public.party_fill_document()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_src text := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The same customer / supplier saved again: the column stays as it is.
    IF v_src IS NOT DISTINCT FROM (to_jsonb(OLD) ->> TG_ARGV[0]) THEN RETURN NEW; END IF;
  ELSIF v_src IS NULL THEN
    RETURN NEW;
  END IF;
  NEW := jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[2], public._party_for_document(TG_ARGV[1], v_src::uuid)));
  RETURN NEW;
END;
$$;

DO $party9t$
DECLARE
  c record;
  v_trg text;
BEGIN
  FOR c IN SELECT * FROM public._party_document_columns() LOOP
    v_trg := 'trg_party_document_' || c.dst;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', v_trg, c.tbl);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF %I ON public.%I
                      FOR EACH ROW EXECUTE FUNCTION public.party_fill_document(%L, %L, %L)',
                   v_trg, c.src, c.tbl, c.src, c.role, c.dst);
  END LOOP;
END
$party9t$;

-- A shop that is linked to another counterparty (or merged): its documents follow.
CREATE OR REPLACE FUNCTION public.party_consignee_documents()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c record;
  v_party uuid := public._party_for_document('consignee', NEW.id);
BEGIN
  FOR c IN SELECT * FROM public._party_document_columns() d WHERE d.role = 'consignee' LOOP
    EXECUTE format('UPDATE public.%1$I SET %2$I = $1 WHERE %3$I = $2 AND %2$I IS DISTINCT FROM $1', c.tbl, c.dst, c.src)
      USING v_party, NEW.id;
  END LOOP;
  RETURN NULL;
END;
$$;

DO $party9c$
BEGIN
  IF to_regclass('public.consignment_partners') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_party_consignee_documents ON public.consignment_partners';
    EXECUTE 'CREATE TRIGGER trg_party_consignee_documents AFTER UPDATE ON public.consignment_partners
               FOR EACH ROW WHEN (OLD.party_id IS DISTINCT FROM NEW.party_id)
               EXECUTE FUNCTION public.party_consignee_documents()';
  END IF;
END
$party9c$;

-- ─── 3. Backfill ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_fill_documents(p_apply boolean DEFAULT false)
RETURNS TABLE (run_id uuid, table_name text, column_name text, action text, n bigint, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_run uuid := CASE WHEN p_apply THEN gen_random_uuid() END;
  c record;
  r record;
  v_fill bigint;
  v_correct bigint;
  v_none bigint;
  v_failed bigint;
  v_error text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;

  FOR c IN SELECT * FROM public._party_document_columns() LOOP
    v_fill := 0; v_correct := 0; v_none := 0; v_failed := 0; v_error := NULL;
    -- Each customer / supplier / shop is looked up once.
    FOR r IN EXECUTE format(
      'WITH s AS MATERIALIZED (
         SELECT x.id, public._party_for_document(%4$L, x.id) AS party
         FROM (SELECT DISTINCT t.%1$I AS id FROM public.%3$I t WHERE t.%1$I IS NOT NULL) x)
       SELECT t.id, t.%2$I AS old, s.party FROM public.%3$I t JOIN s ON s.id = t.%1$I
       WHERE s.party IS NULL OR t.%2$I IS DISTINCT FROM s.party
       ORDER BY t.id', c.src, c.dst, c.tbl, c.role)
    LOOP
      IF r.party IS NULL THEN
        v_none := v_none + 1;
        CONTINUE;
      END IF;
      IF p_apply THEN
        BEGIN
          EXECUTE format('UPDATE public.%I SET %I = $1 WHERE id = $2', c.tbl, c.dst) USING r.party, r.id;
          INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
          VALUES ('PARTY-9', v_run, c.tbl, r.id, c.dst, coalesce(to_jsonb(r.old), 'null'::jsonb), to_jsonb(r.party), auth.uid());
        EXCEPTION WHEN OTHERS THEN
          v_failed := v_failed + 1;
          v_error := coalesce(v_error, SQLERRM);
          CONTINUE;
        END;
      END IF;
      IF r.old IS NULL THEN v_fill := v_fill + 1; ELSE v_correct := v_correct + 1; END IF;
    END LOOP;
    RETURN QUERY
    SELECT v_run, c.tbl, c.dst, a.action, a.n, CASE WHEN a.action = 'failed' THEN v_error END
    FROM (VALUES ('fill', v_fill), ('correct', v_correct), ('unresolved', v_none), ('failed', v_failed)) a(action, n)
    WHERE a.n > 0;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.party_fill_documents(boolean) IS
  'PARTY-9: fills the counterparty columns of existing documents. Lists counts only unless p_apply; a run is logged in party_migration_log and undone by party_fill_documents_undo(run_id).';

-- ─── 4. Undo ────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_fill_documents_undo(p_run_id uuid, p_apply boolean DEFAULT false)
RETURNS TABLE (table_name text, column_name text, action text, n bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  c record;
  l record;
  v_now jsonb;
  v_back bigint;
  v_conflict bigint;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  IF p_run_id IS NULL THEN
    RAISE EXCEPTION 'run_required: run_id seçin';
  END IF;

  FOR c IN SELECT * FROM public._party_document_columns() LOOP
    v_back := 0; v_conflict := 0;
    FOR l IN
      SELECT m.* FROM public.party_migration_log m
      WHERE m.run_id = p_run_id AND m.step = 'PARTY-9' AND m.undone_at IS NULL
        AND m.table_name = c.tbl AND m.column_name = c.dst
      ORDER BY m.id DESC
    LOOP
      EXECUTE format('SELECT to_jsonb(t.%I) FROM public.%I t WHERE t.id = $1', c.dst, c.tbl) INTO v_now USING l.row_id;
      IF v_now IS DISTINCT FROM l.new_value THEN
        v_conflict := v_conflict + 1;
        CONTINUE;
      END IF;
      IF p_apply THEN
        EXECUTE format('UPDATE public.%I SET %I = $1 WHERE id = $2', c.tbl, c.dst)
          USING (l.old_value #>> '{}')::uuid, l.row_id;
        UPDATE public.party_migration_log SET undone_at = now() WHERE id = l.id;
      END IF;
      v_back := v_back + 1;
    END LOOP;
    RETURN QUERY
    SELECT c.tbl, c.dst, a.action, a.n
    FROM (VALUES ('restore', v_back), ('conflict', v_conflict)) a(action, n)
    WHERE a.n > 0;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.party_fill_documents_undo(uuid, boolean) IS
  'PARTY-9: puts a party_fill_documents run back (lists counts only unless p_apply). Keeps values changed since.';

-- ─── 5. Merge: the consignment documents follow their shop ──────────────────

-- As in 20261231120000_party_merge, plus the last condition of the first part.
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
    -- PARTY-9: these follow consignment_partners.party_id (trigger), which the merge moves and logs.
    AND NOT (p_kind = 'partners' AND EXISTS (
      SELECT 1 FROM public._party_document_columns() d
      WHERE d.role = 'consignee' AND c.conrelid = to_regclass('public.' || d.tbl) AND a.attname = d.dst))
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

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public._party_document_columns() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._party_for_document(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_fill_document() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_consignee_documents() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_fill_documents(boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_fill_documents_undo(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._party_ref_columns(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._party_document_columns() TO service_role;
GRANT EXECUTE ON FUNCTION public._party_for_document(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.party_fill_documents(boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.party_fill_documents_undo(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public._party_ref_columns(text) TO service_role;
