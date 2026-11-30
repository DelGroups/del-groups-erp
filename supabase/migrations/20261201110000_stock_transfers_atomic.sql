-- ============================================================================
-- STK-1: stock transfers between warehouses, safe and complete
-- (docs/prompts/TRANSFERS-CASH-AND-STOCK-2026-11-13.md, STK-1).
--
-- post_stock_transfer already exists (LOT-3, 20261115120000_lot_outbound.sql): one transaction for
-- header, lines, stock and lots. This file replaces it (CREATE OR REPLACE, lots kept as they are) and adds:
--   * numbers from a sequence: TRN-<year>-<6 digits> (the old random 4-digit numbers could collide);
--   * an idempotency key (a double click makes one transfer);
--   * refusals: a date in the future, kits and services (they hold no stock of their own), a back-dated
--     transfer that would make the source warehouse negative at that moment;
--   * the same product on two plain lines is merged into one line;
--   * the document date (use_document_date) dates the stock movements;
--   * line numbers; stock_movements.source_line_id = the line.
-- and cancel_stock_transfer: everything moves back (lots back to the lots they came from), reference types
-- TRANSFER_CANCEL_OUT / TRANSFER_CANCEL_IN, status 'cancelled' with who / when / why; refused when the goods
-- already left the target. Nothing is deleted.
--
-- No journal entry: FIFO layers (inventory_batches) have no warehouse and every warehouse is on the one
-- inventory account 1300, so moving goods between warehouses changes no ledger balance.
--
-- Both functions are called by the server (service role) after it has checked can_manage_warehouses and
-- the user's warehouse scope; browsers cannot call them. Safe to re-run.
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.stock_transfer_no_seq;
REVOKE ALL ON SEQUENCE public.stock_transfer_no_seq FROM PUBLIC, anon, authenticated;

DO $do$
BEGIN
  IF to_regclass('public.stock_transfers') IS NOT NULL AND to_regclass('public.stock_transfer_items') IS NOT NULL THEN
    ALTER TABLE public.stock_transfers ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
    ALTER TABLE public.stock_transfers ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
    ALTER TABLE public.stock_transfers ADD COLUMN IF NOT EXISTS cancelled_by UUID;
    ALTER TABLE public.stock_transfers ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_transfers_idempotency ON public.stock_transfers (idempotency_key) WHERE idempotency_key IS NOT NULL;
    ALTER TABLE public.stock_transfer_items ADD COLUMN IF NOT EXISTS line_no INTEGER;
    ALTER TABLE public.stock_transfers DROP CONSTRAINT IF EXISTS stock_transfers_status_check;
    ALTER TABLE public.stock_transfers ADD CONSTRAINT stock_transfers_status_check CHECK (status IN ('pending', 'completed', 'cancelled'));
  END IF;
END
$do$;

-- The first moment a back-dated out move makes a warehouse negative (NULL = fine).
CREATE OR REPLACE FUNCTION public._stock_transfer_negative_at(p_product UUID, p_warehouse UUID, p_from TIMESTAMPTZ)
RETURNS TABLE (at TIMESTAMPTZ, shortfall NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT x.ts, round(-x.bal, 4)
  FROM (
    SELECT e.ts,
           public.stock_available(p_product, p_warehouse)
             - COALESCE(SUM(e.qty) OVER (ORDER BY e.ts DESC, e.ev_key DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS bal
    FROM public._stock_events(p_product, p_warehouse) e
  ) x
  WHERE x.ts >= p_from AND x.bal < -0.0005
  ORDER BY x.ts
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public._stock_transfer_negative_at(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- ─── Post ───────────────────────────────────────────────────────────────────
-- p_payload: {from_warehouse_id, to_warehouse_id, transfer_date, reference_number?, notes?, created_by?, idempotency_key?,
--   items: [{product_id, offcut_id?, quantity, product_code?, product_name?, unit?, barcode?, available_stock?, lots?: [{lot_id, qty}]}]}
-- Returns {success, transfer_id, reference_number[, replayed]}; a refused transfer raises and nothing moves.
DO $do$
BEGIN
  IF to_regclass('public.stock_transfers') IS NULL OR to_regclass('public.stock_transfer_items') IS NULL THEN
    RAISE NOTICE 'stock_transfers is not installed: post_stock_transfer is not replaced';
    RETURN;
  END IF;
  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.post_stock_transfer(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from    UUID := public._lot_uuid(p_payload ->> 'from_warehouse_id');
  v_to      UUID := public._lot_uuid(p_payload ->> 'to_warehouse_id');
  v_user    UUID := public._lot_uuid(p_payload ->> 'created_by');
  v_key     TEXT := NULLIF(btrim(p_payload ->> 'idempotency_key'), '');
  v_date    DATE;
  v_ref     TEXT := NULLIF(btrim(p_payload ->> 'reference_number'), '');
  v_raw     JSONB := '[]'::jsonb;
  v_lines   JSONB := '[]'::jsonb;
  v_item    JSONB;
  v_pid     UUID;
  v_offcut  UUID;
  v_qty     NUMERIC;
  v_mode    TEXT;
  v_service BOOLEAN;
  v_avail   NUMERIC;
  v_name    TEXT;
  v_unit    TEXT;
  v_id      UUID;
  v_line_id UUID;
  v_lots    JSONB;
  v_desc    TEXT;
  v_n       INTEGER := 0;
  v_existing public.stock_transfers%ROWTYPE;
  v_ts      TIMESTAMPTZ;
  v_bad     RECORD;
  v_wname   TEXT;
BEGIN
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.stock_transfers WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('success', true, 'transfer_id', v_existing.id, 'reference_number', v_existing.reference_number, 'replayed', true);
    END IF;
  END IF;

  BEGIN
    v_date := COALESCE(NULLIF(p_payload ->> 'transfer_date', '')::date, public.document_today());
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tarix düzgün deyil';
  END;
  IF v_from IS NULL OR v_to IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Anbarları seçin';
  END IF;
  IF v_from = v_to THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Çıxış və giriş anbarı eyni ola bilməz';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_from) OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_to) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Anbar tapılmadı';
  END IF;
  IF v_date > public.document_today() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gələcək tarixlə transfer etmək olmaz';
  END IF;

  IF jsonb_typeof(p_payload -> 'items') = 'array' THEN
    SELECT COALESCE(jsonb_agg(value ORDER BY ord), '[]'::jsonb) INTO v_raw
    FROM jsonb_array_elements(p_payload -> 'items') WITH ORDINALITY AS a(value, ord)
    WHERE public._lot_uuid(value ->> 'product_id') IS NOT NULL AND COALESCE(NULLIF(value ->> 'quantity', '')::numeric, 0) > 0;
  END IF;
  -- The same product on two plain lines (no offcut, no chosen lots) becomes one line; the rest stay as they are.
  SELECT COALESCE(jsonb_agg(line ORDER BY first_ord), '[]'::jsonb) INTO v_lines
  FROM (
    SELECT (array_agg(value ORDER BY ord))[1] || jsonb_build_object('quantity', SUM((value ->> 'quantity')::numeric)) AS line, MIN(ord) AS first_ord
    FROM jsonb_array_elements(v_raw) WITH ORDINALITY AS a(value, ord)
    WHERE public._lot_uuid(value ->> 'offcut_id') IS NULL
      AND NOT (jsonb_typeof(value -> 'lots') = 'array' AND jsonb_array_length(value -> 'lots') > 0)
    GROUP BY value ->> 'product_id'
    UNION ALL
    SELECT value, ord
    FROM jsonb_array_elements(v_raw) WITH ORDINALITY AS a(value, ord)
    WHERE public._lot_uuid(value ->> 'offcut_id') IS NOT NULL
       OR (jsonb_typeof(value -> 'lots') = 'array' AND jsonb_array_length(value -> 'lots') > 0)
  ) s;
  IF jsonb_array_length(v_lines) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ən azı bir sətir əlavə edin';
  END IF;

  -- Everything is checked before anything moves: products, quantities, offcuts, chosen lots.
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
    v_pid := (v_item ->> 'product_id')::uuid;
    v_offcut := public._lot_uuid(v_item ->> 'offcut_id');
    v_qty := (v_item ->> 'quantity')::numeric;
    SELECT p.name, p.inventory_mode, COALESCE(p.is_service, false) INTO v_name, v_mode, v_service FROM public.products p WHERE p.id = v_pid FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = format('Məhsul tapılmadı: %s', v_pid);
    END IF;
    v_name := COALESCE(NULLIF(v_item ->> 'product_name', ''), v_name);
    IF v_service THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: xidmətin anbar qalığı yoxdur, transfer edilə bilməz', v_name);
    END IF;
    IF EXISTS (SELECT 1 FROM public.product_bom b WHERE b.parent_product_id = v_pid) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: dəst (komplekt) öz qalığını saxlamır; tərkib hissələrini transfer edin', v_name);
    END IF;
    IF v_offcut IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.polywood_pieces pp WHERE pp.id = v_offcut AND pp.product_id = v_pid AND pp.warehouse_id = v_from
                     AND COALESCE(pp.status, 'available') = 'available') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: qırıq parça çıxış anbarında tapılmadı', v_name);
      END IF;
    ELSE
      IF v_mode IS DISTINCT FROM 'polywood' THEN
        v_avail := public.stock_available(v_pid, v_from);
      ELSE
        v_avail := COALESCE(NULLIF(v_item ->> 'available_stock', '')::numeric, v_qty);
      END IF;
      IF COALESCE(v_avail, 0) + 0.000001 < v_qty THEN
        SELECT name INTO v_wname FROM public.warehouses WHERE id = v_from;
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: transfer miqdarı mövcud qalıqdan çoxdur (%s anbarında %s var, %s lazımdır)',
          v_name, COALESCE(v_wname, '?'), round(COALESCE(v_avail, 0), 3), round(v_qty, 3));
      END IF;
      IF jsonb_typeof(v_item -> 'lots') = 'array' AND jsonb_array_length(v_item -> 'lots') > 0 THEN
        PERFORM public._lot_check_choice(v_pid, v_from, v_qty, v_item -> 'lots', v_user);
      END IF;
    END IF;
  END LOOP;

  -- Dates the stock movements (and refuses a closed period).
  PERFORM public.use_document_date(v_date);

  IF v_ref IS NULL THEN
    v_ref := 'TRN-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.stock_transfer_no_seq')::text, 6, '0');
  END IF;
  v_desc := 'Anbarlar arası transfer — ' || v_ref;

  INSERT INTO public.stock_transfers (reference_number, from_warehouse_id, to_warehouse_id, transfer_date, status, notes, created_by, idempotency_key)
  VALUES (v_ref, v_from, v_to, v_date, 'completed', NULLIF(btrim(p_payload ->> 'notes'), ''), v_user, v_key)
  RETURNING id INTO v_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
    v_n := v_n + 1;
    v_pid := (v_item ->> 'product_id')::uuid;
    v_offcut := public._lot_uuid(v_item ->> 'offcut_id');
    v_qty := (v_item ->> 'quantity')::numeric;

    INSERT INTO public.stock_transfer_items (transfer_id, product_id, offcut_id, quantity, product_code, product_name, unit, barcode, line_no)
    VALUES (v_id, v_pid, v_offcut, v_qty, v_item ->> 'product_code', v_item ->> 'product_name', v_item ->> 'unit',
            NULLIF(v_item ->> 'barcode', ''), v_n)
    RETURNING id INTO v_line_id;

    IF v_offcut IS NOT NULL THEN
      -- The piece moves; the lot triggers move its lot with it.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'stock_transfer', 'doc_id', v_id, 'doc_line_id', v_line_id, 'doc_no', v_ref, 'product_id', v_pid,
        'counterparty_type', 'warehouse', 'counterparty_id', v_to));
      UPDATE public.polywood_pieces SET warehouse_id = v_to WHERE id = v_offcut;
      PERFORM public.lot_ctx_end();
    ELSE
      v_lots := CASE WHEN jsonb_typeof(v_item -> 'lots') = 'array' AND jsonb_array_length(v_item -> 'lots') > 0
                     THEN v_item -> 'lots' END;
      -- Out of the source: the chosen lots, else FEFO.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'stock_transfer', 'doc_id', v_id, 'doc_line_id', v_line_id, 'doc_no', v_ref, 'product_id', v_pid,
        'counterparty_type', 'warehouse', 'counterparty_id', v_to)
        || CASE WHEN v_lots IS NOT NULL THEN jsonb_build_object('lots', v_lots) ELSE '{}'::jsonb END);
      PERFORM public.adjust_warehouse_stock(v_pid, v_from, -v_qty);
      -- Into the target: the same lots.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'stock_transfer', 'doc_id', v_id, 'doc_line_id', v_line_id, 'doc_no', v_ref, 'product_id', v_pid,
        'counterparty_type', 'warehouse', 'counterparty_id', v_from, 'mode', 'mirror',
        'mirror_of', jsonb_build_object('doc_type', 'stock_transfer', 'doc_id', v_id, 'doc_line_id', v_line_id)));
      PERFORM public.adjust_warehouse_stock(v_pid, v_to, v_qty);
      PERFORM public.lot_ctx_end();
    END IF;

    SELECT unit INTO v_unit FROM public.products WHERE id = v_pid;
    INSERT INTO public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, source_line_id, description, created_by)
    VALUES (v_pid, v_from, 'out', v_qty, COALESCE(v_unit, NULLIF(v_item ->> 'unit', ''), 'Ədəd'), 'TRANSFER_OUT', v_id, v_line_id, v_desc, v_user),
           (v_pid, v_to,   'in',  v_qty, COALESCE(v_unit, NULLIF(v_item ->> 'unit', ''), 'Ədəd'), 'TRANSFER_IN',  v_id, v_line_id, v_desc, v_user);
  END LOOP;

  -- A back-dated transfer must not make the source negative at any moment after its date.
  IF v_date < public.document_today() THEN
    SELECT MIN(created_at) INTO v_ts FROM public.stock_movements WHERE reference_type = 'TRANSFER_OUT' AND reference_id = v_id;
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_lines) WHERE public._lot_uuid(value ->> 'offcut_id') IS NULL LOOP
      v_pid := (v_item ->> 'product_id')::uuid;
      SELECT * INTO v_bad FROM public._stock_transfer_negative_at(v_pid, v_from, v_ts);
      IF FOUND THEN
        SELECT name INTO v_name FROM public.products WHERE id = v_pid;
        SELECT name INTO v_wname FROM public.warehouses WHERE id = v_from;
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: %s tarixində %s anbarında qalıq çatmır (%s əskik). Tarixi dəyişin.',
          COALESCE(v_name, '?'), to_char(v_bad.at AT TIME ZONE 'Asia/Baku', 'DD.MM.YYYY'), COALESCE(v_wname, '?'), v_bad.shortfall);
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('success', true, 'transfer_id', v_id, 'reference_number', v_ref);
END;
$$
  $fn$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.post_stock_transfer(JSONB) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.post_stock_transfer(JSONB) TO service_role';
END
$do$;

-- ─── Cancel ─────────────────────────────────────────────────────────────────
DO $do$
BEGIN
  IF to_regclass('public.stock_transfers') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.cancel_stock_transfer(p_transfer_id UUID, p_reason TEXT, p_user UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT := NULLIF(btrim(p_reason), '');
  v_t      public.stock_transfers%ROWTYPE;
  v_line   public.stock_transfer_items%ROWTYPE;
  v_avail  NUMERIC;
  v_mode   TEXT;
  v_name   TEXT;
  v_wname  TEXT;
  v_unit   TEXT;
  v_desc   TEXT;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ləğv etmə səbəbini yazın';
  END IF;
  SELECT * INTO v_t FROM public.stock_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Transfer tapılmadı'; END IF;
  IF v_t.status = 'cancelled' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Transfer artıq ləğv edilib'; END IF;
  IF v_t.status <> 'completed' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Yalnız tamamlanmış transfer ləğv edilə bilər'; END IF;

  PERFORM public.use_document_date(public.document_today());
  SELECT name INTO v_wname FROM public.warehouses WHERE id = v_t.to_warehouse_id;

  -- Check every line first: the goods must still be in the target.
  FOR v_line IN SELECT * FROM public.stock_transfer_items WHERE transfer_id = v_t.id LOOP
    SELECT name, inventory_mode INTO v_name, v_mode FROM public.products WHERE id = v_line.product_id FOR UPDATE;
    v_name := COALESCE(v_line.product_name, v_name, '?');
    IF v_line.offcut_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.polywood_pieces WHERE id = v_line.offcut_id AND warehouse_id = v_t.to_warehouse_id AND COALESCE(status, 'available') = 'available') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: qırıq parça artıq %s anbarında deyil; transfer ləğv edilə bilməz', v_name, COALESCE(v_wname, '?'));
      END IF;
    ELSIF v_mode IS DISTINCT FROM 'polywood' THEN
      v_avail := public.stock_available(v_line.product_id, v_t.to_warehouse_id);
      IF COALESCE(v_avail, 0) + 0.000001 < v_line.quantity THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s: mal artıq %s anbarından çıxıb (%s var, %s lazımdır); transfer ləğv edilə bilməz',
          v_name, COALESCE(v_wname, '?'), round(COALESCE(v_avail, 0), 3), round(v_line.quantity, 3));
      END IF;
    END IF;
  END LOOP;

  v_desc := 'Transfer ləğvi — ' || v_t.reference_number;
  FOR v_line IN SELECT * FROM public.stock_transfer_items WHERE transfer_id = v_t.id LOOP
    IF v_line.offcut_id IS NOT NULL THEN
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'stock_transfer', 'doc_id', v_t.id, 'doc_line_id', v_line.id, 'doc_no', v_t.reference_number, 'product_id', v_line.product_id,
        'counterparty_type', 'warehouse', 'counterparty_id', v_t.to_warehouse_id, 'mode', 'reverse',
        'reverse_of', jsonb_build_object('doc_type', 'stock_transfer', 'doc_id', v_t.id, 'doc_line_id', v_line.id)));
      UPDATE public.polywood_pieces SET warehouse_id = v_t.from_warehouse_id WHERE id = v_line.offcut_id;
      PERFORM public.lot_ctx_end();
    ELSE
      -- Out of the target from the lots it came in on, back into the source on the lots it left.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'stock_transfer', 'doc_id', v_t.id, 'doc_line_id', v_line.id, 'doc_no', v_t.reference_number, 'product_id', v_line.product_id,
        'counterparty_type', 'warehouse', 'counterparty_id', v_t.from_warehouse_id, 'mode', 'reverse',
        'reverse_of', jsonb_build_object('doc_type', 'stock_transfer', 'doc_id', v_t.id, 'doc_line_id', v_line.id)));
      PERFORM public.adjust_warehouse_stock(v_line.product_id, v_t.to_warehouse_id, -v_line.quantity);
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'stock_transfer', 'doc_id', v_t.id, 'doc_line_id', v_line.id, 'doc_no', v_t.reference_number, 'product_id', v_line.product_id,
        'counterparty_type', 'warehouse', 'counterparty_id', v_t.to_warehouse_id, 'mode', 'reverse',
        'reverse_of', jsonb_build_object('doc_type', 'stock_transfer', 'doc_id', v_t.id, 'doc_line_id', v_line.id)));
      PERFORM public.adjust_warehouse_stock(v_line.product_id, v_t.from_warehouse_id, v_line.quantity);
      PERFORM public.lot_ctx_end();
    END IF;
    SELECT unit INTO v_unit FROM public.products WHERE id = v_line.product_id;
    INSERT INTO public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, source_line_id, description, created_by)
    VALUES (v_line.product_id, v_t.to_warehouse_id, 'out', v_line.quantity, COALESCE(v_unit, v_line.unit, 'Ədəd'), 'TRANSFER_CANCEL_OUT', v_t.id, v_line.id, v_desc, p_user),
           (v_line.product_id, v_t.from_warehouse_id, 'in', v_line.quantity, COALESCE(v_unit, v_line.unit, 'Ədəd'), 'TRANSFER_CANCEL_IN', v_t.id, v_line.id, v_desc, p_user);
  END LOOP;

  UPDATE public.stock_transfers
  SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = p_user, cancel_reason = v_reason, updated_at = NOW()
  WHERE id = v_t.id;
  RETURN jsonb_build_object('success', true, 'transfer_id', v_t.id);
END;
$$
  $fn$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.cancel_stock_transfer(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.cancel_stock_transfer(UUID, TEXT, UUID) TO service_role';
END
$do$;

NOTIFY pgrst, 'reload schema';
