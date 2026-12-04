-- ============================================================================
-- VAT-U4: a sales invoice keeps its contract under VAT_UNIFIED (company_settings.vat_unified_enabled).
--
-- The contract used to travel with the "official" fields: save_sales_invoice_draft stores sales.contract_id
-- only when the header carries is_official (FIX-2), and the unified form sends no official fields, so the
-- link was lost. The invoice form now has a plain optional "Contract" field and sends header contract_id.
-- _vat_unified_sale_apply (run by save_sales_invoice_draft, and so by posting and amending) stores it in the
-- same transaction as the totals: no second client UPDATE that row security could silently drop.
--   header has contract_id  → sales.contract_id = it ('' / null clears the link)
--   header has no such key  → the link is left as it is (older callers)
-- The contract must belong to the invoice's customer (contracts.party_id = sales.customer_id).
-- Purchases need no change: save_purchase_invoice_draft and process_purchase_receipt_event already store
-- header contract_id. With the setting off nothing changes (the function only runs when it is on).
-- The only change from the 20261220100000 body is marked "VAT-U4".
-- ============================================================================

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
    vat_override_reason = CASE WHEN v_reduced THEN v_reason END,
    contract_id = CASE WHEN v_has_contract THEN v_contract ELSE contract_id END  -- VAT-U4
  WHERE id = p_sale_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_unified_sale_apply(UUID, JSONB) FROM PUBLIC, anon, authenticated;
