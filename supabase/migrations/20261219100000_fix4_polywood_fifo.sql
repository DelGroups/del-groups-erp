-- FIX-4: Polywood (sheet / per-metre) goods keep the general ledger and the FIFO layers in step.
--
-- Found on production (2026-12-04): GL 205.01 (inventory_goods) was 4,830.97 above the FIFO value
-- sum(inventory_batches.remaining_qty * unit_cost).
--   * inventory_count_post: the two polywood branches (pieces counted, or a backdated line counted in
--     metres) posted the surplus/shortage to the ledger but never created or consumed a FIFO layer.
--     INV-2026-0003 (Polywood) posted +6,986.25 / -2,156.25 with no layer behind it.
--   * Polywood sale lines (polywood_sale_mode full_sheet / linear_m / meter): process_sale_fifo_cogs
--     skips them (CONTINUE), because the sale quantity is sheets or cuts while the layers are metres and
--     the pieces are cut later, by process_mixed_dimensional_sale. Nothing consumed their layers and no
--     COGS was posted (two posted full_sheet sales on production have no sale_cogs journal).
--
-- This migration:
--   1. _inventory_count_fifo: a count difference in or out of the FIFO layers (surplus = new layer at the
--      count's unit cost; shortage = consumed oldest first, valued at the layers' cost). The non-polywood
--      branch already did exactly this inline; the polywood branches now call it.
--   2. _sale_polywood_line_metres / _sale_polywood_line_cogs: once a polywood sale line is cut, the metres
--      it took (the cut steps' used_length, or sheets x sheet length / length x pieces for lines without
--      cut details) leave the FIFO layers (per metre; uncovered metres at the product's per-metre cost)
--      and post their COGS: Dt cogs (701.01) / Kt inventory_goods (205.01), dated on the invoice date, one
--      journal per line (source sale_cogs, source_id = the sale). Idempotent per line.
--   3. inventory_count_post: the latest version (20261210100000) with the two polywood branches calling
--      _inventory_count_fifo. inventory_count_unpost already returns the consumptions and deletes the
--      count's layers, so it needs no change.
--   4. process_mixed_dimensional_sale: the latest version (20261208100000) calling
--      _sale_polywood_line_cogs after it cuts a sale line. Cancelling or amending the invoice
--      (_reverse_sales_invoice_posting) already gives every consumption of the sale back to its layer and
--      reverses every journal of the sale, so it needs no change.
--
-- process_sale_fifo_cogs keeps skipping polywood lines: their metres are known only after the cut.
-- Existing documents are not touched here; the one-off correction for production is
-- docs/prompts/cleanup-2026-12-03/handoff/fix4_data_correction.sql (run by hand, after a preview).

-- ─── 1. Count differences through the FIFO layers ───────────────────────────

CREATE OR REPLACE FUNCTION public._inventory_count_fifo(
  p_product_id uuid, p_count_id uuid, p_ref text, p_unit_cost numeric, p_delta numeric
)
RETURNS numeric
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF p_delta > 0 THEN
    PERFORM public.create_inventory_batch(p_product_id, p_count_id, p_ref, p_unit_cost, p_delta);
    RETURN ROUND(p_delta * p_unit_cost, 2);
  ELSIF p_delta < 0 THEN
    RETURN -public._fifo_consume_for_document(p_product_id, -p_delta, p_ref, p_count_id, p_unit_cost);
  END IF;
  RETURN 0;
END;
$function$;

-- ─── 2. Polywood sale lines: metres and COGS ────────────────────────────────

-- Metres a polywood sale line took out of stock. With cut details (process_mixed_dimensional_sale):
-- the sum of the steps' used_length. Without (sold before piece tracking): the same rule
-- _reverse_sales_invoice_posting uses to give them back, with the sheet length the cut uses.
CREATE OR REPLACE FUNCTION public._sale_polywood_line_metres(p_sale_item_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT ROUND(COALESCE(
    CASE
      WHEN jsonb_typeof(si.polywood_cut_details->'steps') = 'array'
           AND jsonb_array_length(si.polywood_cut_details->'steps') > 0
        THEN (SELECT SUM(COALESCE(NULLIF(s->>'used_length', '')::numeric, 0))
              FROM jsonb_array_elements(si.polywood_cut_details->'steps') s)
      WHEN si.polywood_sale_mode = 'full_sheet'
        THEN COALESCE(si.quantity, 0) * COALESCE(p.base_length, p.full_sheet_length_m, 4)
      WHEN si.sale_item_type = 'dimensional'
        THEN COALESCE(si.polywood_length_m, si.quantity, 0) * GREATEST(COALESCE(si.piece_count, 1), 1)
      ELSE COALESCE(si.polywood_length_m, si.quantity, 0)
    END, 0), 4)
  FROM public.sale_items si
  JOIN public.products p ON p.id = si.product_id
  WHERE si.id = p_sale_item_id;
$function$;

-- FIFO out and COGS for one cut polywood line of a posted sale. Returns the line's COGS.
-- Does nothing for a line that is not polywood, a sale that is not posted, or a line that already has
-- consumptions (idempotent: calling it twice never consumes twice).
CREATE OR REPLACE FUNCTION public._sale_polywood_line_cogs(p_sale_item_id uuid)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_item      RECORD;
  v_sale      public.sales%ROWTYPE;
  v_metres    NUMERIC;
  v_remaining NUMERIC;
  v_batch     RECORD;
  v_take      NUMERIC;
  v_cost      NUMERIC := 0;
  v_fallback  NUMERIC;
  v_journal   UUID;
  v_prev_date TEXT := current_setting('app.document_date', true);
BEGIN
  IF p_sale_item_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT si.id, si.sale_id, si.product_id, si.polywood_sale_mode
  INTO v_item
  FROM public.sale_items si
  WHERE si.id = p_sale_item_id
  FOR UPDATE;
  IF NOT FOUND OR v_item.product_id IS NULL OR NULLIF(btrim(v_item.polywood_sale_mode), '') IS NULL THEN
    RETURN 0;
  END IF;
  SELECT * INTO v_sale FROM public.sales WHERE id = v_item.sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.status IS DISTINCT FROM 'posted' THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM public.inventory_batch_consumptions WHERE sale_item_id = p_sale_item_id) THEN
    RETURN COALESCE((SELECT SUM(cogs_amount) FROM public.inventory_batch_consumptions WHERE sale_item_id = p_sale_item_id), 0);
  END IF;

  v_metres := public._sale_polywood_line_metres(p_sale_item_id);
  IF COALESCE(v_metres, 0) <= 0 THEN
    RETURN 0;
  END IF;

  -- Oldest layers first, like fifo_deplete_product.
  v_remaining := v_metres;
  FOR v_batch IN
    SELECT id, remaining_qty, unit_cost
    FROM public.inventory_batches
    WHERE product_id = v_item.product_id AND remaining_qty > 0
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0.0001;
    v_take := LEAST(v_remaining, v_batch.remaining_qty);
    UPDATE public.inventory_batches SET remaining_qty = remaining_qty - v_take WHERE id = v_batch.id;
    INSERT INTO public.inventory_batch_consumptions (sale_id, sale_item_id, batch_id, product_id, quantity, unit_cost, cogs_amount)
    VALUES (v_sale.id, p_sale_item_id, v_batch.id, v_item.product_id, v_take, v_batch.unit_cost, ROUND(v_take * v_batch.unit_cost, 2));
    v_cost := v_cost + ROUND(v_take * v_batch.unit_cost, 2);
    v_remaining := v_remaining - v_take;
  END LOOP;

  -- Metres with no layer behind them: the per-metre card cost (fifo_deplete_product would take the
  -- per-sheet buy_price here). A product without a price is costed at 0 rather than blocking the cut.
  IF v_remaining > 0.0001 THEN
    v_fallback := COALESCE(public.inventory_count_unit_cost(v_item.product_id), 0);
    INSERT INTO public.inventory_batch_consumptions (sale_id, sale_item_id, batch_id, product_id, quantity, unit_cost, cogs_amount)
    VALUES (v_sale.id, p_sale_item_id, NULL, v_item.product_id, v_remaining, v_fallback, ROUND(v_remaining * v_fallback, 2));
    v_cost := v_cost + ROUND(v_remaining * v_fallback, 2);
  END IF;

  v_cost := ROUND(v_cost, 2);
  UPDATE public.sale_items SET cogs_amount = v_cost WHERE id = p_sale_item_id;

  -- One COGS journal per line, on the invoice date, keyed by the invoice revision.
  PERFORM public.use_document_date(v_sale.doc_date);
  v_journal := public.post_sale_cogs_journal(
    v_sale.id,
    COALESCE(NULLIF(trim(v_sale.doc_no), ''), v_sale.id::text),
    v_cost,
    'sale_invoice:' || v_sale.id::text || public.invoice_revision_suffix(v_sale.amend_revision) || ':cogs:' || p_sale_item_id::text
  );
  PERFORM set_config('app.document_date', COALESCE(v_prev_date, ''), true);

  UPDATE public.sales
  SET total_cogs = ROUND(COALESCE(total_cogs, 0) + v_cost, 2),
      cogs_journal_entry_id = COALESCE(cogs_journal_entry_id, v_journal)
  WHERE id = v_sale.id;

  RETURN v_cost;
END;
$function$;

-- ─── 3. Inventory counts: the polywood branches call _inventory_count_fifo ───

-- A tenant without the inventory module has no counts: skipped there (like COA-2).
DO $fix4$
BEGIN
  IF to_regprocedure('public.inventory_count_post(uuid,uuid)') IS NULL
     OR to_regclass('public.inventory_count_items') IS NULL
     OR to_regclass('public.inventory_counts') IS NULL THEN
    RAISE NOTICE 'FIX-4: inventory_count_post not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.inventory_count_post(p_count_id uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  DECLARE
    v_actor     UUID := COALESCE(auth.uid(), p_actor);
    v_doc       public.inventory_counts;
    v_line      public.inventory_count_items;
    v_ref       CONSTANT TEXT := 'inventory_adjustment';
    v_polywood  BOOLEAN;
    v_book      NUMERIC;
    v_delta     NUMERIC;
    v_new_qty   NUMERIC;
    v_value     NUMERIC;
    v_surplus   NUMERIC := 0;
    v_shortage  NUMERIC := 0;
    v_moves     INTEGER := 0;
    v_journal   UUID;
    v_lines     JSONB;
    v_key       TEXT;
    -- polywood piece reconciliation
    v_targets   NUMERIC[];
    v_target    NUMERIC;
    v_matched   UUID[];
    v_scanned   UUID[];
    v_piece_id  UUID;
    v_piece     RECORD;
    v_need      NUMERIC;
    v_lengths   JSONB;
  BEGIN
    PERFORM public._inventory_count_authorize('can_post_inventory_count');
    v_doc := public._inventory_count_lock(p_count_id, ARRAY['review']);

    IF public.is_accounting_period_closed(v_doc.count_date) THEN
      RAISE EXCEPTION '%', format(
        'Sənəd tarixi bağlı maliyyə dövrünə düşür (%s). Əvvəlcə dövrü açın.',
        to_char(v_doc.count_date, 'YYYY-MM')
      ) USING ERRCODE = '22023';
    END IF;

    FOR v_line IN
      SELECT * FROM public.inventory_count_items
      WHERE count_id = v_doc.id AND actual_qty IS NOT NULL
      ORDER BY line_no
      FOR UPDATE
    LOOP
      -- LOT-2: a surplus is a new 'count_surplus' lot, a shortage leaves FEFO; Polywood offcuts keep
      -- their piece's lot.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'inventory_count', 'doc_id', v_doc.id, 'doc_line_id', v_line.id, 'doc_no', v_doc.document_number,
        'product_id', v_line.product_id,
        'new_lot', jsonb_build_object('origin_type', 'count_surplus')));
      SELECT inventory_mode = 'polywood' INTO v_polywood
      FROM public.products WHERE id = v_line.product_id FOR UPDATE;
      v_book := public.inventory_count_book_qty(v_line.product_id, v_doc.warehouse_id);

      IF v_line.is_metric THEN
        -- Pieces are physical identities: make the available set equal the
        -- counted set, keeping existing pieces (and their barcodes) wherever a
        -- counted length matches, scanned pieces first.
        SELECT COALESCE(array_agg(value::uuid), '{}') INTO v_scanned
        FROM jsonb_array_elements_text(v_line.scanned_piece_ids);

        SELECT COALESCE(array_agg(len ORDER BY len DESC), '{}') INTO v_targets
        FROM (
          SELECT v_line.full_sheet_length_m AS len
          FROM generate_series(1, COALESCE(v_line.actual_full_sheets, 0))
          UNION ALL
          SELECT value::numeric FROM jsonb_array_elements_text(COALESCE(v_line.actual_cut_pieces, '[]'::jsonb))
        ) t;

        v_matched := '{}';
        FOREACH v_target IN ARRAY v_targets LOOP
          SELECT pp.id INTO v_piece_id
          FROM public.polywood_pieces pp
          WHERE pp.product_id = v_line.product_id
            AND pp.warehouse_id = v_doc.warehouse_id
            AND pp.status = 'available'
            AND abs(pp.length_m - v_target) < 0.0005
            AND NOT (pp.id = ANY (v_matched))
          ORDER BY (pp.id = ANY (v_scanned)) DESC, pp.created_at
          LIMIT 1;

          IF v_piece_id IS NOT NULL THEN
            v_matched := v_matched || v_piece_id;
          ELSE
            INSERT INTO public.polywood_pieces (
              product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at
            ) VALUES (
              v_line.product_id, v_doc.warehouse_id, v_target,
              CASE WHEN abs(v_target - v_line.full_sheet_length_m) < 0.0005 THEN 'full' ELSE 'cut' END,
              'available', 'İnventarizasiya artığı — ' || v_doc.document_number, v_doc.id, NOW()
            )
            RETURNING id INTO v_piece_id;
            v_matched := v_matched || v_piece_id;
          END IF;
        END LOOP;

        UPDATE public.polywood_pieces
        SET status = 'consumed',
            consumed_by_document_id = v_doc.id,
            notes = 'İnventarizasiya çatışmazlığı — ' || v_doc.document_number,
            updated_at = NOW()
        WHERE product_id = v_line.product_id
          AND warehouse_id = v_doc.warehouse_id
          AND status = 'available'
          AND NOT (id = ANY (v_matched));

        SELECT ROUND(COALESCE(SUM(length_m), 0), 3),
               COALESCE(jsonb_agg(length_m ORDER BY length_m DESC), '[]'::jsonb)
        INTO v_new_qty, v_lengths
        FROM public.polywood_pieces
        WHERE product_id = v_line.product_id AND warehouse_id = v_doc.warehouse_id AND status = 'available';

        v_delta := ROUND(v_new_qty - v_book, 3);
        PERFORM public._inventory_count_set_stock(v_line.product_id, v_doc.warehouse_id, v_new_qty, v_delta, v_lengths);
        -- FIX-4: polywood lines move the FIFO layers too (metres, per-metre cost).
        v_value := public._inventory_count_fifo(v_line.product_id, v_doc.id, v_ref, v_line.unit_cost, v_delta);

      ELSIF v_polywood THEN
        -- Backdated polywood line counted in metres: a surplus becomes one cut
        -- piece; a shortage consumes available pieces shortest first and splits
        -- the last one.
        v_delta := ROUND(v_line.actual_qty - v_line.expected_qty, 3);
        IF v_delta > 0.0005 THEN
          INSERT INTO public.polywood_pieces (
            product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at
          ) VALUES (
            v_line.product_id, v_doc.warehouse_id, v_delta, 'cut', 'available',
            'İnventarizasiya artığı — ' || v_doc.document_number, v_doc.id, NOW()
          );
        ELSIF v_delta < -0.0005 THEN
          v_need := -v_delta;
          FOR v_piece IN
            SELECT id, length_m FROM public.polywood_pieces
            WHERE product_id = v_line.product_id AND warehouse_id = v_doc.warehouse_id AND status = 'available'
            ORDER BY length_m ASC, created_at ASC
            FOR UPDATE
          LOOP
            EXIT WHEN v_need <= 0.0005;
            UPDATE public.polywood_pieces
            SET status = 'consumed',
                consumed_by_document_id = v_doc.id,
                notes = 'İnventarizasiya çatışmazlığı — ' || v_doc.document_number,
                updated_at = NOW()
            WHERE id = v_piece.id;
            IF v_piece.length_m > v_need + 0.0005 THEN
              INSERT INTO public.polywood_pieces (
                product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at
              ) VALUES (
                v_line.product_id, v_doc.warehouse_id, ROUND(v_piece.length_m - v_need, 3), 'cut', 'available',
                'İnventarizasiya qalığı — ' || v_doc.document_number, v_doc.id, NOW()
              );
              v_need := 0;
            ELSE
              v_need := v_need - v_piece.length_m;
            END IF;
          END LOOP;
        END IF;

        SELECT ROUND(COALESCE(SUM(length_m), 0), 3),
               COALESCE(jsonb_agg(length_m ORDER BY length_m DESC), '[]'::jsonb)
        INTO v_new_qty, v_lengths
        FROM public.polywood_pieces
        WHERE product_id = v_line.product_id AND warehouse_id = v_doc.warehouse_id AND status = 'available';

        v_delta := ROUND(v_new_qty - v_book, 3);
        PERFORM public._inventory_count_set_stock(v_line.product_id, v_doc.warehouse_id, v_new_qty, v_delta, v_lengths);
        -- FIX-4: polywood lines move the FIFO layers too (metres, per-metre cost).
        v_value := public._inventory_count_fifo(v_line.product_id, v_doc.id, v_ref, v_line.unit_cost, v_delta);

      ELSE
        -- Apply the counted difference to today's stock (sales made after the
        -- shelf was counted stay booked).
        v_delta := ROUND(v_line.actual_qty - v_line.expected_qty, 4);
        v_new_qty := GREATEST(v_book + v_delta, 0);
        v_delta := v_new_qty - v_book;

        IF abs(v_delta) > 0.00005 THEN
          PERFORM public._inventory_count_set_stock(v_line.product_id, v_doc.warehouse_id, v_new_qty, v_delta);
        END IF;

        IF v_delta > 0 THEN
          PERFORM public.create_inventory_batch(v_line.product_id, v_doc.id, v_ref, v_line.unit_cost, v_delta);
          v_value := ROUND(v_delta * v_line.unit_cost, 2);
        ELSIF v_delta < 0 THEN
          v_value := -public._fifo_consume_for_document(
            v_line.product_id, -v_delta, v_ref, v_doc.id, v_line.unit_cost
          );
        ELSE
          v_value := 0;
        END IF;
      END IF;

      IF abs(v_delta) > 0.00005 THEN
        INSERT INTO public.stock_movements (
          product_id, warehouse_id, movement_type, quantity, unit,
          reference_type, reference_id, source_line_id, description, created_by
        ) VALUES (
          v_line.product_id, v_doc.warehouse_id,
          CASE WHEN v_delta > 0 THEN 'in' ELSE 'out' END,
          abs(v_delta), v_line.unit, v_ref, v_doc.id, v_line.id,
          'İnventarizasiya — ' || v_doc.document_number, v_actor
        );
        v_moves := v_moves + 1;
      END IF;

      IF v_value > 0 THEN
        v_surplus := v_surplus + v_value;
      ELSE
        v_shortage := v_shortage - v_value;
      END IF;

      UPDATE public.inventory_count_items
      SET applied_qty = v_delta, applied_value = v_value
      WHERE id = v_line.id;
    END LOOP;
    PERFORM public.lot_ctx_end();

    v_lines := '[]'::jsonb;
    IF v_surplus > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_goods'), 'debit', v_surplus, 'credit', 0, 'line_memo', 'İnventarizasiya artığı — anbar')
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_surplus'), 'debit', 0, 'credit', v_surplus, 'line_memo', 'İnventarizasiya artığı');
    END IF;
    IF v_shortage > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_shortage'), 'debit', v_shortage, 'credit', 0, 'line_memo', 'İnventarizasiya çatışmazlığı')
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_goods'), 'debit', 0, 'credit', v_shortage, 'line_memo', 'İnventarizasiya çatışmazlığı — anbar');
    END IF;

    -- A re-post after an unpost gets its own key, or the old (reversed) entry would come back.
    v_key := 'inventory_count:' || v_doc.id::text
      || CASE WHEN v_doc.post_revision > 0 THEN ':' || v_doc.post_revision::text ELSE '' END;

    IF jsonb_array_length(v_lines) > 0 THEN
      v_journal := public.create_journal_entry(jsonb_build_object(
        'document_type', 'inventory_count',
        'document_id', v_doc.id,
        'source_type', 'inventory_count',
        'source_id', v_doc.id,
        'idempotency_key', v_key,
        'entry_date', v_doc.count_date,
        'description', format('İnventarizasiya — %s (%s)', v_doc.document_number, COALESCE(v_doc.warehouse_name, '')),
        'lines', v_lines
      ));
    END IF;

    UPDATE public.inventory_counts
    SET status = 'posted',
        posted_at = NOW(),
        posted_by = v_actor,
        journal_entry_id = v_journal,
        updated_at = NOW()
    WHERE id = v_doc.id;

    PERFORM public.inventory_count_refresh_totals(v_doc.id);

    IF v_doc.post_revision > 0 THEN
      PERFORM public._inventory_count_log(
        v_doc.id, 'INVENTORY_COUNT_REPOST',
        format('Yenidən təsdiqləndi (versiya %s)', v_doc.post_revision),
        v_actor, jsonb_build_object('revision', v_doc.post_revision, 'journal_entry_id', v_journal)
      );
    END IF;

    RETURN jsonb_build_object(
      'document_number', v_doc.document_number,
      'movements', v_moves,
      'surplus_value', v_surplus,
      'shortage_value', v_shortage,
      'journal_entry_id', v_journal
    );
  END;
$function$
$def$;
END $fix4$;

-- ─── 4. Polywood sale lines: COGS when the pieces are cut ───────────────────

CREATE OR REPLACE FUNCTION public.process_mixed_dimensional_sale(p_product_id uuid, p_warehouse_id uuid, p_item_type text, p_sale_mode text DEFAULT NULL::text, p_amount numeric DEFAULT 0, p_piece_count integer DEFAULT 1, p_sale_item_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_product RECORD;
  v_base_length NUMERIC;
  v_remaining NUMERIC;
  v_target INTEGER;
  v_piece RECORD;
  v_new_piece_id UUID;
  v_leftover NUMERIC;
  v_steps JSONB := '[]'::jsonb;
  v_scrap JSONB := '[]'::jsonb;
  v_i INTEGER;
BEGIN
  -- SEC-2: called from the sales invoice form (submitSale), which needs can_create_invoice (/sales/new) or can_edit_posted_sales.
  PERFORM public._require_any_permission(ARRAY['can_create_invoice', 'can_edit_posted_sales']);
  -- LOT-3: the sale line's context (Polywood pieces keep their lot; an accessory out FEFO).
  IF p_sale_item_id IS NOT NULL THEN
    PERFORM public.lot_ctx_begin((
      SELECT jsonb_build_object('doc_type', 'sale', 'doc_id', si.sale_id, 'doc_line_id', si.id, 'doc_no', s.doc_no,
                                'product_id', p_product_id, 'counterparty_type', 'customer', 'counterparty_id', s.customer_id)
      FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id WHERE si.id = p_sale_item_id));
  END IF;
  IF p_item_type IS NULL THEN
    RAISE EXCEPTION 'item_type is required';
  END IF;
  IF p_item_type = 'service' THEN
    PERFORM public.lot_ctx_end();
    RETURN jsonb_build_object('ok', true, 'item_type', 'service', 'steps', v_steps);
  END IF;
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'product_id is required';
  END IF;
  SELECT * INTO v_product FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product % not found', p_product_id;
  END IF;
  IF p_item_type = 'accessory' THEN
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'Accessory quantity must be positive';
    END IF;
    IF COALESCE(v_product.stock, 0) < p_amount THEN
      RAISE EXCEPTION 'Insufficient stock for "%": have %, need %', v_product.name, v_product.stock, p_amount;
    END IF;
    -- Out of the line's warehouse (default when none is sent), fix F3.
    PERFORM public._stock_move_doc(p_product_id, p_warehouse_id, -p_amount, true);
    PERFORM public.lot_ctx_end();
    RETURN jsonb_build_object('ok', true, 'item_type', 'accessory', 'deducted', p_amount);
  END IF;
  IF p_item_type <> 'dimensional' THEN
    RAISE EXCEPTION 'Unknown item_type %', p_item_type;
  END IF;
  IF p_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'warehouse_id is required for dimensional items';
  END IF;
  v_base_length := COALESCE(v_product.base_length, v_product.full_sheet_length_m, 4);
  IF p_sale_mode = 'full_sheet' THEN
    v_target := ROUND(COALESCE(p_amount, 0))::INTEGER;
    IF v_target <= 0 THEN
      RAISE EXCEPTION 'Full sheet quantity must be positive';
    END IF;
    FOR v_piece IN
      SELECT * FROM polywood_pieces
      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
        AND status = 'available' AND piece_type = 'full'
        AND ABS(length_m - v_base_length) < 0.001
      ORDER BY created_at ASC
      LIMIT v_target
      FOR UPDATE
    LOOP
      UPDATE polywood_pieces
      SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()
      WHERE id = v_piece.id;
      v_steps := v_steps || jsonb_build_object(
        'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_base_length
      );
      v_target := v_target - 1;
    END LOOP;
    IF v_target > 0 THEN
      RAISE EXCEPTION 'Insufficient full sheets for "%": missing % sheet(s)', v_product.name, v_target;
    END IF;
  ELSIF p_sale_mode IN ('meter', 'linear_m') THEN
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'Length must be positive';
    END IF;
    FOR v_i IN 1..GREATEST(COALESCE(p_piece_count, 1), 1) LOOP
      v_remaining := ROUND(p_amount, 3);
      -- 1) Exact-length piece first (prefer an off-cut over a full sheet).
      SELECT * INTO v_piece FROM polywood_pieces
      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
        AND status = 'available' AND ABS(length_m - v_remaining) < 0.001
      ORDER BY (piece_type = 'cut') DESC, created_at ASC
      LIMIT 1
      FOR UPDATE;
      IF FOUND THEN
        UPDATE polywood_pieces
        SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_remaining
        );
        CONTINUE;
      END IF;
      -- 2) Smallest larger off-cut, else smallest larger full sheet.
      SELECT * INTO v_piece FROM polywood_pieces
      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
        AND status = 'available' AND piece_type = 'cut'
        AND length_m > v_remaining + 0.001
      ORDER BY length_m ASC
      LIMIT 1
      FOR UPDATE;
      IF NOT FOUND THEN
        SELECT * INTO v_piece FROM polywood_pieces
        WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
          AND status = 'available' AND piece_type = 'full'
          AND length_m > v_remaining + 0.001
        ORDER BY length_m ASC
        LIMIT 1
        FOR UPDATE;
      END IF;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Insufficient material for "%" (need %m more)', v_product.name, v_remaining;
      END IF;
      v_leftover := ROUND(v_piece.length_m - v_remaining, 3);
      IF v_piece.piece_type = 'full' THEN
        -- Full sheet is consumed as raw material; remnant becomes a new off-cut.
        UPDATE polywood_pieces
        SET status = 'consumed', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'split_full',
          'used_length', v_remaining, 'scrap_length', v_leftover
        );
        IF v_leftover > 0.001 THEN
          INSERT INTO polywood_pieces (product_id, warehouse_id, length_m, piece_type, status, notes)
          VALUES (
            p_product_id, p_warehouse_id, v_leftover, 'cut', 'available',
            'Auto remnant from sale item ' || COALESCE(p_sale_item_id::text, 'n/a')
          )
          RETURNING id INTO v_new_piece_id;
          v_scrap := v_scrap || jsonb_build_object('piece_id', v_new_piece_id, 'length_m', v_leftover);
        END IF;
      ELSE
        -- Off-cut: shrink the existing piece in place, no new row needed.
        UPDATE polywood_pieces
        SET length_m = v_leftover, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'partial',
          'used_length', v_remaining, 'remaining_on_piece', v_leftover
        );
      END IF;
    END LOOP;
  ELSE
    RAISE EXCEPTION 'Unknown sale_mode % for dimensional item', p_sale_mode;
  END IF;
  IF p_sale_item_id IS NOT NULL THEN
    UPDATE sale_items
    SET polywood_cut_details = jsonb_build_object('steps', v_steps, 'scrap_created', v_scrap)
    WHERE id = p_sale_item_id;
  END IF;
  -- Keep products.stock in sync as "total metres currently in stock" for dimensional items.
  UPDATE products
  SET stock = (
    SELECT COALESCE(SUM(length_m), 0)
    FROM polywood_pieces
    WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id AND status = 'available'
  )
  WHERE id = p_product_id;
  -- FIX-4: the metres just cut leave the FIFO layers and post their COGS (Dt cogs / Kt inventory_goods).
  IF p_sale_item_id IS NOT NULL THEN
    PERFORM public._sale_polywood_line_cogs(p_sale_item_id);
  END IF;
  PERFORM public.lot_ctx_end();
  RETURN jsonb_build_object('ok', true, 'item_type', 'dimensional', 'steps', v_steps, 'scrap_created', v_scrap);
END;
$function$;

REVOKE ALL ON FUNCTION public._inventory_count_fifo(uuid, uuid, text, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._inventory_count_fifo(uuid, uuid, text, numeric, numeric) TO service_role;
REVOKE ALL ON FUNCTION public._sale_polywood_line_metres(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sale_polywood_line_metres(uuid) TO service_role;
REVOKE ALL ON FUNCTION public._sale_polywood_line_cogs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sale_polywood_line_cogs(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
