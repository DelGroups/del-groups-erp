-- Sheet products (polywood pieces): three repairs.
--   * Selling more metres than one sheet (6 m or 8 m of 4 m sheets) takes whole sheets and cuts the rest. It used to
--     stop with "Insufficient material" after the invoice was already posted, so its pieces stayed in stock.
--     The product's total stock is also counted over all the warehouses, not only the one that was sold from.
--   * A purchase draft keeps the piece lengths typed on its lines (purchase_items.piece_lengths, "4,4,2.5"), so posting
--     it later still makes the pieces. They used to be forgotten when the draft was saved.
--   * Cancelling a sale gives back only what it took when its off-cut was sold or cut since (see below).
-- No document or stock is changed. Safe to run twice. Before or after the deploy.

do $$
begin
  if to_regclass('public.purchase_items') is not null then
    alter table public.purchase_items add column if not exists piece_lengths text;
    comment on column public.purchase_items.piece_lengths is 'A sheet product: the lengths of its pieces in metres, as typed (4,4,2.5).';
  end if;
end $$;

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
      -- 0) Longer than every piece there is (6 m of 4 m sheets): whole sheets first, then the rest is cut.
      WHILE v_remaining > 0.001 AND NOT EXISTS (
        SELECT 1 FROM polywood_pieces
        WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
          AND status = 'available' AND length_m > v_remaining - 0.001
      ) LOOP
        SELECT * INTO v_piece FROM polywood_pieces
        WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
          AND status = 'available' AND piece_type = 'full' AND length_m > v_base_length - 0.001
        ORDER BY length_m DESC, created_at ASC
        LIMIT 1
        FOR UPDATE;
        EXIT WHEN NOT FOUND;
        UPDATE polywood_pieces
        SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_piece.length_m
        );
        v_remaining := ROUND(v_remaining - v_piece.length_m, 3);
      END LOOP;
      CONTINUE WHEN v_remaining <= 0.001;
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
    WHERE product_id = p_product_id AND status = 'available'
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

CREATE OR REPLACE FUNCTION public.save_purchase_invoice_draft(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_header JSONB;
  v_items JSONB;
  v_payments JSONB;
  v_add_exp JSONB;
  v_purchase_id UUID;
  v_invoice_number TEXT;
  v_supplier_id UUID;
  v_item JSONB;
  v_status TEXT;
  -- CUR-4: the currency of the document and AZN per unit.
  v_currency TEXT;
  v_rate NUMERIC;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_payload: Alış draft payload göndərilməyib';
  END IF;
  IF NOT (
    public.require_permission('can_edit_purchases')
    OR public.require_permission('can_create_purchase')
    OR public.require_permission('can_manage_finance')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'forbidden: Alış yaratmaq üçün icazəniz yoxdur';
  END IF;
  v_header := COALESCE(p_payload->'header', '{}'::jsonb);
  v_items := COALESCE(p_payload->'items', '[]'::jsonb);
  v_payments := COALESCE(p_payload->'payments', '[]'::jsonb);
  v_add_exp := COALESCE(p_payload->'additional_expenses', '[]'::jsonb);
  v_purchase_id := NULLIF(p_payload->>'purchase_id', '')::uuid;
  IF v_purchase_id IS NULL THEN
    v_purchase_id := NULLIF(v_header->>'id', '')::uuid;
  END IF;
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'items_required: Ən azı bir məhsul tələb olunur';
  END IF;
  v_currency := COALESCE(NULLIF(trim(v_header->>'currency'), ''), 'AZN');
  v_rate := CASE WHEN v_currency = 'AZN' THEN 1 ELSE NULLIF(v_header->>'exchange_rate', '')::numeric END;
  IF COALESCE(v_rate, 0) <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'fc_rate_required: Məzənnə tələb olunur: ' || v_currency;
  END IF;
  v_supplier_id := NULLIF(v_header->>'supplier_id', '')::uuid;
  IF v_supplier_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'supplier_required: Təchizatçı seçilməlidir';
  END IF;
  PERFORM id FROM suppliers WHERE id = v_supplier_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'supplier_not_found: Təchizatçı tapılmadı';
  END IF;
  IF v_purchase_id IS NOT NULL THEN
    SELECT status, invoice_number INTO v_status, v_invoice_number
    FROM purchases
    WHERE id = v_purchase_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002',
              MESSAGE = 'purchase_not_found: Alış sənədi tapılmadı';
    END IF;
    IF v_status = 'posted' THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'already_posted: Təsdiqlənmiş sənəd redaktə edilə bilməz';
    END IF;
    IF v_status IN ('cancelled', 'void', 'voided') THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'cancelled_document: Ləğv edilmiş sənəd redaktə edilə bilməz';
    END IF;
  ELSE
    v_invoice_number := NULLIF(trim(v_header->>'invoice_number'), '');
    IF v_invoice_number IS NULL OR v_invoice_number ~ '\.{3,}$' THEN
      v_invoice_number := public.next_purchase_doc_no('AS');
    END IF;
  END IF;
  IF v_purchase_id IS NULL THEN
    INSERT INTO purchases (
      invoice_number, supplier_id, warehouse_id, doc_date, responsible_id, responsible_name,
      total_amount, paid_amount, debt_amount, status, notes, due_date,
      additional_expenses, additional_expenses_total, payments,
      is_official, contract_id, vat_mode, subtotal_amount, vat_rate, vat_amount, grand_total,
      currency, exchange_rate
    )
    VALUES (
      v_invoice_number,
      v_supplier_id,
      NULLIF(v_header->>'warehouse_id', '')::uuid,
      COALESCE(NULLIF(v_header->>'doc_date', '')::date, public.document_today()),
      NULLIF(v_header->>'responsible_id', '')::uuid,
      NULLIF(trim(v_header->>'responsible_name'), ''),
      COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0),
      COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0),
      GREATEST(COALESCE(NULLIF(v_header->>'debt_amount', '')::numeric, 0), 0),
      'draft',
      NULLIF(trim(v_header->>'notes'), ''),
      NULLIF(v_header->>'due_date', '')::date,
      v_add_exp,
      COALESCE(NULLIF(v_header->>'additional_expenses_total', '')::numeric, 0),
      v_payments,
      COALESCE((v_header->>'is_official')::boolean, false),
      NULLIF(v_header->>'contract_id', '')::uuid,
      COALESCE(NULLIF(trim(v_header->>'vat_mode'), ''), 'none'),
      NULLIF(v_header->>'subtotal_amount', '')::numeric,
      COALESCE(NULLIF(v_header->>'vat_rate', '')::numeric, 18),
      COALESCE(NULLIF(v_header->>'vat_amount', '')::numeric, 0),
      NULLIF(v_header->>'grand_total', '')::numeric,
      v_currency,
      v_rate
    )
    RETURNING id INTO v_purchase_id;
  ELSE
    UPDATE purchases SET
      supplier_id = v_supplier_id,
      warehouse_id = NULLIF(v_header->>'warehouse_id', '')::uuid,
      doc_date = COALESCE(NULLIF(v_header->>'doc_date', '')::date, doc_date),
      responsible_id = NULLIF(v_header->>'responsible_id', '')::uuid,
      responsible_name = NULLIF(trim(v_header->>'responsible_name'), ''),
      total_amount = COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0),
      paid_amount = COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0),
      debt_amount = GREATEST(COALESCE(NULLIF(v_header->>'debt_amount', '')::numeric, 0), 0),
      status = 'draft',
      notes = NULLIF(trim(v_header->>'notes'), ''),
      due_date = NULLIF(v_header->>'due_date', '')::date,
      additional_expenses = v_add_exp,
      additional_expenses_total = COALESCE(NULLIF(v_header->>'additional_expenses_total', '')::numeric, 0),
      payments = v_payments,
      is_official = COALESCE((v_header->>'is_official')::boolean, is_official),
      contract_id = NULLIF(v_header->>'contract_id', '')::uuid,
      vat_mode = COALESCE(NULLIF(trim(v_header->>'vat_mode'), ''), vat_mode, 'none'),
      subtotal_amount = NULLIF(v_header->>'subtotal_amount', '')::numeric,
      vat_rate = COALESCE(NULLIF(v_header->>'vat_rate', '')::numeric, vat_rate, 18),
      vat_amount = COALESCE(NULLIF(v_header->>'vat_amount', '')::numeric, 0),
      grand_total = NULLIF(v_header->>'grand_total', '')::numeric,
      currency = v_currency,
      exchange_rate = v_rate
    WHERE id = v_purchase_id;
    DELETE FROM purchase_items WHERE purchase_id = v_purchase_id;
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    -- LOT-2: optional lot fields per line (lot_no, supplier_batch_no, mfg_date, exp_date).
    INSERT INTO purchase_items (
      purchase_id, product_id, product_code, product_name, quantity, unit, unit_price, total_price,
      lot_no, supplier_batch_no, mfg_date, exp_date, vat_rate,
      currency, exchange_rate, stock_quantity, piece_lengths
    )
    VALUES (
      v_purchase_id,
      NULLIF(v_item->>'product_id', '')::uuid,
      NULLIF(trim(v_item->>'product_code'), ''),
      NULLIF(trim(v_item->>'product_name'), ''),
      COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 0),
      COALESCE(NULLIF(trim(v_item->>'unit'), ''), 'Ədəd'),
      COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0),
      COALESCE(
        NULLIF(v_item->>'total_price', '')::numeric,
        NULLIF(v_item->>'total', '')::numeric,
        0
      ),
      NULLIF(btrim(v_item->>'lot_no'), ''), NULLIF(btrim(v_item->>'supplier_batch_no'), ''),
      public._lot_date(v_item->>'mfg_date'), public._lot_date(v_item->>'exp_date'),
      NULLIF(v_item->>'vat_rate', '')::numeric,
      -- CUR-4: the line keeps its currency and rate (they were dropped, so stock was valued as if in AZN).
      COALESCE(NULLIF(trim(v_item->>'currency'), ''), 'AZN'),
      CASE WHEN COALESCE(NULLIF(trim(v_item->>'currency'), ''), 'AZN') = 'AZN' THEN 1
           ELSE COALESCE(NULLIF(NULLIF(v_item->>'exchange_rate', '')::numeric, 0), 1) END,
      -- The quantity in the product's own unit, when the line is bought in another one (PRODUCT-UNITS: from its factor).
      public._line_stock_quantity(NULLIF(v_item->>'product_id', '')::uuid, v_item->>'unit', NULLIF(v_item->>'quantity', '')::numeric, 'purchase'),
      -- A sheet product: the lengths of its pieces as typed (4,4,2.5).
      NULLIF(left(btrim(v_item->>'piece_lengths'), 2000), '')
    );
  END LOOP;
  SELECT invoice_number INTO v_invoice_number FROM purchases WHERE id = v_purchase_id;
  -- VAT-U2 (company_settings.vat_unified_enabled): the header comes from the lines, input VAT at the company
  -- rate unless lowered with can_change_vat and a reason.
  IF public.vat_unified_enabled() THEN
    PERFORM public._vat_unified_purchase_apply(v_purchase_id, v_header, v_items);
  END IF;
  -- CUR-4: the total in the document's currency.
  UPDATE purchases SET total_fc = public._document_total_fc(currency, exchange_rate, total_amount, v_header->>'total_fc', jsonb_array_length(v_items))
  WHERE id = v_purchase_id AND (currency <> 'AZN' OR total_fc IS NOT NULL);
  RETURN jsonb_build_object(
    'success', true,
    'event_type', 'purchase_invoice_draft',
    'purchase_id', v_purchase_id,
    'invoice_number', v_invoice_number,
    'status', 'draft'
  );
END;
$function$;

-- Cancelling an invoice gives back exactly what it took. When the off-cut it left was sold or cut since, the
-- whole sheet used to come back although part of it was gone (12 m of pieces for 10 m of stock), and metres cut
-- from an off-cut that was sold since were lost. Now the cut length comes back as a piece of its own.
CREATE OR REPLACE FUNCTION public.rollback_mixed_dimensional_sale(p_sale_item_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_details JSONB;
  v_step JSONB;
  v_scrap JSONB;
  v_scrap_no INTEGER := 0;
  v_piece RECORD;
  v_left RECORD;
  v_used NUMERIC;
  v_as_piece BOOLEAN;
BEGIN
  SELECT polywood_cut_details INTO v_details FROM sale_items WHERE id = p_sale_item_id;
  IF v_details IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'noop', true);
  END IF;

  FOR v_step IN SELECT * FROM jsonb_array_elements(v_details -> 'steps')
  LOOP
    SELECT * INTO v_piece FROM polywood_pieces WHERE id = (v_step ->> 'piece_id')::uuid FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    v_used := COALESCE((v_step ->> 'used_length')::numeric, 0);
    v_as_piece := false;

    IF v_step ->> 'action' = 'split_full' THEN
      IF COALESCE((v_step ->> 'scrap_length')::numeric, 0) > 0.001 THEN
        -- The n-th cut sheet left the n-th off-cut of this line.
        v_scrap := v_details -> 'scrap_created' -> v_scrap_no;
        v_scrap_no := v_scrap_no + 1;
        SELECT * INTO v_left FROM polywood_pieces WHERE id = (v_scrap ->> 'piece_id')::uuid FOR UPDATE;
        IF FOUND AND v_left.status = 'available'
           AND v_left.warehouse_id IS NOT DISTINCT FROM v_piece.warehouse_id
           AND abs(v_left.length_m - (v_scrap ->> 'length_m')::numeric) < 0.001 THEN
          DELETE FROM polywood_pieces WHERE id = v_left.id;
        ELSE
          v_as_piece := true;
        END IF;
      END IF;
      IF NOT v_as_piece THEN
        UPDATE polywood_pieces SET status = 'available', sale_item_id = NULL, updated_at = NOW() WHERE id = v_piece.id;
      END IF;
    ELSIF v_step ->> 'action' = 'consume' THEN
      UPDATE polywood_pieces SET status = 'available', sale_item_id = NULL, updated_at = NOW() WHERE id = v_piece.id;
    ELSIF v_step ->> 'action' = 'partial' THEN
      IF v_piece.status = 'available' THEN
        UPDATE polywood_pieces SET length_m = length_m + v_used, updated_at = NOW() WHERE id = v_piece.id;
      ELSE
        v_as_piece := true;
      END IF;
    END IF;

    IF v_as_piece AND v_used > 0.001 THEN
      INSERT INTO polywood_pieces (product_id, warehouse_id, length_m, piece_type, status, notes, lot_id, parent_piece_id)
      VALUES (v_piece.product_id, v_piece.warehouse_id, v_used, 'cut', 'available', 'Returned from cancelled sale item ' || p_sale_item_id::text, v_piece.lot_id, v_piece.id);
    END IF;
  END LOOP;

  UPDATE sale_items SET polywood_cut_details = NULL WHERE id = p_sale_item_id;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

select 'sheet_pieces: done' as result;
