-- FIX-1: purchase posting fixes (future postings only; nothing already posted is changed).
--
-- 1. FIFO layer price. post_purchase_invoice_draft and process_purchase_receipt_event merged the lines of a
--    product into one layer (one lot per product, LOT-2) but priced it at the LAST line's price. The layer is
--    now priced at the weighted cost of all its lines: sum(qty * price) / sum(qty). One layer per product is
--    kept because the lot model links one lot and one batch per product and purchase, and both lines arrive
--    at the same moment, so FIFO has no order between them; the weighted price gives the same total cost
--    to whatever sale consumes them.
-- 2. Additional expenses. They are part of total_amount, which the bill debits to 205.01 and credits to
--    531.01, but the FIFO layers left them out (the ledger's inventory and the layers drifted apart) and an
--    expense paid on the spot was booked again as an "other expense" (Dt 731.01 / Kt cash) while the
--    supplier's debt still included it. Now:
--    - the layer cost carries each line's share of the expenses, by line value;
--    - an expense paid on the spot debits 531.01 (it settles that part of the invoice), counts as paid on
--      the invoice and so leaves the supplier's debt and the partner ledger;
--    - sales keep their additional expenses exactly as before.
-- Functions are redefined from their current bodies (20261115110000_lot_inbound.sql and
-- 20261029100000_backdated_invoices_payments.sql) with only the FIX-1 lines added.

-- The additional expenses of a document: all of them, and those paid on the spot.
CREATE OR REPLACE FUNCTION public._purchase_expense_totals(p_expenses JSONB)
RETURNS TABLE (total NUMERIC, paid NUMERIC)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(SUM(a), 0), COALESCE(SUM(a) FILTER (WHERE p), 0)
  FROM (
    SELECT COALESCE(NULLIF(e->>'amount', '')::numeric, 0) AS a,
           COALESCE((e->>'paid_immediately')::boolean, false) AS p
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_expenses) = 'array' THEN p_expenses ELSE '[]'::jsonb END) e
  ) x
  WHERE a > 0;
$$;
REVOKE ALL ON FUNCTION public._purchase_expense_totals(JSONB) FROM PUBLIC, anon, authenticated;

-- Unit cost of a product's FIFO layer: its lines' value plus its share of the expenses, per unit.
CREATE OR REPLACE FUNCTION public._purchase_layer_unit_cost(p_value NUMERIC, p_qty NUMERIC, p_items_value NUMERIC, p_expenses NUMERIC)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN COALESCE(p_qty, 0) <= 0 THEN 0
              ELSE round((COALESCE(p_value, 0)
                          + CASE WHEN COALESCE(p_items_value, 0) > 0 THEN COALESCE(p_expenses, 0) * COALESCE(p_value, 0) / p_items_value ELSE 0 END)
                         / p_qty, 6)
         END;
$$;
REVOKE ALL ON FUNCTION public._purchase_layer_unit_cost(NUMERIC, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.apply_document_additional_expenses(p_expenses jsonb, p_source_type text, p_source_id uuid, p_doc_ref text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_exp JSONB;
  v_amount NUMERIC;
  v_total NUMERIC := 0;
  v_account_id UUID;
  v_label TEXT;
  v_paid BOOLEAN;
BEGIN
  IF p_expenses IS NULL OR jsonb_typeof(p_expenses) <> 'array' THEN
    RETURN 0;
  END IF;

  FOR v_exp IN SELECT value FROM jsonb_array_elements(p_expenses)
  LOOP
    v_amount := COALESCE(NULLIF(v_exp->>'amount', '')::numeric, 0);
    IF v_amount <= 0 THEN
      CONTINUE;
    END IF;
    v_total := v_total + v_amount;
    v_paid := COALESCE((v_exp->>'paid_immediately')::boolean, false);
    -- An admin amendment keeps the cash already paid for them (fix F1); only the total counts.
    IF NOT v_paid OR public.invoice_amend_in_progress() THEN
      CONTINUE;
    END IF;

    v_account_id := NULLIF(v_exp->>'account_id', '')::uuid;
    IF v_account_id IS NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '22023',
        MESSAGE = 'Ödənilən əlavə xərc üçün kassa/bank hesabı seçilməlidir';
    END IF;

    v_label := COALESCE(NULLIF(trim(v_exp->>'label'), ''), 'Əlavə xərc');

    PERFORM public.post_cash_transaction(
      v_account_id,
      'Məxaric',
      v_amount,
      -- FIX-1: on a purchase the expense is part of the invoice total (205.01 / 531.01), so paying it
      -- settles the invoice: 'Alış əlavə xərci' debits 531.01 (coa_debit_for_cash_out: alış) and counts in
      -- the partner ledger. On a sale it stays 'Əlavə Xərc' (other expense), as before.
      CASE WHEN p_source_type = 'purchase' THEN 'Alış əlavə xərci' ELSE 'Əlavə Xərc' END,
      format('%s — %s', p_doc_ref, v_label),
      NULL,
      p_source_type,
      p_source_id
    );
  END LOOP;

  RETURN v_total;
END;
$function$;

CREATE OR REPLACE FUNCTION public.post_purchase_invoice_draft(p_purchase_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lot_ctx JSONB;
  v_batch_id UUID;
  v_purchase RECORD;
  v_item RECORD;
  v_pay JSONB;
  v_product_id UUID;
  v_qty NUMERIC;
  v_unit_price NUMERIC;
  v_stock NUMERIC;
  v_account_id UUID;
  v_pay_amount NUMERIC;
  v_account_name TEXT;
  v_pay_note TEXT;
  v_stock_demand JSONB := '{}'::jsonb;
  v_price_map JSONB := '{}'::jsonb;
  v_key TEXT;
  v_journal_id UUID;
  v_add_exp_total NUMERIC;
  v_idempotency TEXT;
  v_result JSONB;
  v_event_id UUID;
  v_pay_date DATE;
  -- FIX-1: line values per product and the invoice's additional expenses, for the FIFO layer cost.
  v_value_map JSONB := '{}'::jsonb;
  v_items_value NUMERIC := 0;
  v_exp_total NUMERIC := 0;
  v_paid_exp NUMERIC := 0;
  v_layer_cost NUMERIC;
BEGIN
  IF p_purchase_id IS NULL THEN
    RAISE EXCEPTION 'invalid_payload'
      USING ERRCODE = '22023',
            MESSAGE = 'Alış ID göndərilməyib';
  END IF;

  IF NOT (
    public.require_permission('can_edit_purchases')
    OR public.require_permission('can_create_purchase')
    OR public.require_permission('can_manage_finance')
  ) THEN
    RAISE EXCEPTION 'forbidden'
      USING ERRCODE = '42501',
            MESSAGE = 'Alış təsdiqləmək üçün icazəniz yoxdur';
  END IF;

  SELECT * INTO v_purchase FROM purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase_not_found'
      USING ERRCODE = 'P0002',
            MESSAGE = 'Alış sənədi tapılmadı';
  END IF;

  -- Every record of this posting carries the invoice date (fix F1).
  PERFORM public.use_document_date(v_purchase.doc_date);

  IF v_purchase.status = 'posted' THEN
    RAISE EXCEPTION 'already_posted'
      USING ERRCODE = '22023',
            MESSAGE = 'Sənəd artıq təsdiqlənib';
  END IF;

  IF v_purchase.status IN ('cancelled', 'void', 'voided') THEN
    RAISE EXCEPTION 'cancelled_document'
      USING ERRCODE = '22023',
            MESSAGE = 'Ləğv edilmiş sənəd təsdiqlənə bilməz';
  END IF;

  IF COALESCE(v_purchase.total_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'invalid_total_amount'
      USING ERRCODE = '22023',
            MESSAGE = 'Alış məbləği sıfırdan böyük olmalıdır';
  END IF;

  IF COALESCE(v_purchase.paid_amount, 0) > COALESCE(v_purchase.total_amount, 0) + 0.0001 THEN
    RAISE EXCEPTION 'overpaid'
      USING ERRCODE = '22023',
            MESSAGE = 'Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';
  END IF;

  FOR v_item IN
    SELECT product_id, quantity, unit_price
    FROM purchase_items
    WHERE purchase_id = p_purchase_id
  LOOP
    v_product_id := v_item.product_id;
    v_qty := COALESCE(v_item.quantity, 0);
    v_unit_price := COALESCE(v_item.unit_price, 0);

    IF v_product_id IS NULL OR v_qty <= 0 OR v_unit_price <= 0 THEN
      RAISE EXCEPTION 'invalid_item'
        USING ERRCODE = '22023',
              MESSAGE = 'Hər sətirdə məhsul, miqdar və qiymət tələb olunur';
    END IF;

    v_key := v_product_id::text;
    v_stock_demand := jsonb_set(
      v_stock_demand,
      ARRAY[v_key],
      to_jsonb(COALESCE((v_stock_demand->>v_key)::numeric, 0) + v_qty),
      true
    );
    v_price_map := jsonb_set(v_price_map, ARRAY[v_key], to_jsonb(v_unit_price), true);
    -- FIX-1: every line's value counts (not only the last line's price).
    v_value_map := jsonb_set(v_value_map, ARRAY[v_key], to_jsonb(COALESCE((v_value_map->>v_key)::numeric, 0) + v_qty * v_unit_price), true);
    v_items_value := v_items_value + v_qty * v_unit_price;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM jsonb_object_keys(v_stock_demand)) THEN
    RAISE EXCEPTION 'items_required'
      USING ERRCODE = '22023',
            MESSAGE = 'Ən azı bir məhsul tələb olunur';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(v_stock_demand)
  LOOP
    PERFORM id FROM products WHERE id = v_key::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'product_not_found'
        USING ERRCODE = 'P0002',
              MESSAGE = 'Məhsul tapılmadı: ' || v_key;
    END IF;
  END LOOP;

  IF jsonb_typeof(v_purchase.payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_purchase.payments)
    LOOP
      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);
      IF v_pay_amount <= 0 THEN
        CONTINUE;
      END IF;

      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;
      IF v_account_id IS NULL THEN
        RAISE EXCEPTION 'account_required'
          USING ERRCODE = '22023',
                MESSAGE = 'Ödəniş üçün kassa/bank hesabı seçilməlidir';
      END IF;

      PERFORM id FROM accounts WHERE id = v_account_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'account_not_found'
          USING ERRCODE = 'P0002',
                MESSAGE = 'Seçilmiş kassa/bank hesabı tapılmadı';
      END IF;
    END LOOP;
  END IF;

  SELECT e.total INTO v_exp_total FROM public._purchase_expense_totals(COALESCE(v_purchase.additional_expenses, '[]'::jsonb)) e;

  FOR v_key IN SELECT jsonb_object_keys(v_stock_demand)
  LOOP
    v_product_id := v_key::uuid;
    v_qty := COALESCE((v_stock_demand->>v_key)::numeric, 0);
    v_unit_price := COALESCE((v_price_map->>v_key)::numeric, 0);
    -- FIX-1: one layer per product at the weighted cost of all its lines plus its share of the
    -- additional expenses (by line value), as the ledger debits them to inventory.
    v_layer_cost := public._purchase_layer_unit_cost(COALESCE((v_value_map->>v_key)::numeric, 0), v_qty, v_items_value, v_exp_total);

    SELECT stock INTO v_stock
    FROM products
    WHERE id = v_product_id
    FOR UPDATE;

    -- LOT-2: the product's lot (one per product: posting merges its lines).
    v_lot_ctx := public._lot_purchase_ctx(p_purchase_id, v_product_id, v_qty);
    PERFORM public.lot_ctx_begin(v_lot_ctx);
    -- Into the purchase warehouse (fix F3); the buy price as before.
    PERFORM public._stock_move_doc(v_product_id, v_purchase.warehouse_id, v_qty, false);
    PERFORM public.lot_ctx_end();
    UPDATE products SET buy_price = v_unit_price WHERE id = v_product_id;

    v_batch_id := public.create_inventory_batch(
      v_product_id,
      p_purchase_id,
      'purchase',
      v_layer_cost,
      v_qty
    );
    PERFORM public._lot_link_batch('purchase', p_purchase_id, v_product_id, v_batch_id);
  END LOOP;

  IF jsonb_typeof(v_purchase.payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_purchase.payments)
    LOOP
      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);
      IF v_pay_amount <= 0 THEN
        CONTINUE;
      END IF;

      -- An admin amendment keeps the payments already booked (fix F1).
      IF public.invoice_amend_in_progress() THEN
        CONTINUE;
      END IF;

      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;
      v_pay_date := public.invoice_payment_date(v_pay, v_purchase.doc_date);
      PERFORM public.use_document_date(v_pay_date);

      SELECT name INTO v_account_name
      FROM accounts
      WHERE id = v_account_id;

      v_pay_note := COALESCE(
        NULLIF(trim(v_pay->>'note'), ''),
        format('Alış fakturası %s', v_purchase.invoice_number)
      );
      IF NULLIF(trim(v_pay->>'payment_date'), '') IS NOT NULL THEN
        v_pay_note := trim(v_pay->>'payment_date') || ' — ' || v_pay_note;
      END IF;
      IF v_account_name IS NOT NULL THEN
        v_pay_note := v_pay_note || ' — ' || v_account_name;
      END IF;

      PERFORM public.post_cash_transaction(
        v_account_id,
        'Məxaric',
        v_pay_amount,
        'Alış Ödənişi',
        v_pay_note,
        NULL,
        'purchase',
        p_purchase_id
      );
      PERFORM public.use_document_date(v_purchase.doc_date);
    END LOOP;
  END IF;

  v_add_exp_total := public.apply_document_additional_expenses(
    COALESCE(v_purchase.additional_expenses, '[]'::jsonb),
    'purchase',
    p_purchase_id,
    v_purchase.invoice_number
  );

  -- FIX-1: additional expenses paid on the spot settle that part of the invoice (their cash row now debits
  -- 531, see apply_document_additional_expenses), so they count as paid and leave the supplier's debt.
  IF NOT COALESCE(public.invoice_amend_in_progress(), false) THEN
    SELECT e.paid INTO v_paid_exp FROM public._purchase_expense_totals(COALESCE(v_purchase.additional_expenses, '[]'::jsonb)) e;
    IF v_paid_exp > 0 THEN
      UPDATE purchases
      SET paid_amount = LEAST(COALESCE(paid_amount, 0) + v_paid_exp, COALESCE(total_amount, 0)),
          debt_amount = GREATEST(COALESCE(total_amount, 0) - COALESCE(paid_amount, 0) - v_paid_exp, 0)
      WHERE id = p_purchase_id
      RETURNING paid_amount, debt_amount INTO v_purchase.paid_amount, v_purchase.debt_amount;
    END IF;
  END IF;

  v_idempotency := 'purchase_receipt:' || p_purchase_id::text || public.invoice_revision_suffix(v_purchase.amend_revision);

  v_journal_id := public.post_purchase_bill_gl_journal(
    p_purchase_id,
    v_purchase.invoice_number,
    v_purchase.total_amount,
    v_purchase.supplier_id,
    v_idempotency
  );

  PERFORM public.refresh_supplier_ap_balance(v_purchase.supplier_id);

  UPDATE purchases
  SET status = 'posted',
      posted_at = NOW(),
      additional_expenses_total = v_add_exp_total
  WHERE id = p_purchase_id;

  PERFORM public.use_document_date(NULL);

  v_result := jsonb_build_object(
    'success', true,
    'event_type', 'purchase_invoice_post',
    'purchase_id', p_purchase_id,
    'invoice_number', v_purchase.invoice_number,
    'status', 'posted',
    'journal_entry_id', v_journal_id,
    'total_amount', v_purchase.total_amount,
    'paid_amount', v_purchase.paid_amount,
    'debt_amount', v_purchase.debt_amount
  );

  v_event_id := public.log_erp_event(
    'purchase_receipt',
    'purchases',
    p_purchase_id,
    jsonb_build_object('purchase_id', p_purchase_id, 'posted_from', 'draft'),
    v_journal_id,
    v_idempotency,
    v_result
  );

  RETURN v_result || jsonb_build_object('event_id', v_event_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.process_purchase_receipt_event(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lot_ctx JSONB;
  v_batch_id UUID;
  v_doc_date DATE;
  v_pay_date DATE;
  v_idempotency TEXT;
  v_cached JSONB;
  v_header JSONB;
  v_items JSONB;
  v_payments JSONB;
  v_supplier_id UUID;
  v_purchase_id UUID;
  v_invoice_number TEXT;
  v_total_amount NUMERIC;
  v_paid_amount NUMERIC;
  v_debt_amount NUMERIC;
  v_item JSONB;
  v_pay JSONB;
  v_product_id UUID;
  v_qty NUMERIC;
  v_unit_price NUMERIC;
  v_stock NUMERIC;
  v_account_id UUID;
  v_pay_amount NUMERIC;
  v_account_name TEXT;
  v_pay_note TEXT;
  v_stock_demand JSONB := '{}'::jsonb;
  v_price_map JSONB := '{}'::jsonb;
  v_key TEXT;
  v_journal_id UUID;
  v_event_id UUID;
  v_result JSONB;
  v_add_exp_total NUMERIC;
  -- FIX-1: line values per product and the invoice's additional expenses, for the FIFO layer cost.
  v_value_map JSONB := '{}'::jsonb;
  v_items_value NUMERIC := 0;
  v_exp_total NUMERIC := 0;
  v_paid_exp NUMERIC := 0;
  v_layer_cost NUMERIC;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION 'invalid_payload'
      USING ERRCODE = '22023',
            MESSAGE = 'Alış event payload göndərilməyib';
  END IF;

  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');
  IF v_idempotency IS NOT NULL THEN
    v_cached := public.find_erp_event_by_idempotency(v_idempotency);
    IF v_cached IS NOT NULL THEN
      RETURN v_cached->'result';
    END IF;
  END IF;

  IF NOT (
    public.require_permission('can_edit_purchases')
    OR public.require_permission('can_create_purchase')
    OR public.require_permission('can_manage_finance')
  ) THEN
    RAISE EXCEPTION 'forbidden'
      USING ERRCODE = '42501',
            MESSAGE = 'Alış yaratmaq üçün icazəniz yoxdur';
  END IF;

  v_header := COALESCE(p_payload->'header', '{}'::jsonb);
  v_items := COALESCE(p_payload->'items', '[]'::jsonb);
  v_payments := COALESCE(p_payload->'payments', '[]'::jsonb);

  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'items_required'
      USING ERRCODE = '22023',
            MESSAGE = 'Æn azı bir məhsul tələb olunur';
  END IF;

  v_supplier_id := NULLIF(v_header->>'supplier_id', '')::uuid;
  IF v_supplier_id IS NULL THEN
    RAISE EXCEPTION 'supplier_required'
      USING ERRCODE = '22023',
            MESSAGE = 'Təchizatçı seçilməlidir';
  END IF;

  PERFORM id FROM suppliers WHERE id = v_supplier_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'supplier_not_found'
      USING ERRCODE = 'P0002',
            MESSAGE = 'Təchizatçı tapılmadı';
  END IF;

  v_total_amount := COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0);
  v_paid_amount := COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0);
  v_debt_amount := COALESCE(
    NULLIF(v_header->>'debt_amount', '')::numeric,
    GREATEST(v_total_amount - v_paid_amount, 0)
  );

  IF v_total_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_total_amount'
      USING ERRCODE = '22023',
            MESSAGE = 'Alış məbləği sıfırdan böyük olmalıdır';
  END IF;

  IF v_paid_amount > v_total_amount + 0.0001 THEN
    RAISE EXCEPTION 'overpaid'
      USING ERRCODE = '22023',
            MESSAGE = 'Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';
  END IF;

  IF abs((v_paid_amount + v_debt_amount) - v_total_amount) > 0.01 THEN
    RAISE EXCEPTION 'amount_mismatch'
      USING ERRCODE = '22023',
            MESSAGE = 'Ödənilən və borc məbləğlərinin cəmi ümumi məbləğə bərabər olmalıdır';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
    v_qty := COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 0);
    v_unit_price := COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0);

    IF v_product_id IS NULL OR v_qty <= 0 OR v_unit_price <= 0 THEN
      RAISE EXCEPTION 'invalid_item'
        USING ERRCODE = '22023',
              MESSAGE = 'Hər sətirdə məhsul, miqdar və qiymət tələb olunur';
    END IF;

    v_key := v_product_id::text;
    v_stock_demand := jsonb_set(
      v_stock_demand,
      ARRAY[v_key],
      to_jsonb(COALESCE((v_stock_demand->>v_key)::numeric, 0) + v_qty),
      true
    );
    v_price_map := jsonb_set(v_price_map, ARRAY[v_key], to_jsonb(v_unit_price), true);
    -- FIX-1: every line's value counts (not only the last line's price).
    v_value_map := jsonb_set(v_value_map, ARRAY[v_key], to_jsonb(COALESCE((v_value_map->>v_key)::numeric, 0) + v_qty * v_unit_price), true);
    v_items_value := v_items_value + v_qty * v_unit_price;
  END LOOP;

  FOR v_key IN SELECT jsonb_object_keys(v_stock_demand)
  LOOP
    PERFORM id FROM products WHERE id = v_key::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'product_not_found'
        USING ERRCODE = 'P0002',
              MESSAGE = 'Məhsul tapılmadı: ' || v_key;
    END IF;
  END LOOP;

  IF jsonb_typeof(v_payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)
    LOOP
      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);
      IF v_pay_amount <= 0 THEN
        CONTINUE;
      END IF;

      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;
      IF v_account_id IS NULL THEN
        RAISE EXCEPTION 'account_required'
          USING ERRCODE = '22023',
                MESSAGE = 'Ödəniş üçün kassa/bank hesabı seçilməlidir';
      END IF;

      PERFORM id FROM accounts WHERE id = v_account_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'account_not_found'
          USING ERRCODE = 'P0002',
                MESSAGE = 'Seçilmiş kassa/bank hesabı tapılmadı';
      END IF;
    END LOOP;
  END IF;

  v_invoice_number := COALESCE(
    NULLIF(trim(v_header->>'invoice_number'), ''),
    NULLIF(trim(p_payload->>'invoice_number'), ''),
    'PUR-' || to_char(CURRENT_DATE, 'YYYY') || '-' || floor(10000 + random() * 90000)::int
  );

  INSERT INTO purchases (
    invoice_number, supplier_id, warehouse_id, doc_date, responsible_id, responsible_name,
    total_amount, paid_amount, debt_amount, status, notes
  )
  VALUES (
    v_invoice_number,
    v_supplier_id,
    NULLIF(v_header->>'warehouse_id', '')::uuid,
    COALESCE(NULLIF(v_header->>'doc_date', '')::date, CURRENT_DATE),
    NULLIF(v_header->>'responsible_id', '')::uuid,
    NULLIF(trim(v_header->>'responsible_name'), ''),
    v_total_amount,
    v_paid_amount,
    v_debt_amount,
    'posted',
    NULLIF(trim(v_header->>'notes'), '')
  )
  RETURNING id INTO v_purchase_id;

  -- Every record of this posting carries the invoice date (fix F1).
  v_doc_date := COALESCE(NULLIF(v_header->>'doc_date', '')::date, CURRENT_DATE);
  PERFORM public.use_document_date(v_doc_date);

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    INSERT INTO purchase_items (
      purchase_id, product_id, product_code, product_name, quantity, unit, unit_price, total_price,
      lot_no, supplier_batch_no, mfg_date, exp_date
    )
    VALUES (
      v_purchase_id,
      NULLIF(v_item->>'product_id', '')::uuid,
      NULLIF(trim(v_item->>'product_code'), ''),
      NULLIF(trim(v_item->>'product_name'), ''),
      COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 0),
      COALESCE(NULLIF(trim(v_item->>'unit'), ''), 'Ædəd'),
      COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0),
      COALESCE(
        NULLIF(v_item->>'total_price', '')::numeric,
        NULLIF(v_item->>'total', '')::numeric,
        0
      ),
      NULLIF(btrim(v_item->>'lot_no'), ''), NULLIF(btrim(v_item->>'supplier_batch_no'), ''),
      public._lot_date(v_item->>'mfg_date'), public._lot_date(v_item->>'exp_date')
    );
  END LOOP;

  SELECT e.total INTO v_exp_total FROM public._purchase_expense_totals(COALESCE(p_payload->'additional_expenses', '[]'::jsonb)) e;

  FOR v_key IN SELECT jsonb_object_keys(v_stock_demand)
  LOOP
    v_product_id := v_key::uuid;
    v_qty := COALESCE((v_stock_demand->>v_key)::numeric, 0);
    v_unit_price := COALESCE((v_price_map->>v_key)::numeric, 0);
    -- FIX-1: one layer per product at the weighted cost of all its lines plus its share of the
    -- additional expenses (by line value), as the ledger debits them to inventory.
    v_layer_cost := public._purchase_layer_unit_cost(COALESCE((v_value_map->>v_key)::numeric, 0), v_qty, v_items_value, v_exp_total);

    SELECT stock INTO v_stock
    FROM products
    WHERE id = v_product_id
    FOR UPDATE;

    -- LOT-2: the product's lot (one per product: posting merges its lines).
    v_lot_ctx := public._lot_purchase_ctx(v_purchase_id, v_product_id, v_qty);
    PERFORM public.lot_ctx_begin(v_lot_ctx);
    -- Into the purchase warehouse (fix F3); the buy price as before.
    PERFORM public._stock_move_doc(v_product_id, NULLIF(v_header->>'warehouse_id', '')::uuid, v_qty, false);
    PERFORM public.lot_ctx_end();
    UPDATE products SET buy_price = v_unit_price WHERE id = v_product_id;

    v_batch_id := public.create_inventory_batch(
      v_product_id,
      v_purchase_id,
      'purchase',
      v_layer_cost,
      v_qty
    );
    PERFORM public._lot_link_batch('purchase', v_purchase_id, v_product_id, v_batch_id);
  END LOOP;

  IF jsonb_typeof(v_payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)
    LOOP
      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);
      IF v_pay_amount <= 0 THEN
        CONTINUE;
      END IF;

      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;
      v_pay_date := public.invoice_payment_date(v_pay, v_doc_date);
      PERFORM public.use_document_date(v_pay_date);

      SELECT name INTO v_account_name
      FROM accounts
      WHERE id = v_account_id;

      v_pay_note := COALESCE(
        NULLIF(trim(v_pay->>'note'), ''),
        format('Alış fakturası %s', v_invoice_number)
      );
      IF NULLIF(trim(v_pay->>'payment_date'), '') IS NOT NULL THEN
        v_pay_note := trim(v_pay->>'payment_date') || ' — ' || v_pay_note;
      END IF;
      IF v_account_name IS NOT NULL THEN
        v_pay_note := v_pay_note || ' — ' || v_account_name;
      END IF;

      PERFORM public.post_cash_transaction(
        v_account_id,
        'Məxaric',
        v_pay_amount,
        'Alış Ödənişi',
        v_pay_note,
        NULL,
        'purchase',
        v_purchase_id
      );
      PERFORM public.use_document_date(v_doc_date);
    END LOOP;
  END IF;

  v_add_exp_total := public.apply_document_additional_expenses(
    COALESCE(p_payload->'additional_expenses', '[]'::jsonb),
    'purchase',
    v_purchase_id,
    v_invoice_number
  );

  UPDATE purchases
  SET additional_expenses = COALESCE(p_payload->'additional_expenses', '[]'::jsonb),
      additional_expenses_total = v_add_exp_total
  WHERE id = v_purchase_id;

  -- FIX-1: additional expenses paid on the spot settle that part of the invoice (see post_purchase_invoice_draft).
  IF NOT COALESCE(public.invoice_amend_in_progress(), false) THEN
    SELECT e.paid INTO v_paid_exp FROM public._purchase_expense_totals(COALESCE(p_payload->'additional_expenses', '[]'::jsonb)) e;
    IF v_paid_exp > 0 THEN
      UPDATE purchases
      SET paid_amount = LEAST(COALESCE(paid_amount, 0) + v_paid_exp, COALESCE(total_amount, 0)),
          debt_amount = GREATEST(COALESCE(total_amount, 0) - COALESCE(paid_amount, 0) - v_paid_exp, 0)
      WHERE id = v_purchase_id
      RETURNING paid_amount, debt_amount INTO v_paid_amount, v_debt_amount;
    END IF;
  END IF;

  v_journal_id := public.post_purchase_bill_gl_journal(
    v_purchase_id,
    v_invoice_number,
    v_total_amount,
    v_supplier_id,
    v_idempotency
  );

  PERFORM public.refresh_supplier_ap_balance(v_supplier_id);

  PERFORM public.use_document_date(NULL);

  v_result := jsonb_build_object(
    'success', true,
    'event_type', 'purchase_receipt',
    'purchase_id', v_purchase_id,
    'invoice_number', v_invoice_number,
    'journal_entry_id', v_journal_id,
    'total_amount', v_total_amount,
    'paid_amount', v_paid_amount,
    'debt_amount', v_debt_amount
  );

  v_event_id := public.log_erp_event(
    'purchase_receipt',
    'purchases',
    v_purchase_id,
    p_payload,
    v_journal_id,
    v_idempotency,
    v_result
  );

  RETURN v_result || jsonb_build_object('event_id', v_event_id);
END;
$function$;
