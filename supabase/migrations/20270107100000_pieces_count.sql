-- PIECES-COUNT (Q2): stock counts of products sold with cutting, by size.
--   * inventory_count_items.actual_cut_sides / expected_cut_sides: the sides [l, w] of each cut piece of an area
--     product (glass, sheet metal), in the order of actual_cut_pieces / expected_cut_pieces (their m²). Null for
--     length products and for counts made before this file.
--   * a line of an area product is counted in m² and its book pieces carry their sides (trigger).
--   * save_count_progress takes the sides typed ("2.44x1.22"); inventory_count_post matches pieces by their sides
--     too (either way round) and a surplus piece keeps the counted sides. Length products: unchanged.
-- No stored row is changed (two new empty columns). Safe to run twice. A tenant without the inventory module: skipped.

DO $pieces_count$
BEGIN
  IF NOT (to_regclass('public.inventory_counts') IS NOT NULL AND to_regclass('public.inventory_count_items') IS NOT NULL)
     OR to_regprocedure('public.inventory_count_post(uuid,uuid)') IS NULL THEN
    RAISE NOTICE 'PIECES-COUNT: inventory counts not present, skipped';
    RETURN;
  END IF;

  ALTER TABLE public.inventory_count_items ADD COLUMN IF NOT EXISTS actual_cut_sides JSONB;
  ALTER TABLE public.inventory_count_items ADD COLUMN IF NOT EXISTS expected_cut_sides JSONB;
  COMMENT ON COLUMN public.inventory_count_items.actual_cut_sides IS 'PIECES-COUNT: [l, w] of each counted cut piece of an area product, in the order of actual_cut_pieces.';

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public._inventory_count_item_area()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $body$
DECLARE
  v_mode TEXT;
BEGIN
  IF NOT NEW.is_metric THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.expected_cut_pieces IS NOT DISTINCT FROM OLD.expected_cut_pieces THEN
    RETURN NEW;
  END IF;
  SELECT cut_mode INTO v_mode FROM public.products WHERE id = NEW.product_id;
  IF v_mode IS DISTINCT FROM 'area' THEN
    RETURN NEW;
  END IF;
  -- An area product is counted in m²; its book pieces with their sides, in one order.
  NEW.unit := 'm²';
  SELECT COALESCE(jsonb_agg(pp.length_m ORDER BY pp.length_m DESC, pp.side_l DESC, pp.id), '[]'::jsonb),
         COALESCE(jsonb_agg(jsonb_build_array(pp.side_l, pp.side_w) ORDER BY pp.length_m DESC, pp.side_l DESC, pp.id), '[]'::jsonb)
  INTO NEW.expected_cut_pieces, NEW.expected_cut_sides
  FROM public.polywood_pieces pp
  JOIN public.inventory_counts c ON c.id = NEW.count_id
  WHERE pp.product_id = NEW.product_id AND pp.warehouse_id = c.warehouse_id
    AND pp.status = 'available' AND pp.piece_type = 'cut';
  RETURN NEW;
END;
$body$
  $fn$;
  REVOKE ALL ON FUNCTION public._inventory_count_item_area() FROM PUBLIC, anon, authenticated;
  DROP TRIGGER IF EXISTS trg_inventory_count_item_area ON public.inventory_count_items;
  CREATE TRIGGER trg_inventory_count_item_area
    BEFORE INSERT OR UPDATE OF expected_cut_pieces ON public.inventory_count_items
    FOR EACH ROW EXECUTE FUNCTION public._inventory_count_item_area();

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.save_count_progress(p_count_id uuid, p_lines jsonb, p_actor uuid DEFAULT NULL::uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $body$
  DECLARE
    v_actor   UUID := COALESCE(auth.uid(), p_actor);
    v_doc     public.inventory_counts;
    v_item    JSONB;
    v_line_id UUID;
    v_kind    TEXT;
    v_qty     NUMERIC;
    v_full    INTEGER;
    v_cuts    JSONB;
    v_sides   JSONB;
    v_cleared BOOLEAN;
    v_rows    INTEGER;
    v_ids     UUID[] := '{}';
  BEGIN
    PERFORM public._inventory_count_authorize('can_writeoff_inventory');
    v_doc := public._inventory_count_lock(p_count_id, ARRAY['in_progress', 'review']);

    IF v_doc.status = 'review' AND NOT public._inventory_count_actor_is_admin(p_actor) THEN
      RAISE EXCEPTION '%', 'Yoxlamadakı sayımı yalnız administrator dəyişə bilər' USING ERRCODE = '42501';
    END IF;

    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
      RAISE EXCEPTION '%', 'Sətirlər massiv olmalıdır' USING ERRCODE = '22023';
    END IF;

    FOR v_item IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      v_line_id := NULLIF(v_item->>'line_id', '')::uuid;
      v_kind := v_item->>'kind';

      IF v_kind = 'qty' THEN
        v_qty := NULLIF(v_item->>'actual_qty', '')::numeric;
        IF v_qty IS NOT NULL AND v_qty < 0 THEN
          RAISE EXCEPTION '%', 'Miqdar mənfi ola bilməz' USING ERRCODE = '22023';
        END IF;

        UPDATE public.inventory_count_items
        SET actual_qty = v_qty,
            counted_at = CASE WHEN v_qty IS NULL THEN NULL ELSE NOW() END,
            counted_by = CASE WHEN v_qty IS NULL THEN NULL ELSE v_actor END
        WHERE id = v_line_id AND count_id = v_doc.id AND NOT is_metric;

      ELSIF v_kind = 'pieces' THEN
        v_full := NULLIF(v_item->>'full_sheets', '')::integer;
        IF v_full IS NOT NULL AND v_full < 0 THEN
          RAISE EXCEPTION '%', 'Tam vərəq sayı mənfi ola bilməz' USING ERRCODE = '22023';
        END IF;

        -- PIECES-COUNT: cut_sides (optional): [l, w] of each cut piece of an area product, in the same order.
        SELECT COALESCE(jsonb_agg(ROUND(c.value::numeric, 3) ORDER BY c.i), '[]'::jsonb),
               CASE WHEN jsonb_typeof(v_item->'cut_sides') = 'array'
                    THEN COALESCE(jsonb_agg(COALESCE(s.value, 'null'::jsonb) ORDER BY c.i), '[]'::jsonb) END
        INTO v_cuts, v_sides
        FROM jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(v_item->'cut_pieces') = 'array' THEN v_item->'cut_pieces' ELSE '[]'::jsonb END
        ) WITH ORDINALITY c(value, i)
        LEFT JOIN jsonb_array_elements(
          CASE WHEN jsonb_typeof(v_item->'cut_sides') = 'array' THEN v_item->'cut_sides' ELSE '[]'::jsonb END
        ) WITH ORDINALITY s(value, i) ON s.i = c.i
        WHERE c.value::numeric > 0;

        v_cleared := v_full IS NULL AND jsonb_array_length(v_cuts) = 0;

        UPDATE public.inventory_count_items
        SET actual_full_sheets = CASE WHEN v_cleared THEN NULL ELSE COALESCE(v_full, 0) END,
            actual_cut_pieces  = CASE WHEN v_cleared THEN NULL ELSE v_cuts END,
            actual_cut_sides   = CASE WHEN v_cleared THEN NULL ELSE v_sides END,
            scanned_piece_ids  = CASE WHEN v_cleared THEN '[]'::jsonb ELSE scanned_piece_ids END,
            counted_at = CASE WHEN v_cleared THEN NULL ELSE NOW() END,
            counted_by = CASE WHEN v_cleared THEN NULL ELSE v_actor END
        WHERE id = v_line_id AND count_id = v_doc.id AND is_metric;

      ELSE
        RAISE EXCEPTION '%', format('Naməlum sətir növü: %s', COALESCE(v_kind, 'null')) USING ERRCODE = '22023';
      END IF;

      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows = 0 THEN
        RAISE EXCEPTION '%', 'Sayım sətri tapılmadı' USING ERRCODE = 'P0002';
      END IF;
      v_ids := v_ids || v_line_id;
    END LOOP;

    PERFORM public.inventory_count_refresh_totals(v_doc.id);

    IF v_doc.status = 'review' THEN
      PERFORM public._inventory_count_log(
        v_doc.id, 'INVENTORY_COUNT_ADMIN_EDIT',
        format('Administrator yoxlamada %s sətri dəyişdi', array_length(v_ids, 1)),
        v_actor, jsonb_build_object('lines', p_lines)
      );
    END IF;

    RETURN COALESCE(
      (SELECT jsonb_agg(to_jsonb(i)) FROM public.inventory_count_items i WHERE i.id = ANY (v_ids)),
      '[]'::jsonb
    );
  END;
  $body$
  $fn$;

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
    -- PIECES-COUNT: a counted piece with its sides (area products).
    v_t         RECORD;
    v_area      BOOLEAN;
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

        -- PIECES-COUNT: an area product's pieces are matched by their sides too (either way round) and a
        -- surplus piece keeps the sides that were counted.
        SELECT cut_mode = 'area' INTO v_area FROM public.products WHERE id = v_line.product_id;
        v_area := COALESCE(v_area, FALSE);
        v_matched := '{}';
        FOR v_t IN
          SELECT t.len, t.sl, t.sw FROM (
            SELECT v_line.full_sheet_length_m AS len,
                   CASE WHEN v_area THEN p.base_length END AS sl,
                   CASE WHEN v_area THEN p.base_width END AS sw
            FROM generate_series(1, COALESCE(v_line.actual_full_sheets, 0))
            CROSS JOIN public.products p WHERE p.id = v_line.product_id
            UNION ALL
            SELECT c.value::numeric,
                   CASE WHEN v_area AND jsonb_typeof(s.value) = 'array' THEN NULLIF(s.value->>0, '')::numeric END,
                   CASE WHEN v_area AND jsonb_typeof(s.value) = 'array' THEN NULLIF(s.value->>1, '')::numeric END
            FROM jsonb_array_elements_text(COALESCE(v_line.actual_cut_pieces, '[]'::jsonb)) WITH ORDINALITY c(value, i)
            LEFT JOIN jsonb_array_elements(COALESCE(v_line.actual_cut_sides, '[]'::jsonb)) WITH ORDINALITY s(value, i) ON s.i = c.i
          ) t
          ORDER BY t.len DESC
        LOOP
          SELECT pp.id INTO v_piece_id
          FROM public.polywood_pieces pp
          WHERE pp.product_id = v_line.product_id
            AND pp.warehouse_id = v_doc.warehouse_id
            AND pp.status = 'available'
            AND abs(pp.length_m - v_t.len) < 0.0005
            AND (v_t.sl IS NULL OR pp.side_l IS NULL
                 OR (abs(pp.side_l - v_t.sl) < 0.0005 AND abs(pp.side_w - v_t.sw) < 0.0005)
                 OR (abs(pp.side_l - v_t.sw) < 0.0005 AND abs(pp.side_w - v_t.sl) < 0.0005))
            AND NOT (pp.id = ANY (v_matched))
          ORDER BY (pp.id = ANY (v_scanned)) DESC, pp.created_at
          LIMIT 1;

          IF v_piece_id IS NOT NULL THEN
            v_matched := v_matched || v_piece_id;
          ELSE
            INSERT INTO public.polywood_pieces (
              product_id, warehouse_id, length_m, side_l, side_w, piece_type, status, notes, source_document_id, updated_at
            ) VALUES (
              v_line.product_id, v_doc.warehouse_id, v_t.len, v_t.sl, v_t.sw,
              CASE WHEN abs(v_t.len - v_line.full_sheet_length_m) < 0.0005 THEN 'full' ELSE 'cut' END,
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
END $pieces_count$;

NOTIFY pgrst, 'reload schema';
SELECT 'pieces_count: done' AS result;
