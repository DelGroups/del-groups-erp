-- ============================================================================
-- VAT-1: split VAT in the general ledger (national chart), behind company_settings.vat_gl_enabled.
--
-- Until now a sales invoice posted its grand total Dt 211.01 / Kt 601.01 and a purchase invoice its grand
-- total Dt 205.01 / Kt 531.01: the VAT sat inside revenue and inventory, and 521.01 (VAT payable) never
-- received output VAT. With the setting on:
--
--   sales invoice     Dt ar_customers 211.01  total   Kt sales_revenue 601.01  total − VAT
--                                                    Kt vat_output 521.01     VAT
--   purchase invoice  Dt inventory_goods 205.01  total − VAT   Kt ap_suppliers 531.01  total
--                     Dt vat_input 241.01        VAT
--
-- A cancel or an amendment reverses the journal line by line (reverse_journal_entry), so the VAT lines are
-- mirrored with the rest; there is no separate return document in the ERP. A purchase entered with VAT
-- inside its prices (vat_mode 'inclusive') also gets net FIFO layers, so inventory and COGS carry no VAT.
-- Imports already book customs VAT Dt 241.01 and expenses split their VAT to 241.01: unchanged.
-- A document without VAT (vat_mode 'none', exempt, zero rate, production delivery) posts as before.
--
-- The database cannot read the app flag VAT_GL, so postings follow company_settings.vat_gl_enabled
-- (default false). With it false every posting is byte-identical to before. History is not re-posted:
-- vat_gl_history_gap() lists per month the VAT on documents against what the ledger holds.
-- Needs 20261211100000_coa_national_chart.sql (COA-3). Safe to re-run.
-- ============================================================================

-- ─── 1. Setting and roles ───────────────────────────────────────────────────
ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS vat_gl_enabled BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN public.company_settings.vat_gl_enabled IS
  'VAT-1: post sales/purchase VAT to vat_output (521.01) / vat_input (241.01). Off by default.';

-- Both roles exist since COA-1/COA-3; created here only on a database without them.
INSERT INTO public.gl_account_roles (role_key, coa_id, description)
SELECT v.role_key, c.id, v.description
FROM (VALUES ('vat_input', '241.01', 'Recoverable (input) VAT'),
             ('vat_output', '521.01', 'Output VAT payable')) AS v(role_key, code, description)
JOIN public.chart_of_accounts c ON c.code = v.code
ON CONFLICT (role_key) DO NOTHING;

-- True when the VAT split is on. Any row of company_settings with the flag counts.
CREATE OR REPLACE FUNCTION public.vat_gl_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(bool_or(vat_gl_enabled), false) FROM public.company_settings;
$$;
REVOKE ALL ON FUNCTION public.vat_gl_enabled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_gl_enabled() TO authenticated, service_role;

-- ─── 2. VAT of a document ───────────────────────────────────────────────────
-- Sales: vat_total is written with the draft, before posting (official VAT; line VAT is 0 when the
-- invoice is not official). Used only when 0 < VAT < total.
CREATE OR REPLACE FUNCTION public._vat_gl_sale_vat(p_sale_id UUID, p_total NUMERIC)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE WHEN v > 0 AND v < ROUND(COALESCE(p_total, 0), 2) THEN v ELSE 0 END
  FROM (SELECT ROUND(COALESCE((SELECT s.vat_total FROM public.sales s WHERE s.id = p_sale_id), 0), 2) AS v) x;
$$;
REVOKE ALL ON FUNCTION public._vat_gl_sale_vat(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;

-- Purchases: vat_amount and vat_mode come with the draft header. No VAT unless the mode is
-- exclusive or inclusive and 0 < VAT < total.
CREATE OR REPLACE FUNCTION public._vat_gl_purchase_vat(p_purchase_id UUID, p_total NUMERIC)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE WHEN v > 0 AND v < ROUND(COALESCE(p_total, 0), 2) THEN v ELSE 0 END
  FROM (SELECT COALESCE((SELECT ROUND(COALESCE(p.vat_amount, 0), 2) FROM public.purchases p
                         WHERE p.id = p_purchase_id AND p.vat_mode IN ('exclusive', 'inclusive')), 0) AS v) x;
$$;
REVOKE ALL ON FUNCTION public._vat_gl_purchase_vat(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;

-- Net FIFO layers for a purchase whose prices include VAT: every layer of the purchase is scaled by
-- (items gross − VAT) / items gross. Called once, when the purchase journal is first created.
CREATE OR REPLACE FUNCTION public._vat_gl_net_purchase_layers(p_purchase_id UUID, p_vat NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_gross NUMERIC;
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
  UPDATE public.inventory_batches
  SET unit_cost = ROUND(unit_cost * (v_gross - p_vat) / v_gross, 4)
  WHERE document_type = 'purchase' AND document_id = p_purchase_id;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_gl_net_purchase_layers(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;

-- ─── 3. Sales invoice journal ───────────────────────────────────────────────
-- With the setting off, or no VAT on the invoice: exactly the COA-2 body.
CREATE OR REPLACE FUNCTION public.post_sale_invoice_gl_journal(p_sale_id uuid, p_doc_no text, p_total numeric, p_customer_id uuid, p_idempotency text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID;
  v_vat NUMERIC := 0;
BEGIN
  v_partner_id := public.resolve_unified_partner_id(p_customer_id, NULL);

  IF public.vat_gl_enabled() THEN
    v_vat := public._vat_gl_sale_vat(p_sale_id, p_total);
  END IF;

  IF v_vat > 0 THEN
    RETURN public.create_journal_entry(
      jsonb_build_object(
        'document_type', 'invoice',
        'document_id', p_sale_id,
        'source_type', 'invoice',
        'source_id', p_sale_id,
        'idempotency_key', COALESCE(p_idempotency, 'sale_invoice:' || p_sale_id::text),
        'description', format('Satış fakturası %s', p_doc_no),
        'memo', format('Satış fakturası %s', p_doc_no),
        'lines', jsonb_build_array(
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('ar_customers'),
            'debit', p_total,
            'credit', 0,
            'partner_type', 'partner',
            'partner_id', v_partner_id,
            'line_memo', 'Müştəri borcları — ' || p_doc_no
          ),
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('sales_revenue'),
            'debit', 0,
            'credit', p_total - v_vat,
            'line_memo', 'Satış gəliri — ' || p_doc_no
          ),
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('vat_output'),
            'debit', 0,
            'credit', v_vat,
            'line_memo', 'ƏDV — ' || p_doc_no
          )
        )
      )
    );
  END IF;

  RETURN public.create_journal_entry(
    jsonb_build_object(
      'document_type', 'invoice',
      'document_id', p_sale_id,
      'source_type', 'invoice',
      'source_id', p_sale_id,
      'idempotency_key', COALESCE(p_idempotency, 'sale_invoice:' || p_sale_id::text),
      'description', format('Satış fakturası %s', p_doc_no),
      'memo', format('Satış fakturası %s', p_doc_no),
      'lines', jsonb_build_array(
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('ar_customers'),
          'debit', p_total,
          'credit', 0,
          'partner_type', 'partner',
          'partner_id', v_partner_id,
          'line_memo', 'Müştəri borcları — ' || p_doc_no
        ),
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('sales_revenue'),
          'debit', 0,
          'credit', p_total,
          'line_memo', 'Satış gəliri — ' || p_doc_no
        )
      )
    )
  );
END;
$function$;

-- ─── 4. Purchase invoice journal ────────────────────────────────────────────
-- With the setting off, or no VAT on the purchase: exactly the COA-2 body.
CREATE OR REPLACE FUNCTION public.post_purchase_bill_gl_journal(p_purchase_id uuid, p_invoice_number text, p_total numeric, p_supplier_id uuid, p_idempotency text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID;
  v_vat NUMERIC := 0;
  v_key TEXT;
  v_new BOOLEAN;
BEGIN
  v_partner_id := public.resolve_unified_partner_id(NULL, p_supplier_id);

  IF public.vat_gl_enabled() THEN
    v_vat := public._vat_gl_purchase_vat(p_purchase_id, p_total);
  END IF;

  IF v_vat > 0 THEN
    v_key := COALESCE(p_idempotency, 'purchase_receipt:' || p_purchase_id::text);
    -- A repeated call returns the existing journal and must not scale the layers again.
    v_new := NOT EXISTS (SELECT 1 FROM public.journal_entries WHERE idempotency_key = v_key);
    IF v_new THEN
      PERFORM public._vat_gl_net_purchase_layers(p_purchase_id, v_vat);
    END IF;
    RETURN public.create_journal_entry(
      jsonb_build_object(
        'document_type', 'bill',
        'document_id', p_purchase_id,
        'source_type', 'bill',
        'source_id', p_purchase_id,
        'idempotency_key', v_key,
        'description', format('Alış fakturası %s', p_invoice_number),
        'memo', format('Alış fakturası %s', p_invoice_number),
        'lines', jsonb_build_array(
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('inventory_goods'),
            'debit', p_total - v_vat,
            'credit', 0,
            'line_memo', 'Alış / inventar — ' || p_invoice_number
          ),
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('vat_input'),
            'debit', v_vat,
            'credit', 0,
            'line_memo', 'ƏDV — ' || p_invoice_number
          ),
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('ap_suppliers'),
            'debit', 0,
            'credit', p_total,
            'partner_type', 'partner',
            'partner_id', v_partner_id,
            'line_memo', 'Təchizatçı borcları — ' || p_invoice_number
          )
        )
      )
    );
  END IF;

  RETURN public.create_journal_entry(
    jsonb_build_object(
      'document_type', 'bill',
      'document_id', p_purchase_id,
      'source_type', 'bill',
      'source_id', p_purchase_id,
      'idempotency_key', COALESCE(p_idempotency, 'purchase_receipt:' || p_purchase_id::text),
      'description', format('Alış fakturası %s', p_invoice_number),
      'memo', format('Alış fakturası %s', p_invoice_number),
      'lines', jsonb_build_array(
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('inventory_goods'),
          'debit', p_total,
          'credit', 0,
          'line_memo', 'Alış / inventar — ' || p_invoice_number
        ),
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('ap_suppliers'),
          'debit', 0,
          'credit', p_total,
          'partner_type', 'partner',
          'partner_id', v_partner_id,
          'line_memo', 'Təchizatçı borcları — ' || p_invoice_number
        )
      )
    )
  );
END;
$function$;

-- ─── 5. History: VAT on documents vs the ledger, per month (read-only) ──────
-- doc_* = VAT stored on posted documents of the month; gl_* = what the ledger holds on vat_output /
-- vat_input from sales / purchase invoice journals of the month (cancelled ones net to zero);
-- *_gap = doc − gl (what history would need if Del decides to re-post). gl_*_total = the whole account
-- for the month, every source (imports, expenses, founder withdrawals, manual entries).
CREATE OR REPLACE FUNCTION public.vat_gl_history_gap()
RETURNS TABLE (month DATE, doc_output_vat NUMERIC, gl_output_vat NUMERIC, output_gap NUMERIC,
               doc_input_vat NUMERIC, gl_input_vat NUMERIC, input_gap NUMERIC,
               gl_output_total NUMERIC, gl_input_total NUMERIC)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_out UUID := public.resolve_coa_id(public.gl_account_code_for_role('vat_output'));
  v_in  UUID := public.resolve_coa_id(public.gl_account_code_for_role('vat_input'));
BEGIN
  IF NOT public.require_permission('can_view_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Maliyyə məlumatlarına baxmaq icazəniz yoxdur';
  END IF;
  RETURN QUERY
  WITH docs AS (
    SELECT date_trunc('month', s.doc_date)::date AS m, ROUND(COALESCE(s.vat_total, 0), 2) AS o, 0::numeric AS i
    FROM public.sales s WHERE s.status = 'posted' AND COALESCE(s.vat_total, 0) <> 0
    UNION ALL
    SELECT date_trunc('month', p.doc_date)::date, 0, ROUND(COALESCE(p.vat_amount, 0), 2)
    FROM public.purchases p
    WHERE p.status = 'posted' AND p.vat_mode IN ('exclusive', 'inclusive') AND COALESCE(p.vat_amount, 0) <> 0
  ),
  gl AS (
    SELECT date_trunc('month', e.entry_date)::date AS m,
           CASE WHEN l.coa_id = v_out AND e.source_type = 'invoice' THEN l.credit - l.debit ELSE 0 END AS o,
           CASE WHEN l.coa_id = v_in AND e.source_type = 'bill' THEN l.debit - l.credit ELSE 0 END AS i,
           CASE WHEN l.coa_id = v_out THEN l.credit - l.debit ELSE 0 END AS ot,
           CASE WHEN l.coa_id = v_in THEN l.debit - l.credit ELSE 0 END AS it
    FROM public.journal_entry_lines l
    JOIN public.journal_entries e ON e.id = l.journal_entry_id
    WHERE l.coa_id IN (v_out, v_in)
  ),
  months AS (SELECT m FROM docs UNION SELECT m FROM gl)
  SELECT mo.m,
         COALESCE((SELECT SUM(d.o) FROM docs d WHERE d.m = mo.m), 0),
         COALESCE((SELECT SUM(g.o) FROM gl g WHERE g.m = mo.m), 0),
         COALESCE((SELECT SUM(d.o) FROM docs d WHERE d.m = mo.m), 0) - COALESCE((SELECT SUM(g.o) FROM gl g WHERE g.m = mo.m), 0),
         COALESCE((SELECT SUM(d.i) FROM docs d WHERE d.m = mo.m), 0),
         COALESCE((SELECT SUM(g.i) FROM gl g WHERE g.m = mo.m), 0),
         COALESCE((SELECT SUM(d.i) FROM docs d WHERE d.m = mo.m), 0) - COALESCE((SELECT SUM(g.i) FROM gl g WHERE g.m = mo.m), 0),
         COALESCE((SELECT SUM(g.ot) FROM gl g WHERE g.m = mo.m), 0),
         COALESCE((SELECT SUM(g.it) FROM gl g WHERE g.m = mo.m), 0)
  FROM months mo
  WHERE mo.m IS NOT NULL
  ORDER BY mo.m;
END;
$$;
REVOKE ALL ON FUNCTION public.vat_gl_history_gap() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_gl_history_gap() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
