-- ============================================================================
-- STK-3: fix of post_stock_transfer from 20261201110000_stock_transfers_atomic.sql (STK-1).
--
-- The bug: the step that merges lines tested "the line has chosen lots" with
--   NOT (jsonb_typeof(value -> 'lots') = 'array' AND jsonb_array_length(value -> 'lots') > 0)
-- For a line without a "lots" key (every automatic / FEFO line) that is NULL, not true, so the line was
-- dropped from both halves of the UNION. A transfer of plain lines only was refused ("Ən azı bir sətir
-- əlavə edin"); a transfer mixing chosen-lot lines and plain lines moved only the chosen-lot lines and
-- silently left the plain lines out (stock and lots stayed consistent, the document was incomplete).
-- The test supabase/tests/lot_outbound.sql caught it on CI.
--
-- The fix: the same function with that test written NULL-safe (COALESCE(..., false)). Everything else is
-- unchanged (numbering, idempotency, kits / services refused, back-date check, lots with the goods).
-- 20261201110000 must have run before this file (it adds the columns and the sequence). Safe to re-run.
-- ============================================================================

DO $do$
BEGIN
  IF to_regprocedure('public.cancel_stock_transfer(uuid, text, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Run supabase/migrations/20261201110000_stock_transfers_atomic.sql before 20261201130000_stock_transfer_plain_lines.sql';
  END IF;
END
$do$;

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
      AND NOT COALESCE(jsonb_typeof(value -> 'lots') = 'array' AND jsonb_array_length(value -> 'lots') > 0, false)
    GROUP BY value ->> 'product_id'
    UNION ALL
    SELECT value, ord
    FROM jsonb_array_elements(v_raw) WITH ORDINALITY AS a(value, ord)
    WHERE public._lot_uuid(value ->> 'offcut_id') IS NOT NULL
       OR COALESCE(jsonb_typeof(value -> 'lots') = 'array' AND jsonb_array_length(value -> 'lots') > 0, false)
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

NOTIFY pgrst, 'reload schema';
