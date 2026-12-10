-- ============================================================================
-- VAT-INCL-1: "prices include VAT" turns the line prices into net prices (company_settings.vat_unified_enabled,
-- app flag VAT_UNIFIED). Needs 20261224100000.
--
-- Del: with the switch on, the sum of the lines differed from the invoice total. Now the form saves net line
-- prices (entered price / (1 + rate), 4 decimals) and the total stays what the entered prices come to:
--   2 × 59, 1 × 236, 3 × 10 at 18 %  →  2 × 50, 1 × 200, 3 × 8.4746 (25.42) = 325.42 + VAT 58.58 = 384
--
-- 1. sales.vat_inclusive / purchases.vat_inclusive (jsonb, null): the exact total and the entered prices of
--    such an invoice, so that reopening it shows the same numbers.
-- 2. _vat_unified_sale_apply / _vat_unified_purchase_apply (the 20261224100000 bodies): with header
--    vat_inclusive the lines count as net (vat_mode 'exclusive', so neither the VAT nor the FIFO layers are
--    netted twice) and VAT = that total − the net lines, as long as the total is within the cent rounding of
--    the lines. A net line counts in cents (qty × price rounded). Without the key nothing changes: an old browser tab and every saved invoice work as before.
-- 3. sale_items.unit_price / purchase_items.unit_price keep 4 decimals (they were numeric(12,2)), as
--    inventory_batches.unit_cost already does. No stored price changes. The two tables are locked while they
--    are rewritten, so run it when nobody is saving an invoice.
-- With the setting off the functions do nothing (they run only when it is on). Safe to re-run.
-- ============================================================================

ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS vat_inclusive JSONB;
COMMENT ON COLUMN public.sales.vat_inclusive IS
  'VAT-INCL-1: the prices were entered with VAT (the saved lines are net): {"total", "lines": entered prices}; null otherwise.';
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS vat_inclusive JSONB;
COMMENT ON COLUMN public.purchases.vat_inclusive IS
  'VAT-INCL-1: the prices were entered with VAT (the saved lines are net): {"total", "lines": entered prices}; null otherwise.';

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_items', 'purchase_items'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = t AND column_name = 'unit_price'
                  AND data_type = 'numeric' AND numeric_scale < 4) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN unit_price TYPE NUMERIC(14,4)', t);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public._vat_unified_sale_apply(p_sale_id UUID, p_header JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rate      NUMERIC := public._vat_unified_company_rate();
  -- VAT-U5: the invoice says whether its prices include VAT; else the mode it was saved with; else the company default.
  v_inclusive BOOLEAN := COALESCE(
    (NULLIF(p_header ->> 'prices_include_vat', ''))::boolean,
    (SELECT CASE s.vat_mode WHEN 'inclusive' THEN true WHEN 'exclusive' THEN false END FROM public.sales s WHERE s.id = p_sale_id),
    public._vat_unified_price_includes_vat());
  -- VAT-U5: one rate for the whole invoice (header vat_rate), written to every line.
  v_hrate     NUMERIC := ROUND(NULLIF(btrim(COALESCE(p_header ->> 'vat_rate', '')), '')::numeric, 2);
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
  v_gross     NUMERIC;
  v_base      NUMERIC;
  v_total     NUMERIC;
  v_legal     BOOLEAN;
  v_given     JSONB;          -- VAT-INCL-1: prices entered with VAT, the lines are net
  v_given_total NUMERIC;
  v_slack     NUMERIC := 0;   -- how far cent rounding of the net prices may move the total
  v_has_contract BOOLEAN := p_header ? 'contract_id';                         -- VAT-U4
  v_contract  UUID := NULLIF(btrim(COALESCE(p_header ->> 'contract_id', '')), '')::uuid;  -- VAT-U4
BEGIN
  SELECT s.id, s.customer_id, COALESCE(s.paid_amount, 0) AS paid_amount, s.delivery_type,
         COALESCE(s.delivery_fee, 0) AS delivery_fee, COALESCE(s.additional_expenses_total, 0) AS extras
    INTO v_sale
    FROM public.sales s WHERE s.id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'sale_not_found: Satış sənədi tapılmadı';
  END IF;

  -- VAT-INCL-1: header vat_inclusive {"total": …, "lines": […]}. A caller that does not know the key but
  -- says how its prices are (prices_include_vat) clears it; one that says neither keeps what is stored.
  v_given := CASE WHEN p_header ? 'vat_inclusive' THEN p_header -> 'vat_inclusive'
                  WHEN p_header ? 'prices_include_vat' THEN NULL
                  ELSE (SELECT s.vat_inclusive FROM public.sales s WHERE s.id = p_sale_id) END;
  IF jsonb_typeof(v_given -> 'total') IS DISTINCT FROM 'number' THEN
    v_given := NULL;
  ELSE
    v_given_total := ROUND((v_given ->> 'total')::numeric, 2);
    v_inclusive := false;   -- the saved lines are net: VAT is not taken out of them again
  END IF;

  -- VAT-U5: the invoice rate (0–100) goes to every line; lines saved without it keep their own.
  IF v_hrate IS NOT NULL THEN
    IF v_hrate < 0 OR v_hrate > 100 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_rate_invalid: ƏDV dərəcəsi %s%% ola bilməz (0 ilə 100 arası)', trim_scale(v_hrate));
    END IF;
    UPDATE public.sale_items SET vat_rate = v_hrate WHERE sale_id = p_sale_id;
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
    IF r.rate < 0 OR r.rate > 100 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_rate_invalid: ƏDV dərəcəsi %s%% ola bilməz (0 ilə 100 arası)', trim_scale(r.rate));
    END IF;
    IF r.rate < v_rate THEN
      v_reduced := true;
    END IF;
    v_top_rate := GREATEST(v_top_rate, r.rate);
    v_slack := v_slack + 0.02 * GREATEST(r.mult, 1) + ABS(r.qty) * r.mult * 0.00005 * (1 + r.rate / 100);
    v_gross := r.qty * r.price * r.mult;
    v_base := v_gross - CASE
      WHEN r.disc_type = 'fixed' THEN LEAST(r.disc, GREATEST(r.qty * r.price, 0))
      ELSE r.qty * r.price * r.disc / 100 END * r.mult;
    IF v_given IS NOT NULL THEN  -- VAT-INCL-1: a net line counts in cents
      v_gross := ROUND(v_gross, 2);
      v_base := ROUND(v_base, 2);
    END IF;
    v_subtotal := v_subtotal + v_gross;
    v_line_disc := v_line_disc + v_gross - v_base;
  END LOOP;
  v_net := v_subtotal - v_line_disc;

  -- Lower VAT than the company rate (any rate below it, VAT-U5): never for a legal-entity buyer; otherwise a
  -- permission and a reason.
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

  -- VAT-U4: the linked contract must be one of this customer's (contracts is a module: checked when installed).
  IF v_has_contract AND v_contract IS NOT NULL AND to_regclass('public.contracts') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.contracts k WHERE k.id = v_contract AND k.party_id = v_sale.customer_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'contract_party_mismatch: Müqavilə bu müştəriyə aid deyil';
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
    IF v_given IS NOT NULL THEN
      v_base := ROUND(v_base, 2);
    END IF;
    IF v_net > 0 THEN
      v_base := v_base * (1 - v_global / v_net);
    END IF;
    v_vat := v_vat + public._vat_unified_vat_of(v_base, r.rate, v_inclusive);
  END LOOP;
  -- VAT-INCL-1: delivery and extras were entered with VAT too.
  v_base := public._vat_unified_vat_of(v_extras, v_top_rate, v_inclusive OR v_given IS NOT NULL);
  v_vat := v_vat + v_base;

  v_total := ROUND(v_subtotal - v_line_disc - v_global + v_extras, 2);
  IF v_given IS NOT NULL THEN
    -- The total of the entered prices stands; VAT is the rest. A total further away than cent rounding can
    -- explain is not believed: then VAT on top of the net lines.
    IF v_top_rate > 0 AND v_given_total >= v_total
       AND ABS(v_given_total - (v_total + v_vat - v_base)) <= v_slack + 0.04 THEN
      v_vat := v_given_total - v_total + v_base;
      v_total := v_given_total;
    ELSE
      v_total := v_total + v_vat - v_base;
    END IF;
  ELSIF NOT v_inclusive THEN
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
    vat_override_reason = CASE WHEN v_reduced THEN v_reason END,
    vat_inclusive = v_given,  -- VAT-INCL-1
    contract_id = CASE WHEN v_has_contract THEN v_contract ELSE contract_id END  -- VAT-U4
  WHERE id = p_sale_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_sale_apply(UUID, JSONB) FROM PUBLIC, anon, authenticated;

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
  -- VAT-U5: one rate for the whole invoice (header vat_rate), written to every line.
  v_hrate     NUMERIC := ROUND(NULLIF(btrim(COALESCE(p_header ->> 'vat_rate', '')), '')::numeric, 2);
  v_reason    TEXT := NULLIF(btrim(COALESCE(p_header ->> 'vat_override_reason', '')), '');
  v_purchase  RECORD;
  r           RECORD;
  v_items     NUMERIC := 0;   -- Σ line gross (AZN)
  v_top_rate  NUMERIC := 0;
  v_reduced   BOOLEAN := false;
  v_vat       NUMERIC := 0;
  v_gross     NUMERIC;
  v_total     NUMERIC;
  v_given     JSONB;          -- VAT-INCL-1: prices entered with VAT, the lines are net
  v_given_total NUMERIC;
  v_slack     NUMERIC := 0;   -- how far cent rounding of the net prices may move the total
BEGIN
  SELECT p.id, COALESCE(p.paid_amount, 0) AS paid_amount, COALESCE(p.additional_expenses_total, 0) AS extras
    INTO v_purchase
    FROM public.purchases p WHERE p.id = p_purchase_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'purchase_not_found: Alış sənədi tapılmadı';
  END IF;

  -- VAT-INCL-1: header vat_inclusive {"total": …, "lines": […]}. A caller that does not know the key but
  -- says how its prices are (prices_include_vat) clears it; one that says neither keeps what is stored.
  v_given := CASE WHEN p_header ? 'vat_inclusive' THEN p_header -> 'vat_inclusive'
                  WHEN p_header ? 'prices_include_vat' THEN NULL
                  ELSE (SELECT p.vat_inclusive FROM public.purchases p WHERE p.id = p_purchase_id) END;
  IF jsonb_typeof(v_given -> 'total') IS DISTINCT FROM 'number' THEN
    v_given := NULL;
  ELSE
    v_given_total := ROUND((v_given ->> 'total')::numeric, 2);
    v_inclusive := false;   -- the saved lines are net: VAT is not taken out of them (or the FIFO layers) again
  END IF;

  IF v_hrate IS NOT NULL AND (v_hrate < 0 OR v_hrate > 100) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
      'vat_rate_invalid: ƏDV dərəcəsi %s%% ola bilməz (0 ilə 100 arası)', trim_scale(v_hrate));
  END IF;

  FOR r IN
    SELECT COALESCE(NULLIF(i ->> 'quantity', '')::numeric, 0) AS qty,
           COALESCE(NULLIF(i ->> 'unit_price', '')::numeric, 0) AS price,
           COALESCE(v_hrate, NULLIF(i ->> 'vat_rate', '')::numeric, v_rate) AS rate,
           NULLIF(i ->> 'product_id', '') IS NOT NULL AS has_product,
           CASE WHEN COALESCE(NULLIF(i ->> 'currency', ''), 'AZN') = 'AZN' THEN 1
                ELSE COALESCE(NULLIF(NULLIF(i ->> 'exchange_rate', '')::numeric, 0), 1) END AS mult
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) i
  LOOP
    IF r.rate < 0 OR r.rate > 100 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_rate_invalid: ƏDV dərəcəsi %s%% ola bilməz (0 ilə 100 arası)', trim_scale(r.rate));
    END IF;
    IF r.has_product AND r.rate < v_rate THEN
      v_reduced := true;
    END IF;
    v_top_rate := GREATEST(v_top_rate, r.rate);
    v_slack := v_slack + 0.02 * GREATEST(r.mult, 1) + ABS(r.qty) * r.mult * 0.00005 * (1 + r.rate / 100);
    v_gross := r.qty * r.price * r.mult;
    IF v_given IS NOT NULL THEN  -- VAT-INCL-1: a net line counts in cents
      v_gross := ROUND(v_gross, 2);
    END IF;
    v_items := v_items + v_gross;
    v_vat := v_vat + public._vat_unified_vat_of(v_gross, r.rate, v_inclusive);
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

  -- The lines keep their rate (a line sent without one has the company rate); VAT-U5: the invoice rate on all.
  -- (purchase_items belongs to the purchases module.)
  IF to_regclass('public.purchase_items') IS NULL THEN
    NULL;
  ELSIF v_hrate IS NOT NULL THEN
    UPDATE public.purchase_items SET vat_rate = v_hrate WHERE purchase_id = p_purchase_id;
  ELSE
    UPDATE public.purchase_items SET vat_rate = v_rate
    WHERE purchase_id = p_purchase_id AND vat_rate IS NULL;
  END IF;

  v_total := ROUND(v_items + v_purchase.extras, 2);
  IF v_given IS NOT NULL AND v_top_rate > 0 AND v_given_total >= v_total
     AND ABS(v_given_total - (v_total + v_vat)) <= v_slack + 0.04 THEN
    -- The total of the entered prices stands; VAT is the rest. A total further away than cent rounding can
    -- explain is not believed: then VAT on top of the net lines.
    v_vat := v_given_total - v_total;
    v_total := v_given_total;
  ELSIF NOT v_inclusive THEN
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
    vat_override_reason = CASE WHEN v_reduced THEN v_reason END,
    vat_inclusive = v_given  -- VAT-INCL-1
  WHERE id = p_purchase_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_purchase_apply(UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
