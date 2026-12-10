-- CUR-4 (MULTI_CURRENCY): the currency of a sales or purchase invoice.
--   * One currency and one rate (AZN per unit) per document. Line prices are in it; the header totals, VAT,
--     the ledger, balances and stock cost stay in AZN at that rate. total_fc is the total in the document's
--     currency (NULL for AZN).
--   * A purchase draft keeps its lines' currency and rate (they were dropped), and posting values the FIFO
--     layers and the buy price in AZN.
--   * Turkish lira, Russian rouble and Iranian rial are accepted besides USD and EUR.
-- AZN documents work as before. Safe to run twice.

alter table public.purchases add column if not exists currency text not null default 'AZN';
alter table public.purchases add column if not exists exchange_rate numeric not null default 1;
alter table public.purchases add column if not exists total_fc numeric(18,2);
alter table public.sales add column if not exists total_fc numeric(18,2);
comment on column public.sales.total_fc is 'The total in the document''s currency (CUR-4); NULL for AZN. total_amount is AZN.';
comment on column public.purchases.total_fc is 'The total in the document''s currency (CUR-4); NULL for AZN. total_amount is AZN.';
comment on column public.purchases.exchange_rate is 'AZN per unit of the document''s currency (CUR-4).';

alter table public.sales drop constraint if exists sales_currency_check;
alter table public.sales add constraint sales_currency_check check (currency in ('AZN', 'USD', 'EUR', 'TRY', 'RUB', 'IRR'));
alter table public.purchases drop constraint if exists purchases_currency_check;
alter table public.purchases add constraint purchases_currency_check check (currency in ('AZN', 'USD', 'EUR', 'TRY', 'RUB', 'IRR'));

-- The lines (purchase_items belongs to the purchases module). Amounts in rials need more digits.
do $$
declare
  v_table text;
begin
  foreach v_table in array array['sale_items', 'purchase_items'] loop
    continue when to_regclass('public.' || v_table) is null;
    if (select numeric_precision from information_schema.columns
        where table_schema = 'public' and table_name = v_table and column_name = 'total_price') < 18 then
      execute format('alter table public.%I alter column total_price type numeric(18,2)', v_table);
    end if;
    if (select numeric_precision from information_schema.columns
        where table_schema = 'public' and table_name = v_table and column_name = 'unit_price') < 18 then
      execute format('alter table public.%I alter column unit_price type numeric(18,4)', v_table);
    end if;
    execute format('alter table public.%I drop constraint if exists %I', v_table, v_table || '_currency_check');
    execute format('alter table public.%I add constraint %I check (currency in (''AZN'', ''USD'', ''EUR'', ''TRY'', ''RUB'', ''IRR''))',
                   v_table, v_table || '_currency_check');
  end loop;
end $$;

-- ─── Helpers ─────────────────────────────────────────────────────────────────

-- AZN per unit of a line's currency.
create or replace function public._line_rate(p_currency text, p_rate numeric)
returns numeric
language sql
immutable
as $$
  select case when coalesce(nullif(p_currency, ''), 'AZN') = 'AZN' then 1 else coalesce(nullif(p_rate, 0), 1) end
$$;
revoke all on function public._line_rate(text, numeric) from public, anon, authenticated;

-- A document's total in its currency: the one the form sent, when cent rounding explains the difference from
-- the AZN total; otherwise the AZN total at the rate. NULL for AZN.
create or replace function public._document_total_fc(p_currency text, p_rate numeric, p_total numeric, p_sent text, p_lines integer)
returns numeric
language sql
immutable
as $$
  select case
    when coalesce(nullif(p_currency, ''), 'AZN') = 'AZN' or coalesce(p_rate, 0) <= 0 then null
    when p_sent ~ '^[0-9]{1,16}([.][0-9]+)?$'
         and abs(p_sent::numeric * p_rate - coalesce(p_total, 0)) <= 0.02 * (coalesce(p_lines, 0) + 2) * greatest(p_rate, 1)
      then round(p_sent::numeric, 2)
    else round(coalesce(p_total, 0) / p_rate, 2)
  end
$$;
revoke all on function public._document_total_fc(text, numeric, numeric, text, integer) from public, anon, authenticated;

-- ─── save_sales_invoice_draft ────────────────────────────────────────────────
-- The 20261220100000 body; the only change: total_fc before the RETURN.
CREATE OR REPLACE FUNCTION public.save_sales_invoice_draft(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_header JSONB;
  v_items JSONB;
  v_payments JSONB;
  v_sale_id UUID;
  v_doc_no TEXT;
  v_customer_id UUID;
  v_customer_name TEXT;
  v_prefix TEXT;
  v_item JSONB;
  v_status TEXT;
  v_item_ids JSONB := '[]'::jsonb;
  v_item_id UUID;
  v_idx INT := 0;
  v_add_exp JSONB;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_payload: Satış draft payload göndərilməyib';
  END IF;
  IF NOT (
    public.require_permission('can_edit_sales')
    OR public.require_permission('can_create_invoice')
    OR public.require_permission('can_manage_finance')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'forbidden: Satış yaratmaq üçün icazəniz yoxdur';
  END IF;
  v_header := COALESCE(p_payload->'header', '{}'::jsonb);
  v_items := COALESCE(p_payload->'items', '[]'::jsonb);
  v_payments := COALESCE(p_payload->'payments', '[]'::jsonb);
  v_add_exp := COALESCE(p_payload->'additional_expenses', '[]'::jsonb);
  v_sale_id := NULLIF(p_payload->>'sale_id', '')::uuid;
  IF v_sale_id IS NULL THEN
    v_sale_id := NULLIF(v_header->>'id', '')::uuid;
  END IF;
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'items_required: Ən azı bir satış sətri tələb olunur';
  END IF;
  v_customer_id := NULLIF(v_header->>'customer_id', '')::uuid;
  IF v_customer_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'customer_required: Müştəri seçilməlidir';
  END IF;
  SELECT COALESCE(NULLIF(trim(full_name), ''), NULLIF(trim(name), ''), NULLIF(trim(company_name), ''), '')
  INTO v_customer_name
  FROM customers
  WHERE id = v_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'customer_not_found: Müştəri tapılmadı';
  END IF;
  IF v_sale_id IS NOT NULL THEN
    SELECT status, doc_no INTO v_status, v_doc_no
    FROM sales
    WHERE id = v_sale_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002',
              MESSAGE = 'sale_not_found: Satış sənədi tapılmadı';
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
    v_doc_no := NULLIF(trim(v_header->>'doc_no'), '');
    v_prefix := CASE
      WHEN COALESCE(v_header->>'invoice_mode', '') = 'polywood' THEN 'SPW'
      ELSE 'SS'
    END;
    IF v_doc_no IS NULL OR v_doc_no ~ '\.{3,}$' THEN
      v_doc_no := public.next_sales_doc_no(v_prefix);
    END IF;
  END IF;
  IF v_sale_id IS NULL THEN
    INSERT INTO sales (
      doc_no, invoice_number, doc_date, customer_id, customer_name,
      seller_id, seller_name, warehouse_name, subtotal, discount_total, vat_total,
      total_amount, paid_amount, remaining_balance, delivery_address, delivery_type,
      delivery_fee, note, notes, payments, created_at, status, payment_type,
      due_date, currency, exchange_rate, currency_breakdown, additional_expenses,
      additional_expenses_total
    )
    VALUES (
      v_doc_no,
      COALESCE(NULLIF(trim(v_header->>'invoice_number'), ''), v_doc_no),
      COALESCE(NULLIF(v_header->>'doc_date', '')::date, public.document_today()),
      v_customer_id,
      COALESCE(NULLIF(trim(v_header->>'customer_name'), ''), v_customer_name),
      NULLIF(v_header->>'seller_id', '')::uuid,
      NULLIF(trim(v_header->>'seller_name'), ''),
      NULLIF(trim(v_header->>'warehouse_name'), ''),
      COALESCE(NULLIF(v_header->>'subtotal', '')::numeric, 0),
      COALESCE(NULLIF(v_header->>'discount_total', '')::numeric, 0),
      COALESCE(NULLIF(v_header->>'vat_total', '')::numeric, 0),
      COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0),
      COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0),
      GREATEST(COALESCE(NULLIF(v_header->>'remaining_balance', '')::numeric, 0), 0),
      NULLIF(trim(v_header->>'delivery_address'), ''),
      COALESCE(NULLIF(trim(v_header->>'delivery_type'), ''), 'free'),
      COALESCE(NULLIF(v_header->>'delivery_fee', '')::numeric, 0),
      NULLIF(trim(v_header->>'note'), ''),
      NULLIF(trim(v_header->>'notes'), ''),
      COALESCE(v_header->'payments', v_payments, '[]'::jsonb),
      COALESCE(NULLIF(v_header->>'created_at', '')::timestamptz, NOW()),
      'draft',
      COALESCE(NULLIF(trim(v_header->>'payment_type'), ''), 'cash'),
      NULLIF(v_header->>'due_date', '')::date,
      COALESCE(NULLIF(trim(v_header->>'currency'), ''), 'AZN'),
      COALESCE(NULLIF(v_header->>'exchange_rate', '')::numeric, 1),
      COALESCE(v_header->'currency_breakdown', '{}'::jsonb),
      v_add_exp,
      COALESCE(NULLIF(v_header->>'additional_expenses_total', '')::numeric, 0)
    )
    RETURNING id INTO v_sale_id;
  ELSE
    UPDATE sales SET
      doc_date = COALESCE(NULLIF(v_header->>'doc_date', '')::date, doc_date),
      customer_id = v_customer_id,
      customer_name = COALESCE(NULLIF(trim(v_header->>'customer_name'), ''), v_customer_name),
      seller_id = NULLIF(v_header->>'seller_id', '')::uuid,
      seller_name = NULLIF(trim(v_header->>'seller_name'), ''),
      warehouse_name = NULLIF(trim(v_header->>'warehouse_name'), ''),
      subtotal = COALESCE(NULLIF(v_header->>'subtotal', '')::numeric, 0),
      discount_total = COALESCE(NULLIF(v_header->>'discount_total', '')::numeric, 0),
      vat_total = COALESCE(NULLIF(v_header->>'vat_total', '')::numeric, 0),
      total_amount = COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0),
      paid_amount = COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0),
      remaining_balance = GREATEST(COALESCE(NULLIF(v_header->>'remaining_balance', '')::numeric, 0), 0),
      delivery_address = NULLIF(trim(v_header->>'delivery_address'), ''),
      delivery_type = COALESCE(NULLIF(trim(v_header->>'delivery_type'), ''), 'free'),
      delivery_fee = COALESCE(NULLIF(v_header->>'delivery_fee', '')::numeric, 0),
      note = NULLIF(trim(v_header->>'note'), ''),
      notes = NULLIF(trim(v_header->>'notes'), ''),
      payments = COALESCE(v_header->'payments', v_payments, '[]'::jsonb),
      status = 'draft',
      payment_type = COALESCE(NULLIF(trim(v_header->>'payment_type'), ''), payment_type, 'cash'),
      due_date = NULLIF(v_header->>'due_date', '')::date,
      currency = COALESCE(NULLIF(trim(v_header->>'currency'), ''), currency, 'AZN'),
      exchange_rate = COALESCE(NULLIF(v_header->>'exchange_rate', '')::numeric, exchange_rate, 1),
      currency_breakdown = COALESCE(v_header->'currency_breakdown', currency_breakdown, '{}'::jsonb),
      additional_expenses = v_add_exp,
      additional_expenses_total = COALESCE(NULLIF(v_header->>'additional_expenses_total', '')::numeric, 0)
    WHERE id = v_sale_id;
    DELETE FROM sale_items WHERE sale_id = v_sale_id;
  END IF;
  -- FIX-2: the official fields are saved with the draft, in the same transaction, so a posted invoice never
  -- misses them (they used to be written by a second call after posting). Only when the header carries them.
  IF v_header ? 'is_official' THEN
    UPDATE sales SET
      is_official = COALESCE((v_header->>'is_official')::boolean, false),
      contract_id = NULLIF(v_header->>'contract_id', '')::uuid,
      vat_mode = COALESCE(NULLIF(trim(v_header->>'vat_mode'), ''), 'none'),
      subtotal_amount = NULLIF(v_header->>'subtotal_amount', '')::numeric,
      vat_rate = COALESCE(NULLIF(v_header->>'vat_rate', '')::numeric, vat_rate),
      vat_amount = COALESCE(NULLIF(v_header->>'vat_amount', '')::numeric, 0),
      grand_total = NULLIF(v_header->>'grand_total', '')::numeric
    WHERE id = v_sale_id;
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    INSERT INTO sale_items (
      sale_id, product_id, product_code, product_name, warehouse_id, warehouse_name,
      quantity, unit, unit_price, discount_percent, discount_type, vat_rate, line_total, extra_info,
      polywood_sale_mode, polywood_length_m, price_tier, currency, exchange_rate, lots
    )
    VALUES (
      v_sale_id,
      NULLIF(v_item->>'product_id', '')::uuid,
      NULLIF(trim(v_item->>'product_code'), ''),
      NULLIF(trim(v_item->>'product_name'), ''),
      NULLIF(v_item->>'warehouse_id', '')::uuid,
      NULLIF(trim(v_item->>'warehouse_name'), ''),
      COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 0),
      COALESCE(NULLIF(trim(v_item->>'unit'), ''), 'Ədəd'),
      COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0),
      COALESCE(NULLIF(v_item->>'discount_percent', '')::numeric, 0),
      CASE
        WHEN COALESCE(NULLIF(trim(v_item->>'discount_type'), ''), 'percentage') = 'fixed' THEN 'fixed'
        ELSE 'percentage'
      END,
      COALESCE(NULLIF(v_item->>'vat_rate', '')::numeric, 0),
      COALESCE(NULLIF(v_item->>'line_total', '')::numeric, NULLIF(v_item->>'total', '')::numeric, 0),
      NULLIF(trim(v_item->>'extra_info'), ''),
      NULLIF(trim(v_item->>'polywood_sale_mode'), ''),
      NULLIF(trim(v_item->>'polywood_length_m'), '')::numeric,
      COALESCE(NULLIF(trim(v_item->>'price_tier'), ''), 'retail'),
      COALESCE(NULLIF(trim(v_item->>'currency'), ''), 'AZN'),
      COALESCE(NULLIF(v_item->>'exchange_rate', '')::numeric, 1),
      -- LOT-3: the lots chosen for the line ([{lot_id, qty}]); none = automatic (FEFO).
      CASE WHEN jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0 THEN v_item->'lots' END
    )
    RETURNING id INTO v_item_id;
    v_item_ids := v_item_ids || jsonb_build_array(
      jsonb_build_object(
        'index', v_idx,
        'id', v_item_id,
        'product_id', NULLIF(v_item->>'product_id', '')::uuid,
        'polywood_sale_mode', NULLIF(trim(v_item->>'polywood_sale_mode'), '')
      )
    );
    v_idx := v_idx + 1;
  END LOOP;
  -- VAT-U1: with the unified VAT model on, the header totals come from the saved lines (company rate,
  -- prices with VAT), not from the client; lower VAT needs can_change_vat and a reason, never for a legal buyer.
  IF public.vat_unified_enabled() THEN
    PERFORM public._vat_unified_sale_apply(v_sale_id, v_header);
  END IF;
  -- CUR-4: the total in the document's currency.
  UPDATE sales SET total_fc = public._document_total_fc(currency, exchange_rate, total_amount, v_header->>'total_fc', v_idx)
  WHERE id = v_sale_id AND (currency <> 'AZN' OR total_fc IS NOT NULL);
  RETURN jsonb_build_object(
    'success', true,
    'event_type', 'sales_invoice_draft',
    'sale_id', v_sale_id,
    'doc_no', v_doc_no,
    'status', 'draft',
    'items', v_item_ids
  );
END;
$function$;

-- ─── save_purchase_invoice_draft ─────────────────────────────────────────────
-- The 20261222100000 body; the only changes: the document's currency, rate and total_fc, and the lines' currency and rate.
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
      currency, exchange_rate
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
           ELSE COALESCE(NULLIF(NULLIF(v_item->>'exchange_rate', '')::numeric, 0), 1) END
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

-- ─── post_purchase_invoice_draft ─────────────────────────────────────────────
-- The 20261218100000 body; the only change: line prices in AZN.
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
    SELECT product_id, quantity, unit_price * public._line_rate(currency, exchange_rate) AS unit_price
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

-- ─── _vat_gl_net_purchase_layers ─────────────────────────────────────────────
-- The 20261222100000 body; the only change: line values in AZN.
CREATE OR REPLACE FUNCTION public._vat_gl_net_purchase_layers(p_purchase_id UUID, p_vat NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_gross NUMERIC;
  v_exp   NUMERIC;
  r       RECORD;
BEGIN
  -- A tenant without the purchases module has no purchase lines (and no purchase journals).
  IF to_regclass('public.purchase_items') IS NULL THEN
    RETURN;
  END IF;
  IF COALESCE(p_vat, 0) <= 0 OR NOT EXISTS (
    SELECT 1 FROM public.purchases WHERE id = p_purchase_id AND vat_mode = 'inclusive'
  ) THEN
    RETURN;
  END IF;
  SELECT SUM(COALESCE(quantity, 0) * COALESCE(unit_price, 0) * public._line_rate(currency, exchange_rate)) INTO v_gross
  FROM public.purchase_items WHERE purchase_id = p_purchase_id;
  IF COALESCE(v_gross, 0) <= p_vat THEN
    RETURN;
  END IF;

  -- VAT-U2: lines with their own rate.
  IF EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = p_purchase_id AND vat_rate IS NOT NULL) THEN
    SELECT e.total INTO v_exp
    FROM public.purchases p, public._purchase_expense_totals(COALESCE(p.additional_expenses, '[]'::jsonb)) e
    WHERE p.id = p_purchase_id;
    FOR r IN
      SELECT pi.product_id,
             SUM(COALESCE(pi.quantity, 0) * COALESCE(pi.unit_price, 0) * public._line_rate(pi.currency, pi.exchange_rate)) AS gross,
             SUM(COALESCE(pi.quantity, 0) * COALESCE(pi.unit_price, 0) * public._line_rate(pi.currency, pi.exchange_rate) * 100 / (100 + COALESCE(pi.vat_rate, 0))) AS net
      FROM public.purchase_items pi
      WHERE pi.purchase_id = p_purchase_id AND pi.product_id IS NOT NULL
      GROUP BY pi.product_id
    LOOP
      CONTINUE WHEN r.gross <= 0 OR r.net >= r.gross;
      UPDATE public.inventory_batches
      SET unit_cost = ROUND(unit_cost * (r.net + COALESCE(v_exp, 0) * r.gross / v_gross)
                                     / (r.gross + COALESCE(v_exp, 0) * r.gross / v_gross), 4)
      WHERE document_type = 'purchase' AND document_id = p_purchase_id AND product_id = r.product_id;
    END LOOP;
    RETURN;
  END IF;

  UPDATE public.inventory_batches
  SET unit_cost = ROUND(unit_cost * (v_gross - p_vat) / v_gross, 4)
  WHERE document_type = 'purchase' AND document_id = p_purchase_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_gl_net_purchase_layers(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
