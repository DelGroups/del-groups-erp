-- PURCHASE-UNIT: the unit of a purchase invoice line can be another one than the product's.
--   * purchase_items.quantity, unit and unit_price stay as on the supplier's invoice (10 packs at 50);
--     stock_quantity is that quantity in the product's own unit (500 pieces), null when they are the same.
--   * Posting and reversing move stock_quantity, and the stock cost is per unit of the product. Totals, VAT, the
--     ledger and the supplier's balance come from the invoice quantity and price, as before.
--   * The price comparisons of the accounting guard (E4) and the assistant use the price per product unit.
-- Lines without it (all the existing ones) work as before. Safe to run twice. Run it before the deploy.

-- purchase_items belongs to the purchases module.
alter table if exists public.purchase_items add column if not exists stock_quantity numeric(12,2);
do $$
begin
  if to_regclass('public.purchase_items') is not null then
    alter table public.purchase_items drop constraint if exists purchase_items_stock_quantity_check;
    alter table public.purchase_items add constraint purchase_items_stock_quantity_check check (stock_quantity > 0);
    comment on column public.purchase_items.stock_quantity is 'The line''s quantity in the product''s own unit, when unit is another one; null: quantity.';
  end if;
end $$;

-- --- save_purchase_invoice_draft ---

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
      currency, exchange_rate, stock_quantity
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
      -- The quantity in the product's own unit, when the line is bought in another one.
      NULLIF(NULLIF(v_item->>'stock_quantity', '')::numeric, 0)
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

-- --- post_purchase_invoice_draft ---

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
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_payload: Alış ID göndərilməyib';
  END IF;
  IF NOT (
    public.require_permission('can_edit_purchases')
    OR public.require_permission('can_create_purchase')
    OR public.require_permission('can_manage_finance')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'forbidden: Alış təsdiqləmək üçün icazəniz yoxdur';
  END IF;
  SELECT * INTO v_purchase FROM purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'purchase_not_found: Alış sənədi tapılmadı';
  END IF;
  -- Every record of this posting carries the invoice date (fix F1).
  PERFORM public.use_document_date(v_purchase.doc_date);
  IF v_purchase.status = 'posted' THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'already_posted: Sənəd artıq təsdiqlənib';
  END IF;
  IF v_purchase.status IN ('cancelled', 'void', 'voided') THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'cancelled_document: Ləğv edilmiş sənəd təsdiqlənə bilməz';
  END IF;
  IF COALESCE(v_purchase.total_amount, 0) <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_total_amount: Alış məbləği sıfırdan böyük olmalıdır';
  END IF;
  IF COALESCE(v_purchase.paid_amount, 0) > COALESCE(v_purchase.total_amount, 0) + 0.0001 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'overpaid: Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';
  END IF;
  FOR v_item IN
    -- CUR-4: the price in AZN, so the FIFO layer and the buy price are too.
    -- A line bought in another unit counts in the product's unit: 10 packs at 50 that are 500 pieces, at 1.
    SELECT product_id, COALESCE(stock_quantity, quantity) AS quantity,
           CASE WHEN stock_quantity IS NULL THEN unit_price ELSE unit_price * quantity / stock_quantity END
             * public._line_rate(currency, exchange_rate) AS unit_price
    FROM purchase_items
    WHERE purchase_id = p_purchase_id
  LOOP
    v_product_id := v_item.product_id;
    v_qty := COALESCE(v_item.quantity, 0);
    v_unit_price := COALESCE(v_item.unit_price, 0);
    IF v_product_id IS NULL OR v_qty <= 0 OR v_unit_price <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'invalid_item: Hər sətirdə məhsul, miqdar və qiymət tələb olunur';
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
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'items_required: Ən azı bir məhsul tələb olunur';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(v_stock_demand)
  LOOP
    PERFORM id FROM products WHERE id = v_key::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002',
              MESSAGE = 'product_not_found: ' || 'Məhsul tapılmadı: ' || v_key;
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
        RAISE EXCEPTION USING ERRCODE = '22023',
                MESSAGE = 'account_required: Ödəniş üçün kassa/bank hesabı seçilməlidir';
      END IF;
      PERFORM id FROM accounts WHERE id = v_account_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
                MESSAGE = 'account_not_found: Seçilmiş kassa/bank hesabı tapılmadı';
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

-- --- _reverse_purchase_invoice_posting ---

CREATE OR REPLACE FUNCTION public._reverse_purchase_invoice_posting(p_purchase_id uuid, p_label text, p_reason text, p_keep_cash boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_label    TEXT := p_label;
  v_reason   TEXT := p_reason;
  v_line     RECORD;
  v_stock    NUMERIC;
  v_cash     INTEGER := 0;
  v_journals INTEGER := 0;
BEGIN
  -- Goods from this purchase that were already sold or used cannot be unbought.
  IF EXISTS (
    SELECT 1 FROM public.inventory_batches
    WHERE document_id = p_purchase_id
      AND remaining_qty + 0.0001 < initial_qty
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('%s: bu alışın malının bir hissəsi artıq satılıb və ya istifadə olunub — ləğv etmək olmaz. Qaytarma sənədi ilə düzəldin.', v_label);
  END IF;
  -- 1. Stock out, per product.
  FOR v_line IN
    SELECT pi.product_id, SUM(COALESCE(pi.stock_quantity, pi.quantity)) AS qty, MAX(p.name) AS product_name
    FROM public.purchase_items pi
    JOIN public.products p ON p.id = pi.product_id
    WHERE pi.purchase_id = p_purchase_id AND COALESCE(pi.quantity, 0) > 0
    GROUP BY pi.product_id
  LOOP
    SELECT stock INTO v_stock FROM public.products WHERE id = v_line.product_id FOR UPDATE;
    IF COALESCE(v_stock, 0) + 0.0001 < v_line.qty THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('%s: %s üçün stok kifayət etmir (lazım: %s, mövcud: %s)',
                         v_label, v_line.product_name,
                         trim(to_char(v_line.qty, 'FM999999990.00')),
                         trim(to_char(COALESCE(v_stock, 0), 'FM999999990.00')));
    END IF;
    -- Back out of the purchase warehouse; refused when that warehouse no longer has it (fix F3).
    -- LOT-2: out of the lots the purchase put in.
    PERFORM public.lot_ctx_begin(jsonb_build_object(
      'doc_type', 'purchase', 'doc_id', p_purchase_id, 'product_id', v_line.product_id, 'mode', 'reverse',
      'counterparty_type', 'supplier', 'counterparty_id', (SELECT supplier_id FROM public.purchases WHERE id = p_purchase_id),
      'reverse_of', jsonb_build_object('doc_type', 'purchase', 'doc_id', p_purchase_id)));
    PERFORM public._stock_move_doc(v_line.product_id,
      (SELECT warehouse_id FROM public.purchases WHERE id = p_purchase_id), -v_line.qty, true);
    PERFORM public.lot_ctx_end();
  END LOOP;
  -- 2. Its FIFO layers (all unconsumed, checked above).
  DELETE FROM public.inventory_batches WHERE document_id = p_purchase_id;
  -- 3. Cash paid to the supplier (and paid additional expenses) comes back.
  IF NOT p_keep_cash THEN
    v_cash := public.reverse_document_cash_transactions('purchase', p_purchase_id, v_label, v_reason);
  END IF;
  DELETE FROM public.warehouse_slips
  WHERE source_type = 'purchase' AND source_document_id = p_purchase_id;
  -- 4. Bill journal.
  v_journals := public.reverse_document_journals(p_purchase_id, v_reason);
  RETURN jsonb_build_object('cash_reversed', v_cash, 'journals_reversed', v_journals);
END;
$function$;

-- --- guard_check_e4 ---

CREATE OR REPLACE FUNCTION public.guard_check_e4(p_params jsonb, p_since timestamp with time zone)
 RETURNS TABLE(fingerprint text, severity text, entity_type text, entity_id uuid, doc_no text, doc_date date, partner_type text, partner_id uuid, amount numeric, details jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  SELECT 'E4:zero_cost:' || b.product_id, NULL::text, 'product'::text, b.product_id, p.code, NULL::date, NULL::text, NULL::uuid,
         round(sum(b.remaining_qty), 3),
         jsonb_build_object('kind', 'zero_cost', 'product_name', p.name, 'batches', count(*),
                            'remaining_qty', round(sum(b.remaining_qty), 3), 'product_ids', jsonb_build_array(b.product_id))
  FROM public.inventory_batches b
  JOIN public.products p ON p.id = b.product_id
  WHERE COALESCE(b.unit_cost, 0) = 0 AND COALESCE(b.initial_qty, 0) > 0 AND COALESCE(b.remaining_qty, 0) > 0
    AND NOT COALESCE(p.is_service, FALSE) AND NOT COALESCE(p.is_composite, FALSE)
  GROUP BY b.product_id, p.code, p.name;
  IF to_regclass('public.purchase_items') IS NOT NULL THEN
    RETURN QUERY EXECUTE
      'WITH items AS (
         SELECT pi.id, pi.product_id, pi.unit_price * COALESCE(NULLIF(pi.exchange_rate, 0), 1) * pi.quantity / COALESCE(pi.stock_quantity, NULLIF(pi.quantity, 0), 1) AS price,
                pu.invoice_number, pu.doc_date, pu.created_at, pu.updated_at, pu.partner_id
         FROM public.purchase_items pi
         JOIN public.purchases pu ON pu.id = pi.purchase_id
         WHERE pu.status = ''posted'' AND pi.product_id IS NOT NULL AND COALESCE(pi.unit_price, 0) > 0 AND pi.quantity > 0
       ),
       seq AS (
         SELECT i.*, lag(i.price) OVER (PARTITION BY i.product_id ORDER BY i.doc_date, i.created_at, i.id) AS prev_price
         FROM items i
       )
       SELECT ''E4:jump:'' || s.id, NULL::text, ''purchase'', s.id, s.invoice_number, s.doc_date, ''partner'', s.partner_id,
              round(s.price - s.prev_price, 2),
              jsonb_build_object(''kind'', ''price_jump'', ''product_id'', s.product_id, ''product_name'', p.name,
                                 ''price'', round(s.price, 4), ''previous_price'', round(s.prev_price, 4),
                                 ''change_pct'', round((s.price / s.prev_price - 1) * 100, 1), ''pct'', $1)
       FROM seq s
       JOIN public.products p ON p.id = s.product_id
       WHERE s.prev_price > 0 AND s.price > s.prev_price * (1 + $1 / 100)
         AND ($2 IS NULL OR s.created_at >= $2 OR s.updated_at >= $2)'
      USING public._guard_num(p_params, 'pct', 50), p_since;
  END IF;
END;
$function$;

-- --- assistant_watch_context ---

CREATE OR REPLACE FUNCTION public.assistant_watch_context(p_doc_type text, p_partner_id uuid DEFAULT NULL::uuid, p_product_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_params   JSONB := '{}'::jsonb;
  v_closed   JSONB := '[]'::jsonb;
  v_products JSONB := '{}'::jsonb;
  v_partner  JSONB := NULL;
  v_cost_ok  BOOLEAN;
  v_ids      UUID[] := COALESCE(p_product_ids[1:100], '{}');
BEGIN
  IF p_doc_type NOT IN ('sale', 'purchase') THEN
    RAISE EXCEPTION 'invalid_doc_type' USING ERRCODE = '22023';
  END IF;
  IF NOT public._assistant_watch_allowed(CASE p_doc_type WHEN 'sale' THEN 'can_create_invoice' ELSE 'can_create_purchase' END) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_cost_ok := public._assistant_watch_allowed('can_view_products');
  -- The guard's thresholds, so "before save" and "after save" agree.
  IF to_regclass('public.guard_rules') IS NOT NULL THEN
    SELECT COALESCE(jsonb_object_agg(code, jsonb_build_object('enabled', enabled, 'params', params)), '{}'::jsonb)
    INTO v_params FROM public.guard_rules WHERE code IN ('B1', 'B2', 'B4', 'B6', 'B7');
  END IF;
  -- Closed months (accounting periods), as "YYYY-MM".
  IF to_regclass('public.accounting_periods') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(format('%s-%s', period_year, lpad(period_month::text, 2, '0')) ORDER BY period_year, period_month), '[]'::jsonb)
    INTO v_closed FROM public.accounting_periods WHERE status = 'closed';
  END IF;
  -- Each product: unit, sale price, cost (buy price, only with the products permission) and this partner's
  -- usual price and quantity over their last 10 posted lines.
  IF cardinality(v_ids) > 0 THEN
    IF p_doc_type = 'sale' THEN
      SELECT COALESCE(jsonb_object_agg(p.id, jsonb_build_object(
               'unit', p.unit,
               'sell_price', p.sell_price,
               'cost', CASE WHEN v_cost_ok THEN p.buy_price END,
               'usual_price', u.price,
               'usual_qty', u.qty,
               'times', COALESCE(u.n, 0))), '{}'::jsonb)
      INTO v_products
      FROM public.products p
      LEFT JOIN LATERAL (
        SELECT round(avg(x.unit_price), 2) AS price, round(avg(x.quantity), 3) AS qty, count(*) AS n
        FROM (
          SELECT si.unit_price * public._line_rate(si.currency, si.exchange_rate) AS unit_price, si.quantity
          FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
          WHERE p_partner_id IS NOT NULL AND s.status = 'posted' AND s.customer_id = p_partner_id AND si.product_id = p.id
          ORDER BY s.doc_date DESC NULLS LAST, s.created_at DESC
          LIMIT 10
        ) x
      ) u ON TRUE
      WHERE p.id = ANY (v_ids);
    -- Purchases is a module: a tenant without it has no purchase tables (and no purchase form).
    ELSIF to_regclass('public.purchase_items') IS NOT NULL AND to_regclass('public.purchases') IS NOT NULL THEN
      SELECT COALESCE(jsonb_object_agg(p.id, jsonb_build_object(
               'unit', p.unit,
               'sell_price', p.sell_price,
               'cost', CASE WHEN v_cost_ok THEN p.buy_price END,
               'usual_price', u.price,
               'usual_qty', u.qty,
               'times', COALESCE(u.n, 0))), '{}'::jsonb)
      INTO v_products
      FROM public.products p
      LEFT JOIN LATERAL (
        SELECT round(avg(x.unit_price), 2) AS price, round(avg(x.quantity), 3) AS qty, count(*) AS n
        FROM (
          SELECT CASE WHEN pi.stock_quantity IS NULL THEN pi.unit_price ELSE pi.unit_price * pi.quantity / pi.stock_quantity END
                   * public._line_rate(pi.currency, pi.exchange_rate) AS unit_price,
                 COALESCE(pi.stock_quantity, pi.quantity) AS quantity
          FROM public.purchase_items pi JOIN public.purchases pu ON pu.id = pi.purchase_id
          WHERE p_partner_id IS NOT NULL AND pu.status = 'posted' AND pu.supplier_id = p_partner_id AND pi.product_id = p.id
          ORDER BY pu.doc_date DESC NULLS LAST, pu.created_at DESC
          LIMIT 10
        ) x
      ) u ON TRUE
      WHERE p.id = ANY (v_ids);
    END IF;
  END IF;
  -- This partner's posted documents: how many, the median total, the last 30 days (possible duplicates).
  IF p_partner_id IS NOT NULL THEN
    IF p_doc_type = 'sale' THEN
      SELECT jsonb_build_object(
               'documents', count(*),
               'median_total', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.total_amount))::numeric, 2),
               'recent', COALESCE(jsonb_agg(jsonb_build_object('doc_no', COALESCE(s.doc_no, s.invoice_number), 'doc_date', s.doc_date, 'total', round(s.total_amount, 2)))
                                    FILTER (WHERE s.doc_date >= CURRENT_DATE - 30), '[]'::jsonb))
      INTO v_partner
      FROM public.sales s
      WHERE s.status = 'posted' AND s.customer_id = p_partner_id AND COALESCE(s.total_amount, 0) > 0;
    ELSIF to_regclass('public.purchases') IS NOT NULL THEN
      SELECT jsonb_build_object(
               'documents', count(*),
               'median_total', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY pu.total_amount))::numeric, 2),
               'recent', COALESCE(jsonb_agg(jsonb_build_object('doc_no', pu.invoice_number, 'doc_date', pu.doc_date, 'total', round(pu.total_amount, 2)))
                                    FILTER (WHERE pu.doc_date >= CURRENT_DATE - 30), '[]'::jsonb))
      INTO v_partner
      FROM public.purchases pu
      WHERE pu.status = 'posted' AND pu.supplier_id = p_partner_id AND COALESCE(pu.total_amount, 0) > 0;
    END IF;
  END IF;
  RETURN jsonb_build_object('rules', v_params, 'closed_months', v_closed, 'products', v_products, 'partner', v_partner);
END;
$function$;

notify pgrst, 'reload schema';
