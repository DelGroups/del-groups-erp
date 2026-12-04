-- ============================================================================
-- VAT-U1: one VAT model for sales invoices, behind company_settings.vat_unified_enabled (app flag VAT_UNIFIED).
--
-- Del's rules (2026-12-03/04): there is no "official / unofficial" invoice any more. Every sale carries VAT at
-- the company rate (tax_payroll_config.default_vat_rate, 18%) and the entered prices include it; only a user
-- with can_change_vat (admins always) may set a line's VAT to 0, with a reason stored on the invoice; a
-- legal-entity buyer never gets 0.
--
-- With the setting on, save_sales_invoice_draft (and so posting and amending, which go through it) computes
-- the header from the saved lines instead of trusting the client:
--   line gross   = qty × price − line discount, in AZN (× exchange rate)
--   global disc. = header discount_total − Σ line discounts (0 .. Σ line gross), shared over the lines
--   line VAT     = round(base × r / (100 + r), 2)   prices include VAT (company_settings.sales_price_includes_vat)
--                  round(base × r / 100, 2)         prices exclude VAT
--   delivery and additional expenses carry VAT at the highest line rate, the same way
--   total_amount = Σ gross − discounts + delivery + extras (+ VAT when prices exclude it)
--   vat_total = vat_amount = Σ VAT; subtotal_amount = total − VAT (net); grand_total = total;
--   vat_mode 'inclusive' / 'exclusive' (or 'none' without VAT); is_official = false.
-- The GL already splits sales.vat_total to 521.01 when VAT_GL is on (post_sale_invoice_gl_journal).
-- With the setting off every function behaves exactly as before. The 6 invoices of 2026-10/12 with VAT on
-- top and is_official = false are NOT touched here: staff amend them.
-- Needs 20261217100000_entry_date_integrity.sql (latest save_sales_invoice_draft). Safe to re-run.
-- ============================================================================

-- ─── 1. Settings and columns ────────────────────────────────────────────────
ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS vat_unified_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS sales_price_includes_vat BOOLEAN NOT NULL DEFAULT true;
COMMENT ON COLUMN public.company_settings.vat_unified_enabled IS
  'VAT-U1: sales invoice totals computed from the lines (VAT at the company rate, no official flag). Off by default.';
COMMENT ON COLUMN public.company_settings.sales_price_includes_vat IS
  'VAT-U1: sale prices are entered with VAT included (true, default) or without it (false).';

ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS vat_override_reason TEXT;
COMMENT ON COLUMN public.sales.vat_override_reason IS
  'VAT-U1: why one or more lines carry less VAT than the company rate (required then; can_change_vat).';

-- True when the unified VAT model is on. Any row of company_settings with the flag counts.
CREATE OR REPLACE FUNCTION public.vat_unified_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(bool_or(vat_unified_enabled), false) FROM public.company_settings;
$$;
REVOKE ALL ON FUNCTION public.vat_unified_enabled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_unified_enabled() TO authenticated, service_role;

-- The company VAT rate: tax_payroll_config.default_vat_rate ("18", "0" or "exempt"), as the forms read it
-- (vatRateToNumber: 18, anything else 0). No setting = 18.
CREATE OR REPLACE FUNCTION public._vat_unified_company_rate()
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN s.value IS NULL OR NULLIF(btrim(s.value ->> 'default_vat_rate'), '') IS NULL THEN 18
           WHEN btrim(s.value ->> 'default_vat_rate') IN ('18', '18%') THEN 18
           ELSE 0
         END
  FROM (SELECT (SELECT value FROM public.system_settings WHERE key = 'tax_payroll_config' LIMIT 1) AS value) s;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_company_rate() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._vat_unified_price_includes_vat()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(bool_and(sales_price_includes_vat), true) FROM public.company_settings;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_price_includes_vat() FROM PUBLIC, anon, authenticated;

-- What the sales form needs: the database switch, the company rate, how prices are entered, and whether the
-- current user may lower VAT (can_change_vat; admins always).
CREATE OR REPLACE FUNCTION public.vat_unified_settings()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'enabled', public.vat_unified_enabled(),
    'rate', public._vat_unified_company_rate(),
    'price_includes_vat', public._vat_unified_price_includes_vat(),
    'can_change_vat', public.is_active_user() AND (public.user_is_admin() OR public.has_permission('can_change_vat'))
  );
$$;
REVOKE ALL ON FUNCTION public.vat_unified_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_unified_settings() TO authenticated, service_role;

-- VAT inside (p_inclusive) or on top of an amount at p_rate %, rounded to cents.
CREATE OR REPLACE FUNCTION public._vat_unified_vat_of(p_amount NUMERIC, p_rate NUMERIC, p_inclusive BOOLEAN)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
           WHEN COALESCE(p_rate, 0) <= 0 OR COALESCE(p_amount, 0) <= 0 THEN 0
           WHEN p_inclusive THEN ROUND(p_amount * p_rate / (100 + p_rate), 2)
           ELSE ROUND(p_amount * p_rate / 100, 2)
         END;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_vat_of(NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- ─── 2. Header of a sales invoice from its lines ────────────────────────────
-- Called by save_sales_invoice_draft after the lines are saved, only while the setting is on.
-- p_header: the header the client sent (discount_total for the global discount, vat_override_reason).
CREATE OR REPLACE FUNCTION public._vat_unified_sale_apply(p_sale_id UUID, p_header JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rate      NUMERIC := public._vat_unified_company_rate();
  v_inclusive BOOLEAN := public._vat_unified_price_includes_vat();
  v_reason    TEXT := NULLIF(btrim(COALESCE(p_header ->> 'vat_override_reason', '')), '');
  v_sale      RECORD;
  r           RECORD;
  v_subtotal  NUMERIC := 0;   -- Σ qty × price (AZN), before discounts
  v_line_disc NUMERIC := 0;   -- Σ line discounts (AZN)
  v_net       NUMERIC := 0;   -- Σ line gross after line discounts (AZN)
  v_global    NUMERIC := 0;   -- global discount, shared over the lines
  v_extras    NUMERIC := 0;   -- delivery + additional expenses
  v_top_rate  NUMERIC := 0;
  v_reduced   BOOLEAN := false;
  v_vat       NUMERIC := 0;
  v_base      NUMERIC;
  v_total     NUMERIC;
  v_legal     BOOLEAN;
BEGIN
  SELECT s.id, s.customer_id, COALESCE(s.paid_amount, 0) AS paid_amount, s.delivery_type,
         COALESCE(s.delivery_fee, 0) AS delivery_fee, COALESCE(s.additional_expenses_total, 0) AS extras
    INTO v_sale
    FROM public.sales s WHERE s.id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'sale_not_found: Satış sənədi tapılmadı';
  END IF;

  -- Pass 1: line amounts in AZN, and the VAT rates the lines ask for.
  FOR r IN
    SELECT COALESCE(si.quantity, 0) AS qty, COALESCE(si.unit_price, 0) AS price,
           COALESCE(si.discount_percent, 0) AS disc, COALESCE(si.discount_type, 'percentage') AS disc_type,
           COALESCE(si.vat_rate, 0) AS rate,
           CASE WHEN COALESCE(NULLIF(si.currency, ''), 'AZN') = 'AZN' THEN 1
                ELSE COALESCE(NULLIF(si.exchange_rate, 0), 1) END AS mult
      FROM public.sale_items si WHERE si.sale_id = p_sale_id
  LOOP
    IF r.rate <> 0 AND r.rate <> v_rate THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_rate_invalid: Sətirin ƏDV dərəcəsi %s%% ola bilməz (şirkətin dərəcəsi %s%% və ya 0)',
        trim_scale(r.rate), trim_scale(v_rate));
    END IF;
    IF r.rate < v_rate THEN
      v_reduced := true;
    END IF;
    v_top_rate := GREATEST(v_top_rate, r.rate);
    v_subtotal := v_subtotal + r.qty * r.price * r.mult;
    v_line_disc := v_line_disc + CASE
      WHEN r.disc_type = 'fixed' THEN LEAST(r.disc, GREATEST(r.qty * r.price, 0))
      ELSE r.qty * r.price * r.disc / 100 END * r.mult;
  END LOOP;
  v_net := v_subtotal - v_line_disc;

  -- Lower VAT than the company rate: never for a legal-entity buyer; otherwise a permission and a reason.
  IF v_reduced THEN
    SELECT COALESCE(c.entity_type = 'legal', false) INTO v_legal FROM public.customers c WHERE c.id = v_sale.customer_id;
    IF COALESCE(v_legal, false) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'vat_required_legal: Hüquqi şəxsə satışda ƏDV sıfır ola bilməz';
    END IF;
    IF auth.uid() IS NOT NULL
       AND NOT (public.user_is_admin() OR public.has_permission('can_change_vat')) THEN
      RAISE EXCEPTION USING ERRCODE = '42501',
        MESSAGE = 'vat_change_forbidden: ƏDV-ni dəyişmək üçün icazəniz yoxdur';
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'vat_reason_required: ƏDV-siz satışın səbəbini yazın';
    END IF;
  END IF;

  -- The global discount is what the header discount carries above the line discounts.
  v_global := LEAST(GREATEST(COALESCE(NULLIF(p_header ->> 'discount_total', '')::numeric, 0) - v_line_disc, 0),
                    GREATEST(v_net, 0));
  v_extras := CASE WHEN v_sale.delivery_type = 'paid' THEN v_sale.delivery_fee ELSE 0 END + v_sale.extras;

  -- Pass 2: VAT per line on its share of the amount after all discounts.
  FOR r IN
    SELECT COALESCE(si.quantity, 0) AS qty, COALESCE(si.unit_price, 0) AS price,
           COALESCE(si.discount_percent, 0) AS disc, COALESCE(si.discount_type, 'percentage') AS disc_type,
           COALESCE(si.vat_rate, 0) AS rate,
           CASE WHEN COALESCE(NULLIF(si.currency, ''), 'AZN') = 'AZN' THEN 1
                ELSE COALESCE(NULLIF(si.exchange_rate, 0), 1) END AS mult
      FROM public.sale_items si WHERE si.sale_id = p_sale_id
  LOOP
    CONTINUE WHEN r.rate = 0;
    v_base := (r.qty * r.price - CASE
                 WHEN r.disc_type = 'fixed' THEN LEAST(r.disc, GREATEST(r.qty * r.price, 0))
                 ELSE r.qty * r.price * r.disc / 100 END) * r.mult;
    IF v_net > 0 THEN
      v_base := v_base * (1 - v_global / v_net);
    END IF;
    v_vat := v_vat + public._vat_unified_vat_of(v_base, r.rate, v_inclusive);
  END LOOP;
  v_vat := v_vat + public._vat_unified_vat_of(v_extras, v_top_rate, v_inclusive);

  v_total := ROUND(v_subtotal - v_line_disc - v_global + v_extras, 2);
  IF NOT v_inclusive THEN
    v_total := v_total + v_vat;
  END IF;

  UPDATE public.sales SET
    subtotal = ROUND(v_subtotal, 2),
    discount_total = ROUND(v_line_disc + v_global, 2),
    vat_total = v_vat,
    total_amount = v_total,
    remaining_balance = GREATEST(v_total - v_sale.paid_amount, 0),
    is_official = false,
    vat_mode = CASE WHEN v_vat > 0 THEN CASE WHEN v_inclusive THEN 'inclusive' ELSE 'exclusive' END ELSE 'none' END,
    vat_rate = v_top_rate,
    vat_amount = v_vat,
    subtotal_amount = v_total - v_vat,
    grand_total = v_total,
    vat_override_reason = CASE WHEN v_reduced THEN v_reason END
  WHERE id = p_sale_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_sale_apply(UUID, JSONB) FROM PUBLIC, anon, authenticated;

-- ─── 3. save_sales_invoice_draft ────────────────────────────────────────────
-- The 20261217100000 body; the only change is the VAT-U1 block before the RETURN.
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
