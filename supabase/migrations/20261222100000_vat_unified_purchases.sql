-- ============================================================================
-- VAT-U2: one VAT model for purchase invoices, behind company_settings.vat_unified_enabled (app flag
-- VAT_UNIFIED), the same switch as VAT-U1 (sales, 20261220100000).
--
-- With the setting on there is no "official / unofficial" purchase. Every line carries input VAT at the
-- company rate (tax_payroll_config.default_vat_rate, 18%) unless a user with can_change_vat (admins always)
-- sets it to 0 with a reason stored on the invoice (a supplier who is not a VAT payer). There is no
-- legal-entity rule on purchases: a company supplier may be outside VAT.
-- Supplier prices are entered with VAT included by default (company_settings.purchase_price_includes_vat);
-- one invoice can say its prices exclude VAT (header prices_include_vat = false).
--
-- save_purchase_invoice_draft (and so posting and amending, which go through it) computes the header from
-- the lines instead of trusting the client:
--   line gross   = qty × price, in AZN (× exchange rate for a foreign-currency line)
--   line VAT     = round(gross × r / (100 + r), 2)   prices include VAT
--                  round(gross × r / 100, 2)         prices exclude VAT
--   additional expenses carry no VAT (other parties, as before)
--   total_amount = Σ gross + expenses (+ VAT when prices exclude it); debt_amount = total − paid
--   vat_amount = Σ VAT; subtotal_amount = items net; grand_total = total; vat_rate = highest line rate;
--   vat_mode 'inclusive' / 'exclusive' (or 'none' without VAT); is_official = false.
-- Each line keeps its rate in purchase_items.vat_rate (new; NULL on older lines).
-- The ledger already splits purchases.vat_amount to vat_input 241.01 when VAT_GL is on
-- (post_purchase_bill_gl_journal). Its net FIFO layers for VAT-inclusive prices now follow each line's rate
-- (a line at 0% keeps its full cost) when the lines carry rates; older purchases scale as before.
-- With the setting off every function behaves exactly as before. Needs 20261220100000_vat_unified_sales.sql.
-- Safe to re-run.
-- ============================================================================

-- ─── 1. Settings and columns ────────────────────────────────────────────────
ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS purchase_price_includes_vat BOOLEAN NOT NULL DEFAULT true;
COMMENT ON COLUMN public.company_settings.purchase_price_includes_vat IS
  'VAT-U2: supplier prices are entered with VAT included (true, default) or without it (false); one invoice may differ.';

ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS vat_override_reason TEXT;
COMMENT ON COLUMN public.purchases.vat_override_reason IS
  'VAT-U2: why one or more lines carry less input VAT than the company rate (required then; can_change_vat).';

-- purchase_items belongs to the purchases module, which a tenant may not have.
DO $$
BEGIN
  IF to_regclass('public.purchase_items') IS NOT NULL THEN
    ALTER TABLE public.purchase_items ADD COLUMN IF NOT EXISTS vat_rate NUMERIC;
    COMMENT ON COLUMN public.purchase_items.vat_rate IS
      'VAT-U2: the line''s input VAT rate (company rate or 0); NULL on lines saved before VAT_UNIFIED.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public._vat_unified_purchase_price_includes_vat()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(bool_and(purchase_price_includes_vat), true) FROM public.company_settings;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_purchase_price_includes_vat() FROM PUBLIC, anon, authenticated;

-- VAT-U1's settings plus how supplier prices are entered by default.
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
    'purchase_price_includes_vat', public._vat_unified_purchase_price_includes_vat(),
    'can_change_vat', public.is_active_user() AND (public.user_is_admin() OR public.has_permission('can_change_vat'))
  );
$$;
REVOKE ALL ON FUNCTION public.vat_unified_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_unified_settings() TO authenticated, service_role;

-- ─── 2. Header of a purchase invoice from its lines ─────────────────────────
-- Called by save_purchase_invoice_draft after the lines are saved, only while the setting is on.
-- p_header: the header the client sent (prices_include_vat, vat_override_reason); p_items: the saved lines
-- as sent (their currency and exchange rate are not columns the draft stores).
CREATE OR REPLACE FUNCTION public._vat_unified_purchase_apply(p_purchase_id UUID, p_header JSONB, p_items JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rate      NUMERIC := public._vat_unified_company_rate();
  v_inclusive BOOLEAN := COALESCE((NULLIF(p_header ->> 'prices_include_vat', ''))::boolean,
                                  public._vat_unified_purchase_price_includes_vat());
  v_reason    TEXT := NULLIF(btrim(COALESCE(p_header ->> 'vat_override_reason', '')), '');
  v_purchase  RECORD;
  r           RECORD;
  v_items     NUMERIC := 0;   -- Σ line gross (AZN)
  v_top_rate  NUMERIC := 0;
  v_reduced   BOOLEAN := false;
  v_vat       NUMERIC := 0;
  v_total     NUMERIC;
BEGIN
  SELECT p.id, COALESCE(p.paid_amount, 0) AS paid_amount, COALESCE(p.additional_expenses_total, 0) AS extras
    INTO v_purchase
    FROM public.purchases p WHERE p.id = p_purchase_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'purchase_not_found: Alış sənədi tapılmadı';
  END IF;

  FOR r IN
    SELECT COALESCE(NULLIF(i ->> 'quantity', '')::numeric, 0) AS qty,
           COALESCE(NULLIF(i ->> 'unit_price', '')::numeric, 0) AS price,
           COALESCE(NULLIF(i ->> 'vat_rate', '')::numeric, v_rate) AS rate,
           NULLIF(i ->> 'product_id', '') IS NOT NULL AS has_product,
           CASE WHEN COALESCE(NULLIF(i ->> 'currency', ''), 'AZN') = 'AZN' THEN 1
                ELSE COALESCE(NULLIF(NULLIF(i ->> 'exchange_rate', '')::numeric, 0), 1) END AS mult
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) i
  LOOP
    IF r.rate <> 0 AND r.rate <> v_rate THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_rate_invalid: Sətirin ƏDV dərəcəsi %s%% ola bilməz (şirkətin dərəcəsi %s%% və ya 0)',
        trim_scale(r.rate), trim_scale(v_rate));
    END IF;
    IF r.has_product AND r.rate < v_rate THEN
      v_reduced := true;
    END IF;
    v_top_rate := GREATEST(v_top_rate, r.rate);
    v_items := v_items + r.qty * r.price * r.mult;
    v_vat := v_vat + public._vat_unified_vat_of(r.qty * r.price * r.mult, r.rate, v_inclusive);
  END LOOP;

  -- Lower input VAT than the company rate: a permission and a reason.
  IF v_reduced THEN
    IF auth.uid() IS NOT NULL
       AND NOT (public.user_is_admin() OR public.has_permission('can_change_vat')) THEN
      RAISE EXCEPTION USING ERRCODE = '42501',
        MESSAGE = 'vat_change_forbidden: ƏDV-ni dəyişmək üçün icazəniz yoxdur';
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'vat_reason_required: ƏDV-siz alışın səbəbini yazın';
    END IF;
  END IF;

  -- The lines keep their rate (a line sent without one has the company rate).
  UPDATE public.purchase_items SET vat_rate = v_rate
  WHERE purchase_id = p_purchase_id AND vat_rate IS NULL;

  v_total := ROUND(v_items + v_purchase.extras, 2);
  IF NOT v_inclusive THEN
    v_total := v_total + v_vat;
  END IF;

  UPDATE public.purchases SET
    total_amount = v_total,
    debt_amount = GREATEST(v_total - v_purchase.paid_amount, 0),
    is_official = false,
    vat_mode = CASE WHEN v_vat > 0 THEN CASE WHEN v_inclusive THEN 'inclusive' ELSE 'exclusive' END ELSE 'none' END,
    vat_rate = v_top_rate,
    vat_amount = v_vat,
    subtotal_amount = ROUND(v_items, 2) - CASE WHEN v_inclusive THEN v_vat ELSE 0 END,
    grand_total = v_total,
    vat_override_reason = CASE WHEN v_reduced THEN v_reason END
  WHERE id = p_purchase_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_purchase_apply(UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;

-- ─── 3. Net FIFO layers per line rate ───────────────────────────────────────
-- The 20261213100000 body (VAT-1) plus one branch: when the purchase lines carry their own VAT rate
-- (VAT-U2), each product's layer loses only its own lines' VAT, and its share of the additional expenses
-- (which carry no VAT) stays whole. Without line rates: exactly as before.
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
  SELECT SUM(COALESCE(quantity, 0) * COALESCE(unit_price, 0)) INTO v_gross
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
             SUM(COALESCE(pi.quantity, 0) * COALESCE(pi.unit_price, 0)) AS gross,
             SUM(COALESCE(pi.quantity, 0) * COALESCE(pi.unit_price, 0) * 100 / (100 + COALESCE(pi.vat_rate, 0))) AS net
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

-- ─── 4. save_purchase_invoice_draft ─────────────────────────────────────────
-- The 20261217100000 body; the only changes: purchase_items.vat_rate from the line (NULL when not sent, as
-- the old forms do) and the VAT-U2 block before the RETURN.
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
      lot_no, supplier_batch_no, mfg_date, exp_date, vat_rate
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
      NULLIF(v_item->>'vat_rate', '')::numeric
    );
  END LOOP;
  SELECT invoice_number INTO v_invoice_number FROM purchases WHERE id = v_purchase_id;
  -- VAT-U2 (company_settings.vat_unified_enabled): the header comes from the lines, input VAT at the company
  -- rate unless lowered with can_change_vat and a reason.
  IF public.vat_unified_enabled() THEN
    PERFORM public._vat_unified_purchase_apply(v_purchase_id, v_header, v_items);
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'event_type', 'purchase_invoice_draft',
    'purchase_id', v_purchase_id,
    'invoice_number', v_invoice_number,
    'status', 'draft'
  );
END;
$function$;
