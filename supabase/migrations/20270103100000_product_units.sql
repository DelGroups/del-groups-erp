-- PRODUCT-UNITS: which units a product is bought and sold in, and how many of its own unit each one is.
--   * product_units: one row per extra unit of a product (1 Paket = 50 Ədəd). products.unit is always allowed and has no row.
--   * Saving a purchase, sales or import draft refuses a line in a unit its product does not have, and works out the
--     quantity that goes into (or out of) stock from the factor. Dimensional products (metres, sheets) and services
--     keep their own rules.
--   * A sales line sold in another unit keeps that quantity in sale_items.stock_quantity; posting, the FIFO cost and
--     the reversal use it. Null (all the existing lines): quantity, as before.
--   * The units already used on purchase and import lines are added when the factor was always the same. The query at
--     the end lists them, and the ones that were not added.
-- No posted document or stock is changed. Safe to run twice. Run it before the deploy.

create table if not exists public.product_units (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  unit text not null check (btrim(unit) <> '' and length(unit) <= 40),
  factor numeric(18,6) not null check (factor > 0),
  for_purchase boolean not null default true,
  for_sale boolean not null default true,
  created_at timestamptz not null default now(),
  unique (product_id, unit)
);
comment on table public.product_units is 'The extra units of a product; factor: how many of products.unit one of this unit is.';

alter table public.product_units enable row level security;
revoke all on public.product_units from public, anon;
grant select, insert, update, delete on public.product_units to authenticated;
grant all on public.product_units to service_role;
drop policy if exists product_units_select on public.product_units;
create policy product_units_select on public.product_units for select to authenticated
  using (public.require_permission('can_view_products') or public.require_permission('can_create_invoice')
      or public.require_permission('can_manage_products'));
drop policy if exists product_units_insert on public.product_units;
create policy product_units_insert on public.product_units for insert to authenticated
  with check (public.require_permission('can_manage_products'));
drop policy if exists product_units_update on public.product_units;
create policy product_units_update on public.product_units for update to authenticated
  using (public.require_permission('can_manage_products')) with check (public.require_permission('can_manage_products'));
drop policy if exists product_units_delete on public.product_units;
create policy product_units_delete on public.product_units for delete to authenticated
  using (public.require_permission('can_manage_products'));

alter table if exists public.sale_items add column if not exists stock_quantity numeric(12,2);
do $$
begin
  if to_regclass('public.sale_items') is not null then
    alter table public.sale_items drop constraint if exists sale_items_stock_quantity_check;
    alter table public.sale_items add constraint sale_items_stock_quantity_check check (stock_quantity > 0);
    comment on column public.sale_items.stock_quantity is 'The line''s quantity in the product''s own unit, when unit is another one; null: quantity.';
  end if;
end $$;

-- One spelling per unit, to compare them (unitKey in src/lib/products/unitChoices.ts). "Şət" is the old sales label of a piece.
create or replace function public._unit_key(p_unit text)
 returns text
 language sql
 immutable
 set search_path to 'public'
as $function$
  select case u when 'kvadrat metr' then 'm²' when 'şət' then 'ədəd' else u end
  from (select replace(replace(lower(btrim(coalesce(p_unit, ''))), 'Ə', 'ə'), 'Ş', 'ş') as u) x
$function$;

-- How many of the product's own unit one of p_unit is. Null: no unit rule (no product, a dimensional product, a
-- service, no unit given). Raises unit_not_allowed when the product is not bought / sold in it.
create or replace function public._line_unit_factor(p_product_id uuid, p_unit text, p_side text)
 returns numeric
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_p record;
  v_factor numeric;
begin
  if p_product_id is null or public._unit_key(p_unit) = '' then
    return null;
  end if;
  select name, unit, is_dimensional, is_service, inventory_mode into v_p from public.products where id = p_product_id;
  if not found or coalesce(v_p.is_service, false) or coalesce(v_p.is_dimensional, false) or v_p.inventory_mode = 'polywood'
     or public._unit_key(v_p.unit) in ('metr', 'm') then
    return null;
  end if;
  if public._unit_key(p_unit) = public._unit_key(coalesce(nullif(btrim(v_p.unit), ''), 'Ədəd')) then
    return 1;
  end if;
  select u.factor into v_factor from public.product_units u
  where u.product_id = p_product_id and public._unit_key(u.unit) = public._unit_key(p_unit)
    and case when p_side = 'sale' then u.for_sale else u.for_purchase end
  limit 1;
  if not found then
    raise exception using errcode = '22023', message = format('unit_not_allowed: %s: %s', v_p.name, btrim(p_unit));
  end if;
  return v_factor;
end;
$function$;

-- A line's quantity in the product's own unit; null when it is bought or sold in that unit.
create or replace function public._line_stock_quantity(p_product_id uuid, p_unit text, p_quantity numeric, p_side text)
 returns numeric
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_factor numeric := public._line_unit_factor(p_product_id, p_unit, p_side);
begin
  return case when coalesce(v_factor, 1) = 1 and public._unit_key(p_unit) is not distinct from
                   public._unit_key(coalesce((select nullif(btrim(unit), '') from public.products where id = p_product_id), 'Ədəd'))
              then null
              else nullif(round(p_quantity * v_factor, 2), 0) end;
end;
$function$;
revoke all on function public._unit_key(text) from public, anon, authenticated;
revoke all on function public._line_unit_factor(uuid, text, text) from public, anon, authenticated;
revoke all on function public._line_stock_quantity(uuid, text, numeric, text) from public, anon, authenticated;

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
      -- The quantity in the product's own unit, when the line is bought in another one (PRODUCT-UNITS: from its factor).
      public._line_stock_quantity(NULLIF(v_item->>'product_id', '')::uuid, v_item->>'unit', NULLIF(v_item->>'quantity', '')::numeric, 'purchase')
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

-- --- save_sales_invoice_draft ---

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
      polywood_sale_mode, polywood_length_m, price_tier, currency, exchange_rate, lots, stock_quantity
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
      CASE WHEN jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0 THEN v_item->'lots' END,
      -- PRODUCT-UNITS: the quantity in the product's own unit, when the line is sold in another one.
      public._line_stock_quantity(NULLIF(v_item->>'product_id', '')::uuid, v_item->>'unit', NULLIF(v_item->>'quantity', '')::numeric, 'sale')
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

-- --- process_sales_invoice_event ---

CREATE OR REPLACE FUNCTION public.process_sales_invoice_event(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_doc_date DATE;
  v_pay_date DATE;
  v_idempotency TEXT;
  v_cached JSONB;
  v_header JSONB;
  v_items JSONB;
  v_payments JSONB;
  v_decrement_stock BOOLEAN := true;
  v_customer_id UUID;
  v_customer_name TEXT;
  v_sale_id UUID;
  v_doc_no TEXT;
  v_total_amount NUMERIC;
  v_paid_amount NUMERIC;
  v_remaining NUMERIC;
  v_item JSONB;
  v_pay JSONB;
  v_product_id UUID;
  v_qty NUMERIC;
  v_stock NUMERIC;
  v_account_id UUID;
  v_pay_amount NUMERIC;
  v_pay_method TEXT;
  v_skip_stock BOOLEAN;
  v_polywood_mode TEXT;
  v_polywood_sale_mode TEXT;
  v_polywood_length_m NUMERIC;
  v_item_ids JSONB := '[]'::jsonb;
  v_item_id UUID;
  v_idx INT := 0;
  v_stock_demand JSONB := '{}'::jsonb;
  v_key TEXT;
  v_journal_id UUID;
  v_cogs_result JSONB;
  v_total_cogs NUMERIC := 0;
  v_cogs_journal_id UUID;
  v_event_id UUID;
  v_result JSONB;
  v_add_exp_total NUMERIC;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_payload: Satış event payload göndərilməyib';
  END IF;
  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');
  IF v_idempotency IS NOT NULL THEN
    v_cached := public.find_erp_event_by_idempotency(v_idempotency);
    IF v_cached IS NOT NULL THEN
      RETURN v_cached->'result';
    END IF;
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
  IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'items_required: Ən azı bir satış sətri tələb olunur';
  END IF;
  IF (p_payload ? 'decrement_stock') THEN
    v_decrement_stock := COALESCE((p_payload->>'decrement_stock')::boolean, true);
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
  v_total_amount := COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0);
  v_paid_amount := COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0);
  v_remaining := GREATEST(
    COALESCE(NULLIF(v_header->>'remaining_balance', '')::numeric, v_total_amount - v_paid_amount),
    0
  );
  IF v_total_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_total_amount: Satış məbləği sıfırdan böyük olmalıdır';
  END IF;
  IF v_paid_amount > v_total_amount + 0.0001 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'overpaid: Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';
  END IF;
  IF v_decrement_stock THEN
    v_stock_demand := public.build_and_validate_sale_stock_demand(v_items);
  END IF;
  IF jsonb_typeof(v_payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)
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
  v_doc_no := NULLIF(trim(v_header->>'doc_no'), '');
  IF v_doc_no IS NULL THEN
    v_doc_no := 'SF-' || to_char(public.document_today(), 'YYYY') || '-' || floor(10000 + random() * 90000)::int;
  END IF;
  INSERT INTO sales (
    doc_no, invoice_number, doc_date, customer_id, customer_name,
    seller_id, seller_name, warehouse_name, subtotal, discount_total, vat_total,
    total_amount, paid_amount, remaining_balance, delivery_address, delivery_type,
    delivery_fee, note, notes, payments, created_at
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
    v_total_amount,
    v_paid_amount,
    v_remaining,
    NULLIF(trim(v_header->>'delivery_address'), ''),
    COALESCE(NULLIF(trim(v_header->>'delivery_type'), ''), 'free'),
    COALESCE(NULLIF(v_header->>'delivery_fee', '')::numeric, 0),
    NULLIF(trim(v_header->>'note'), ''),
    NULLIF(trim(v_header->>'notes'), ''),
    COALESCE(v_header->'payments', v_payments, '[]'::jsonb),
    COALESCE(NULLIF(v_header->>'created_at', '')::timestamptz, NOW())
  )
  RETURNING id INTO v_sale_id;
  -- Every record of this posting carries the invoice date (fix F1).
  v_doc_date := COALESCE(NULLIF(v_header->>'doc_date', '')::date, public.document_today());
  PERFORM public.use_document_date(v_doc_date);
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_polywood_sale_mode := CASE
      WHEN v_item ? 'polywood_sale_mode'
      THEN NULLIF(trim(v_item->>'polywood_sale_mode'), '')
      ELSE NULL
    END;
    v_polywood_length_m := NULL;
    IF v_item ? 'polywood_length_m' THEN
      BEGIN
        v_polywood_length_m := NULLIF(trim(v_item->>'polywood_length_m'), '')::numeric;
      EXCEPTION
        WHEN OTHERS THEN
          v_polywood_length_m := NULL;
      END;
    END IF;
    INSERT INTO sale_items (
      sale_id, product_id, product_code, product_name, warehouse_id, warehouse_name,
      quantity, unit, unit_price, discount_percent, vat_rate, line_total, extra_info,
      polywood_sale_mode, polywood_length_m, lots, stock_quantity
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
      COALESCE(NULLIF(v_item->>'vat_rate', '')::numeric, 0),
      COALESCE(NULLIF(v_item->>'line_total', '')::numeric, NULLIF(v_item->>'total', '')::numeric, 0),
      NULLIF(trim(v_item->>'extra_info'), ''),
      v_polywood_sale_mode,
      v_polywood_length_m,
      CASE WHEN jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0 THEN v_item->'lots' END,
      -- PRODUCT-UNITS
      public._line_stock_quantity(NULLIF(v_item->>'product_id', '')::uuid, v_item->>'unit', NULLIF(v_item->>'quantity', '')::numeric, 'sale')
    )
    RETURNING id INTO v_item_id;
    v_item_ids := v_item_ids || jsonb_build_array(
      jsonb_build_object(
        'index', v_idx,
        'id', v_item_id,
        'product_id', NULLIF(v_item->>'product_id', '')::uuid,
        'polywood_sale_mode', v_polywood_sale_mode
      )
    );
    v_idx := v_idx + 1;
  END LOOP;
  IF v_decrement_stock THEN
    PERFORM public.apply_sale_stock_decrement(v_stock_demand);
    v_cogs_result := public.process_sale_fifo_cogs(
      v_sale_id,
      v_doc_no,
      COALESCE(v_idempotency, 'sale_invoice:' || v_sale_id::text) || ':cogs'
    );
    v_total_cogs := COALESCE((v_cogs_result->>'total_cogs')::numeric, 0);
    v_cogs_journal_id := NULLIF(v_cogs_result->>'cogs_journal_entry_id', '')::uuid;
  END IF;
  IF jsonb_typeof(v_payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)
    LOOP
      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);
      IF v_pay_amount <= 0 THEN
        CONTINUE;
      END IF;
      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;
      v_pay_method := COALESCE(NULLIF(trim(v_pay->>'method'), ''), 'Ödəniş');
      v_pay_date := public.invoice_payment_date(v_pay, v_doc_date);
      PERFORM public.use_document_date(v_pay_date);
      PERFORM public.post_cash_transaction(
        v_account_id,
        'Mədaxil',
        v_pay_amount,
        'Satış Ödənişi',
        format('Satış fakturası %s — %s', v_doc_no, v_pay_method),
        NULL,
        'sale',
        v_sale_id
      );
      PERFORM public.use_document_date(v_doc_date);
    END LOOP;
  END IF;
  v_add_exp_total := public.apply_document_additional_expenses(
    COALESCE(p_payload->'additional_expenses', '[]'::jsonb),
    'sale',
    v_sale_id,
    v_doc_no
  );
  UPDATE sales
  SET additional_expenses = COALESCE(p_payload->'additional_expenses', '[]'::jsonb),
      additional_expenses_total = v_add_exp_total
  WHERE id = v_sale_id;
  v_journal_id := public.post_sale_invoice_gl_journal(
    v_sale_id,
    v_doc_no,
    v_total_amount,
    v_customer_id,
    v_idempotency
  );
  PERFORM public.refresh_customer_ar_balance(v_customer_id);
  PERFORM public.use_document_date(NULL);
  v_result := jsonb_build_object(
    'success', true,
    'event_type', 'sales_invoice',
    'sale_id', v_sale_id,
    'doc_no', v_doc_no,
    'items', v_item_ids,
    'journal_entry_id', v_journal_id,
    'cogs_journal_entry_id', v_cogs_journal_id,
    'total_cogs', v_total_cogs,
    'total_amount', v_total_amount,
    'paid_amount', v_paid_amount,
    'remaining_balance', v_remaining
  );
  v_event_id := public.log_erp_event(
    'sales_invoice',
    'sales',
    v_sale_id,
    p_payload,
    COALESCE(v_cogs_journal_id, v_journal_id),
    v_idempotency,
    v_result
  );
  v_result := v_result || jsonb_build_object('event_id', v_event_id);
  RETURN v_result;
END;
$function$;

-- --- post_sales_invoice_draft ---

CREATE OR REPLACE FUNCTION public.post_sales_invoice_draft(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sale RECORD;
  v_items JSONB := '[]'::jsonb;
  v_payments JSONB;
  v_stock_demand JSONB := '{}'::jsonb;
  v_pay JSONB;
  v_pay_amount NUMERIC;
  v_account_id UUID;
  v_pay_method TEXT;
  v_journal_id UUID;
  v_cogs_result JSONB;
  v_total_cogs NUMERIC := 0;
  v_cogs_journal_id UUID;
  v_add_exp_total NUMERIC;
  v_idempotency TEXT;
  v_result JSONB;
  v_event_id UUID;
  v_pay_date DATE;
BEGIN
  IF p_sale_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_payload: Satış ID göndərilməyib';
  END IF;
  IF NOT (
    public.require_permission('can_edit_sales')
    OR public.require_permission('can_create_invoice')
    OR public.require_permission('can_manage_finance')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'forbidden: Satış təsdiqləmək üçün icazəniz yoxdur';
  END IF;
  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'sale_not_found: Satış sənədi tapılmadı';
  END IF;
  -- KIT-3: a consignment settlement books its own income and cost; posting its invoice again would double both.
  IF public._sale_is_consignment(p_sale_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'consignment_invoice_locked: Əmanət hesablaşmasının fakturası buradan təsdiqlənmir və dəyişdirilmir';
  END IF;
  -- Every record of this posting carries the invoice date (fix F1).
  PERFORM public.use_document_date(v_sale.doc_date);
  IF v_sale.status = 'posted' THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'already_posted: Sənəd artıq təsdiqlənib';
  END IF;
  IF v_sale.status IN ('cancelled', 'void', 'voided') THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'cancelled_document: Ləğv edilmiş sənəd təsdiqlənə bilməz';
  END IF;
  IF COALESCE(v_sale.total_amount, 0) <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_total_amount: Satış məbləği sıfırdan böyük olmalıdır';
  END IF;
  IF COALESCE(v_sale.paid_amount, 0) > COALESCE(v_sale.total_amount, 0) + 0.0001 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'overpaid: Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';
  END IF;
  SELECT COALESCE(jsonb_agg(item_json ORDER BY ord), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT
      row_number() OVER (ORDER BY id) AS ord,
      jsonb_build_object(
        'product_id', product_id,
        'quantity', COALESCE(stock_quantity, quantity),
        'warehouse_id', warehouse_id,
        'polywood_sale_mode', polywood_sale_mode,
        'polywood_length_m', polywood_length_m,
        'skip_stock', (polywood_sale_mode IS NOT NULL AND btrim(polywood_sale_mode) <> '')
      ) AS item_json
    FROM sale_items
    WHERE sale_id = p_sale_id
  ) lined;
  IF jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'items_required: Ən azı bir satış sətri tələb olunur';
  END IF;
  -- Stock deduction is handled by trg_sales_posted_inventory when status becomes posted.
  -- Pre-validate demand so posting fails before side effects if stock is insufficient.
  PERFORM public.build_and_validate_sale_stock_demand(v_items);
  v_idempotency := 'sale_invoice:' || p_sale_id::text || public.invoice_revision_suffix(v_sale.amend_revision);
  v_cogs_result := public.process_sale_fifo_cogs(
    p_sale_id,
    v_sale.doc_no,
    v_idempotency || ':cogs'
  );
  v_total_cogs := COALESCE((v_cogs_result->>'total_cogs')::numeric, 0);
  v_cogs_journal_id := NULLIF(v_cogs_result->>'cogs_journal_entry_id', '')::uuid;
  v_payments := COALESCE(v_sale.payments, '[]'::jsonb);
  -- An admin amendment keeps the payments already booked (fix F1).
  IF public.invoice_amend_in_progress() THEN
    v_payments := '[]'::jsonb;
  END IF;
  IF jsonb_typeof(v_payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)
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
      v_pay_method := COALESCE(NULLIF(trim(v_pay->>'method'), ''), 'Ödəniş');
      v_pay_date := public.invoice_payment_date(v_pay, v_sale.doc_date);
      PERFORM public.use_document_date(v_pay_date);
      PERFORM public.post_cash_transaction(
        v_account_id,
        'Mədaxil',
        v_pay_amount,
        'Satış Ödənişi',
        format('Satış fakturası %s — %s', v_sale.doc_no, v_pay_method),
        NULL,
        'sale',
        p_sale_id
      );
      PERFORM public.use_document_date(v_sale.doc_date);
    END LOOP;
  END IF;
  v_add_exp_total := public.apply_document_additional_expenses(
    COALESCE(v_sale.additional_expenses, '[]'::jsonb),
    'sale',
    p_sale_id,
    v_sale.doc_no
  );
  v_journal_id := public.post_sale_invoice_gl_journal(
    p_sale_id,
    v_sale.doc_no,
    v_sale.total_amount,
    v_sale.customer_id,
    v_idempotency
  );
  UPDATE sales
  SET status = 'posted',
      posted_at = NOW(),
      additional_expenses_total = v_add_exp_total
  WHERE id = p_sale_id;
  PERFORM public.refresh_customer_ar_balance(v_sale.customer_id);
  PERFORM public.use_document_date(NULL);
  v_result := jsonb_build_object(
    'success', true,
    'event_type', 'sales_invoice_post',
    'sale_id', p_sale_id,
    'doc_no', v_sale.doc_no,
    'status', 'posted',
    'journal_entry_id', v_journal_id,
    'cogs_journal_entry_id', v_cogs_journal_id,
    'total_cogs', v_total_cogs,
    'total_amount', v_sale.total_amount,
    'paid_amount', v_sale.paid_amount,
    'remaining_balance', v_sale.remaining_balance
  );
  -- log_erp_event takes seven arguments:
  --   (p_event_type TEXT, p_source_table TEXT, p_source_id UUID, p_payload JSONB,
  --    p_journal_entry_id UUID, p_idempotency_key TEXT, p_result JSONB)
  -- The phase-4 rewrite passed six in the wrong order, so every attempt to post a
  -- sales invoice failed with:
  --   function public.log_erp_event(unknown, unknown, uuid, unknown, jsonb, uuid) does not exist
  -- PL/pgSQL resolves the call only when it runs, which is why this shipped.
  v_event_id := public.log_erp_event(
    'sales_invoice',
    'sales',
    p_sale_id,
    jsonb_build_object('sale_id', p_sale_id, 'posted_from', 'draft', 'posted_by', auth.uid()),
    COALESCE(v_cogs_journal_id, v_journal_id),
    v_idempotency,
    v_result
  );
  RETURN v_result || jsonb_build_object('event_id', v_event_id);
END;
$function$;

-- --- handle_sales_posted_inventory ---

CREATE OR REPLACE FUNCTION public.handle_sales_posted_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_li JSONB;
  v_line_demand JSONB;
  v_lkey TEXT;
  v_lpid UUID;
  v_lchk RECORD;
  v_items JSONB := '[]'::jsonb;
  v_stock_demand JSONB := '{}'::jsonb;
  v_line RECORD;
BEGIN
  IF NEW.status IS DISTINCT FROM 'posted' THEN
    RETURN NEW;
  END IF;

  IF COALESCE(OLD.status, '') = 'posted' THEN
    RETURN NEW;
  END IF;

  IF OLD.inventory_deducted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  -- KIT-3: the goods of a consignment settlement left the warehouse at dispatch.
  IF public._sale_is_consignment(NEW.id) THEN
    NEW.inventory_deducted_at := NOW();
    RETURN NEW;
  END IF;
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'product_id', si.product_id,
        'quantity', COALESCE(si.stock_quantity, si.quantity),
        'warehouse_id', si.warehouse_id,
        'polywood_sale_mode', si.polywood_sale_mode,
        'polywood_length_m', si.polywood_length_m,
        'skip_stock', (si.polywood_sale_mode IS NOT NULL AND btrim(si.polywood_sale_mode) <> ''),
        -- LOT-3: the line and its chosen lots.
        'id', si.id,
        'lots', si.lots
      )
      ORDER BY si.id
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.sale_items si
  WHERE si.sale_id = NEW.id;

  IF jsonb_array_length(v_items) = 0 THEN
    RETURN NEW;
  END IF;

  v_stock_demand := public.build_and_validate_sale_stock_demand(v_items);

  -- LOT-3: the chosen lots of every line are checked before any stock moves.
  FOR v_lchk IN
    SELECT si.product_id, public._lot_wh(si.warehouse_id) AS wh, COALESCE(si.stock_quantity, si.quantity) AS quantity, si.lots
    FROM public.sale_items si
    WHERE si.sale_id = NEW.id AND jsonb_typeof(si.lots) = 'array' AND jsonb_array_length(si.lots) > 0
      AND (si.polywood_sale_mode IS NULL OR btrim(si.polywood_sale_mode) = '')
  LOOP
    PERFORM public._lot_check_choice(v_lchk.product_id, v_lchk.wh, v_lchk.quantity, v_lchk.lots);
  END LOOP;
  -- LOT-3: each line out in its lot context (its chosen lots, else FEFO; a kit's components FEFO).
  -- The totals are the same as apply_sale_stock_decrement(v_stock_demand), line by line.
  FOR v_li IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    CONTINUE WHEN COALESCE((v_li->>'skip_stock')::boolean, false);
    v_line_demand := public.build_and_validate_sale_stock_demand(jsonb_build_array(v_li));
    FOR v_lkey IN SELECT jsonb_object_keys(COALESCE(v_line_demand, '{}'::jsonb)) LOOP
      v_lpid := split_part(v_lkey, ':', 1)::uuid;
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'sale', 'doc_id', NEW.id, 'doc_line_id', v_li->>'id', 'doc_no', NEW.doc_no, 'product_id', v_lpid,
        'counterparty_type', 'customer', 'counterparty_id', NEW.customer_id)
        || CASE WHEN v_lpid::text = v_li->>'product_id' AND jsonb_typeof(v_li->'lots') = 'array'
                THEN jsonb_build_object('lots', v_li->'lots') ELSE '{}'::jsonb END);
      PERFORM public.stock_move_key(v_lkey, -COALESCE((v_line_demand->>v_lkey)::numeric, 0), true);
      PERFORM public.lot_ctx_end();
    END LOOP;
  END LOOP;

  -- KIT-1: one movement per stocked product. A kit line (is_composite, as merge_stock_demand explodes it for
  -- warehouse_stocks) writes a movement for each component (line quantity × BOM quantity), never for the kit.
  FOR v_line IN
    SELECT
      si.id,
      COALESCE(k.component_product_id, si.product_id) AS product_id,
      COALESCE(si.stock_quantity, si.quantity) * COALESCE(k.quantity, 1) AS quantity,
      si.warehouse_id,
      CASE WHEN k.component_product_id IS NOT NULL THEN c.unit WHEN si.stock_quantity IS NOT NULL THEN p.unit ELSE si.unit END AS unit,
      CASE WHEN k.component_product_id IS NULL THEN p.name ELSE format('%s (%s)', c.name, p.name) END AS product_name
    FROM public.sale_items si
    LEFT JOIN public.products p ON p.id = si.product_id
    LEFT JOIN public.product_bom k ON COALESCE(p.is_composite, false) AND k.parent_product_id = si.product_id
    LEFT JOIN public.products c ON c.id = k.component_product_id
    WHERE si.sale_id = NEW.id
      AND si.product_id IS NOT NULL
      AND COALESCE(si.quantity, 0) > 0
      AND (si.polywood_sale_mode IS NULL OR btrim(si.polywood_sale_mode) = '')
      AND NOT COALESCE(p.is_service, false)
      AND NOT COALESCE(c.is_service, false)
    ORDER BY si.id, k.component_product_id
  LOOP
    INSERT INTO public.stock_movements (
      product_id,
      warehouse_id,
      movement_type,
      quantity,
      unit,
      reference_type,
      reference_id,
      source_line_id,
      description,
      created_by
    )
    VALUES (
      v_line.product_id,
      v_line.warehouse_id,
      'out',
      v_line.quantity,
      COALESCE(v_line.unit, 'Ədəd'),
      'sale',
      NEW.id,
      v_line.id,
      format('Satış fakturası %s — %s', COALESCE(NEW.doc_no, NEW.id::text), COALESCE(v_line.product_name, '')),
      auth.uid()
    );
  END LOOP;

  -- KIT-3: the kit lines' composition as it was sold.
  PERFORM public._sale_snapshot_components(NEW.id);
  NEW.inventory_deducted_at := NOW();
  RETURN NEW;
END;
$function$;

-- --- process_sale_fifo_cogs ---

CREATE OR REPLACE FUNCTION public.process_sale_fifo_cogs(p_sale_id uuid, p_doc_no text DEFAULT NULL::text, p_idempotency text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item RECORD;
  v_line_cogs NUMERIC;
  v_total_cogs NUMERIC := 0;
  v_cogs_journal_id UUID;
  v_doc_no TEXT;
BEGIN
  IF p_sale_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'sale_id tələb olunur';
  END IF;
  SELECT COALESCE(NULLIF(trim(doc_no), ''), id::text)
  INTO v_doc_no
  FROM public.sales
  WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'sale_not_found: Satış tapılmadı';
  END IF;
  v_doc_no := COALESCE(NULLIF(trim(p_doc_no), ''), v_doc_no);
  FOR v_item IN
    SELECT si.id, si.product_id, COALESCE(si.stock_quantity, si.quantity) AS quantity, si.polywood_sale_mode,
           COALESCE(p.is_service, false) AS is_service
    FROM public.sale_items si
    LEFT JOIN public.products p ON p.id = si.product_id
    WHERE si.sale_id = p_sale_id
    ORDER BY si.id
    FOR UPDATE OF si
  LOOP
    IF v_item.product_id IS NULL OR COALESCE(v_item.quantity, 0) <= 0 THEN
      CONTINUE;
    END IF;
    IF v_item.polywood_sale_mode IS NOT NULL THEN
      CONTINUE;
    END IF;
    -- Services have no cost layer.
    IF v_item.is_service THEN
      CONTINUE;
    END IF;
    v_line_cogs := public.fifo_deplete_sale_item(
      v_item.id,
      v_item.product_id,
      v_item.quantity,
      p_sale_id
    );
    UPDATE public.sale_items
    SET cogs_amount = v_line_cogs
    WHERE id = v_item.id;
    v_total_cogs := v_total_cogs + v_line_cogs;
  END LOOP;
  v_total_cogs := ROUND(v_total_cogs, 2);
  v_cogs_journal_id := public.post_sale_cogs_journal(
    p_sale_id,
    v_doc_no,
    v_total_cogs,
    COALESCE(p_idempotency, 'sale_cogs:' || p_sale_id::text)
  );
  UPDATE public.sales
  SET total_cogs = v_total_cogs,
      cogs_journal_entry_id = v_cogs_journal_id
  WHERE id = p_sale_id;
  RETURN jsonb_build_object(
    'total_cogs', v_total_cogs,
    'cogs_journal_entry_id', v_cogs_journal_id
  );
END;
$function$;

-- --- _sale_item_parts ---

CREATE OR REPLACE FUNCTION public._sale_item_parts(p_sale_item_id uuid)
 RETURNS TABLE(product_id uuid, warehouse_id uuid, quantity numeric, unit text, product_name text, kit_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_si RECORD;
BEGIN
  SELECT si.*, p.name::text AS p_name, p.unit::text AS p_unit INTO v_si
  FROM public.sale_items si JOIN public.products p ON p.id = si.product_id
  WHERE si.id = p_sale_item_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.sale_item_components sc WHERE sc.sale_item_id = p_sale_item_id) THEN
    RETURN QUERY
      SELECT sc.component_product_id, sc.warehouse_id, sc.total_qty::numeric, c.unit::text, c.name::text, v_si.p_name
      FROM public.sale_item_components sc
      JOIN public.products c ON c.id = sc.component_product_id
      WHERE sc.sale_item_id = p_sale_item_id
      ORDER BY c.name, c.id;
  ELSIF NOT public._product_is_kit(v_si.product_id)
     OR EXISTS (SELECT 1 FROM public.stock_movements sm
                WHERE sm.reference_type = 'sale' AND sm.reference_id = v_si.sale_id
                  AND sm.source_line_id = v_si.id AND sm.product_id = v_si.product_id) THEN
    RETURN QUERY SELECT v_si.product_id, v_si.warehouse_id, COALESCE(v_si.stock_quantity, v_si.quantity)::numeric,
      CASE WHEN v_si.stock_quantity IS NULL THEN v_si.unit::text ELSE v_si.p_unit END, v_si.p_name, NULL::text;
  ELSE
    RETURN QUERY
      SELECT sp.product_id, v_si.warehouse_id, sp.quantity, sp.unit, sp.product_name, sp.kit_name
      FROM public._stock_parts(v_si.product_id, v_si.quantity) sp;
  END IF;
END;
$function$;

-- --- import_shipment_save_draft ---

CREATE OR REPLACE FUNCTION public.import_shipment_save_draft(p_id uuid, p_header jsonb, p_lines jsonb, p_costs jsonb, p_allocations jsonb, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lot_bad record;
  v_id      uuid := p_id;
  v_status  text;
  v_number  text;
  v_bad     record;
  v_old_ids uuid[] := '{}';
  v_locked  record;
  v_new     jsonb;
begin
  if p_id is not null then
    select status into v_status from public.import_shipments where id = p_id for update;
    if not found then raise exception 'imports_not_found' using errcode = 'P0002'; end if;
    if v_status <> 'draft' then raise exception 'imports_not_draft' using errcode = '22023'; end if;

    select coalesce(array_agg(id), '{}') into v_old_ids from public.import_cost_lines where shipment_id = p_id;

    -- Paid costs (IMP-5): still there, with the same amount, currency, rate, VAT, flag, partner.
    for v_locked in
      select c.* from public.import_cost_lines c
      where c.shipment_id = p_id
        and exists (select 1 from public.import_prepayments pp where pp.cost_line_id = c.id and pp.status <> 'cancelled')
    loop
      v_new := null;
      select e.value into v_new from jsonb_array_elements(coalesce(p_costs, '[]'::jsonb)) as e(value)
      where e.value ->> 'id' = v_locked.id::text limit 1;
      if v_new is null then
        raise exception using errcode = '22023',
          message = format('imports_cost_paid_locked: «%s» ödənilib, silinə bilməz', coalesce(nullif(v_locked.description, ''), v_locked.cost_type));
      end if;
      if (v_new ->> 'partner_id')::uuid is distinct from v_locked.partner_id
         or (v_new ->> 'currency_code') is distinct from v_locked.currency_code
         or round((v_new ->> 'amount')::numeric, 2) is distinct from round(v_locked.amount, 2)
         or (v_locked.currency_code <> 'AZN' and round((v_new ->> 'rate_to_azn')::numeric, 6) is distinct from round(v_locked.rate_to_azn, 6))
         or round(coalesce((v_new ->> 'vat_amount_azn')::numeric, 0), 2) is distinct from round(v_locked.vat_amount_azn, 2)
         or (v_new ->> 'is_capitalized')::boolean is distinct from v_locked.is_capitalized then
        raise exception using errcode = '22023',
          message = format('imports_cost_paid_locked: «%s» ödənilib: məbləğ, valyuta, məzənnə, ƏDV, maya dəyərinə daxil olması və tərəf dəyişdirilə bilməz',
            coalesce(nullif(v_locked.description, ''), v_locked.cost_type));
      end if;
    end loop;

    update public.import_shipments set
      supplier_id = (p_header ->> 'supplier_id')::uuid,
      currency_code = p_header ->> 'currency_code',
      invoice_no = p_header ->> 'invoice_no',
      invoice_date = (p_header ->> 'invoice_date')::date,
      invoice_rate = (p_header ->> 'invoice_rate')::numeric,
      incoterm = p_header ->> 'incoterm',
      customs_declaration_no = p_header ->> 'customs_declaration_no',
      customs_declaration_date = (p_header ->> 'customs_declaration_date')::date,
      customs_rate = (p_header ->> 'customs_rate')::numeric,
      default_warehouse_id = (p_header ->> 'default_warehouse_id')::uuid,
      notes = p_header ->> 'notes'
    where id = p_id;

    delete from public.import_cost_lines where shipment_id = p_id;
    -- The splits go with their lines (on delete cascade).
    delete from public.import_shipment_lines where shipment_id = p_id;
  else
    insert into public.import_shipments (
      supplier_id, currency_code, invoice_no, invoice_date, invoice_rate, incoterm,
      customs_declaration_no, customs_declaration_date, customs_rate, default_warehouse_id, notes,
      status, created_by)
    values (
      (p_header ->> 'supplier_id')::uuid, p_header ->> 'currency_code', p_header ->> 'invoice_no',
      (p_header ->> 'invoice_date')::date, (p_header ->> 'invoice_rate')::numeric, p_header ->> 'incoterm',
      p_header ->> 'customs_declaration_no', (p_header ->> 'customs_declaration_date')::date,
      (p_header ->> 'customs_rate')::numeric, (p_header ->> 'default_warehouse_id')::uuid, p_header ->> 'notes',
      'draft', p_actor)
    returning id into v_id;
  end if;

  -- LOT-2: optional planned lot fields per line (lot_no_planned, supplier_batch_no, mfg_date, exp_date).
  insert into public.import_shipment_lines (
      shipment_id, position, product_id, qty_purchase_unit, purchase_unit, qty_stock_unit, unit_price_fc,
      weight_kg, volume_m3, hs_code, duty_rate_pct, warehouse_id,
      lot_no_planned, supplier_batch_no, mfg_date, exp_date)
    select v_id, (l ->> 'position')::int, (l ->> 'product_id')::uuid, (l ->> 'qty_purchase_unit')::numeric,
           l ->> 'purchase_unit',
           -- PRODUCT-UNITS: from the factor of the line's unit.
           coalesce(round((l ->> 'qty_purchase_unit')::numeric * public._line_unit_factor((l ->> 'product_id')::uuid, l ->> 'purchase_unit', 'purchase'), 3),
                    (l ->> 'qty_stock_unit')::numeric), (l ->> 'unit_price_fc')::numeric,
           (l ->> 'weight_kg')::numeric, (l ->> 'volume_m3')::numeric, l ->> 'hs_code',
           coalesce((l ->> 'duty_rate_pct')::numeric, 0), (l ->> 'warehouse_id')::uuid,
           nullif(btrim(l ->> 'lot_no_planned'), ''), nullif(btrim(l ->> 'supplier_batch_no'), ''),
           public._lot_date(l ->> 'mfg_date'), public._lot_date(l ->> 'exp_date')
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) l;

  -- LOT-2: a planned lot number is unique in the shipment and not taken by an existing lot.
  select sl.lot_no_planned, p.name as product_name,
         count(*) over (partition by sl.lot_no_planned) as uses,
         exists (select 1 from public.stock_lots x where x.lot_no = sl.lot_no_planned) as taken
    into v_lot_bad
  from public.import_shipment_lines sl
  join public.products p on p.id = sl.product_id
  where sl.shipment_id = v_id and sl.lot_no_planned is not null
  order by 3 desc, 4 desc
  limit 1;
  if found and (v_lot_bad.uses > 1 or v_lot_bad.taken) then
    raise exception using errcode = '23505',
      message = case when v_lot_bad.uses > 1
        then format('lot_no_duplicate: %s lot nömrəsi bu idxalda bir neçə sətirdədir', v_lot_bad.lot_no_planned)
        else format('lot_no_taken: %s lot nömrəsi artıq var (%s)', v_lot_bad.lot_no_planned, v_lot_bad.product_name)
      end;
  end if;
  select sl.mfg_date, sl.exp_date, p.name as product_name into v_lot_bad
  from public.import_shipment_lines sl join public.products p on p.id = sl.product_id
  where sl.shipment_id = v_id and sl.mfg_date is not null and sl.exp_date is not null and sl.exp_date < sl.mfg_date
  limit 1;
  if found then
    raise exception using errcode = '22023',
      message = format('lot_dates_invalid: %s: son istifadə tarixi istehsal tarixindən əvvəldir', v_lot_bad.product_name);
  end if;

  -- IMP-4: the planned split of each line (a repeated warehouse fails the unique key).
  insert into public.import_shipment_line_warehouses (shipment_line_id, warehouse_id, qty_purchase, qty_stock_unit, sort_order)
    select sl.id, (w ->> 'warehouse_id')::uuid, (w ->> 'qty_purchase')::numeric,
           coalesce(round((w ->> 'qty_purchase')::numeric * public._line_unit_factor(sl.product_id, sl.purchase_unit, 'purchase'), 3), (w ->> 'qty_stock_unit')::numeric),
           coalesce((w ->> 'sort_order')::int, (wo.ord - 1)::int)
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) l
    join public.import_shipment_lines sl on sl.shipment_id = v_id and sl.position = (l ->> 'position')::int
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(l -> 'warehouses') = 'array' then l -> 'warehouses' else '[]'::jsonb end
    ) with ordinality as wo(w, ord);

  select p.name as product_name, sl.qty_purchase_unit, sum(x.qty_purchase) as split_qty,
         sl.qty_stock_unit, sum(x.qty_stock_unit) as split_stock,
         bool_or(p.inventory_mode = 'polywood' and coalesce(p.full_sheet_length_m, 0) > 0
                 and abs(x.qty_purchase - round(x.qty_purchase)) > 0.0005) as part_sheets
    into v_bad
  from public.import_shipment_line_warehouses x
  join public.import_shipment_lines sl on sl.id = x.shipment_line_id
  join public.products p on p.id = sl.product_id
  where sl.shipment_id = v_id
  group by sl.id, p.name, sl.qty_purchase_unit, sl.qty_stock_unit
  having abs(sum(x.qty_purchase) - sl.qty_purchase_unit) > 0.0005
      or abs(sum(x.qty_stock_unit) - sl.qty_stock_unit) > 0.0015
      or bool_or(p.inventory_mode = 'polywood' and coalesce(p.full_sheet_length_m, 0) > 0
                 and abs(x.qty_purchase - round(x.qty_purchase)) > 0.0005)
  limit 1;
  if found then
    raise exception using errcode = '22023',
      message = case when v_bad.part_sheets
        then format('imports_warehouse_split: %s yalnız tam vərəqlə bölünür', v_bad.product_name)
        else format('imports_warehouse_split: %s: anbarlar üzrə %s, sətirdə %s', v_bad.product_name, v_bad.split_qty, v_bad.qty_purchase_unit)
      end;
  end if;

  -- A stored cost keeps its id (only an id this shipment had; anything else gets a new one).
  insert into public.import_cost_lines (
      id, shipment_id, position, cost_type, partner_id, description, amount, currency_code, rate_to_azn,
      vat_amount_azn, is_capitalized, split_method, is_estimate, added_at_status, paid_now, cash_account_id, created_by, amount_typed)
    select case when (c ->> 'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                     and (c ->> 'id')::uuid = any (v_old_ids)
                then (c ->> 'id')::uuid else gen_random_uuid() end,
           v_id, (c ->> 'position')::int, c ->> 'cost_type', (c ->> 'partner_id')::uuid, c ->> 'description',
           (c ->> 'amount')::numeric, c ->> 'currency_code', (c ->> 'rate_to_azn')::numeric,
           coalesce((c ->> 'vat_amount_azn')::numeric, 0), (c ->> 'is_capitalized')::boolean, c ->> 'split_method',
           coalesce((c ->> 'is_estimate')::boolean, false), 'draft', coalesce((c ->> 'paid_now')::boolean, false),
           (c ->> 'cash_account_id')::uuid, p_actor,
           -- IMP-6: the duty typed from the customs declaration (only for a duty split per line).
           coalesce((c ->> 'amount_typed')::boolean, false) and c ->> 'split_method' = 'per_line_duty'
    from jsonb_array_elements(coalesce(p_costs, '[]'::jsonb)) c;

  insert into public.import_cost_allocations (cost_line_id, shipment_line_id, amount_azn)
  select c.id, l.id, (a ->> 'amount_azn')::numeric
  from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) a
  join public.import_cost_lines c on c.shipment_id = v_id and c.position = (a ->> 'cost_position')::int
  join public.import_shipment_lines l on l.shipment_id = v_id and l.position = (a ->> 'line_position')::int;

  select number into v_number from public.import_shipments where id = v_id;
  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$function$;

-- --- The units already used ---

-- The purchase and import lines in another unit than the product's, with their factor. good: always the same factor,
-- and not 1 (1 Metr = 1 Ədəd means it was never converted).
create temp table if not exists product_units_seed (product_id uuid, product text, base text, unit text, factor numeric, good boolean, added boolean);
truncate product_units_seed;
do $$
declare
  v_lines text := '';
begin
  if to_regclass('public.purchase_items') is not null then
    v_lines := 'select product_id, unit, quantity as q, stock_quantity as s from public.purchase_items where stock_quantity is not null and quantity > 0';
  end if;
  if to_regclass('public.import_shipment_lines') is not null then
    v_lines := v_lines || case when v_lines = '' then '' else ' union all ' end
      || 'select product_id, purchase_unit, qty_purchase_unit, qty_stock_unit from public.import_shipment_lines where qty_purchase_unit > 0 and qty_stock_unit > 0';
  end if;
  if v_lines = '' then return; end if;
  execute format($q$
    insert into product_units_seed
    select p.id, p.name, coalesce(nullif(btrim(p.unit), ''), 'Ədəd'), min(btrim(l.unit)), round(min(l.s / l.q), 6),
           max(round(l.s / l.q, 4)) = min(round(l.s / l.q, 4)) and round(min(l.s / l.q), 4) not in (0, 1), false
    from (%s) l
    join public.products p on p.id = l.product_id
    where public._unit_key(l.unit) not in ('', public._unit_key(coalesce(nullif(btrim(p.unit), ''), 'Ədəd')))
      and not coalesce(p.is_service, false) and not coalesce(p.is_dimensional, false) and not coalesce(p.is_composite, false)
      and p.inventory_mode is distinct from 'polywood' and public._unit_key(p.unit) not in ('metr', 'm')
    group by p.id, p.name, p.unit, public._unit_key(l.unit)
  $q$, v_lines);
end $$;
with added as (
  insert into public.product_units (product_id, unit, factor)
  select product_id, left(unit, 40), factor from product_units_seed s
  where good and not exists (select 1 from public.product_units u where u.product_id = s.product_id and public._unit_key(u.unit) = public._unit_key(s.unit))
  on conflict (product_id, unit) do nothing
  returning product_id, unit
)
update product_units_seed s set added = true from added a where a.product_id = s.product_id and a.unit = left(s.unit, 40);

select case when added then 'added' when good then 'already there' else 'NOT added: set it in the product' end as result,
       product, '1 ' || unit || ' = ' || trim_scale(factor) || ' ' || base as rule
from product_units_seed order by 1, 2;
