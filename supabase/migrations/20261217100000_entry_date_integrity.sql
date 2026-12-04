-- FIX-2: small posting and data-integrity fixes found during the 2026-12-03 cleanup.
-- Every function below is its latest definition on main, changed only as listed in the comment above it.
-- Functions redefined in the open PRs #174 (VAT-1) and #176 (FIX-1) are not touched here (see the PR text).
--
-- 1. today  : a journal or document date that defaults to "today" is the Baku date (public.document_today()),
--             not the UTC / server date. create_journal_entry and the journal trigger take the Baku date of
--             a timestamp; journal_entry_date() (GL reports) uses entry_date, the date the period lock checks.
--             Only new postings change; supabase/scripts/entry_date_drift.sql counts the old ones.
-- 2. raise  : RAISE EXCEPTION 'code' USING ..., MESSAGE = ... failed with "RAISE option already specified:
--             MESSAGE" and the real error never reached the app. Now RAISE EXCEPTION USING ...,
--             MESSAGE = 'code: <text>' (same SQLSTATE, the code the app maps, then the Azerbaijani text).
-- 3. mojibake: the broken UTF-8 form of 'Ə' -> 'Ə' in messages and the default unit 'Ədəd'.
-- 4. amend  : invoice_amend_in_progress() returns false instead of NULL when the setting was never set.
-- 5. official: save_sales_invoice_draft stores the official fields (is_official, contract_id, vat_mode,
--             subtotal_amount, vat_rate, vat_amount, grand_total) with the draft, so posting has them.


-- assert_accounting_period_open: raise
CREATE OR REPLACE FUNCTION public.assert_accounting_period_open(p_date date)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF public.is_accounting_period_closed(p_date) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'period_closed: ' || format(
              'Bu tarix bağlı maliyyə dövrünə düşür (%s). Əvvəlcə dövrü açın.',
              to_char(p_date, 'YYYY-MM')
            );
  END IF;
END;
$function$;

-- assert_expense_date_postable: today
CREATE OR REPLACE FUNCTION public.assert_expense_date_postable(p_date date)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

BEGIN

  IF p_date > public.document_today() THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gələcək tarixli xərc təsdiqlənə bilməz';

  END IF;

  IF public.is_accounting_period_closed(p_date) THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

      MESSAGE = format('%s dövrü bağlıdır — bu tarixə yazılış edilə bilməz', to_char(p_date, 'MM.YYYY'));

  END IF;

END;

$function$;

-- assert_journal_entry_balanced: raise
CREATE OR REPLACE FUNCTION public.assert_journal_entry_balanced()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_entry_id UUID;
  v_debit NUMERIC;
  v_credit NUMERIC;
  v_line_count INT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_entry_id := OLD.journal_entry_id;
  ELSE
    v_entry_id := NEW.journal_entry_id;
  END IF;

  SELECT
    COALESCE(SUM(debit), 0),
    COALESCE(SUM(credit), 0),
    COUNT(*)
  INTO v_debit, v_credit, v_line_count
  FROM public.journal_entry_lines
  WHERE journal_entry_id = v_entry_id;

  IF v_line_count = 0 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF abs(v_debit - v_credit) > 0.0001 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'journal_unbalanced: ' || format(
              'Müxabirləşmə balanssızdir: debet=%s, kredit=%s (entry_id=%s)',
              v_debit,
              v_credit,
              v_entry_id
            );
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- block_delete_of_posted_document: raise
CREATE OR REPLACE FUNCTION public.block_delete_of_posted_document()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.journal_entries je
    WHERE COALESCE(je.document_id, je.source_id) = OLD.id
      AND je.reversed_by IS NULL
      AND je.reversal_of IS NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'document_has_ledger_entries: Müxabirləşməsi olan sənəd silinə bilməz. Ləğv edin — sistem storno yaradacaq.';
  END IF;
  RETURN OLD;
END;
$function$;

-- block_journal_entry_delete: raise
CREATE OR REPLACE FUNCTION public.block_journal_entry_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '42501',
          MESSAGE = 'ledger_immutable: Müxabirləşmə silinə bilməz. Düzəliş üçün storno sənədi yaradın (reverse_journal_entry).';
END;
$function$;

-- cancel_purchase_invoice_atomic: raise
CREATE OR REPLACE FUNCTION public.cancel_purchase_invoice_atomic(p_purchase_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_purchase public.purchases%ROWTYPE;

  v_label    TEXT;

  v_reason   TEXT;

  v_line     RECORD;

  v_stock    NUMERIC;

  v_cash     INTEGER := 0;

  v_journals INTEGER := 0;

  v_rev      JSONB;

BEGIN

  IF p_purchase_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alış ID göndərilməyib';

  END IF;



  IF NOT (public.require_permission('can_delete_purchases')

          OR public.require_permission('can_edit_purchases')) THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: Alış ləğvi üçün icazəniz yoxdur';

  END IF;



  SELECT * INTO v_purchase FROM public.purchases WHERE id = p_purchase_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Alış fakturası tapılmadı';

  END IF;



  v_label := COALESCE(NULLIF(trim(v_purchase.invoice_number), ''), p_purchase_id::text);

  v_reason := COALESCE(NULLIF(trim(p_reason), ''), format('Alış fakturası %s ləğv edildi', v_label));



  IF v_purchase.status IN ('cancelled', 'void', 'voided') THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s artıq ləğv edilib', v_label);

  END IF;



  IF v_purchase.status = 'draft' THEN

    UPDATE public.purchases SET status = 'cancelled', debt_amount = 0 WHERE id = p_purchase_id;

    RETURN jsonb_build_object('success', true, 'purchase_id', p_purchase_id,

                              'invoice_number', v_label, 'was', 'draft');

  END IF;



  v_rev := public._reverse_purchase_invoice_posting(p_purchase_id, v_label, v_reason, false);

  v_cash := (v_rev->>'cash_reversed')::int;

  v_journals := (v_rev->>'journals_reversed')::int;



  UPDATE public.purchases

  SET status = 'cancelled',

      debt_amount = 0

  WHERE id = p_purchase_id;



  PERFORM public.refresh_supplier_ap_balance(v_purchase.supplier_id);



  RETURN jsonb_build_object(

    'success', true,

    'purchase_id', p_purchase_id,

    'invoice_number', v_label,

    'was', 'posted',

    'cash_reversed', v_cash,

    'journals_reversed', v_journals

  );

END;

$function$;

-- cancel_sales_invoice_atomic: raise
CREATE OR REPLACE FUNCTION public.cancel_sales_invoice_atomic(p_sale_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_sale     public.sales%ROWTYPE;

  v_label    TEXT;

  v_reason   TEXT;

  v_line     RECORD;

  v_demand   JSONB := '{}'::jsonb;

  v_key      TEXT;

  v_units    NUMERIC;

  v_cash     INTEGER := 0;

  v_journals INTEGER := 0;

  v_rev      JSONB;

BEGIN

  IF p_sale_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Satış ID göndərilməyib';

  END IF;



  IF NOT (public.require_permission('can_delete_sales')

          OR public.require_permission('can_edit_sales')) THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: Satış ləğvi üçün icazəniz yoxdur';

  END IF;



  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Satış fakturası tapılmadı';

  END IF;



  v_label := COALESCE(NULLIF(trim(v_sale.doc_no), ''), NULLIF(trim(v_sale.invoice_number), ''), p_sale_id::text);

  v_reason := COALESCE(NULLIF(trim(p_reason), ''), format('Satış fakturası %s ləğv edildi', v_label));



  IF v_sale.status IN ('cancelled', 'void', 'voided') THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s artıq ləğv edilib', v_label);

  END IF;



  -- A draft never moved stock, cash or the ledger.

  IF v_sale.status = 'draft' THEN

    UPDATE public.sales SET status = 'cancelled', remaining_balance = 0 WHERE id = p_sale_id;

    RETURN jsonb_build_object('success', true, 'sale_id', p_sale_id, 'doc_no', v_label,

                              'was', 'draft');

  END IF;



  v_rev := public._reverse_sales_invoice_posting(p_sale_id, v_label, v_reason, false);

  v_cash := (v_rev->>'cash_reversed')::int;

  v_journals := (v_rev->>'journals_reversed')::int;



  UPDATE public.sales

  SET status = 'cancelled',

      remaining_balance = 0,

      total_cogs = 0

  WHERE id = p_sale_id;



  PERFORM public.refresh_customer_ar_balance(v_sale.customer_id);



  RETURN jsonb_build_object(

    'success', true,

    'sale_id', p_sale_id,

    'doc_no', v_label,

    'was', 'posted',

    'cash_reversed', v_cash,

    'journals_reversed', v_journals

  );

END;

$function$;

-- create_account_atomic: raise
CREATE OR REPLACE FUNCTION public.create_account_atomic(p_code text, p_name text, p_type text, p_opening_balance numeric DEFAULT 0)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_account_id UUID;

  v_code TEXT;

  v_name TEXT;

  v_type TEXT;

  v_opening NUMERIC;

BEGIN

  IF NOT (

    public.require_permission('can_manage_finance')

    OR public.require_permission('can_manage_settings')

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: Hesab yaratmaq üçün icazəniz yoxdur';

  END IF;



  v_name := trim(COALESCE(p_name, ''));

  v_type := trim(COALESCE(p_type, ''));

  v_code := trim(COALESCE(p_code, ''));



  IF v_name = '' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_name: Hesab adı tələb olunur';

  END IF;



  IF v_type NOT IN ('Kassa', 'Bank') THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_type: Hesab növü Kassa və ya Bank olmalıdır';

  END IF;



  v_opening := GREATEST(COALESCE(p_opening_balance, 0), 0);



  IF v_code = '' THEN

    v_code := 'ACC-' || floor(100 + random() * 900)::int;

  END IF;



  INSERT INTO accounts (code, name, type, balance)

  VALUES (v_code, v_name, v_type, 0)

  RETURNING id INTO v_account_id;



  IF v_opening > 0.0001 THEN

    PERFORM public.post_cash_transaction(

      v_account_id,

      'Mədaxil',

      v_opening,

      'İlkin Qalıq',

      format('İlkin qalıq — %s (%s)', v_name, v_code)

    );

  END IF;



  RETURN v_account_id;

END;

$function$;

-- create_consignment_dispatch_atomic: raise, today
DO $fix2$
BEGIN
  -- Only where the module is installed (consignment_dispatches, consignment_inventory, consignment_partners).
  IF to_regprocedure('public.create_consignment_dispatch_atomic(jsonb)') IS NULL
     OR to_regclass('public.consignment_dispatches') IS NULL
     OR to_regclass('public.consignment_inventory') IS NULL
     OR to_regclass('public.consignment_partners') IS NULL THEN
    RAISE NOTICE 'FIX-2: create_consignment_dispatch_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.create_consignment_dispatch_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_partner_id UUID := NULLIF(p_payload->>'partner_id', '')::uuid;

  v_warehouse_id UUID := NULLIF(p_payload->>'warehouse_id', '')::uuid;

  v_warehouse_name TEXT := NULLIF(p_payload->>'warehouse_name', '');

  v_dispatch_date DATE := COALESCE(NULLIF(p_payload->>'dispatch_date', '')::date, public.document_today());

  v_notes TEXT := NULLIF(btrim(p_payload->>'notes'), '');

  v_sales_rep_id UUID := NULLIF(p_payload->>'sales_rep_id', '')::uuid;

  v_sales_rep_name TEXT := NULLIF(p_payload->>'sales_rep_name', '');

  v_dispatch_no TEXT := NULLIF(btrim(p_payload->>'dispatch_no'), '');

  v_items JSONB := COALESCE(p_payload->'items', '[]'::jsonb);

  v_item JSONB;

  v_product_id UUID;

  v_quantity NUMERIC;

  v_unit_price NUMERIC;

  v_available NUMERIC;

  v_product_name TEXT;

  v_dispatch_id UUID;

  v_now TIMESTAMPTZ := NOW();

  v_inv_id UUID;

  v_delivered NUMERIC;

  v_sold NUMERIC;

  v_returned NUMERIC;

  v_partner_name TEXT;

  v_result JSONB;

  v_created_by UUID := NULLIF(p_payload->>'created_by', '')::uuid;

BEGIN

  -- Permission is checked in JS (requirePermissionAction) before this RPC is

  -- called via the service-role admin client, which has no auth.uid() /

  -- session context - same convention as create_product_with_bom_atomic and

  -- set_customer_opening_balance_atomic.



  IF v_partner_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_required: Tərəfdaş seçin';

  END IF;

  IF v_warehouse_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'warehouse_required: Anbar seçin';

  END IF;

  IF jsonb_array_length(v_items) = 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'items_required: Ən azı bir məhsul əlavə edin';

  END IF;



  -- Validate every line against live per-warehouse stock before touching anything.

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)

  LOOP

    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;

    v_quantity := COALESCE((v_item->>'quantity')::numeric, 0);

    IF v_product_id IS NULL OR v_quantity <= 0 THEN

      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_item: Sətirdə məhsul və ya miqdar yanlışdır';

    END IF;



    SELECT current_stock INTO v_available

    FROM public.warehouse_stocks

    WHERE product_id = v_product_id AND warehouse_id = v_warehouse_id

    FOR UPDATE;



    SELECT name INTO v_product_name FROM public.products WHERE id = v_product_id;

    IF v_product_name IS NULL THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'product_not_found: Məhsul tapılmadı';

    END IF;



    IF COALESCE(v_available, 0) + 0.0001 < v_quantity THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'insufficient_stock: ' || format('%s: seçilmiş anbarda qalıq kifayət etmir (mövcud: %s)', v_product_name, COALESCE(v_available, 0));

    END IF;

  END LOOP;



  IF v_dispatch_no IS NULL THEN

    v_dispatch_no := 'CD-' || EXTRACT(YEAR FROM v_now)::text || '-' || floor(random() * 90000 + 10000)::int::text;

  END IF;



  INSERT INTO public.consignment_dispatches (

    dispatch_no, partner_id, warehouse_id, warehouse_name, dispatch_date,

    status, items, notes, sales_rep_id, sales_rep_name, created_by

  )

  VALUES (

    v_dispatch_no, v_partner_id, v_warehouse_id, v_warehouse_name, v_dispatch_date,

    'delivered', v_items, v_notes, v_sales_rep_id, v_sales_rep_name, v_created_by

  )

  RETURNING id INTO v_dispatch_id;



  -- LOT-3: the chosen lots of every line are checked before any stock moves.

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)

  LOOP

    IF jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0 THEN

      PERFORM public._lot_check_choice((v_item->>'product_id')::uuid, v_warehouse_id, (v_item->>'quantity')::numeric, v_item->'lots');

    END IF;

  END LOOP;



  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)

  LOOP

    v_product_id := (v_item->>'product_id')::uuid;

    v_quantity := (v_item->>'quantity')::numeric;

    v_unit_price := COALESCE((v_item->>'unit_price')::numeric, 0);



    -- LOT-3: out to the partner from the chosen lots, else FEFO.

    PERFORM public.lot_ctx_begin(jsonb_build_object(

      'doc_type', 'consignment_dispatch', 'doc_id', v_dispatch_id, 'doc_no', v_dispatch_no, 'product_id', v_product_id,

      'counterparty_type', 'partner', 'counterparty_id', v_partner_id)

      || CASE WHEN jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0

              THEN jsonb_build_object('lots', v_item->'lots') ELSE '{}'::jsonb END);

    PERFORM public.consignment_adjust_warehouse_stock(v_product_id, v_warehouse_id, -v_quantity);

    PERFORM public.lot_ctx_end();



    INSERT INTO public.stock_movements (

      product_id, warehouse_id, movement_type, quantity, unit,

      reference_type, reference_id, description, created_by

    )

    VALUES (

      v_product_id, v_warehouse_id, 'out', v_quantity, COALESCE(v_item->>'unit', 'Ədəd'),

      'consignment_dispatch', v_dispatch_id,

      format('Əmanət mal çıxışı %s', v_dispatch_no), v_created_by

    );



    SELECT id, delivered_qty, sold_qty, returned_qty INTO v_inv_id, v_delivered, v_sold, v_returned

    FROM public.consignment_inventory

    WHERE partner_id = v_partner_id AND product_id = v_product_id

    FOR UPDATE;



    IF v_inv_id IS NOT NULL THEN

      v_delivered := COALESCE(v_delivered, 0) + v_quantity;

      UPDATE public.consignment_inventory

      SET delivered_qty = v_delivered,

          remaining_qty = GREATEST(0, v_delivered - COALESCE(v_sold, 0) - COALESCE(v_returned, 0)),

          unit_price = COALESCE(v_unit_price, unit_price),

          product_name = COALESCE(v_item->>'product_name', product_name),

          product_code = COALESCE(v_item->>'product_code', product_code),

          category = COALESCE(v_item->>'category', category),

          unit = COALESCE(v_item->>'unit', unit),

          last_dispatch_at = v_now,

          updated_at = v_now

      WHERE id = v_inv_id;

    ELSE

      INSERT INTO public.consignment_inventory (

        partner_id, product_id, product_code, product_name, category, unit,

        delivered_qty, sold_qty, returned_qty, remaining_qty, unit_price,

        last_dispatch_at, updated_at

      )

      VALUES (

        v_partner_id, v_product_id, v_item->>'product_code', v_item->>'product_name',

        v_item->>'category', COALESCE(v_item->>'unit', 'Ədəd'),

        v_quantity, 0, 0, v_quantity, v_unit_price, v_now, v_now

      );

    END IF;

  END LOOP;



  SELECT COALESCE(company_name, name) INTO v_partner_name

  FROM public.consignment_partners WHERE id = v_partner_id;



  SELECT to_jsonb(d) || jsonb_build_object('partner_name', v_partner_name)

  INTO v_result

  FROM public.consignment_dispatches d

  WHERE d.id = v_dispatch_id;



  RETURN v_result;

END;

$function$
$def$;
END $fix2$;

-- create_journal_entry: today
CREATE OR REPLACE FUNCTION public.create_journal_entry(p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_lines JSONB;

  v_line JSONB;

  v_entry_id UUID;

  v_entry_no TEXT;

  v_idempotency TEXT;

  v_total_debit NUMERIC := 0;

  v_total_credit NUMERIC := 0;

  v_account_id UUID;

  v_account_code TEXT;

  v_line_account_id UUID;

  v_cash_account_id UUID;

  v_debit NUMERIC;

  v_credit NUMERIC;

  v_idx INT := 0;

  v_document_type TEXT;

  v_document_id UUID;

  v_description TEXT;

  v_date TIMESTAMPTZ;

  v_entry_date DATE;

BEGIN

  IF p_payload IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Journal payload tələb olunur';

  END IF;



  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');

  IF v_idempotency IS NOT NULL THEN

    SELECT id INTO v_entry_id

    FROM public.journal_entries

    WHERE idempotency_key = v_idempotency

    LIMIT 1;

    IF FOUND THEN

      RETURN v_entry_id;

    END IF;

  END IF;



  v_lines := COALESCE(p_payload->'lines', '[]'::jsonb);

  IF jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) = 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Journal sətirləri tələb olunur';

  END IF;



  FOR v_idx IN 0 .. jsonb_array_length(v_lines) - 1 LOOP

    v_line := v_lines->v_idx;

    v_debit := COALESCE((v_line->>'debit')::numeric, 0);

    v_credit := COALESCE((v_line->>'credit')::numeric, 0);



    IF v_debit < 0 OR v_credit < 0 THEN

      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Debet və kredit mənfi ola bilməz';

    END IF;



    IF v_debit > 0 AND v_credit > 0 THEN

      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Eyni sətirdə debet və kredit eyni vaxtda ola bilməz';

    END IF;



    v_total_debit := v_total_debit + v_debit;

    v_total_credit := v_total_credit + v_credit;

  END LOOP;



  IF abs(v_total_debit - v_total_credit) > 0.0001 THEN

    RAISE EXCEPTION USING

      ERRCODE = '22023',

      MESSAGE = format('Journal balanssızdir (debet=%s, kredit=%s)', v_total_debit, v_total_credit);

  END IF;



  v_document_type := COALESCE(

    NULLIF(trim(p_payload->>'document_type'), ''),

    NULLIF(trim(p_payload->>'source_type'), ''),

    'manual'

  );

  v_document_id := COALESCE(

    NULLIF(p_payload->>'document_id', '')::uuid,

    NULLIF(p_payload->>'source_id', '')::uuid

  );

  v_description := COALESCE(

    NULLIF(trim(p_payload->>'description'), ''),

    NULLIF(trim(p_payload->>'memo'), '')

  );

  v_date := COALESCE(

    NULLIF(p_payload->>'date', '')::timestamptz,

    NULLIF(p_payload->>'entry_date', '')::date::timestamptz,

    NOW()

  );

  v_entry_date := COALESCE(

    NULLIF(p_payload->>'entry_date', '')::date,

    (NULLIF(p_payload->>'date', '')::timestamptz AT TIME ZONE 'Asia/Baku')::date,

    public.document_today()

  );



  v_entry_no := COALESCE(

    NULLIF(trim(p_payload->>'entry_no'), ''),

    -- A counter, never repeated (4 random digits gave only 9,000 numbers a day and collided).

    'JE-' || to_char(v_entry_date, 'YYYYMMDD') || '-' || lpad(nextval('public.journal_entry_no_seq')::text, 6, '0')

  );



  INSERT INTO public.journal_entries (

    entry_no,

    entry_date,

    date,

    source_type,

    source_id,

    document_type,

    document_id,

    description,

    idempotency_key,

    memo,

    created_by

  )

  VALUES (

    v_entry_no,

    v_entry_date,

    v_date,

    v_document_type,

    v_document_id,

    v_document_type,

    v_document_id,

    v_description,

    v_idempotency,

    v_description,

    auth.uid()

  )

  RETURNING id INTO v_entry_id;



  FOR v_idx IN 0 .. jsonb_array_length(v_lines) - 1 LOOP

    v_line := v_lines->v_idx;



    v_line_account_id := NULLIF(v_line->>'account_id', '')::uuid;

    v_cash_account_id := NULLIF(v_line->>'cash_account_id', '')::uuid;

    v_account_id := NULLIF(v_line->>'coa_id', '')::uuid;

    v_account_code := COALESCE(

      NULLIF(trim(v_line->>'account_code'), ''),

      NULLIF(trim(v_line->>'coa_code'), '')

    );



    IF v_account_id IS NULL AND v_account_code IS NOT NULL THEN

      v_account_id := public.resolve_gl_account_id(v_account_code);

    END IF;



    IF v_account_id IS NULL AND v_line_account_id IS NOT NULL

       AND EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE id = v_line_account_id) THEN

      v_account_id := v_line_account_id;

    END IF;



    IF v_cash_account_id IS NULL AND v_line_account_id IS NOT NULL

       AND v_line_account_id IS DISTINCT FROM v_account_id

       AND EXISTS (SELECT 1 FROM public.accounts WHERE id = v_line_account_id) THEN

      v_cash_account_id := v_line_account_id;

    END IF;



    IF v_account_id IS NULL THEN

      RAISE EXCEPTION USING

        ERRCODE = 'P0002',

        MESSAGE = format(

          'Hesab tapılmadı: %s',

          COALESCE(v_account_code, v_line->>'coa_id', v_line->>'account_id')

        );

    END IF;



    INSERT INTO public.journal_entry_lines (

      journal_entry_id,

      coa_id,

      debit,

      credit,

      partner_type,

      partner_id,

      account_id,

      line_memo

    )

    VALUES (

      v_entry_id,

      v_account_id,

      COALESCE((v_line->>'debit')::numeric, 0),

      COALESCE((v_line->>'credit')::numeric, 0),

      NULLIF(trim(v_line->>'partner_type'), ''),

      NULLIF(v_line->>'partner_id', '')::uuid,

      v_cash_account_id,

      COALESCE(

        NULLIF(trim(v_line->>'line_memo'), ''),

        NULLIF(trim(v_line->>'memo'), '')

      )

    );

  END LOOP;



  RETURN v_entry_id;

END;

$function$;

-- create_partner_payment: raise
CREATE OR REPLACE FUNCTION public.create_partner_payment(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_idempotency TEXT;

  v_existing public.payments%ROWTYPE;

  v_partner_id UUID;

  v_amount NUMERIC;

  v_payment_type TEXT;

  v_payment_method TEXT;

  v_payment_date TIMESTAMPTZ;

  v_reference_note TEXT;

  v_cash_account_id UUID;

  v_balance NUMERIC;

  v_payment_id UUID;

  v_tx_id UUID;

  v_journal_id UUID;

  v_tx_type TEXT;

  v_category TEXT;

  v_lines JSONB;

  v_line JSONB;

  v_jl JSONB := '[]'::jsonb;

  v_payment_ids UUID[] := '{}';

  v_tx_ids UUID[] := '{}';

  v_name TEXT;

  v_method TEXT;

  v_memo TEXT;

  i INT := 0;

BEGIN

  IF p_payload IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş payload tələb olunur';

  END IF;



  IF NOT public.require_permission('can_manage_finance') THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: Maliyyə əməliyyatı üçün icazəniz yoxdur';

  END IF;



  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');

  IF v_idempotency IS NOT NULL THEN

    SELECT * INTO v_existing FROM public.payments WHERE idempotency_key = v_idempotency LIMIT 1;

    IF FOUND THEN

      RETURN jsonb_build_object(

        'success', true,

        'payment_id', v_existing.id,

        'journal_entry_id', v_existing.journal_entry_id,

        'transaction_id', v_existing.transaction_id,

        'idempotent', true

      );

    END IF;

  END IF;



  v_partner_id := NULLIF(p_payload->>'partner_id', '')::uuid;

  v_payment_type := lower(trim(COALESCE(p_payload->>'payment_type', '')));

  v_payment_method := lower(trim(COALESCE(p_payload->>'payment_method', 'cash')));

  v_payment_date := COALESCE(NULLIF(p_payload->>'payment_date', '')::timestamptz, NOW());

  v_reference_note := NULLIF(trim(p_payload->>'reference_note'), '');

  v_cash_account_id := NULLIF(p_payload->>'cash_account_id', '')::uuid;

  v_lines := public._payment_lines(p_payload->'lines');

  IF v_lines IS NOT NULL THEN

    SELECT COALESCE(SUM((x->>'amount')::numeric), 0) INTO v_amount FROM jsonb_array_elements(v_lines) x;

  ELSE

    v_amount := COALESCE(NULLIF(p_payload->>'amount', '')::numeric, 0);

  END IF;



  IF v_partner_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tərəfdaş seçilməlidir';

  END IF;

  IF v_amount <= 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';

  END IF;

  IF v_payment_type NOT IN ('in', 'out') THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'payment_type «in» və ya «out» olmalıdır';

  END IF;

  IF v_lines IS NULL AND v_payment_method NOT IN ('cash', 'bank') THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'payment_method «cash» və ya «bank» olmalıdır';

  END IF;



  PERFORM id FROM public.partners WHERE id = v_partner_id AND is_deleted = FALSE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';

  END IF;



  v_tx_type := CASE WHEN v_payment_type = 'in' THEN 'Mədaxil' ELSE 'Məxaric' END;

  v_category := CASE WHEN v_payment_type = 'in' THEN 'Tərəfdaşdan mədaxil' ELSE 'Tərəfdaşa məxaric' END;



  -- Several accounts: one payments row and one transaction per account, one journal entry.

  IF v_lines IS NOT NULL THEN

    v_memo := COALESCE(v_reference_note, 'Tərəfdaş ödənişi');

    PERFORM public.use_document_date((v_payment_date AT TIME ZONE 'Asia/Baku')::date);

    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP

      i := i + 1;

      v_amount := (v_line->>'amount')::numeric;

      v_cash_account_id := (v_line->>'account_id')::uuid;

      v_method := CASE WHEN lower(v_line->>'method') IN ('cash', 'nağd', 'nagd') THEN 'cash' ELSE 'bank' END;

      SELECT balance, name INTO v_balance, v_name FROM public.accounts WHERE id = v_cash_account_id FOR UPDATE;

      IF v_payment_type = 'out' AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN

        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'insufficient_balance: ' || format('Hesab balansı kifayət etmir: %s', v_name);

      END IF;

      INSERT INTO public.payments (payment_date, partner_id, amount, payment_type, payment_method, reference_note, cash_account_id, idempotency_key, created_by)

      VALUES (v_payment_date, v_partner_id, v_amount, v_payment_type, v_method, COALESCE(v_line->>'note', v_reference_note), v_cash_account_id,

              CASE WHEN v_idempotency IS NULL THEN NULL WHEN i = 1 THEN v_idempotency ELSE v_idempotency || ':' || i::text END, auth.uid())

      RETURNING id INTO v_payment_id;

      v_payment_ids := v_payment_ids || v_payment_id;

      INSERT INTO public.transactions (account_id, amount, type, unified_type, category, notes, description, transaction_date, created_at,

                                       reference_type, reference_id, source_type, source_id)

      VALUES (v_cash_account_id, v_amount, v_tx_type, CASE WHEN v_payment_type = 'in' THEN 'INCOME' ELSE 'EXPENSE' END, v_category,

              COALESCE(v_line->>'note', v_reference_note, v_category), COALESCE(v_line->>'note', v_reference_note, v_category),

              v_payment_date, NOW(), 'partner_payment', v_payment_id, 'partner_payment', v_payment_id)

      RETURNING id INTO v_tx_id;

      v_tx_ids := v_tx_ids || v_tx_id;

      UPDATE public.payments SET transaction_id = v_tx_id WHERE id = v_payment_id;

      UPDATE public.accounts SET balance = COALESCE(v_balance, 0) + CASE WHEN v_payment_type = 'in' THEN v_amount ELSE -v_amount END

      WHERE id = v_cash_account_id;

      v_jl := v_jl || jsonb_build_array(jsonb_build_object(

        -- GL-1: each line on its account's own ledger (the method only without one).

        'account_code', public.gl_coa_for_cash_account(v_cash_account_id, v_method),

        'debit', CASE WHEN v_payment_type = 'in' THEN v_amount ELSE 0 END,

        'credit', CASE WHEN v_payment_type = 'in' THEN 0 ELSE v_amount END,

        'cash_account_id', v_cash_account_id,

        'line_memo', COALESCE(v_line->>'note', v_memo) || ' — ' || (v_line->>'method')));

    END LOOP;

    SELECT COALESCE(SUM((x->>'amount')::numeric), 0) INTO v_amount FROM jsonb_array_elements(v_lines) x;

    v_jl := jsonb_build_array(jsonb_build_object(

      'account_code', CASE WHEN v_payment_type = 'in' THEN public.gl_account_code_for_role('ar_customers') ELSE public.gl_account_code_for_role('ap_suppliers') END,

      'debit', CASE WHEN v_payment_type = 'in' THEN 0 ELSE v_amount END,

      'credit', CASE WHEN v_payment_type = 'in' THEN v_amount ELSE 0 END,

      'partner_type', 'partner',

      'partner_id', v_partner_id,

      'line_memo', CASE WHEN v_payment_type = 'in' THEN 'Alacaq azaldılması — ' ELSE 'Öhdəlik azaldılması — ' END || v_memo)) || v_jl;

    v_journal_id := public.create_journal_entry(jsonb_build_object(

      'document_type', CASE WHEN v_payment_type = 'in' THEN 'payment_receipt' ELSE 'payment_disbursement' END,

      'document_id', v_payment_ids[1],

      'source_type', CASE WHEN v_payment_type = 'in' THEN 'payment_receipt' ELSE 'payment_disbursement' END,

      'source_id', v_payment_ids[1],

      'idempotency_key', 'partner_payment:' || v_payment_ids[1]::text,

      'description', v_memo,

      'memo', v_memo,

      'lines', v_jl));

    PERFORM public.use_document_date(NULL);

    UPDATE public.payments SET journal_entry_id = v_journal_id WHERE id = ANY (v_payment_ids);

    UPDATE public.transactions SET journal_entry_id = v_journal_id WHERE id = ANY (v_tx_ids);

    PERFORM public.refresh_partner_linked_balances(v_partner_id);

    RETURN jsonb_build_object(

      'success', true,

      'payment_id', v_payment_ids[1],

      'payment_ids', to_jsonb(v_payment_ids),

      'journal_entry_id', v_journal_id,

      'transaction_id', v_tx_ids[1],

      'transaction_ids', to_jsonb(v_tx_ids)

    );

  END IF;



  -- One account: unchanged.

  IF v_cash_account_id IS NULL THEN

    v_cash_account_id := public.resolve_default_cash_account_id(v_payment_method);

  END IF;

  IF v_cash_account_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı tapılmadı';

  END IF;



  SELECT balance INTO v_balance FROM public.accounts WHERE id = v_cash_account_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'account_not_found: Kassa/bank hesabı tapılmadı';

  END IF;

  IF v_payment_type = 'out' AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'insufficient_balance: Hesab balansı kifayət etmir';

  END IF;



  INSERT INTO public.payments (payment_date, partner_id, amount, payment_type, payment_method, reference_note, cash_account_id, idempotency_key, created_by)

  VALUES (v_payment_date, v_partner_id, v_amount, v_payment_type, v_payment_method, v_reference_note, v_cash_account_id, v_idempotency, auth.uid())

  RETURNING id INTO v_payment_id;



  INSERT INTO public.transactions (account_id, amount, type, unified_type, category, notes, description, transaction_date, created_at,

                                   reference_type, reference_id, source_type, source_id)

  VALUES (v_cash_account_id, v_amount, v_tx_type, CASE WHEN v_payment_type = 'in' THEN 'INCOME' ELSE 'EXPENSE' END, v_category,

          COALESCE(v_reference_note, v_category), COALESCE(v_reference_note, v_category), v_payment_date, NOW(),

          'partner_payment', v_payment_id, 'partner_payment', v_payment_id)

  RETURNING id INTO v_tx_id;



  IF v_payment_type = 'in' THEN

    UPDATE public.accounts SET balance = COALESCE(v_balance, 0) + v_amount WHERE id = v_cash_account_id;

  ELSE

    UPDATE public.accounts SET balance = COALESCE(v_balance, 0) - v_amount WHERE id = v_cash_account_id;

  END IF;



  PERFORM public.use_document_date((v_payment_date AT TIME ZONE 'Asia/Baku')::date);

  v_journal_id := public.post_partner_payment_gl_journal(

    v_payment_id, v_partner_id, v_amount, v_payment_type, v_payment_method, v_cash_account_id, v_reference_note);

  PERFORM public.use_document_date(NULL);



  UPDATE public.payments SET journal_entry_id = v_journal_id, transaction_id = v_tx_id WHERE id = v_payment_id;

  UPDATE public.transactions SET journal_entry_id = v_journal_id WHERE id = v_tx_id;



  PERFORM public.refresh_partner_linked_balances(v_partner_id);



  RETURN jsonb_build_object('success', true, 'payment_id', v_payment_id, 'journal_entry_id', v_journal_id, 'transaction_id', v_tx_id);

END;

$function$;

-- create_product_with_bom_atomic: raise
CREATE OR REPLACE FUNCTION public.create_product_with_bom_atomic(p_product jsonb, p_bom_rows jsonb DEFAULT '[]'::jsonb, p_is_composite boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_product public.products;
  v_row JSONB;
  v_component_id UUID;
  v_quantity NUMERIC;
  v_bom_count INT := 0;
  v_is_service BOOLEAN := COALESCE((p_product->>'is_service')::boolean, false);
BEGIN
  IF p_product IS NULL OR COALESCE(btrim(p_product->>'name'), '') = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'product_name_required: Məhsul adı tələb olunur';
  END IF;

  INSERT INTO public.products (
    code,
    name,
    category,
    subcategory,
    unit,
    buy_price,
    sell_price,
    price_wholesale,
    price_distributor,
    stock,
    min_stock,
    min_stock_level,
    barcode,
    qr_code,
    extra_info,
    category_id,
    is_dimensional,
    is_service,
    is_composite,
    base_length,
    base_width
  )
  VALUES (
    COALESCE(
      NULLIF(btrim(p_product->>'code'), ''),
      'PRD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
    ),
    btrim(p_product->>'name'),
    COALESCE(NULLIF(btrim(p_product->>'category'), ''), 'Ümumi'),
    NULLIF(btrim(p_product->>'subcategory'), ''),
    COALESCE(NULLIF(btrim(p_product->>'unit'), ''), 'Ədəd'),
    COALESCE((p_product->>'buy_price')::numeric, 0),
    COALESCE((p_product->>'sell_price')::numeric, 0),
    NULLIF(p_product->>'price_wholesale', '')::numeric,
    NULLIF(p_product->>'price_distributor', '')::numeric,
    CASE WHEN v_is_service THEN 0 ELSE COALESCE((p_product->>'stock')::numeric, 0) END,
    CASE WHEN v_is_service THEN 0 ELSE COALESCE((p_product->>'min_stock')::numeric, 0) END,
    CASE
      WHEN v_is_service THEN 0
      ELSE COALESCE(
        (p_product->>'min_stock_level')::numeric,
        (p_product->>'min_stock')::numeric,
        0
      )
    END,
    NULLIF(btrim(p_product->>'barcode'), ''),
    NULLIF(btrim(p_product->>'qr_code'), ''),
    NULLIF(btrim(p_product->>'extra_info'), ''),
    NULLIF(p_product->>'category_id', '')::uuid,
    COALESCE((p_product->>'is_dimensional')::boolean, false),
    v_is_service,
    CASE WHEN v_is_service THEN false ELSE COALESCE(p_is_composite, false) END,
    NULLIF(p_product->>'base_length', '')::numeric,
    NULLIF(p_product->>'base_width', '')::numeric
  )
  RETURNING * INTO v_product;

  IF p_is_composite AND NOT v_is_service THEN
    FOR v_row IN
      SELECT value FROM jsonb_array_elements(COALESCE(p_bom_rows, '[]'::jsonb))
    LOOP
      v_component_id := NULLIF(v_row->>'component_product_id', '')::uuid;
      v_quantity := COALESCE((v_row->>'quantity')::numeric, 0);

      IF v_component_id IS NULL OR v_quantity <= 0 THEN
        CONTINUE;
      END IF;

      IF v_component_id = v_product.id THEN
        DELETE FROM public.products WHERE id = v_product.id;
        RAISE EXCEPTION USING ERRCODE = '22023',
                MESSAGE = 'bom_self_reference: Komplekt komponenti öz məhsuluna bərabər ola bilməz';
      END IF;

      INSERT INTO public.product_bom (parent_product_id, component_product_id, quantity)
      VALUES (v_product.id, v_component_id, v_quantity);

      v_bom_count := v_bom_count + 1;
    END LOOP;

    IF v_bom_count = 0 THEN
      DELETE FROM public.products WHERE id = v_product.id;
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'bom_rows_required: Komplekt üçün ən azı bir komponent tələb olunur';
    END IF;
  END IF;

  RETURN to_jsonb(v_product);
END;
$function$;

-- create_production_expense_atomic: today
DO $fix2$
BEGIN
  -- Only where the module is installed (expenses, production_expenses, production_orders).
  IF to_regprocedure('public.create_production_expense_atomic(uuid,text,text,text,numeric,date,uuid,text,text,text)') IS NULL
     OR to_regclass('public.expenses') IS NULL
     OR to_regclass('public.production_expenses') IS NULL
     OR to_regclass('public.production_orders') IS NULL THEN
    RAISE NOTICE 'FIX-2: create_production_expense_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.create_production_expense_atomic(p_production_order_id uuid, p_code text, p_category text, p_description text, p_amount numeric, p_expense_date date, p_account_id uuid, p_account_name text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_actor_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tx_id UUID;
  v_finance_expense_id UUID;
  v_production_expense_id UUID;
  v_memo TEXT;
  v_category_id UUID;
BEGIN
  IF NOT public.user_has_permission('can_manage_production') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'İcazəniz yoxdur';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
  END IF;
  IF p_category NOT IN ('transport', 'delivery', 'installation', 'tools', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Xərc kateqoriyası keçərli deyil';
  END IF;
  IF p_account_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı seçilməlidir';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.production_orders WHERE id = p_production_order_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'İstehsal sifarişi tapılmadı';
  END IF;

  v_memo := COALESCE(
    NULLIF(trim(p_notes), ''),
    format('İstehsalat: %s', trim(p_description))
  );

  v_tx_id := public.post_cash_transaction(
    p_account_id,
    'Məxaric',
    p_amount,
    'Digər',
    v_memo,
    p_production_order_id,
    'production_expense',
    p_production_order_id
  );

  INSERT INTO public.expenses (code, category, amount, account_id, production_order_id, notes)
  VALUES (
    trim(p_code),
    'Digər',
    p_amount,
    p_account_id,
    p_production_order_id,
    NULLIF(trim(p_notes), '')
  )
  RETURNING id INTO v_finance_expense_id;

  INSERT INTO public.production_expenses (
    production_order_id, category, description, amount, expense_date,
    account_id, account_name, finance_expense_id, finance_transaction_id,
    is_posted_to_finance, notes, created_by, created_by_name
  )
  VALUES (
    p_production_order_id, p_category, trim(p_description), p_amount,
    COALESCE(p_expense_date, public.document_today()), p_account_id, NULLIF(trim(p_account_name), ''),
    v_finance_expense_id, v_tx_id, true, NULLIF(trim(p_notes), ''), auth.uid(),
    NULLIF(trim(p_actor_name), '')
  )
  RETURNING id INTO v_production_expense_id;

  v_category_id := public.resolve_financial_category_id(COALESCE(p_category, 'İstehsalat xərci'), 'EXPENSE');

  UPDATE public.transactions
  SET
    unified_type = 'EXPENSE',
    category_id = v_category_id,
    reference_type = 'production_expense',
    reference_id = v_production_expense_id,
    source_type = 'production_expense',
    source_id = v_production_expense_id,
    production_order_id = p_production_order_id,
    description = v_memo
  WHERE id = v_tx_id;

  RETURN v_production_expense_id;
END;
$function$
$def$;
END $fix2$;

-- create_production_warehouse_slip: raise
DO $fix2$
BEGIN
  -- Only where the module is installed (production_orders).
  IF to_regprocedure('public.create_production_warehouse_slip(uuid,text,uuid,text,jsonb,text)') IS NULL
     OR to_regclass('public.production_orders') IS NULL THEN
    RAISE NOTICE 'FIX-2: create_production_warehouse_slip not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.create_production_warehouse_slip(p_order_id uuid, p_slip_type text, p_warehouse_id uuid, p_warehouse_name text, p_items jsonb, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_order_no TEXT;

  v_slip_id UUID;

  v_prefix TEXT;

  v_slip_number TEXT;

BEGIN

  IF p_order_id IS NULL THEN

    RETURN NULL;

  END IF;



  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN

    RETURN NULL;

  END IF;



  IF p_slip_type NOT IN ('inbound', 'outbound') THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_slip_type: Anbar qaimə tipi inbound və ya outbound olmalıdır';

  END IF;



  SELECT order_no INTO v_order_no

  FROM public.production_orders

  WHERE id = p_order_id;



  v_prefix := CASE WHEN p_slip_type = 'inbound' THEN 'IN' ELSE 'OUT' END;

  v_slip_number := 'WS-' || v_prefix || '-' || to_char(CURRENT_DATE, 'YYYY') || '-' || floor(10000 + random() * 90000)::int;



  INSERT INTO public.warehouse_slips (

    slip_number,

    type,

    status,

    source_document_id,

    source_document_no,

    source_type,

    warehouse_id,

    warehouse_name,

    items,

    notes,

    created_by,

    approved_by,

    approved_at

  )

  VALUES (

    v_slip_number,

    p_slip_type::public.slip_type,

    'approved',

    p_order_id,

    COALESCE(v_order_no, p_order_id::text),

    'production',

    p_warehouse_id,

    p_warehouse_name,

    p_items,

    p_notes,

    auth.uid(),

    auth.uid(),

    NOW()

  )

  RETURNING id INTO v_slip_id;



  RETURN v_slip_id;

END;

$function$
$def$;
END $fix2$;

-- fifo_deplete_product: raise
CREATE OR REPLACE FUNCTION public.fifo_deplete_product(p_product_id uuid, p_quantity numeric, p_sale_id uuid, p_sale_item_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_remaining NUMERIC := COALESCE(p_quantity, 0);
  v_batch RECORD;
  v_take NUMERIC;
  v_line_cogs NUMERIC := 0;
  v_fallback_cost NUMERIC := 0;
BEGIN
  IF p_product_id IS NULL OR v_remaining <= 0 THEN
    RETURN 0;
  END IF;

  FOR v_batch IN
    SELECT id, remaining_qty, unit_cost
    FROM public.inventory_batches
    WHERE product_id = p_product_id
      AND remaining_qty > 0
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0.0001;

    v_take := LEAST(v_remaining, v_batch.remaining_qty);

    UPDATE public.inventory_batches
    SET remaining_qty = remaining_qty - v_take
    WHERE id = v_batch.id;

    INSERT INTO public.inventory_batch_consumptions (
      sale_id,
      sale_item_id,
      batch_id,
      product_id,
      quantity,
      unit_cost,
      cogs_amount
    )
    VALUES (
      p_sale_id,
      p_sale_item_id,
      v_batch.id,
      p_product_id,
      v_take,
      v_batch.unit_cost,
      ROUND(v_take * v_batch.unit_cost, 2)
    );

    v_line_cogs := v_line_cogs + ROUND(v_take * v_batch.unit_cost, 2);
    v_remaining := v_remaining - v_take;
  END LOOP;

  IF v_remaining > 0.0001 THEN
    SELECT COALESCE(buy_price, 0) INTO v_fallback_cost
    FROM public.products
    WHERE id = p_product_id;

    IF COALESCE(v_fallback_cost, 0) <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'insufficient_fifo_batches: ' || format(
                'FIFO batch stoku kifayət etmir (məhsul %s, qalıq miqdar %s)',
                p_product_id,
                trim(to_char(v_remaining, 'FM999999990.00'))
              );
    END IF;

    INSERT INTO public.inventory_batch_consumptions (
      sale_id,
      sale_item_id,
      batch_id,
      product_id,
      quantity,
      unit_cost,
      cogs_amount
    )
    VALUES (
      p_sale_id,
      p_sale_item_id,
      NULL,
      p_product_id,
      v_remaining,
      v_fallback_cost,
      ROUND(v_remaining * v_fallback_cost, 2)
    );

    v_line_cogs := v_line_cogs + ROUND(v_remaining * v_fallback_cost, 2);
  END IF;

  RETURN ROUND(v_line_cogs, 2);
END;
$function$;

-- get_partner_reconciliation_act: raise
CREATE OR REPLACE FUNCTION public.get_partner_reconciliation_act(p_partner_id uuid, p_start_date date, p_end_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner RECORD;
  v_customer_id UUID;
  v_supplier_id UUID;
  v_initial_balance NUMERIC := 0;
  v_closing_balance NUMERIC := 0;
  v_lines JSONB;
BEGIN
  SELECT id, name, full_name, company_name, customer_id, supplier_id
  INTO v_partner
  FROM public.partners
  WHERE id = p_partner_id AND is_deleted = FALSE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';
  END IF;

  v_customer_id := v_partner.customer_id;
  v_supplier_id := v_partner.supplier_id;

  SELECT COALESCE(SUM(our_debit - our_credit), 0)
  INTO v_initial_balance
  FROM (
    SELECT ROUND(COALESCE(s.total_amount, 0), 2) AS our_debit, 0::numeric AS our_credit
    FROM public.sales s
    WHERE (
      s.partner_id = p_partner_id
      OR (v_customer_id IS NOT NULL AND s.customer_id = v_customer_id)
    )
      AND COALESCE(s.doc_date, (s.created_at AT TIME ZONE 'UTC')::date) < p_start_date
      AND COALESCE(s.status, '') NOT IN ('void', 'cancelled', 'deleted')

    UNION ALL

    SELECT 0::numeric, ROUND(COALESCE(p.total_amount, 0), 2)
    FROM public.purchases p
    WHERE (
      p.partner_id = p_partner_id
      OR (v_supplier_id IS NOT NULL AND p.supplier_id = v_supplier_id)
    )
      AND COALESCE(p.doc_date, (p.created_at AT TIME ZONE 'UTC')::date) < p_start_date
      AND COALESCE(p.status, '') NOT IN ('void', 'cancelled', 'deleted')

    UNION ALL

    SELECT
      CASE WHEN pay.payment_type = 'out' THEN ROUND(pay.amount, 2) ELSE 0 END,
      CASE WHEN pay.payment_type = 'in' THEN ROUND(pay.amount, 2) ELSE 0 END
    FROM public.payments pay
    WHERE pay.partner_id = p_partner_id
      AND (pay.payment_date AT TIME ZONE 'UTC')::date < p_start_date
  ) opening_docs;

  v_initial_balance := ROUND(v_initial_balance, 2);

  WITH doc_lines AS (
    SELECT
      COALESCE(s.doc_date, (s.created_at AT TIME ZONE 'UTC')::date) AS entry_date,
      COALESCE(s.doc_no, s.id::text) AS document_no,
      'invoice'::text AS document_type,
      ROUND(COALESCE(s.total_amount, 0), 2) AS our_debit,
      0::numeric AS our_credit,
      1 AS sort_order
    FROM public.sales s
    WHERE (
      s.partner_id = p_partner_id
      OR (v_customer_id IS NOT NULL AND s.customer_id = v_customer_id)
    )
      AND COALESCE(s.doc_date, (s.created_at AT TIME ZONE 'UTC')::date) BETWEEN p_start_date AND p_end_date
      AND COALESCE(s.status, '') NOT IN ('void', 'cancelled', 'deleted')

    UNION ALL

    SELECT
      COALESCE(p.doc_date, (p.created_at AT TIME ZONE 'UTC')::date),
      COALESCE(p.invoice_number, p.id::text),
      'bill'::text,
      0::numeric,
      ROUND(COALESCE(p.total_amount, 0), 2),
      2
    FROM public.purchases p
    WHERE (
      p.partner_id = p_partner_id
      OR (v_supplier_id IS NOT NULL AND p.supplier_id = v_supplier_id)
    )
      AND COALESCE(p.doc_date, (p.created_at AT TIME ZONE 'UTC')::date) BETWEEN p_start_date AND p_end_date
      AND COALESCE(p.status, '') NOT IN ('void', 'cancelled', 'deleted')

    UNION ALL

    SELECT
      (pay.payment_date AT TIME ZONE 'UTC')::date,
      COALESCE(NULLIF(trim(pay.reference_note), ''), pay.id::text),
      CASE WHEN pay.payment_type = 'in' THEN 'payment_receipt' ELSE 'payment_disbursement' END,
      CASE WHEN pay.payment_type = 'out' THEN ROUND(pay.amount, 2) ELSE 0 END,
      CASE WHEN pay.payment_type = 'in' THEN ROUND(pay.amount, 2) ELSE 0 END,
      3
    FROM public.payments pay
    WHERE pay.partner_id = p_partner_id
      AND (pay.payment_date AT TIME ZONE 'UTC')::date BETWEEN p_start_date AND p_end_date
  ),
  ordered AS (
    SELECT
      entry_date,
      document_no,
      document_type,
      our_debit,
      our_credit,
      SUM(our_debit - our_credit) OVER (
        ORDER BY entry_date, sort_order, document_no
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS period_delta
    FROM doc_lines
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'entry_date', entry_date,
        'document_no', document_no,
        'document_type', document_type,
        'our_debit', our_debit,
        'our_credit', our_credit,
        'running_balance', ROUND(v_initial_balance + period_delta, 2)
      )
      ORDER BY entry_date, document_no
    ),
    '[]'::jsonb
  )
  INTO v_lines
  FROM ordered;

  v_closing_balance := ROUND(
    v_initial_balance + COALESCE((
      SELECT SUM(our_debit - our_credit) FROM (
        SELECT ROUND(COALESCE(s.total_amount, 0), 2) AS our_debit, 0::numeric AS our_credit
        FROM public.sales s
        WHERE (
          s.partner_id = p_partner_id
          OR (v_customer_id IS NOT NULL AND s.customer_id = v_customer_id)
        )
          AND COALESCE(s.doc_date, (s.created_at AT TIME ZONE 'UTC')::date) BETWEEN p_start_date AND p_end_date
          AND COALESCE(s.status, '') NOT IN ('void', 'cancelled', 'deleted')
        UNION ALL
        SELECT 0::numeric, ROUND(COALESCE(p.total_amount, 0), 2)
        FROM public.purchases p
        WHERE (
          p.partner_id = p_partner_id
          OR (v_supplier_id IS NOT NULL AND p.supplier_id = v_supplier_id)
        )
          AND COALESCE(p.doc_date, (p.created_at AT TIME ZONE 'UTC')::date) BETWEEN p_start_date AND p_end_date
          AND COALESCE(p.status, '') NOT IN ('void', 'cancelled', 'deleted')
        UNION ALL
        SELECT
          CASE WHEN pay.payment_type = 'out' THEN ROUND(pay.amount, 2) ELSE 0 END,
          CASE WHEN pay.payment_type = 'in' THEN ROUND(pay.amount, 2) ELSE 0 END
        FROM public.payments pay
        WHERE pay.partner_id = p_partner_id
          AND (pay.payment_date AT TIME ZONE 'UTC')::date BETWEEN p_start_date AND p_end_date
      ) t
    ), 0),
    2
  );

  RETURN jsonb_build_object(
    'partner_id', p_partner_id,
    'partner_name', COALESCE(v_partner.full_name, v_partner.company_name, v_partner.name),
    'start_date', p_start_date,
    'end_date', p_end_date,
    'initial_balance', v_initial_balance,
    'closing_balance', v_closing_balance,
    'lines', v_lines
  );
END;
$function$;

-- guard_journal_entry_period: today
CREATE OR REPLACE FUNCTION public.guard_journal_entry_period()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_date DATE;
BEGIN
  v_date := COALESCE(
    (CASE WHEN TG_OP = 'DELETE' THEN OLD.entry_date ELSE NEW.entry_date END),
    (CASE WHEN TG_OP = 'DELETE' THEN OLD.date::date ELSE NEW.date::date END),
    public.document_today()
  );
  PERFORM public.assert_accounting_period_open(v_date);
  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- invoice_amend_in_progress: amend
CREATE OR REPLACE FUNCTION public.invoice_amend_in_progress()
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$

  SELECT COALESCE(current_setting('app.invoice_amend', true) = 'on', false);

$function$;

-- journal_entry_date: today
CREATE OR REPLACE FUNCTION public.journal_entry_date(je journal_entries)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT COALESCE(je.entry_date, (je.date AT TIME ZONE 'Asia/Baku')::date);
$function$;

-- merge_partners: raise
CREATE OR REPLACE FUNCTION public.merge_partners(p_source_partner_id uuid, p_target_partner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_source partners%ROWTYPE;
  v_target partners%ROWTYPE;
  v_sales_moved INT := 0;
  v_purchases_moved INT := 0;
BEGIN
  IF p_source_partner_id IS NULL OR p_target_partner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'partner_ids_required: Hər iki tərəfdaş seçilməlidir';
  END IF;

  IF p_source_partner_id = p_target_partner_id THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'same_partner: Eyni tərəfdaş seçilə bilməz';
  END IF;

  SELECT * INTO v_source FROM partners WHERE id = p_source_partner_id AND is_deleted = FALSE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'source_not_found: Mənbə tərəfdaş tapılmadı';
  END IF;

  SELECT * INTO v_target FROM partners WHERE id = p_target_partner_id AND is_deleted = FALSE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'target_not_found: Hədəf tərəfdaş tapılmadı';
  END IF;

  UPDATE sales
  SET partner_id = p_target_partner_id
  WHERE partner_id = p_source_partner_id;
  GET DIAGNOSTICS v_sales_moved = ROW_COUNT;

  IF v_source.customer_id IS NOT NULL THEN
    UPDATE sales
    SET partner_id = p_target_partner_id
    WHERE partner_id IS NULL
      AND customer_id = v_source.customer_id;
    v_sales_moved := v_sales_moved + ROW_COUNT;
  END IF;

  UPDATE purchases
  SET partner_id = p_target_partner_id
  WHERE partner_id = p_source_partner_id;
  GET DIAGNOSTICS v_purchases_moved = ROW_COUNT;

  IF v_source.supplier_id IS NOT NULL THEN
    UPDATE purchases
    SET partner_id = p_target_partner_id
    WHERE partner_id IS NULL
      AND supplier_id = v_source.supplier_id;
    v_purchases_moved := v_purchases_moved + ROW_COUNT;
  END IF;

  UPDATE partners
  SET
    is_customer = (v_target.is_customer OR v_source.is_customer),
    is_supplier = (v_target.is_supplier OR v_source.is_supplier),
    customer_id = COALESCE(v_target.customer_id, v_source.customer_id),
    supplier_id = COALESCE(v_target.supplier_id, v_source.supplier_id),
    email = COALESCE(NULLIF(trim(v_target.email), ''), NULLIF(trim(v_source.email), '')),
    bank_name = COALESCE(NULLIF(trim(v_target.bank_name), ''), NULLIF(trim(v_source.bank_name), '')),
    iban = COALESCE(NULLIF(trim(v_target.iban), ''), NULLIF(trim(v_source.iban), '')),
    credit_limit = GREATEST(COALESCE(v_target.credit_limit, 0), COALESCE(v_source.credit_limit, 0)),
    voen = COALESCE(NULLIF(trim(v_target.voen), ''), NULLIF(trim(v_source.voen), ''))
  WHERE id = p_target_partner_id;

  UPDATE partners
  SET
    is_deleted = TRUE,
    deleted_at = NOW()
  WHERE id = p_source_partner_id;

  RETURN jsonb_build_object(
    'target_partner_id', p_target_partner_id,
    'source_partner_id', p_source_partner_id,
    'sales_moved', v_sales_moved,
    'purchases_moved', v_purchases_moved
  );
END;
$function$;

-- merge_stock_demand: raise
CREATE OR REPLACE FUNCTION public.merge_stock_demand(p_demand jsonb, p_product_id uuid, p_quantity numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_composite BOOLEAN := false;
  v_bom RECORD;
  v_key TEXT;
  v_component_qty NUMERIC;
  v_result JSONB := COALESCE(p_demand, '{}'::jsonb);
BEGIN
  IF p_product_id IS NULL OR COALESCE(p_quantity, 0) <= 0 THEN
    RETURN v_result;
  END IF;

  SELECT COALESCE(is_composite, false)
  INTO v_is_composite
  FROM public.products
  WHERE id = p_product_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'product_not_found: ' || format('Məhsul tapılmadı: %s', p_product_id);
  END IF;

  IF v_is_composite THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.product_bom WHERE parent_product_id = p_product_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'composite_bom_missing: ' || format('Komplekt məhsul üçün BOM təyin edilməyib: %s', p_product_id);
    END IF;

    FOR v_bom IN
      SELECT component_product_id, quantity
      FROM public.product_bom
      WHERE parent_product_id = p_product_id
    LOOP
      v_key := v_bom.component_product_id::text;
      v_component_qty := COALESCE(p_quantity, 0) * COALESCE(v_bom.quantity, 1);
      v_result := jsonb_set(
        v_result,
        ARRAY[v_key],
        to_jsonb(COALESCE((v_result->>v_key)::numeric, 0) + v_component_qty),
        true
      );
    END LOOP;
  ELSE
    v_key := p_product_id::text;
    v_result := jsonb_set(
      v_result,
      ARRAY[v_key],
      to_jsonb(COALESCE((v_result->>v_key)::numeric, 0) + COALESCE(p_quantity, 0)),
      true
    );
  END IF;

  RETURN v_result;
END;
$function$;

-- next_sales_doc_no: raise
CREATE OR REPLACE FUNCTION public.next_sales_doc_no(p_prefix text DEFAULT 'SS'::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_year INT := EXTRACT(YEAR FROM CURRENT_DATE)::INT;
  v_no INT;
  v_prefix TEXT := COALESCE(NULLIF(trim(p_prefix), ''), 'SS');
  v_doc TEXT;
  v_attempts INT := 0;
BEGIN
  LOOP
    INSERT INTO public.document_number_counters (doc_type, year, last_no)
    VALUES ('sales_invoice', v_year, 1)
    ON CONFLICT (doc_type, year)
    DO UPDATE SET last_no = public.document_number_counters.last_no + 1
    RETURNING last_no INTO v_no;

    v_doc := v_prefix || '-' || v_year::TEXT || '-' || lpad(v_no::TEXT, 5, '0');

    EXIT WHEN NOT EXISTS (
      SELECT 1
      FROM public.sales s
      WHERE s.doc_no = v_doc
         OR s.invoice_number = v_doc
    );

    v_attempts := v_attempts + 1;
    IF v_attempts > 10000 THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001',
              MESSAGE = 'doc_no_exhausted: Satış sənəd nömrəsi yaradıla bilmədi';
    END IF;
  END LOOP;

  RETURN v_doc;
END;
$function$;

-- pay_employee_advance_atomic: today
DO $fix2$
BEGIN
  -- Only where the module is installed (employee_advances).
  IF to_regprocedure('public.pay_employee_advance_atomic(uuid,numeric,uuid,text,date,uuid)') IS NULL
     OR to_regclass('public.employee_advances') IS NULL THEN
    RAISE NOTICE 'FIX-2: pay_employee_advance_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.pay_employee_advance_atomic(p_employee_id uuid, p_amount numeric, p_account_id uuid, p_description text DEFAULT NULL::text, p_request_date date DEFAULT public.document_today(), p_created_by uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance NUMERIC;
  v_employee_name TEXT;
  v_advance_id UUID;
  v_tx_id UUID;
  v_category_id UUID;
  v_desc TEXT;
BEGIN
  IF NOT public.require_permission('can_manage_hr') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount' USING ERRCODE = '22023';
  END IF;

  SELECT full_name INTO v_employee_name
    FROM public.employees
   WHERE id = p_employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM public.reconcile_account_balance_atomic(p_account_id);

  SELECT balance INTO v_balance
    FROM public.accounts
   WHERE id = p_account_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_balance, 0) < p_amount THEN
    RAISE EXCEPTION 'insufficient_balance' USING ERRCODE = '22023';
  END IF;

  v_desc := COALESCE(
    NULLIF(trim(p_description), ''),
    format('Avans: %s', v_employee_name)
  );

  v_tx_id := public.post_cash_transaction(
    p_account_id,
    'Məxaric',
    p_amount,
    'Əmək Haqqı',
    v_desc,
    NULL,
    'employee_advance',
    NULL
  );

  v_category_id := public.resolve_financial_category_id('Maaş', 'EXPENSE');

  UPDATE public.transactions
     SET unified_type = 'EXPENSE',
         category_id = v_category_id,
         reference_type = 'employee_advance',
         description = v_desc,
         transaction_date = COALESCE(transaction_date, created_at, NOW()),
         created_by = p_created_by
   WHERE id = v_tx_id;

  INSERT INTO public.employee_advances (
    employee_id,
    amount,
    request_date,
    status,
    account_id,
    transaction_id,
    description
  )
  VALUES (
    p_employee_id,
    p_amount,
    COALESCE(p_request_date, public.document_today()),
    'PAID',
    p_account_id,
    v_tx_id,
    NULLIF(trim(p_description), '')
  )
  RETURNING id INTO v_advance_id;

  UPDATE public.transactions
     SET reference_id = v_advance_id
   WHERE id = v_tx_id;

  RETURN v_advance_id;
END;
$function$
$def$;
END $fix2$;

-- post_inventory_writeoff: today
DO $fix2$
BEGIN
  -- Only where the module is installed (inventory_writeoffs).
  IF to_regprocedure('public.post_inventory_writeoff(jsonb)') IS NULL
     OR to_regclass('public.inventory_writeoffs') IS NULL THEN
    RAISE NOTICE 'FIX-2: post_inventory_writeoff not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_inventory_writeoff(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

  DECLARE

    v_items JSONB;

    v_id UUID;

    v_wh UUID;

  BEGIN

    IF NOT public.require_permission('can_writeoff_inventory') THEN

      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Silinmə üçün icazəniz yoxdur';

    END IF;

    v_items := public._inventory_writeoff_lines(p_payload);

    v_wh := (p_payload->>'warehouse_id')::uuid;



    INSERT INTO public.inventory_writeoffs (document_number, writeoff_date, warehouse_id, checker_name, items, notes)

    VALUES (

      p_payload->>'document_number',

      COALESCE(NULLIF(p_payload->>'writeoff_date', '')::date, public.document_today()),

      v_wh,

      COALESCE(trim(p_payload->>'checker_name'), ''),

      v_items,

      NULLIF(trim(COALESCE(p_payload->>'notes', '')), '')

    )

    RETURNING id INTO v_id;



    PERFORM public._inventory_writeoff_apply(v_id, p_payload->>'document_number', v_wh, v_items);

    RETURN jsonb_build_object('success', true, 'id', v_id);

  END;

  $function$
$def$;
END $fix2$;

-- post_sales_invoice_draft: raise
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

        'quantity', quantity,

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

-- process_invoice_payment_event: raise, today
CREATE OR REPLACE FUNCTION public.process_invoice_payment_event(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_idempotency TEXT;

  v_cached JSONB;

  v_document_type TEXT;

  v_document_id UUID;

  v_amount NUMERIC;

  v_account_id UUID;

  v_method TEXT;

  v_notes TEXT;

  v_payment_id TEXT;

  v_total_amount NUMERIC;

  v_paid_amount NUMERIC;

  v_remaining NUMERIC;

  v_debt_amount NUMERIC;

  v_new_paid NUMERIC;

  v_new_remaining NUMERIC;

  v_new_debt NUMERIC;

  v_customer_id UUID;

  v_supplier_id UUID;

  v_doc_label TEXT;

  v_payments JSONB;

  v_new_payment JSONB;

  v_status TEXT;

  v_tx_id UUID;

  v_journal_id UUID;

  v_event_id UUID;

  v_result JSONB;

  v_event_type TEXT;

  v_source_table TEXT;

  v_payment_date DATE;

  v_doc_date DATE;

  v_lines JSONB;

  v_line JSONB;

  v_posted JSONB;

  i INT := 0;

BEGIN

  IF p_payload IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_payload: Ödəniş event payload göndərilməyib';

  END IF;



  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');

  IF v_idempotency IS NOT NULL THEN

    v_cached := public.find_erp_event_by_idempotency(v_idempotency);

    IF v_cached IS NOT NULL THEN

      RETURN v_cached->'result';

    END IF;

  END IF;



  v_document_type := lower(trim(COALESCE(p_payload->>'document_type', '')));

  v_document_id := NULLIF(p_payload->>'document_id', '')::uuid;

  v_lines := public._payment_lines(p_payload->'lines');

  IF v_lines IS NOT NULL THEN

    SELECT COALESCE(SUM((x->>'amount')::numeric), 0) INTO v_amount FROM jsonb_array_elements(v_lines) x;

    v_account_id := (v_lines->0->>'account_id')::uuid;

    v_method := CASE WHEN jsonb_array_length(v_lines) = 1 THEN v_lines->0->>'method' ELSE 'Bir neçə hesab' END;

  ELSE

    v_amount := COALESCE(NULLIF(p_payload->>'amount', '')::numeric, 0);

    v_account_id := NULLIF(p_payload->>'account_id', '')::uuid;

    v_method := COALESCE(NULLIF(trim(p_payload->>'method'), ''), 'Ödəniş');

  END IF;

  v_notes := NULLIF(trim(p_payload->>'notes'), '');

  v_payment_id := COALESCE(NULLIF(trim(p_payload->>'payment_id'), ''), gen_random_uuid()::text);

  -- Optional payment date (YYYY-MM-DD). The customer may have paid days earlier.

  v_payment_date := COALESCE(NULLIF(trim(p_payload->>'payment_date'), '')::date, public.document_today());



  IF v_payment_date > public.document_today() + 1 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş tarixi gələcəkdə ola bilməz';

  END IF;



  IF v_document_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'document_required: Sənəd identifikatoru tələb olunur';

  END IF;



  IF v_amount <= 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_amount: Məbləğ sıfırdan böyük olmalıdır';

  END IF;



  IF v_account_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'account_required: Kassa/bank hesabı seçilməlidir';

  END IF;



  PERFORM id FROM accounts WHERE id = v_account_id;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'account_not_found: Seçilmiş kassa/bank hesabı tapılmadı';

  END IF;



  IF v_document_type = 'sale' THEN

    IF NOT (

      public.require_permission('can_edit_sales')

      OR public.require_permission('can_create_invoice')

      OR public.require_permission('can_manage_finance')

    ) THEN

      RAISE EXCEPTION USING ERRCODE = '42501',

              MESSAGE = 'forbidden: Satış ödənişi üçün icazəniz yoxdur';

    END IF;



    SELECT total_amount, paid_amount, remaining_balance, customer_id, doc_no, payments, doc_date

    INTO v_total_amount, v_paid_amount, v_remaining, v_customer_id, v_doc_label, v_payments, v_doc_date

    FROM sales

    WHERE id = v_document_id

    FOR UPDATE;



    IF NOT FOUND THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002',

              MESSAGE = 'sale_not_found: Satış fakturası tapılmadı';

    END IF;



    PERFORM public.assert_payment_not_before_document(v_payment_date, v_doc_date);



    v_total_amount := COALESCE(v_total_amount, 0);

    v_paid_amount := COALESCE(v_paid_amount, 0);

    v_remaining := GREATEST(COALESCE(v_remaining, v_total_amount - v_paid_amount), 0);



    IF v_amount > v_remaining + 0.0001 THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'overpayment: ' || format('Qalan borc: %s AZN', trim(to_char(v_remaining, 'FM999999990.00')));

    END IF;



    v_new_paid := v_paid_amount + v_amount;

    v_new_remaining := GREATEST(v_total_amount - v_new_paid, 0);



    IF v_lines IS NULL THEN

      v_payments := COALESCE(v_payments, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(

        'id', v_payment_id, 'account_id', v_account_id::text, 'method', v_method, 'amount', v_amount, 'date', v_payment_date::text));

    ELSE

      -- One entry per account in the invoice's payment list; the same payment id prefix.

      FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP

        i := i + 1;

        v_payments := COALESCE(v_payments, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(

          'id', v_payment_id || CASE WHEN i > 1 THEN '-' || i::text ELSE '' END, 'payment_group', v_payment_id,

          'account_id', v_line->>'account_id', 'method', v_line->>'method', 'amount', (v_line->>'amount')::numeric,

          'date', v_payment_date::text));

      END LOOP;

    END IF;



    UPDATE sales

    SET paid_amount = v_new_paid,

        remaining_balance = v_new_remaining,

        payments = v_payments

    WHERE id = v_document_id;



    PERFORM public.use_document_date(v_payment_date);

    IF v_lines IS NULL THEN

      v_tx_id := public.post_cash_transaction(

        v_account_id,

        'Mədaxil',

        v_amount,

        'Satış Ödənişi',

        COALESCE(v_notes, format('Satış fakturası %s — %s', COALESCE(v_doc_label, v_document_id::text), v_method)),

        NULL,

        'sale',

        v_document_id

      );

      SELECT journal_entry_id INTO v_journal_id FROM transactions WHERE id = v_tx_id;

    ELSE

      v_posted := public._post_payment_lines('in', v_lines, 'Satış Ödənişi',

        COALESCE(v_notes, format('Satış fakturası %s', COALESCE(v_doc_label, v_document_id::text))), 'sale', v_document_id,

        CASE WHEN v_idempotency IS NOT NULL THEN 'payment_lines:' || v_idempotency END);

      v_journal_id := (v_posted->>'journal_entry_id')::uuid;

      v_tx_id := (v_posted->'transaction_ids'->>0)::uuid;

    END IF;



    PERFORM public.use_document_date(NULL);



    IF v_customer_id IS NOT NULL THEN

      PERFORM public.refresh_customer_ar_balance(v_customer_id);

    END IF;



    v_event_type := 'invoice_payment_sale';

    v_source_table := 'sales';



    v_result := jsonb_build_object(

      'success', true,

      'event_type', v_event_type,

      'document_type', 'sale',

      'document_id', v_document_id,

      'transaction_id', v_tx_id,

      'transaction_ids', COALESCE(v_posted->'transaction_ids', jsonb_build_array(v_tx_id)),

      'journal_entry_id', v_journal_id,

      'paid_amount', v_new_paid,

      'remaining_balance', v_new_remaining

    );

  ELSIF v_document_type = 'purchase' THEN

    IF NOT (

      public.require_permission('can_edit_purchases')

      OR public.require_permission('can_create_purchase')

      OR public.require_permission('can_manage_finance')

    ) THEN

      RAISE EXCEPTION USING ERRCODE = '42501',

              MESSAGE = 'forbidden: Alış ödənişi üçün icazəniz yoxdur';

    END IF;



    SELECT total_amount, paid_amount, debt_amount, supplier_id, invoice_number, doc_date

    INTO v_total_amount, v_paid_amount, v_debt_amount, v_supplier_id, v_doc_label, v_doc_date

    FROM purchases

    WHERE id = v_document_id

    FOR UPDATE;



    IF NOT FOUND THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002',

              MESSAGE = 'purchase_not_found: Alış fakturası tapılmadı';

    END IF;



    PERFORM public.assert_payment_not_before_document(v_payment_date, v_doc_date);



    v_total_amount := COALESCE(v_total_amount, 0);

    v_paid_amount := COALESCE(v_paid_amount, 0);

    v_debt_amount := GREATEST(COALESCE(v_debt_amount, v_total_amount - v_paid_amount), 0);



    IF v_amount > v_debt_amount + 0.0001 THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'overpayment: ' || format('Qalan borc: %s AZN', trim(to_char(v_debt_amount, 'FM999999990.00')));

    END IF;



    v_new_paid := v_paid_amount + v_amount;

    v_new_debt := GREATEST(v_total_amount - v_new_paid, 0);

    v_status := CASE WHEN v_new_debt > 0.0001 THEN 'Borclu' ELSE 'Ödənilib' END;



    UPDATE purchases

    SET paid_amount = v_new_paid,

        debt_amount = v_new_debt

    WHERE id = v_document_id;



    PERFORM public.use_document_date(v_payment_date);

    IF v_lines IS NULL THEN

      v_tx_id := public.post_cash_transaction(

        v_account_id,

        'Məxaric',

        v_amount,

        'Alış Ödənişi',

        COALESCE(v_notes, format('Alış fakturası %s — %s', COALESCE(v_doc_label, v_document_id::text), v_method)),

        NULL,

        'purchase',

        v_document_id

      );

      SELECT journal_entry_id INTO v_journal_id FROM transactions WHERE id = v_tx_id;

    ELSE

      v_posted := public._post_payment_lines('out', v_lines, 'Alış Ödənişi',

        COALESCE(v_notes, format('Alış fakturası %s', COALESCE(v_doc_label, v_document_id::text))), 'purchase', v_document_id,

        CASE WHEN v_idempotency IS NOT NULL THEN 'payment_lines:' || v_idempotency END);

      v_journal_id := (v_posted->>'journal_entry_id')::uuid;

      v_tx_id := (v_posted->'transaction_ids'->>0)::uuid;

    END IF;



    PERFORM public.use_document_date(NULL);



    IF v_supplier_id IS NOT NULL THEN

      PERFORM public.refresh_supplier_ap_balance(v_supplier_id);

    END IF;



    v_event_type := 'invoice_payment_purchase';

    v_source_table := 'purchases';



    v_result := jsonb_build_object(

      'success', true,

      'event_type', v_event_type,

      'document_type', 'purchase',

      'document_id', v_document_id,

      'transaction_id', v_tx_id,

      'transaction_ids', COALESCE(v_posted->'transaction_ids', jsonb_build_array(v_tx_id)),

      'journal_entry_id', v_journal_id,

      'paid_amount', v_new_paid,

      'debt_amount', v_new_debt,

      'status', v_status

    );

  ELSE

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_document_type: document_type «sale» və ya «purchase» olmalıdır';

  END IF;



  v_event_id := public.log_erp_event(

    v_event_type,

    v_source_table,

    v_document_id,

    p_payload,

    v_journal_id,

    v_idempotency,

    v_result

  );



  RETURN v_result || jsonb_build_object('event_id', v_event_id);

END;

$function$;

-- process_production_delivery_event: mojibake, raise, today
DO $fix2$
BEGIN
  -- Only where the module is installed (production_materials, production_orders).
  IF to_regprocedure('public.process_production_delivery_event(uuid,uuid)') IS NULL
     OR to_regclass('public.production_materials') IS NULL
     OR to_regclass('public.production_orders') IS NULL THEN
    RAISE NOTICE 'FIX-2: process_production_delivery_event not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.process_production_delivery_event(p_order_id uuid, p_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_idempotency TEXT;

  v_cached JSONB;

  v_order production_orders%ROWTYPE;

  v_existing_sale_id UUID;

  v_sale_id UUID;

  v_product_id UUID;

  v_product_code TEXT;

  v_product_name TEXT;

  v_product_unit TEXT;

  v_sell_price NUMERIC;

  v_qty NUMERIC;

  v_project_price NUMERIC;

  v_install_fee NUMERIC;

  v_subtotal NUMERIC;

  v_advance NUMERIC;

  v_remaining NUMERIC;

  v_doc_no TEXT;

  v_material_cost NUMERIC := 0;

  v_outsource_cost NUMERIC := 0;

  v_expense_cost NUMERIC := 0;

  v_contractor_cost NUMERIC := 0;

  v_total_cost NUMERIC := 0;

  v_unit_cogs NUMERIC := 0;

  v_unit_sell NUMERIC := 0;

  v_stock NUMERIC := 0;

  v_payments JSONB := '[]'::jsonb;

  v_create_sale BOOLEAN := false;

  v_revenue_journal_id UUID;

  v_cogs_journal_id UUID;

  v_tx_id UUID;

  v_event_id UUID;

  v_result JSONB;

  v_payload JSONB;

BEGIN

  IF p_order_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'order_required: İstehsal sifarişi identifikatoru tələb olunur';

  END IF;



  v_idempotency := 'production_delivery:' || p_order_id::text;

  v_cached := public.find_erp_event_by_idempotency(v_idempotency);

  IF v_cached IS NOT NULL THEN

    RETURN v_cached->'result';

  END IF;



  IF NOT public.user_has_permission('can_manage_production') THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: İcazəniz yoxdur';

  END IF;



  SELECT * INTO v_order

  FROM production_orders

  WHERE id = p_order_id

  FOR UPDATE;



  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'production_order_not_found: İstehsal sifarişi tapılmadı';

  END IF;



  IF v_order.sale_id IS NOT NULL AND v_order.status = 'Delivered' THEN

    SELECT doc_no INTO v_doc_no FROM sales WHERE id = v_order.sale_id;

    RETURN jsonb_build_object(

      'success', true,

      'event_type', 'production_delivery',

      'order_id', p_order_id,

      'order_type', v_order.type,

      'sale_id', v_order.sale_id,

      'doc_no', COALESCE(v_doc_no, v_order.order_no),

      'product_id', v_order.finished_product_id,

      'already_completed', true,

      'invoice_created', true

    );

  END IF;



  SELECT id INTO v_existing_sale_id

  FROM sales

  WHERE production_order_id = p_order_id

  LIMIT 1;



  IF v_existing_sale_id IS NOT NULL THEN

    RAISE EXCEPTION USING ERRCODE = '23505',

            MESSAGE = 'duplicate_sale_orphan: Bu sifariş üçün satış fakturası artıq mövcuddur, lakin sifariş bağlanmayıb. Administratorla əlaqə saxlayın.';

  END IF;



  IF v_order.status IS DISTINCT FROM 'Ready' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'order_not_ready: Təhvil yalnız «Hazır» statusundan verilə bilər';

  END IF;



  IF EXISTS (

    SELECT 1

    FROM production_materials

    WHERE production_order_id = p_order_id

      AND COALESCE(issued, false) = false

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'materials_pending: Bütün material sətirləri verilməlidir';

  END IF;



  v_qty := GREATEST(COALESCE(v_order.quantity, 1), 1);



  IF v_order.type = 'Series' THEN

    IF NOT COALESCE(v_order.finished_goods_posted, false) THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'finished_goods_not_posted: Hazır məhsul anbara yazılmayıb. Əvvəlcə «Hazır» statusuna keçin.';

    END IF;



    IF v_order.finished_product_id IS NULL THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'finished_product_required: Seriya sifarişi üçün hazır məhsul təyin edilməyib';

    END IF;



    v_product_id := v_order.finished_product_id;

    v_create_sale := v_order.customer_id IS NOT NULL;



    SELECT code, name, unit, COALESCE(sell_price, 0)

    INTO v_product_code, v_product_name, v_product_unit, v_sell_price

    FROM products

    WHERE id = v_product_id

    FOR UPDATE;



    IF NOT FOUND THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002',

              MESSAGE = 'finished_product_not_found: Hazır məhsul tapılmadı';

    END IF;



    SELECT stock INTO v_stock FROM products WHERE id = v_product_id FOR UPDATE;

    IF COALESCE(v_stock, 0) + 0.0001 < v_qty THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'insufficient_finished_stock: ' || format(

                'Hazır məhsul stok kifayət etmir (mövcud: %s, tələb: %s)',

                COALESCE(v_stock, 0),

                v_qty

              );

    END IF;



    v_total_cost := public.compute_production_wip_cost(p_order_id);



    IF v_create_sale THEN

      IF v_order.customer_id IS NULL THEN

        RAISE EXCEPTION USING ERRCODE = '22023',

                MESSAGE = 'customer_required: Təhvil üçün müştəri seçilməlidir';

      END IF;



      v_project_price := COALESCE(NULLIF(v_order.total_project_price, 0), v_sell_price * v_qty);

      IF v_project_price <= 0 THEN

        RAISE EXCEPTION USING ERRCODE = '22023',

                MESSAGE = 'invalid_total_price: Satış qiyməti sıfırdan böyük olmalıdır';

      END IF;



      v_install_fee := COALESCE(v_order.installation_fee, 0);

      v_subtotal := v_project_price + v_install_fee;

      v_advance := GREATEST(COALESCE(v_order.advance_payment, 0), 0);

      v_remaining := GREATEST(v_subtotal - v_advance, 0);



      IF v_advance > 0.0001 AND p_account_id IS NULL THEN

        RAISE EXCEPTION USING ERRCODE = '22023',

                MESSAGE = 'advance_account_required: Avans ödənişi üçün kassa/bank hesabı seçilməlidir';

      END IF;



      IF v_advance > 0.0001 THEN

        v_payments := jsonb_build_array(

          jsonb_build_object(

            'id', gen_random_uuid()::text,

            'method', 'Avans',

            'amount', v_advance,

            'account_id', p_account_id

          )

        );

      END IF;



      v_doc_no := 'SF-' || to_char(public.document_today(), 'YYYY') || '-' || floor(10000 + random() * 90000)::int;



      INSERT INTO sales (

        doc_no, invoice_number, doc_date, customer_id, customer_name,

        seller_id, seller_name, warehouse_name, subtotal, discount_total, vat_total,

        total_amount, paid_amount, remaining_balance, delivery_type, delivery_fee,

        note, notes, production_order_id, payments

      )

      VALUES (

        v_doc_no, v_doc_no, public.document_today(), v_order.customer_id, v_order.customer_name,

        auth.uid(), NULL, v_order.warehouse_name, v_subtotal, 0, 0,

        v_subtotal, v_advance, v_remaining,

        CASE WHEN v_install_fee > 0 THEN 'paid' ELSE 'free' END,

        v_install_fee,

        'Seriya istehsal təhvil: ' || v_order.order_no,

        COALESCE(v_order.notes, v_order.project_scope),

        p_order_id, v_payments

      )

      RETURNING id INTO v_sale_id;



      INSERT INTO sale_items (

        sale_id, product_id, product_code, product_name,

        warehouse_id, warehouse_name, quantity, unit,

        unit_price, discount_percent, vat_rate, line_total, extra_info

      )

      VALUES (

        v_sale_id, v_product_id, v_product_code, v_product_name,

        v_order.warehouse_id, v_order.warehouse_name, v_qty,

        COALESCE(v_product_unit, 'Ədəd'),

        CASE WHEN v_qty > 0 THEN ROUND(v_project_price / v_qty, 2) ELSE v_project_price END,

        0, 0, v_project_price,

        'Seriya istehsal — ' || v_order.order_no

      );



      IF v_install_fee > 0.0001 THEN

        INSERT INTO sale_items (

          sale_id, product_id, product_code, product_name,

          warehouse_id, warehouse_name, quantity, unit,

          unit_price, discount_percent, vat_rate, line_total, extra_info

        )

        VALUES (

          v_sale_id, NULL, NULL, 'Quraşdırma və çatdırılma',

          NULL, v_order.warehouse_name, 1, 'Xidmət',

          v_install_fee, 0, 0, v_install_fee, v_order.order_no

        );

      END IF;



      v_revenue_journal_id := public.post_journal_entry(

        jsonb_build_object(

          'source_type', 'production_delivery_revenue',

          'source_id', v_sale_id,

          'idempotency_key', v_idempotency || ':revenue',

          'memo', format('Seriya satış gəliri — %s', v_doc_no),

          'lines', jsonb_build_array(

            jsonb_build_object(

              'coa_code', public.gl_account_code_for_role('ar_customers'),

              'debit', v_subtotal,

              'credit', 0,

              'partner_type', 'partner',

              'partner_id', public._partner_ledger_partner(v_order.customer_id, NULL),

              'line_memo', 'AR — ' || v_doc_no

            ),

            jsonb_build_object(

              'coa_code', public.gl_account_code_for_role('sales_revenue_legacy'),

              'debit', 0,

              'credit', v_subtotal,

              'line_memo', 'Gəlir — ' || v_doc_no

            )

          )

        )

      );



      IF v_advance > 0.0001 THEN

        IF v_order.advance_transaction_id IS NOT NULL THEN

          v_tx_id := v_order.advance_transaction_id;

        ELSE

          v_tx_id := public.post_cash_transaction(

            p_account_id,

            'Mədaxil',

            v_advance,

            'Satış Ödənişi',

            format('Seriya istehsal avansı — %s (%s)', v_doc_no, v_order.order_no),

            p_order_id,

            'production',

            p_order_id

          );

        END IF;

      END IF;



      PERFORM public.refresh_customer_ar_balance(v_order.customer_id);

    END IF;



    -- Out of the warehouse the finished goods went into (fix F3).

    -- LOT-3: delivered to the customer (FEFO: the order's production lot first in practice).

    PERFORM public.lot_ctx_begin(jsonb_build_object(

      'doc_type', 'production_delivery', 'doc_id', p_order_id, 'doc_no', v_order.order_no, 'product_id', v_product_id, 'counterparty_type', 'customer', 'counterparty_id', v_order.customer_id));

    PERFORM public.stock_move(v_product_id, COALESCE(v_order.furniture_warehouse_id, v_order.warehouse_id), -v_qty, true);

    PERFORM public.lot_ctx_end();



    IF v_total_cost > 0.0001 THEN

      v_cogs_journal_id := public.post_journal_entry(

        jsonb_build_object(

          'source_type', 'production_delivery_cogs',

          'source_id', p_order_id,

          'idempotency_key', v_idempotency || ':cogs',

          'memo', format('Seriya COGS — %s', v_order.order_no),

          'lines', jsonb_build_array(

            jsonb_build_object(

              'coa_code', public.gl_account_code_for_role('cogs_legacy'),

              'debit', v_total_cost,

              'credit', 0,

              'line_memo', 'COGS — ' || v_order.order_no

            ),

            jsonb_build_object(

              'coa_code', public.gl_account_code_for_role('inventory_goods'),

              'debit', 0,

              'credit', v_total_cost,

              'line_memo', 'Inventar — ' || v_order.order_no

            )

          )

        )

      );

    END IF;



    UPDATE production_orders

    SET sale_id = COALESCE(v_sale_id, sale_id),

        delivered_at = NOW(),

        status = 'Delivered',

        updated_at = NOW()

    WHERE id = p_order_id;



    v_result := jsonb_build_object(

      'success', true,

      'event_type', 'production_delivery',

      'order_type', 'Series',

      'order_id', p_order_id,

      'sale_id', v_sale_id,

      'doc_no', COALESCE(v_doc_no, v_order.order_no),

      'product_id', v_product_id,

      'invoice_created', v_create_sale,

      'revenue_journal_entry_id', v_revenue_journal_id,

      'cogs_journal_entry_id', v_cogs_journal_id,

      'transaction_id', v_tx_id,

      'already_completed', false

    );



  ELSIF v_order.type = 'Custom' THEN

    IF v_order.customer_id IS NULL THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'customer_required: Təhvil üçün müştəri seçilməlidir';

    END IF;



    v_project_price := COALESCE(v_order.total_project_price, 0);

    IF v_project_price <= 0 THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'invalid_total_price: Layihə qiyməti sıfırdan böyük olmalıdır';

    END IF;



    v_install_fee := COALESCE(v_order.installation_fee, 0);

    v_subtotal := v_project_price + v_install_fee;

    v_advance := GREATEST(COALESCE(v_order.advance_payment, 0), 0);

    v_remaining := GREATEST(v_subtotal - v_advance, 0);



    IF v_advance > 0.0001 AND p_account_id IS NULL THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'advance_account_required: Avans ödənişi üçün kassa/bank hesabı seçilməlidir';

    END IF;



    IF v_advance > 0.0001 THEN

      PERFORM id FROM accounts WHERE id = p_account_id;

      IF NOT FOUND THEN

        RAISE EXCEPTION USING ERRCODE = 'P0002',

                MESSAGE = 'account_not_found: Seçilmiş kassa/bank hesabı tapılmadı';

      END IF;



      v_payments := jsonb_build_array(

        jsonb_build_object(

          'id', gen_random_uuid()::text,

          'method', 'Avans',

          'amount', v_advance,

          'account_id', p_account_id

        )

      );

    END IF;



    v_total_cost := public.compute_production_wip_cost(p_order_id);

    v_unit_cogs := CASE WHEN v_qty > 0 THEN ROUND(v_total_cost / v_qty, 2) ELSE 0 END;

    v_unit_sell := CASE WHEN v_qty > 0 THEN ROUND(v_subtotal / v_qty, 2) ELSE v_subtotal END;



    IF v_order.finished_product_id IS NOT NULL THEN

      v_product_id := v_order.finished_product_id;

      SELECT code, name, unit

      INTO v_product_code, v_product_name, v_product_unit

      FROM products

      WHERE id = v_product_id

      FOR UPDATE;



      IF NOT FOUND THEN

        RAISE EXCEPTION USING ERRCODE = 'P0002',

                MESSAGE = 'finished_product_not_found: Hazır məhsul tapılmadı';

      END IF;

    ELSE

      v_product_code := 'MTO-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

      v_product_name := COALESCE(NULLIF(btrim(v_order.project_name), ''), v_order.order_no);

      v_product_unit := 'Ədəd';



      INSERT INTO products (

        code, name, category, subcategory, unit,

        buy_price, sell_price, stock, min_stock, extra_info

      )

      VALUES (

        v_product_code, v_product_name, 'Fərdi istehsal', 'Make-to-Order', v_product_unit,

        v_unit_cogs, v_unit_sell, 0, 0,

        'Production order ' || v_order.order_no

      )

      RETURNING id INTO v_product_id;

    END IF;



    SELECT stock INTO v_stock FROM products WHERE id = v_product_id FOR UPDATE;

    -- Make-to-order: in and out on the same warehouse (fix F3).

    -- LOT-3: in on a production lot of the order.

    PERFORM public.lot_ctx_begin(jsonb_build_object(

      'doc_type', 'production_order', 'doc_id', p_order_id, 'doc_no', v_order.order_no, 'product_id', v_product_id, 'new_lot', jsonb_build_object('origin_type', 'production')));

    PERFORM public.stock_move(v_product_id, COALESCE(v_order.furniture_warehouse_id, v_order.warehouse_id), v_qty, false);

    PERFORM public.lot_ctx_end();



    v_doc_no := 'SF-' || to_char(public.document_today(), 'YYYY') || '-' || floor(10000 + random() * 90000)::int;



    INSERT INTO sales (

      doc_no, invoice_number, doc_date, customer_id, customer_name,

      seller_id, seller_name, warehouse_name, subtotal, discount_total, vat_total,

      total_amount, paid_amount, remaining_balance, delivery_type, delivery_fee,

      note, notes, production_order_id, payments

    )

    VALUES (

      v_doc_no, v_doc_no, public.document_today(), v_order.customer_id, v_order.customer_name,

      auth.uid(), NULL, v_order.warehouse_name, v_subtotal, 0, 0,

      v_subtotal, v_advance, v_remaining,

      CASE WHEN v_install_fee > 0 THEN 'paid' ELSE 'free' END,

      v_install_fee,

      'Fərdi istehsal təhvil: ' || v_order.order_no,

      COALESCE(v_order.project_scope, v_order.notes),

      p_order_id, v_payments

    )

    RETURNING id INTO v_sale_id;



    INSERT INTO sale_items (

      sale_id, product_id, product_code, product_name,

      warehouse_id, warehouse_name, quantity, unit,

      unit_price, discount_percent, vat_rate, line_total, extra_info

    )

    VALUES (

      v_sale_id, v_product_id, v_product_code, v_product_name,

      v_order.warehouse_id, v_order.warehouse_name, v_qty,

      COALESCE(v_product_unit, 'Ədəd'),

      CASE WHEN v_qty > 0 THEN ROUND(v_project_price / v_qty, 2) ELSE v_project_price END,

      0, 0, v_project_price,

      'COGS ref: ' || v_order.order_no

    );



    IF v_install_fee > 0.0001 THEN

      INSERT INTO sale_items (

        sale_id, product_id, product_code, product_name,

        warehouse_id, warehouse_name, quantity, unit,

        unit_price, discount_percent, vat_rate, line_total, extra_info

      )

      VALUES (

        v_sale_id, NULL, NULL, 'Quraşdırma və çatdırılma',

        NULL, v_order.warehouse_name, 1, 'Xidmət',

        v_install_fee, 0, 0, v_install_fee, v_order.order_no

      );

    END IF;



    SELECT stock INTO v_stock FROM products WHERE id = v_product_id FOR UPDATE;

    IF COALESCE(v_stock, 0) + 0.0001 < v_qty THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'insufficient_finished_stock: Hazır məhsul stok çıxışı mümkün deyil';

    END IF;



    PERFORM public.lot_ctx_begin(jsonb_build_object(

      'doc_type', 'production_delivery', 'doc_id', p_order_id, 'doc_no', v_order.order_no, 'product_id', v_product_id, 'counterparty_type', 'customer', 'counterparty_id', v_order.customer_id));

    PERFORM public.stock_move(v_product_id, COALESCE(v_order.furniture_warehouse_id, v_order.warehouse_id), -v_qty, true);

    PERFORM public.lot_ctx_end();



    v_revenue_journal_id := public.post_journal_entry(

      jsonb_build_object(

        'source_type', 'production_delivery_revenue',

        'source_id', v_sale_id,

        'idempotency_key', v_idempotency || ':revenue',

        'memo', format('Fərdi satış gəliri — %s', v_doc_no),

        'lines', jsonb_build_array(

          jsonb_build_object(

            'coa_code', public.gl_account_code_for_role('ar_customers'),

            'debit', v_subtotal,

            'credit', 0,

            'partner_type', 'partner',

            'partner_id', public._partner_ledger_partner(v_order.customer_id, NULL),

            'line_memo', 'AR — ' || v_doc_no

          ),

          jsonb_build_object(

            'coa_code', public.gl_account_code_for_role('sales_revenue_legacy'),

            'debit', 0,

            'credit', v_subtotal,

            'line_memo', 'Gəlir — ' || v_doc_no

          )

        )

      )

    );



    IF v_total_cost > 0.0001 THEN

      v_cogs_journal_id := public.post_journal_entry(

        jsonb_build_object(

          'source_type', 'production_delivery_cogs',

          'source_id', p_order_id,

          'idempotency_key', v_idempotency || ':cogs',

          'memo', format('Fərdi COGS — %s', v_order.order_no),

          'lines', jsonb_build_array(

            jsonb_build_object(

              'coa_code', public.gl_account_code_for_role('cogs_legacy'),

              'debit', v_total_cost,

              'credit', 0,

              'line_memo', 'COGS — ' || v_order.order_no

            ),

            jsonb_build_object(

              'coa_code', public.gl_account_code_for_role('wip'),

              'debit', 0,

              'credit', v_total_cost,

              'line_memo', 'WIP — ' || v_order.order_no

            )

          )

        )

      );

    END IF;



    IF v_advance > 0.0001 THEN

      IF v_order.advance_transaction_id IS NOT NULL THEN

        v_tx_id := v_order.advance_transaction_id;

      ELSE

        v_tx_id := public.post_cash_transaction(

          p_account_id,

          'Mədaxil',

          v_advance,

          'Satış Ödənişi',

          format('Fərdi istehsal avansı — %s (%s)', v_doc_no, v_order.order_no),

          p_order_id,

          'production',

          p_order_id

        );

      END IF;

    END IF;



    PERFORM public.refresh_customer_ar_balance(v_order.customer_id);



    UPDATE production_orders

    SET finished_product_id = v_product_id,

        finished_product_name = v_product_name,

        sale_id = v_sale_id,

        delivered_at = NOW(),

        finished_goods_posted = true,

        status = 'Delivered',

        updated_at = NOW()

    WHERE id = p_order_id;



    v_result := jsonb_build_object(

      'success', true,

      'event_type', 'production_delivery',

      'order_type', 'Custom',

      'order_id', p_order_id,

      'sale_id', v_sale_id,

      'doc_no', v_doc_no,

      'product_id', v_product_id,

      'invoice_created', true,

      'revenue_journal_entry_id', v_revenue_journal_id,

      'cogs_journal_entry_id', v_cogs_journal_id,

      'transaction_id', v_tx_id,

      'already_completed', false

    );

  ELSE

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_order_type: Naməlum istehsal sifarişi tipi';

  END IF;



  v_payload := jsonb_build_object(

    'order_id', p_order_id,

    'account_id', p_account_id

  );



  v_event_id := public.log_erp_event(

    'production_delivery',

    'production_orders',

    p_order_id,

    v_payload,

    COALESCE(v_revenue_journal_id, v_cogs_journal_id),

    v_idempotency,

    v_result

  );



  RETURN v_result || jsonb_build_object('event_id', v_event_id);

END;

$function$
$def$;
END $fix2$;

-- process_production_material_issue_event: raise
DO $fix2$
BEGIN
  -- Only where the module is installed (production_materials, production_orders, production_stock_reservations).
  IF to_regprocedure('public.process_production_material_issue_event(uuid,uuid[],boolean)') IS NULL
     OR to_regclass('public.production_materials') IS NULL
     OR to_regclass('public.production_orders') IS NULL
     OR to_regclass('public.production_stock_reservations') IS NULL THEN
    RAISE NOTICE 'FIX-2: process_production_material_issue_event not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.process_production_material_issue_event(p_order_id uuid, p_material_ids uuid[] DEFAULT NULL::uuid[], p_update_status boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_mat_lots JSONB;

  v_idempotency TEXT;

  v_cached JSONB;

  v_order production_orders%ROWTYPE;

  v_material RECORD;

  v_product RECORD;

  v_issue_cost NUMERIC := 0;

  v_journal_id UUID;

  v_event_id UUID;

  v_result JSONB;

  v_update_status BOOLEAN;

  v_pending_count INT;

  v_issued_count INT := 0;

  v_payload JSONB;

  v_issued_ids UUID[] := '{}';

  v_slip_id UUID;

  v_wh UUID;

BEGIN

  IF p_order_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'order_required: İstehsal sifarişi identifikatoru tələb olunur';

  END IF;



  v_update_status := COALESCE(

    p_update_status,

    p_material_ids IS NULL OR cardinality(p_material_ids) = 0

  );



  v_idempotency := CASE

    WHEN p_material_ids IS NOT NULL AND cardinality(p_material_ids) > 0 THEN

      'production_material_issue:' || p_order_id::text || ':' || md5(p_material_ids::text)

    ELSE

      'production_material_issue:' || p_order_id::text

  END;



  v_cached := public.find_erp_event_by_idempotency(v_idempotency);

  IF v_cached IS NOT NULL THEN

    RETURN v_cached->'result';

  END IF;



  IF NOT public.user_has_permission('can_manage_production') THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: İcazəniz yoxdur';

  END IF;



  SELECT * INTO v_order

  FROM production_orders

  WHERE id = p_order_id

  FOR UPDATE;



  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'production_order_not_found: İstehsal sifarişi tapılmadı';

  END IF;



  IF v_update_status AND v_order.status IS DISTINCT FROM 'Draft' AND v_order.status IS DISTINCT FROM 'In-Progress' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_status: Material verilməsi yalnız «Layihə» və ya «İstehsalda» statusundan mümkündür';

  END IF;



  FOR v_material IN

    SELECT pm.*, p.inventory_mode, p.name AS product_display_name

    FROM production_materials pm

    LEFT JOIN products p ON p.id = pm.product_id

    WHERE pm.production_order_id = p_order_id

      AND COALESCE(pm.issued, false) = false

      AND (

        p_material_ids IS NULL

        OR cardinality(p_material_ids) = 0

        OR pm.id = ANY(p_material_ids)

      )

    ORDER BY pm.created_at NULLS LAST, pm.id

  LOOP

    IF v_material.product_id IS NULL THEN

      UPDATE production_materials

      SET issued = true,

          issued_at = COALESCE(issued_at, NOW())

      WHERE id = v_material.id;

      v_issued_ids := array_append(v_issued_ids, v_material.id);

      v_issued_count := v_issued_count + 1;

      CONTINUE;

    END IF;



    SELECT id, stock, inventory_mode, name

    INTO v_product

    FROM products

    WHERE id = v_material.product_id

    FOR UPDATE;



    IF NOT FOUND THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002',

              MESSAGE = 'product_not_found: ' || format('Material çıxışı: %s — məhsul tapılmadı', COALESCE(v_material.product_display_name, v_material.product_id::text));

    END IF;



    IF COALESCE(v_product.inventory_mode, 'standard') <> 'polywood' THEN

      -- Out of the material's own warehouse (fix F3): material line, then the order's

      -- raw-material warehouse, then the order warehouse, then the default warehouse.

      v_wh := COALESCE(v_material.warehouse_id, v_order.raw_material_warehouse_id, v_order.warehouse_id,

                       public.stock_default_warehouse());

      -- LOT-3: out of the material's chosen lots (production_materials.lots), else FEFO.

      SELECT pm.lots INTO v_mat_lots FROM public.production_materials pm WHERE pm.id = v_material.id;

      IF jsonb_typeof(v_mat_lots) = 'array' AND jsonb_array_length(v_mat_lots) > 0 THEN

        PERFORM public._lot_check_choice(v_material.product_id, v_wh, COALESCE(v_material.quantity, 0), v_mat_lots);

      ELSE

        v_mat_lots := NULL;

      END IF;

      PERFORM public.lot_ctx_begin(jsonb_build_object(

        'doc_type', 'production_order', 'doc_id', p_order_id, 'doc_line_id', v_material.id, 'doc_no', v_order.order_no,

        'product_id', v_material.product_id)

        || CASE WHEN v_mat_lots IS NOT NULL THEN jsonb_build_object('lots', v_mat_lots) ELSE '{}'::jsonb END);

      PERFORM public.stock_move(v_material.product_id, v_wh, -COALESCE(v_material.quantity, 0), true);

      PERFORM public.lot_ctx_end();



      INSERT INTO stock_movements (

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

        v_material.product_id,

        v_wh,

        'out',

        COALESCE(v_material.quantity, 0),

        COALESCE(v_material.unit, 'Ədəd'),

        'production',

        p_order_id,

        v_material.id,

        'İstehsalat üçün material',

        auth.uid()

      );

    END IF;



    v_issue_cost := v_issue_cost + public.production_material_line_cost(

      v_material.quantity,

      v_material.unit_cost,

      v_material.line_cost

    );



    UPDATE production_materials

    SET issued = true,

        issued_at = COALESCE(issued_at, NOW())

    WHERE id = v_material.id;



    UPDATE production_stock_reservations

    SET status = 'consumed',

        consumed_at = COALESCE(consumed_at, NOW())

    WHERE production_material_id = v_material.id;



    v_issued_ids := array_append(v_issued_ids, v_material.id);

    v_issued_count := v_issued_count + 1;

  END LOOP;



  IF v_issued_count = 0 THEN

    IF p_material_ids IS NOT NULL AND cardinality(p_material_ids) > 0 THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002',

              MESSAGE = 'materials_not_found: Verilməmiş material tapılmadı';

    END IF;

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'materials_required: Material çıxışı: BOM material sətri tapılmadı';

  END IF;



  IF v_issue_cost > 0.0001 THEN

    v_journal_id := public.post_journal_entry(

      jsonb_build_object(

        'source_type', 'production_material_issue',

        'source_id', p_order_id,

        'idempotency_key', v_idempotency,

        'memo', format('Material verilməsi — %s', v_order.order_no),

        'lines', jsonb_build_array(

          jsonb_build_object(

            'coa_code', public.gl_account_code_for_role('wip'),

            'debit', v_issue_cost,

            'credit', 0,

            'line_memo', 'WIP — ' || v_order.order_no

          ),

          jsonb_build_object(

            'coa_code', public.gl_account_code_for_role('inventory_goods'),

            'debit', 0,

            'credit', v_issue_cost,

            'line_memo', 'Xammal — ' || v_order.order_no

          )

        )

      )

    );

  END IF;



  v_slip_id := public.production_record_material_issue_slip(p_order_id, v_issued_ids);



  SELECT COUNT(*) INTO v_pending_count

  FROM production_materials

  WHERE production_order_id = p_order_id

    AND COALESCE(issued, false) = false;



  IF v_pending_count = 0 OR v_update_status THEN

    UPDATE production_orders

    SET materials_allocated = true,

        status = CASE

          WHEN v_update_status AND v_order.status = 'Draft' THEN 'In-Progress'

          ELSE status

        END,

        updated_at = NOW()

    WHERE id = p_order_id;

  END IF;



  v_payload := jsonb_build_object(

    'order_id', p_order_id,

    'material_ids', COALESCE(to_jsonb(p_material_ids), '[]'::jsonb),

    'update_status', v_update_status

  );



  v_result := jsonb_build_object(

    'success', true,

    'event_type', 'production_material_issue',

    'order_id', p_order_id,

    'issued_count', v_issued_count,

    'issue_cost', v_issue_cost,

    'journal_entry_id', v_journal_id,

    'warehouse_slip_id', v_slip_id,

    'materials_allocated', true,

    'status', CASE WHEN v_update_status THEN 'In-Progress' ELSE v_order.status END

  );



  v_event_id := public.log_erp_event(

    'production_material_issue',

    'production_orders',

    p_order_id,

    v_payload,

    v_journal_id,

    v_idempotency,

    v_result

  );



  RETURN v_result || jsonb_build_object('event_id', v_event_id);

END;

$function$
$def$;
END $fix2$;

-- process_production_ready_event: raise
DO $fix2$
BEGIN
  -- Only where the module is installed (production_materials, production_orders).
  IF to_regprocedure('public.process_production_ready_event(uuid)') IS NULL
     OR to_regclass('public.production_materials') IS NULL
     OR to_regclass('public.production_orders') IS NULL THEN
    RAISE NOTICE 'FIX-2: process_production_ready_event not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.process_production_ready_event(p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_lot UUID;

  v_lot_no TEXT;

  v_idempotency TEXT;

  v_cached JSONB;

  v_order production_orders%ROWTYPE;

  v_qty NUMERIC;

  v_wip_cost NUMERIC;

  v_journal_id UUID;

  v_event_id UUID;

  v_result JSONB;

  v_stock NUMERIC;

BEGIN

  IF p_order_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'order_required: İstehsal sifarişi identifikatoru tələb olunur';

  END IF;



  v_idempotency := 'production_ready:' || p_order_id::text;

  v_cached := public.find_erp_event_by_idempotency(v_idempotency);

  IF v_cached IS NOT NULL THEN

    RETURN v_cached->'result';

  END IF;



  IF NOT public.user_has_permission('can_manage_production') THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: İcazəniz yoxdur';

  END IF;



  SELECT * INTO v_order

  FROM production_orders

  WHERE id = p_order_id

  FOR UPDATE;



  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'production_order_not_found: İstehsal sifarişi tapılmadı';

  END IF;



  IF v_order.type IS DISTINCT FROM 'Series' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_order_type: Hazır statusu yalnız seriya sifarişləri üçün aktivdir';

  END IF;



  IF COALESCE(v_order.finished_goods_posted, false) THEN

    RETURN jsonb_build_object(

      'success', true,

      'event_type', 'production_ready',

      'order_id', p_order_id,

      'already_completed', true,

      'finished_goods_posted', true

    );

  END IF;



  IF v_order.status IS DISTINCT FROM 'In-Progress' AND v_order.status IS DISTINCT FROM 'Ready' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_status: Hazır statusu yalnız «İstehsalda» statusundan aktivdir';

  END IF;



  IF v_order.finished_product_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'finished_product_required: Hazır məhsul təyin edilməyib';

  END IF;



  IF EXISTS (

    SELECT 1

    FROM production_materials

    WHERE production_order_id = p_order_id

      AND COALESCE(issued, false) = false

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'materials_pending: Bütün BOM materialları verilməlidir';

  END IF;



  v_qty := GREATEST(COALESCE(v_order.quantity, 1), 1);



  SELECT stock INTO v_stock

  FROM products

  WHERE id = v_order.finished_product_id

  FOR UPDATE;



  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'finished_product_not_found: Hazır məhsul tapılmadı';

  END IF;



  -- LOT-2: the finished goods get a 'production' lot, numbered after the order when that number is

  -- free; the material lots the order consumed are listed in custom_fields.material_lots.

  v_lot_no := NULLIF(btrim(COALESCE(v_order.order_no, '')), '');

  IF v_lot_no IS NOT NULL AND EXISTS (SELECT 1 FROM public.stock_lots WHERE lot_no = v_lot_no) THEN

    v_lot_no := NULL;

  END IF;

  v_lot := public._lot_create(v_order.finished_product_id, jsonb_build_object(

    'lot_no', v_lot_no, 'origin_type', 'production', 'origin_doc_type', 'production_order', 'origin_doc_id', p_order_id,

    'origin_doc_no', v_order.order_no, 'qty_received', v_qty,

    'received_date', (COALESCE(public.document_timestamp(), NOW()) AT TIME ZONE 'Asia/Baku')::date));

  UPDATE public.stock_lots

  SET custom_fields = custom_fields || jsonb_build_object('material_lots', COALESCE((

        SELECT jsonb_agg(jsonb_build_object('lot_id', x.lot_id, 'lot_no', x.lot_no, 'product_id', x.product_id, 'qty', x.qty) ORDER BY x.lot_no)

        FROM (SELECT m.lot_id, l.lot_no, m.product_id, -SUM(m.qty_delta) AS qty

              FROM public.stock_lot_movements m JOIN public.stock_lots l ON l.id = m.lot_id

              WHERE m.doc_type = 'production_order' AND m.doc_id = p_order_id

              GROUP BY m.lot_id, l.lot_no, m.product_id

              HAVING SUM(m.qty_delta) < 0) x), '[]'::jsonb))

  WHERE id = v_lot;

  PERFORM public.lot_ctx_begin(jsonb_build_object(

    'doc_type', 'production_order', 'doc_id', p_order_id, 'doc_no', v_order.order_no,

    'product_id', v_order.finished_product_id,

    'lots', jsonb_build_array(jsonb_build_object('lot_id', v_lot, 'qty', v_qty))));

  -- Into the furniture warehouse, else the order warehouse, else the default (fix F3).

  PERFORM public.stock_move(v_order.finished_product_id,

    COALESCE(v_order.furniture_warehouse_id, v_order.warehouse_id), v_qty, false);

  PERFORM public.lot_ctx_end();

  INSERT INTO stock_movements (

    product_id, warehouse_id, movement_type, quantity, unit,

    reference_type, reference_id, description, created_by

  ) VALUES (

    v_order.finished_product_id,

    COALESCE(v_order.furniture_warehouse_id, v_order.warehouse_id, public.stock_default_warehouse()),

    'in', v_qty, COALESCE((SELECT unit FROM products WHERE id = v_order.finished_product_id), 'Ədəd'),

    'production', p_order_id, 'Hazır məhsul — ' || COALESCE(v_order.order_no, ''), auth.uid()

  );



  v_wip_cost := public.compute_production_wip_cost(p_order_id);



  IF v_wip_cost > 0.0001 THEN

    v_journal_id := public.post_journal_entry(

      jsonb_build_object(

        'source_type', 'production_ready',

        'source_id', p_order_id,

        'idempotency_key', v_idempotency,

        'memo', format('Hazır məhsul anbara — %s', v_order.order_no),

        'lines', jsonb_build_array(

          jsonb_build_object(

            'coa_code', public.gl_account_code_for_role('inventory_goods'),

            'debit', v_wip_cost,

            'credit', 0,

            'line_memo', 'Hazır məhsul — ' || v_order.order_no

          ),

          jsonb_build_object(

            'coa_code', public.gl_account_code_for_role('wip'),

            'debit', 0,

            'credit', v_wip_cost,

            'line_memo', 'WIP bağlanması — ' || v_order.order_no

          )

        )

      )

    );

  END IF;



  UPDATE production_orders

  SET finished_goods_posted = true,

      status = 'Ready',

      updated_at = NOW()

  WHERE id = p_order_id;



  v_result := jsonb_build_object(

    'success', true,

    'event_type', 'production_ready',

    'order_id', p_order_id,

    'finished_product_id', v_order.finished_product_id,

    'quantity', v_qty,

    'wip_cost', v_wip_cost,

    'journal_entry_id', v_journal_id,

    'finished_goods_posted', true,

    'status', 'Ready'

  );



  v_event_id := public.log_erp_event(

    'production_ready',

    'production_orders',

    p_order_id,

    jsonb_build_object('order_id', p_order_id),

    v_journal_id,

    v_idempotency,

    v_result

  );



  RETURN v_result || jsonb_build_object('event_id', v_event_id);

END;

$function$
$def$;
END $fix2$;

-- process_sale_fifo_cogs: raise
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

    SELECT si.id, si.product_id, si.quantity, si.polywood_sale_mode,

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

-- process_sales_invoice_event: mojibake, raise, today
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

      polywood_sale_mode, polywood_length_m, lots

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

      CASE WHEN jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0 THEN v_item->'lots' END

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

-- reconcile_account_balance_atomic: raise
CREATE OR REPLACE FUNCTION public.reconcile_account_balance_atomic(p_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_row RECORD;

  v_ledger NUMERIC;

  v_previous NUMERIC;

  v_fixed INT := 0;

  v_results JSONB := '[]'::jsonb;

BEGIN

  IF NOT (

    public.require_permission('can_manage_finance')

    OR public.require_permission('can_manage_settings')

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: Balans uyğunlaşdırması üçün icazəniz yoxdur';

  END IF;



  FOR v_row IN

    SELECT id, balance, name, code

    FROM accounts

    WHERE p_account_id IS NULL OR id = p_account_id

    ORDER BY name

  LOOP

    SELECT COALESCE(SUM(

      CASE

        WHEN type = 'Mədaxil' THEN amount

        WHEN type = 'Məxaric' THEN -amount

        ELSE 0

      END

    ), 0)

    INTO v_ledger

    FROM transactions

    WHERE account_id = v_row.id;



    v_previous := COALESCE(v_row.balance, 0);



    UPDATE accounts

    SET balance = COALESCE(v_ledger, 0)

    WHERE id = v_row.id;



    IF abs(v_previous - COALESCE(v_ledger, 0)) > 0.0001 THEN

      v_fixed := v_fixed + 1;

    END IF;



    v_results := v_results || jsonb_build_array(

      jsonb_build_object(

        'account_id', v_row.id,

        'account_name', v_row.name,

        'account_code', v_row.code,

        'previous_balance', v_previous,

        'ledger_balance', COALESCE(v_ledger, 0),

        'adjusted', abs(v_previous - COALESCE(v_ledger, 0)) > 0.0001

      )

    );

  END LOOP;



  IF p_account_id IS NOT NULL AND v_fixed = 0 AND jsonb_array_length(v_results) = 0 THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'account_not_found: Hesab tapılmadı';

  END IF;



  RETURN jsonb_build_object(

    'accounts_checked', jsonb_array_length(v_results),

    'accounts_adjusted', v_fixed,

    'results', v_results

  );

END;

$function$;

-- reconcile_customer_ar_balances: raise
CREATE OR REPLACE FUNCTION public.reconcile_customer_ar_balances(p_customer_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_customer RECORD;

  v_fixed INT := 0;

  v_results JSONB := '[]'::jsonb;

  v_before NUMERIC;

  v_after NUMERIC;

BEGIN

  IF NOT (

    public.require_permission('can_manage_finance')

    OR public.require_permission('can_edit_sales')

    OR public.require_permission('can_manage_settings')

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: Müştəri borc uyğunlaşdırması üçün icazəniz yoxdur';

  END IF;



  FOR v_customer IN

    SELECT id, balance, full_name, name, company_name, code

    FROM customers

    WHERE p_customer_id IS NULL OR id = p_customer_id

    ORDER BY full_name NULLS LAST, name NULLS LAST

  LOOP

    v_before := COALESCE(v_customer.balance, 0);

    v_after := public.refresh_customer_ar_balance(v_customer.id);



    IF abs(v_before - COALESCE(v_after, 0)) > 0.01 THEN

      v_fixed := v_fixed + 1;

    END IF;



    v_results := v_results || jsonb_build_array(

      jsonb_build_object(

        'customer_id', v_customer.id,

        'customer_name', COALESCE(NULLIF(trim(v_customer.full_name), ''), NULLIF(trim(v_customer.name), ''), NULLIF(trim(v_customer.company_name), ''), v_customer.code, v_customer.id::text),

        'previous_balance', v_before,

        'ledger_balance', COALESCE(v_after, 0),

        'adjusted', abs(v_before - COALESCE(v_after, 0)) > 0.01

      )

    );

  END LOOP;



  IF p_customer_id IS NOT NULL AND jsonb_array_length(v_results) = 0 THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'customer_not_found: Müştəri tapılmadı';

  END IF;



  RETURN jsonb_build_object(

    'customers_checked', jsonb_array_length(v_results),

    'customers_adjusted', v_fixed,

    'results', v_results

  );

END;

$function$;

-- record_expense_atomic: today
DO $fix2$
BEGIN
  -- Only where the module is installed (expenses).
  IF to_regprocedure('public.record_expense_atomic(jsonb)') IS NULL
     OR to_regclass('public.expenses') IS NULL THEN
    RAISE NOTICE 'FIX-2: record_expense_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.record_expense_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_id          UUID := NULLIF(p_payload->>'id', '')::uuid;

  v_existing    public.expenses%ROWTYPE;

  v_date        DATE := COALESCE(NULLIF(p_payload->>'expense_date', '')::date, public.document_today());

  v_cat_id      UUID := NULLIF(p_payload->>'category_id', '')::uuid;

  v_mode        TEXT := COALESCE(NULLIF(trim(p_payload->>'payment_mode'), ''), 'company');

  v_employee    UUID := NULLIF(p_payload->>'employee_id', '')::uuid;

  v_account     UUID := NULLIF(p_payload->>'account_id', '')::uuid;

  v_vat_account UUID := NULLIF(p_payload->>'vat_account_id', '')::uuid;

  v_cat_label   TEXT;

  v_net         NUMERIC(14,2) := round(COALESCE(NULLIF(p_payload->>'net_amount', '')::numeric, 0), 2);

  v_vat_rate    NUMERIC(5,2)  := round(COALESCE(NULLIF(p_payload->>'vat_rate', '')::numeric, 0), 2);

  v_vat         NUMERIC(14,2);

  v_total       NUMERIC(14,2);

  v_post        BOOLEAN := COALESCE((p_payload->>'post')::boolean, false);

  v_submit      BOOLEAN := COALESCE((p_payload->>'submit')::boolean, false);

  v_code        TEXT;

  v_tx_id       UUID;

  v_status      TEXT;

BEGIN

  IF NOT public.require_permission('can_manage_expenses') THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Xərc yazmaq üçün icazəniz yoxdur';

  END IF;



  IF v_mode NOT IN ('company', 'employee') THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş üsulu düzgün deyil';

  END IF;

  IF v_mode = 'employee' THEN

    IF v_employee IS NULL OR NOT EXISTS (SELECT 1 FROM public.employees WHERE id = v_employee) THEN

      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Xərci ödəyən işçini seçin';

    END IF;

    IF v_post THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

        MESSAGE = 'İşçinin ödədiyi xərc birbaşa ödənilmir — təsdiqə göndərin';

    END IF;

    v_account := NULL;

    v_vat_account := NULL;

  ELSE

    v_employee := NULL;

  END IF;



  IF v_net <= 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';

  END IF;

  IF v_vat_rate < 0 OR v_vat_rate > 100 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV dərəcəsi 0–100 arasında olmalıdır';

  END IF;

  v_vat := round(COALESCE(NULLIF(p_payload->>'vat_amount', '')::numeric, v_net * v_vat_rate / 100), 2);

  IF v_vat < 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV məbləği mənfi ola bilməz';

  END IF;

  v_total := v_net + v_vat;



  IF v_vat = 0 THEN

    v_vat_account := NULL;

  END IF;

  IF v_vat_account IS NOT NULL THEN

    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_vat_account) THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ƏDV hesabı tapılmadı';

    END IF;

    IF v_vat_account = v_account THEN

      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV hesabı əsas hesabdan fərqli olmalıdır';

    END IF;

  END IF;



  SELECT CASE WHEN p.name IS NOT NULL THEN p.name || ' / ' || c.name ELSE c.name END

  INTO v_cat_label

  FROM public.financial_categories c

  LEFT JOIN public.financial_categories p ON p.id = c.parent_id

  WHERE c.id = v_cat_id AND c.type = 'EXPENSE';

  IF v_cat_label IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Xərc kateqoriyası seçilməlidir';

  END IF;



  IF v_id IS NOT NULL THEN

    SELECT * INTO v_existing FROM public.expenses WHERE id = v_id FOR UPDATE;

    IF NOT FOUND THEN

      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Xərc sənədi tapılmadı';

    END IF;

    IF v_existing.status NOT IN ('draft', 'submitted') THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

        MESSAGE = 'Təsdiqlənmiş xərc dəyişdirilə bilməz — əvvəlcə ləğv edin';

    END IF;



    UPDATE public.expenses

    SET expense_date        = v_date,

        category_id         = v_cat_id,

        category            = left(v_cat_label, 100),

        payment_mode        = v_mode,

        employee_id         = v_employee,

        account_id          = v_account,

        vat_account_id      = v_vat_account,

        supplier_id         = NULLIF(p_payload->>'supplier_id', '')::uuid,

        payee               = NULLIF(trim(p_payload->>'payee'), ''),

        reference_no        = NULLIF(trim(p_payload->>'reference_no'), ''),

        description         = NULLIF(trim(p_payload->>'description'), ''),

        notes               = NULLIF(trim(p_payload->>'notes'), ''),

        department_id       = NULLIF(p_payload->>'department_id', '')::uuid,

        production_order_id = NULLIF(p_payload->>'production_order_id', '')::uuid,

        net_amount          = v_net,

        vat_rate            = v_vat_rate,

        vat_amount          = v_vat,

        amount              = v_total,

        updated_at          = NOW()

    WHERE id = v_id;

    v_code := v_existing.code;

    v_status := v_existing.status;

  ELSE

    v_code := public.next_expense_doc_no(v_date);

    INSERT INTO public.expenses (

      code, expense_date, category_id, category, payment_mode, employee_id, account_id, vat_account_id,

      supplier_id, payee, reference_no, description, notes, department_id, production_order_id,

      net_amount, vat_rate, vat_amount, amount, status, created_by

    )

    VALUES (

      v_code, v_date, v_cat_id, left(v_cat_label, 100), v_mode, v_employee, v_account, v_vat_account,

      NULLIF(p_payload->>'supplier_id', '')::uuid,

      NULLIF(trim(p_payload->>'payee'), ''),

      NULLIF(trim(p_payload->>'reference_no'), ''),

      NULLIF(trim(p_payload->>'description'), ''),

      NULLIF(trim(p_payload->>'notes'), ''),

      NULLIF(p_payload->>'department_id', '')::uuid,

      NULLIF(p_payload->>'production_order_id', '')::uuid,

      v_net, v_vat_rate, v_vat, v_total, 'draft', auth.uid()

    )

    RETURNING id INTO v_id;

    v_status := 'draft';

  END IF;



  IF v_post THEN

    v_tx_id := public.post_expense_internal(v_id);

    v_status := 'posted';

  ELSIF v_submit AND v_status = 'draft' THEN

    UPDATE public.expenses

    SET status = 'submitted', submitted_at = NOW(), submitted_by = auth.uid(),

        rejected_at = NULL, rejected_by = NULL, rejected_reason = NULL, updated_at = NOW()

    WHERE id = v_id;

    v_status := 'submitted';

  END IF;



  RETURN jsonb_build_object('id', v_id, 'code', v_code, 'status', v_status, 'transaction_id', v_tx_id);

END;

$function$
$def$;
END $fix2$;

-- reimburse_expense_atomic: today
DO $fix2$
BEGIN
  -- Only where the module is installed (expenses).
  IF to_regprocedure('public.reimburse_expense_atomic(uuid,uuid,date)') IS NULL
     OR to_regclass('public.expenses') IS NULL THEN
    RAISE NOTICE 'FIX-2: reimburse_expense_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.reimburse_expense_atomic(p_expense_id uuid, p_account_id uuid, p_pay_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_exp     public.expenses%ROWTYPE;

  v_date    DATE := COALESCE(p_pay_date, public.document_today());

  v_tx_id   UUID;

  v_journal UUID;

  v_memo    TEXT;

BEGIN

  IF NOT public.require_permission('can_manage_finance') THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Kompensasiya ödəmək üçün icazəniz yoxdur';

  END IF;

  SELECT * INTO v_exp FROM public.expenses WHERE id = p_expense_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Xərc sənədi tapılmadı';

  END IF;

  IF v_exp.payment_mode <> 'employee' OR v_exp.status <> 'approved' THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Yalnız təsdiqlənmiş işçi xərci üçün kompensasiya ödənilir';

  END IF;

  IF p_account_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı seçilməlidir';

  END IF;

  IF v_date < v_exp.expense_date THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş tarixi xərc tarixindən əvvəl ola bilməz';

  END IF;

  PERFORM public.assert_expense_date_postable(v_date);



  v_memo := 'Kompensasiya: ' || public.expense_memo(v_exp.id);

  v_tx_id := public.expense_cash_out(v_exp.id, p_account_id, v_exp.amount, v_date, v_memo);



  v_journal := public.post_journal_entry(jsonb_build_object(

    'source_type', 'expense',

    'source_id', v_exp.id,

    'document_type', 'expense',

    'document_id', v_exp.id,

    'idempotency_key', 'expense-reimburse:' || v_exp.id::text,

    'entry_date', v_date,

    'memo', v_memo,

    'lines', jsonb_build_array(

      jsonb_build_object('coa_code', public.gl_account_code_for_role('employee_payable'), 'debit', v_exp.amount, 'credit', 0,

                         'partner_type', 'employee', 'partner_id', v_exp.employee_id, 'line_memo', v_memo),

      jsonb_build_object('coa_code', public.gl_account_code_for_role('cash'), 'debit', 0, 'credit', v_exp.amount,

                         'account_id', p_account_id, 'line_memo', v_memo)

    )

  ));



  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = v_tx_id;



  UPDATE public.expenses

  SET status = 'posted', account_id = p_account_id, transaction_id = v_tx_id,

      reimbursement_journal_id = v_journal, reimbursed_at = NOW(), reimbursed_by = auth.uid(),

      posted_at = NOW(), posted_by = auth.uid(), updated_at = NOW()

  WHERE id = v_exp.id;



  RETURN v_tx_id;

END;

$function$
$def$;
END $fix2$;

-- reverse_journal_entry: raise, today
CREATE OR REPLACE FUNCTION public.reverse_journal_entry(p_entry_id uuid, p_reason text DEFAULT NULL::text, p_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_src    RECORD;
  v_new_id UUID;
  v_date   DATE;
BEGIN
  SELECT * INTO v_src FROM public.journal_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'entry_not_found: Müxabirləşmə tapılmadı';
  END IF;

  IF v_src.reversed_by IS NOT NULL THEN
    RETURN v_src.reversed_by;           -- idempotent
  END IF;

  IF v_src.reversal_of IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'already_a_reversal: Storno sənədi yenidən stornolana bilməz';
  END IF;

  -- Reverse into the original period when it is open, otherwise today.
  v_date := COALESCE(p_date, v_src.entry_date, public.document_today());
  IF public.is_accounting_period_closed(v_date) THEN
    v_date := public.document_today();
  END IF;

  INSERT INTO public.journal_entries (
    entry_no, entry_date, date, source_type, source_id,
    document_type, document_id, memo, description,
    idempotency_key, reversal_of, reversal_reason, created_by
  )
  VALUES (
    'STORNO-' || v_src.entry_no,
    v_date,
    v_date::timestamptz,
    v_src.source_type,
    v_src.source_id,
    v_src.document_type,
    v_src.document_id,
    'STORNO: ' || COALESCE(v_src.memo, v_src.entry_no),
    COALESCE(p_reason, 'Storno: ' || COALESCE(v_src.description, v_src.entry_no)),
    'storno:' || p_entry_id::text,
    p_entry_id,
    p_reason,
    auth.uid()
  )
  RETURNING id INTO v_new_id;

  -- Swap debit and credit, keep account and analytics.
  INSERT INTO public.journal_entry_lines (
    journal_entry_id, coa_id, debit, credit, partner_type, partner_id, account_id, line_memo
  )
  SELECT v_new_id, l.coa_id, l.credit, l.debit, l.partner_type, l.partner_id, l.account_id,
         'STORNO: ' || COALESCE(l.line_memo, '')
  FROM public.journal_entry_lines l
  WHERE l.journal_entry_id = p_entry_id;

  UPDATE public.journal_entries SET reversed_by = v_new_id WHERE id = p_entry_id;

  RETURN v_new_id;
END;
$function$;

-- save_purchase_invoice_draft: raise, today
DO $fix2$
BEGIN
  -- Only where the module is installed (purchase_items).
  IF to_regprocedure('public.save_purchase_invoice_draft(jsonb)') IS NULL
     OR to_regclass('public.purchase_items') IS NULL THEN
    RAISE NOTICE 'FIX-2: save_purchase_invoice_draft not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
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

      is_official, contract_id, vat_mode, subtotal_amount, vat_rate, vat_amount, grand_total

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

      NULLIF(v_header->>'grand_total', '')::numeric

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

      grand_total = NULLIF(v_header->>'grand_total', '')::numeric

    WHERE id = v_purchase_id;



    DELETE FROM purchase_items WHERE purchase_id = v_purchase_id;

  END IF;



  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)

  LOOP

    -- LOT-2: optional lot fields per line (lot_no, supplier_batch_no, mfg_date, exp_date).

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

      COALESCE(NULLIF(trim(v_item->>'unit'), ''), 'Ədəd'),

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



  SELECT invoice_number INTO v_invoice_number FROM purchases WHERE id = v_purchase_id;



  RETURN jsonb_build_object(

    'success', true,

    'event_type', 'purchase_invoice_draft',

    'purchase_id', v_purchase_id,

    'invoice_number', v_invoice_number,

    'status', 'draft'

  );

END;

$function$
$def$;
END $fix2$;

-- save_sales_invoice_draft: official, raise, today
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

-- set_account_opening_balance_atomic: raise
CREATE OR REPLACE FUNCTION public.set_account_opening_balance_atomic(p_account_id uuid, p_target_balance numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_target NUMERIC;

  v_ledger NUMERIC;

  v_delta NUMERIC;

  v_name TEXT;

  v_code TEXT;

BEGIN

  IF NOT (

    public.require_permission('can_manage_settings')

    OR public.require_permission('can_manage_finance')

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: İlkin qalıq yeniləmək üçün icazəniz yoxdur';

  END IF;



  IF p_account_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'account_required: Hesab identifikatoru tələb olunur';

  END IF;



  v_target := GREATEST(COALESCE(p_target_balance, 0), 0);



  SELECT name, code INTO v_name, v_code

  FROM accounts

  WHERE id = p_account_id

  FOR UPDATE;



  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'account_not_found: Hesab tapılmadı';

  END IF;



  DELETE FROM transactions

  WHERE account_id = p_account_id

    AND category = 'İlkin Qalıq';



  SELECT COALESCE(SUM(

    CASE

      WHEN type = 'Mədaxil' THEN amount

      WHEN type = 'Məxaric' THEN -amount

      ELSE 0

    END

  ), 0)

  INTO v_ledger

  FROM transactions

  WHERE account_id = p_account_id;



  v_delta := v_target - COALESCE(v_ledger, 0);



  IF v_delta > 0.0001 THEN

    PERFORM public.post_cash_transaction(

      p_account_id,

      'Mədaxil',

      v_delta,

      'İlkin Qalıq',

      format('İlkin qalıq tənzimləməsi — %s (%s)', v_name, v_code)

    );

  ELSIF v_delta < -0.0001 THEN

    PERFORM public.post_cash_transaction(

      p_account_id,

      'Məxaric',

      ABS(v_delta),

      'İlkin Qalıq',

      format('İlkin qalıq tənzimləməsi (azaldılma) — %s (%s)', v_name, v_code)

    );

  END IF;



  PERFORM public.reconcile_account_balance_atomic(p_account_id);



  RETURN jsonb_build_object(

    'account_id', p_account_id,

    'target_balance', v_target,

    'ledger_balance', (

      SELECT balance FROM accounts WHERE id = p_account_id

    )

  );

END;

$function$;

-- set_consignment_initial_balance_atomic: raise, today
DO $fix2$
BEGIN
  -- Only where the module is installed (consignment_dispatches, consignment_inventory, consignment_partners).
  IF to_regprocedure('public.set_consignment_initial_balance_atomic(jsonb)') IS NULL
     OR to_regclass('public.consignment_dispatches') IS NULL
     OR to_regclass('public.consignment_inventory') IS NULL
     OR to_regclass('public.consignment_partners') IS NULL THEN
    RAISE NOTICE 'FIX-2: set_consignment_initial_balance_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.set_consignment_initial_balance_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID := NULLIF(p_payload->>'partner_id', '')::uuid;
  v_balance_date DATE := COALESCE(NULLIF(p_payload->>'balance_date', '')::date, public.document_today());
  v_notes TEXT := NULLIF(btrim(p_payload->>'notes'), '');
  v_dispatch_no TEXT := NULLIF(btrim(p_payload->>'dispatch_no'), '');
  v_items JSONB := COALESCE(p_payload->'items', '[]'::jsonb);
  v_item JSONB;
  v_product_id UUID;
  v_quantity NUMERIC;
  v_unit_price NUMERIC;
  v_product_name TEXT;
  v_dispatch_id UUID;
  v_balance_ts TIMESTAMPTZ;
  v_inv_id UUID;
  v_delivered NUMERIC;
  v_sold NUMERIC;
  v_returned NUMERIC;
  v_partner_name TEXT;
  v_result JSONB;
  v_created_by UUID := NULLIF(p_payload->>'created_by', '')::uuid;
BEGIN
  -- Permission is checked in JS (requirePermissionAction) before this RPC is
  -- called via the service-role admin client - see create_consignment_dispatch_atomic.

  IF v_partner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_required: Tərəfdaş seçin';
  END IF;
  IF jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'items_required: Ən azı bir məhsul əlavə edin';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
    v_quantity := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_product_id IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_item: Sətirdə məhsul və ya miqdar yanlışdır';
    END IF;

    SELECT name INTO v_product_name FROM public.products WHERE id = v_product_id;
    IF v_product_name IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'product_not_found: Məhsul tapılmadı';
    END IF;
  END LOOP;

  IF v_dispatch_no IS NULL THEN
    v_dispatch_no := 'IB-' || EXTRACT(YEAR FROM v_balance_date)::text || '-' || floor(random() * 90000 + 10000)::int::text;
  END IF;

  -- Aging starts from the real-world balance date, not from today, so stock
  -- that has already been sitting with the partner for months shows up as
  -- aging immediately instead of resetting the clock on entry.
  v_balance_ts := v_balance_date::timestamptz;

  INSERT INTO public.consignment_dispatches (
    dispatch_no, partner_id, warehouse_id, warehouse_name, dispatch_date,
    status, items, notes, created_by
  )
  VALUES (
    v_dispatch_no, v_partner_id, NULL, NULL, v_balance_date,
    'initial_balance', v_items, v_notes, v_created_by
  )
  RETURNING id INTO v_dispatch_id;

  -- NOTE: no warehouse_stocks/products.stock adjustment and no stock_movements
  -- row here - that is the entire point of this RPC (see file header).
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::numeric;
    v_unit_price := COALESCE((v_item->>'unit_price')::numeric, 0);

    SELECT id, delivered_qty, sold_qty, returned_qty INTO v_inv_id, v_delivered, v_sold, v_returned
    FROM public.consignment_inventory
    WHERE partner_id = v_partner_id AND product_id = v_product_id
    FOR UPDATE;

    IF v_inv_id IS NOT NULL THEN
      v_delivered := COALESCE(v_delivered, 0) + v_quantity;
      UPDATE public.consignment_inventory
      SET delivered_qty = v_delivered,
          remaining_qty = GREATEST(0, v_delivered - COALESCE(v_sold, 0) - COALESCE(v_returned, 0)),
          unit_price = COALESCE(v_unit_price, unit_price),
          product_name = COALESCE(v_item->>'product_name', product_name),
          product_code = COALESCE(v_item->>'product_code', product_code),
          category = COALESCE(v_item->>'category', category),
          unit = COALESCE(v_item->>'unit', unit),
          last_dispatch_at = LEAST(COALESCE(last_dispatch_at, v_balance_ts), v_balance_ts),
          updated_at = NOW()
      WHERE id = v_inv_id;
    ELSE
      INSERT INTO public.consignment_inventory (
        partner_id, product_id, product_code, product_name, category, unit,
        delivered_qty, sold_qty, returned_qty, remaining_qty, unit_price,
        last_dispatch_at, updated_at
      )
      VALUES (
        v_partner_id, v_product_id, v_item->>'product_code', v_item->>'product_name',
        v_item->>'category', COALESCE(v_item->>'unit', 'Ədəd'),
        v_quantity, 0, 0, v_quantity, v_unit_price, v_balance_ts, NOW()
      );
    END IF;
  END LOOP;

  SELECT COALESCE(company_name, name) INTO v_partner_name
  FROM public.consignment_partners WHERE id = v_partner_id;

  SELECT to_jsonb(d) || jsonb_build_object('partner_name', v_partner_name)
  INTO v_result
  FROM public.consignment_dispatches d
  WHERE d.id = v_dispatch_id;

  RETURN v_result;
END;
$function$
$def$;
END $fix2$;

-- settle_consignment_partner_atomic: raise
DO $fix2$
BEGIN
  -- Only where the module is installed (consignment_inventory, consignment_monthly_reports, consignment_partners).
  IF to_regprocedure('public.settle_consignment_partner_atomic(jsonb)') IS NULL
     OR to_regclass('public.consignment_inventory') IS NULL
     OR to_regclass('public.consignment_monthly_reports') IS NULL
     OR to_regclass('public.consignment_partners') IS NULL THEN
    RAISE NOTICE 'FIX-2: settle_consignment_partner_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.settle_consignment_partner_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_partner_id UUID := NULLIF(p_payload->>'partner_id', '')::uuid;

  v_period TEXT := p_payload->>'report_period';

  v_sales_rep_id UUID := NULLIF(p_payload->>'sales_rep_id', '')::uuid;

  v_sales_rep_name TEXT := NULLIF(p_payload->>'sales_rep_name', '');

  v_notes TEXT := NULLIF(btrim(p_payload->>'notes'), '');

  v_return_warehouse_id UUID := NULLIF(p_payload->>'return_warehouse_id', '')::uuid;

  v_report_no TEXT := NULLIF(btrim(p_payload->>'report_no'), '');

  v_lines JSONB := COALESCE(p_payload->'lines', '[]'::jsonb);

  v_line JSONB;

  v_product_id UUID;

  v_qty_sold NUMERIC;

  v_qty_returned NUMERIC;

  v_unit_price NUMERIC;

  v_inv RECORD;

  v_sold_items JSONB := '[]'::jsonb;

  v_returned_items JSONB := '[]'::jsonb;

  v_total_amount NUMERIC := 0;

  v_now TIMESTAMPTZ := NOW();

  v_partner RECORD;

  v_partner_name TEXT;

  v_sale_id UUID;

  v_invoice_no TEXT;

  v_journal_id UUID;

  v_report_id UUID;

  v_result JSONB;

  v_any_sold BOOLEAN := FALSE;

  v_any_returned BOOLEAN := FALSE;

  v_created_by UUID := NULLIF(p_payload->>'created_by', '')::uuid;

BEGIN

  -- Permission is checked in JS (requirePermissionAction) before this RPC is

  -- called via the service-role admin client - see create_consignment_dispatch_atomic.



  IF v_partner_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_required: Tərəfdaş seçin';

  END IF;

  IF v_period IS NULL OR v_period !~ '^\d{4}-\d{2}$' THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_period: Dövr YYYY-MM formatında olmalıdır';

  END IF;

  IF EXISTS (

    SELECT 1 FROM public.consignment_monthly_reports

    WHERE partner_id = v_partner_id AND report_period = v_period

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'already_settled: Bu tərəfdaş üçün həmin ay artıq hesabat yazılıb';

  END IF;

  IF jsonb_array_length(v_lines) = 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'lines_required: Ən azı bir sətir daxil edin';

  END IF;



  SELECT * INTO v_partner FROM public.consignment_partners WHERE id = v_partner_id;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';

  END IF;

  v_partner_name := COALESCE(v_partner.company_name, v_partner.name);



  -- Validate + lock every touched consignment_inventory row up front.

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)

  LOOP

    v_product_id := NULLIF(v_line->>'product_id', '')::uuid;

    v_qty_sold := COALESCE((v_line->>'quantity_sold')::numeric, 0);

    v_qty_returned := COALESCE((v_line->>'quantity_returned')::numeric, 0);

    IF v_product_id IS NULL OR (v_qty_sold <= 0 AND v_qty_returned <= 0) THEN

      CONTINUE;

    END IF;



    SELECT * INTO v_inv FROM public.consignment_inventory

    WHERE partner_id = v_partner_id AND product_id = v_product_id

    FOR UPDATE;



    IF NOT FOUND THEN

      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'product_not_in_consignment: Məhsul tərəfdaş stokunda yoxdur';

    END IF;



    IF (v_qty_sold + v_qty_returned) - GREATEST(0, v_inv.delivered_qty - v_inv.sold_qty - v_inv.returned_qty) > 0.0001 THEN

      RAISE EXCEPTION USING ERRCODE = '22023',

              MESSAGE = 'qty_exceeds_remaining: ' || format('%s: satılan + qaytarılan miqdar qalıqdan çoxdur', v_inv.product_name);

    END IF;

  END LOOP;



  IF v_return_warehouse_id IS NULL THEN

    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)

    LOOP

      IF COALESCE((v_line->>'quantity_returned')::numeric, 0) > 0 THEN

        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'return_warehouse_required: Qaytarılan mal üçün anbar seçin';

      END IF;

    END LOOP;

  END IF;



  -- Build sold/returned line snapshots and apply stock/inventory changes.

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)

  LOOP

    v_product_id := NULLIF(v_line->>'product_id', '')::uuid;

    v_qty_sold := COALESCE((v_line->>'quantity_sold')::numeric, 0);

    v_qty_returned := COALESCE((v_line->>'quantity_returned')::numeric, 0);

    IF v_product_id IS NULL OR (v_qty_sold <= 0 AND v_qty_returned <= 0) THEN

      CONTINUE;

    END IF;



    SELECT * INTO v_inv FROM public.consignment_inventory

    WHERE partner_id = v_partner_id AND product_id = v_product_id

    FOR UPDATE;



    v_unit_price := COALESCE((v_line->>'unit_price')::numeric, v_inv.unit_price);



    IF v_qty_sold > 0 THEN

      v_any_sold := TRUE;

      v_total_amount := v_total_amount + (v_qty_sold * v_unit_price);

      v_sold_items := v_sold_items || jsonb_build_array(jsonb_build_object(

        'product_id', v_product_id,

        'product_code', v_inv.product_code,

        'product_name', v_inv.product_name,

        'quantity_sold', v_qty_sold,

        'unit_price', v_unit_price,

        'total_price', v_qty_sold * v_unit_price

      ));

    END IF;



    IF v_qty_returned > 0 THEN

      v_any_returned := TRUE;

      v_returned_items := v_returned_items || jsonb_build_array(jsonb_build_object(

        'product_id', v_product_id,

        'product_code', v_inv.product_code,

        'product_name', v_inv.product_name,

        'quantity', v_qty_returned,

        'unit', v_inv.unit,

        'unit_price', v_unit_price

      ));



      -- LOT-3: a return goes back to the lots that went out to this partner (latest first).

      PERFORM public.lot_ctx_begin(jsonb_build_object(

        'doc_type', 'consignment_settlement', 'product_id', v_product_id,

        'counterparty_type', 'partner', 'counterparty_id', v_partner_id,

        'lots', public._lot_partner_return_lots(v_partner_id, v_product_id, v_qty_returned),

        'new_lot', jsonb_build_object('origin_type', 'return')));

      PERFORM public.consignment_adjust_warehouse_stock(v_product_id, v_return_warehouse_id, v_qty_returned);

      PERFORM public.lot_ctx_end();



      INSERT INTO public.stock_movements (

        product_id, warehouse_id, movement_type, quantity, unit,

        reference_type, reference_id, description, created_by

      )

      VALUES (

        v_product_id, v_return_warehouse_id, 'in', v_qty_returned, COALESCE(v_inv.unit, 'Ədəd'),

        'consignment_return', v_partner_id,

        format('Əmanət hesablaşması qaytarma — %s %s', v_partner_name, v_period), v_created_by

      );

    END IF;



    UPDATE public.consignment_inventory

    SET sold_qty = sold_qty + v_qty_sold,

        returned_qty = returned_qty + v_qty_returned,

        remaining_qty = GREATEST(0, v_inv.delivered_qty - (v_inv.sold_qty + v_qty_sold) - (v_inv.returned_qty + v_qty_returned)),

        updated_at = v_now

    WHERE id = v_inv.id;

  END LOOP;



  IF NOT v_any_sold AND NOT v_any_returned THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'nothing_to_settle: Satılan və ya qaytarılan məhsul daxil edin';

  END IF;



  IF v_any_sold THEN

    v_invoice_no := 'CNS-' || EXTRACT(YEAR FROM v_now)::text || '-' || floor(random() * 90000 + 10000)::int::text;



    INSERT INTO public.sales (

      doc_no, invoice_number, doc_date, customer_id, customer_name, warehouse_name,

      subtotal, discount_total, vat_total, total_amount, paid_amount, remaining_balance,

      note, notes

    )

    VALUES (

      v_invoice_no, v_invoice_no, (v_period || '-01')::date, v_partner.customer_id, v_partner_name,

      'Əmanət / ' || v_partner_name,

      v_total_amount, 0, 0, v_total_amount, 0, v_total_amount,

      format('Əmanət satış hesabatı %s', v_period), format('Consignment settlement %s', v_period)

    )

    RETURNING id INTO v_sale_id;



    INSERT INTO public.sale_items (

      sale_id, product_id, product_code, product_name, warehouse_id, warehouse_name,

      quantity, unit, unit_price, discount_percent, vat_rate, line_total, extra_info

    )

    SELECT

      v_sale_id,

      (item->>'product_id')::uuid,

      item->>'product_code',

      item->>'product_name',

      NULL,

      'Əmanət / ' || v_partner_name,

      (item->>'quantity_sold')::numeric,

      'Ədəd',

      (item->>'unit_price')::numeric,

      0, 0,

      (item->>'total_price')::numeric,

      NULL

    FROM jsonb_array_elements(v_sold_items) AS item;



    v_journal_id := public.post_sale_invoice_gl_journal(

      v_sale_id, v_invoice_no, v_total_amount, v_partner.customer_id,

      'consignment_settlement:' || v_sale_id::text

    );



    IF v_partner.customer_id IS NOT NULL THEN

      PERFORM public.refresh_customer_ar_balance(v_partner.customer_id);

    END IF;

  END IF;



  IF v_report_no IS NULL THEN

    v_report_no := 'CM-' || EXTRACT(YEAR FROM v_now)::text || '-' || floor(random() * 90000 + 10000)::int::text;

  END IF;



  INSERT INTO public.consignment_monthly_reports (

    report_no, partner_id, report_period, sold_items, returned_items, total_amount,

    invoice_id, notes, sales_rep_id, sales_rep_name, created_by

  )

  VALUES (

    v_report_no, v_partner_id, v_period, v_sold_items, v_returned_items, v_total_amount,

    v_sale_id, v_notes, v_sales_rep_id, v_sales_rep_name, v_created_by

  )

  RETURNING id INTO v_report_id;



  SELECT to_jsonb(r) || jsonb_build_object('partner_name', v_partner_name)

  INTO v_result

  FROM public.consignment_monthly_reports r

  WHERE r.id = v_report_id;



  RETURN v_result;

END;

$function$
$def$;
END $fix2$;

-- sync_journal_entry_document_fields: today
CREATE OR REPLACE FUNCTION public.sync_journal_entry_document_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.date IS NULL THEN
    NEW.date := COALESCE((NEW.entry_date::timestamptz), NEW.posted_at, NOW());
  END IF;

  IF NEW.document_type IS NULL AND NEW.source_type IS NOT NULL THEN
    NEW.document_type := NEW.source_type;
  END IF;

  IF NEW.document_id IS NULL AND NEW.source_id IS NOT NULL THEN
    NEW.document_id := NEW.source_id;
  END IF;

  IF NEW.description IS NULL AND NEW.memo IS NOT NULL THEN
    NEW.description := NEW.memo;
  END IF;

  IF NEW.source_type IS NULL AND NEW.document_type IS NOT NULL THEN
    NEW.source_type := NEW.document_type;
  END IF;

  IF NEW.source_id IS NULL AND NEW.document_id IS NOT NULL THEN
    NEW.source_id := NEW.document_id;
  END IF;

  IF NEW.memo IS NULL AND NEW.description IS NOT NULL THEN
    NEW.memo := NEW.description;
  END IF;

  IF NEW.entry_date IS NULL AND NEW.date IS NOT NULL THEN
    NEW.entry_date := (NEW.date AT TIME ZONE 'Asia/Baku')::date;
  END IF;

  RETURN NEW;
END;
$function$;

-- validate_transaction_row: raise
CREATE OR REPLACE FUNCTION public.validate_transaction_row()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$

BEGIN

  IF NEW.account_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'account_id_required: Kassa/bank hesabı (account_id) mütləqdir';

  END IF;



  IF NEW.amount IS NULL OR NEW.amount <= 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_amount: Əməliyyat məbləği sıfırdan böyük olmalıdır';

  END IF;



  IF NEW.type IS DISTINCT FROM 'Mədaxil' AND NEW.type IS DISTINCT FROM 'Məxaric' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_transaction_type: Əməliyyat növü Mədaxil və ya Məxaric olmalıdır';

  END IF;



  RETURN NEW;

END;

$function$;

-- 1. today, column defaults: a document or journal row inserted without its date gets the Baku date too.
-- Tables of optional modules are changed only where the module is installed.
ALTER TABLE public.journal_entries ALTER COLUMN entry_date SET DEFAULT public.document_today();
ALTER TABLE public.sales ALTER COLUMN doc_date SET DEFAULT public.document_today();
ALTER TABLE public.purchases ALTER COLUMN doc_date SET DEFAULT public.document_today();
DO $$
BEGIN
  IF to_regclass('public.expenses') IS NOT NULL THEN
    ALTER TABLE public.expenses ALTER COLUMN expense_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.production_expenses') IS NOT NULL THEN
    ALTER TABLE public.production_expenses ALTER COLUMN expense_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.employee_advances') IS NOT NULL THEN
    ALTER TABLE public.employee_advances ALTER COLUMN request_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.inventory_initial_balances') IS NOT NULL THEN
    ALTER TABLE public.inventory_initial_balances ALTER COLUMN doc_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.inventory_writeoffs') IS NOT NULL THEN
    ALTER TABLE public.inventory_writeoffs ALTER COLUMN writeoff_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.stock_transfers') IS NOT NULL THEN
    ALTER TABLE public.stock_transfers ALTER COLUMN transfer_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.consignment_dispatches') IS NOT NULL THEN
    ALTER TABLE public.consignment_dispatches ALTER COLUMN dispatch_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.consignment_orders') IS NOT NULL THEN
    ALTER TABLE public.consignment_orders ALTER COLUMN order_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.consignment_returns') IS NOT NULL THEN
    ALTER TABLE public.consignment_returns ALTER COLUMN return_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.contracts') IS NOT NULL THEN
    ALTER TABLE public.contracts ALTER COLUMN contract_date SET DEFAULT public.document_today();
  END IF;
  IF to_regclass('public.production_contracts') IS NOT NULL THEN
    ALTER TABLE public.production_contracts ALTER COLUMN contract_date SET DEFAULT public.document_today();
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
