-- COA-2: every posting and report function reads its ledger account from a role
-- (gl_account_roles, COA-1) instead of a hard-coded account code.
--
-- Each function below is its latest definition (taken with pg_get_functiondef from a fresh build of
-- main after COA-1), copied unchanged except:
--   * a quoted account code such as '1200' is now public.gl_account_code_for_role('ar_customers').
--     The posting helpers (create_journal_entry lines, _imports_line, resolve_coa_id) take account
--     codes, so the role is resolved to its code; while a role points at the account it was seeded
--     with, every journal line is the same as before. COA-3 can recode the chart by changing data.
--     Report and check functions use the scalar-subquery form "(SELECT ...)" so the role is resolved
--     once per query, not once per row.
--   * _gl_partner_tag, coa_credit_for_cash_in, coa_debit_for_cash_out and gl_coa_for_payment_method
--     were IMMUTABLE; they now read gl_account_roles, so they are STABLE.
-- Signatures, SECURITY DEFINER, search_path and the SEC-2 permission checks are unchanged;
-- CREATE OR REPLACE keeps the existing grants.
-- A role with no active account makes the posting fail with gl_role_missing:<role>, and nothing is written.
--
-- Each function is replaced only where it exists (and the module tables it reads exist), so a
-- tenant without a module skips that module's functions, as in SEC-2.
--
-- Function -> roles it reads:
--   _gl_partner_tag | ar_customers (1200), ap_suppliers (2100)
--   _imports_advance_post | ap_suppliers (2100)
--   _imports_cash_coa | cash (1100)
--   _imports_cost_lines | vat_input (1410), goods_in_transit (1360), other_expense (6190), ap_suppliers (2100)
--   _imports_true_up | inventory_goods (1300), cogs_legacy (5100), goods_in_transit (1360)
--   _post_payment_lines | cash (1100), ar_customers (1200), ap_suppliers (2100)
--   approve_expense_atomic | employee_payable (2400)
--   check_partner_ledger_integrity | ar_customers (1200), ap_suppliers (2100)
--   coa_credit_for_cash_in | opening_balance (3900), ar_customers (1200), sales_revenue_legacy (4100), other_income (4990)
--   coa_debit_for_cash_out | opening_balance (3900), ap_suppliers (2100), general_expense (6100), other_expense (6190)
--   confirm_import_shipment | goods_in_transit (1360), ap_suppliers (2100), fx_loss (6260), fx_gain (4960)
--   create_partner_payment | ar_customers (1200), ap_suppliers (2100)
--   get_gl_pl_summary | cogs (5000), cogs_legacy (5100)
--   gl_coa_for_payment_method | cash (1100), cash_legacy (1000)
--   guard_check_a10 | ar_customers (1200), ap_suppliers (2100)
--   guard_check_a9 | cash_legacy (1000), cash (1100)
--   import_shipment_transit_balance | goods_in_transit (1360)
--   inventory_count_post | inventory_goods (1300), inventory_surplus (4950), inventory_shortage (6250)
--   pay_import_payable | ap_suppliers (2100), fx_loss (6260), fx_gain (4960)
--   post_cash_transaction | cash (1100), ar_customers (1200), ap_suppliers (2100)
--   post_cash_transfer | cash (1100)
--   post_expense_internal | cash (1100), vat_input (1410)
--   post_initial_balance_journal | grni (2150), opening_balance (3900), inventory_goods (1300)
--   post_owner_transaction | owner_capital (3000), owner_loan (2500), owner_drawings (3100), cash (1100)
--   post_partner_payment_gl_journal | ar_customers (1200), ap_suppliers (2100)
--   post_purchase_bill_gl_journal | inventory_goods (1300), ap_suppliers (2100)
--   post_sale_cogs_journal | cogs (5000), inventory_goods (1300)
--   post_sale_invoice_gl_journal | ar_customers (1200), sales_revenue (4000)
--   process_production_delivery_event | ar_customers (1200), sales_revenue_legacy (4100), cogs_legacy (5100), inventory_goods (1300), wip (1350)
--   process_production_material_issue_event | wip (1350), inventory_goods (1300)
--   process_production_ready_event | inventory_goods (1300), wip (1350)
--   receive_import_shipment | inventory_goods (1300), goods_in_transit (1360)
--   reimburse_expense_atomic | employee_payable (2400), cash (1100)
--   set_customer_opening_balance_atomic | ar_customers (1200), opening_balance (3900)
--   set_supplier_opening_balance_atomic | opening_balance (3900), ap_suppliers (2100)

-- _gl_partner_tag: ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public._gl_partner_tag(text,uuid)') IS NULL THEN
    RAISE NOTICE 'COA-2: _gl_partner_tag not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public._gl_partner_tag(p_coa_code text, p_partner uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE WHEN p_partner IS NOT NULL AND p_coa_code IN ((SELECT public.gl_account_code_for_role('ar_customers')), (SELECT public.gl_account_code_for_role('ap_suppliers')))
              THEN jsonb_build_object('partner_type', 'partner', 'partner_id', p_partner)
              ELSE '{}'::jsonb END;
$function$
$def$;
END $coa2$;

-- _imports_advance_post: ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public._imports_advance_post(uuid,import_shipments,uuid,jsonb,text,text,text,date)') IS NULL THEN
    RAISE NOTICE 'COA-2: _imports_advance_post not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public._imports_advance_post(p_prepayment uuid, p_shipment import_shipments, p_supplier uuid, p_splits jsonb, p_label text, p_doc_type text, p_description text, p_date date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_split   JSONB;
  v_amount  NUMERIC;
  v_total   NUMERIC := 0;
  v_tx      UUID;
  v_pid     UUID;
  v_tx_ids  UUID[] := '{}';
  v_payment_ids UUID[] := '{}';
  v_lines   JSONB := '[]'::jsonb;
  v_journal UUID;
  v_partner UUID := public.resolve_unified_partner_id(NULL, p_supplier);
  v_note    TEXT;
BEGIN
  FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits) LOOP
    v_amount := round((v_split->>'amount')::numeric, 2);
    v_total := v_total + v_amount;
    v_note := p_label || COALESCE(' · ' || NULLIF(btrim(v_split->>'note'), ''), '');
    v_tx := public._imports_cash_out((v_split->>'account_id')::uuid, v_amount, v_note, p_shipment.id, p_doc_type, p_prepayment);
    v_tx_ids := v_tx_ids || v_tx;
    v_lines := v_lines || public._imports_line(public._imports_cash_coa((v_split->>'account_id')::uuid), -v_amount, p_label, NULL, (v_split->>'account_id')::uuid);
    IF v_partner IS NOT NULL THEN
      INSERT INTO public.payments (payment_date, partner_id, amount, payment_type, payment_method, reference_note, cash_account_id, transaction_id, idempotency_key, created_by)
      VALUES (COALESCE(public.document_timestamp(), NOW()), v_partner, v_amount, 'out',
              public._imports_payment_method((v_split->>'account_id')::uuid, v_split->>'method'),
              v_note, (v_split->>'account_id')::uuid, v_tx, p_doc_type || ':' || p_prepayment::text || ':' || v_tx::text, auth.uid())
      RETURNING id INTO v_pid;
      v_payment_ids := v_payment_ids || v_pid;
    END IF;
  END LOOP;
  v_lines := jsonb_build_array(public._imports_line(public.gl_account_code_for_role('ap_suppliers'), v_total, p_label, v_partner)) || v_lines;

  v_journal := public.create_journal_entry(jsonb_build_object(
    'document_type', p_doc_type,
    'document_id', p_shipment.id,
    'idempotency_key', p_doc_type || ':' || p_prepayment::text,
    'entry_date', p_date,
    'description', p_description,
    'lines', v_lines
  ));
  UPDATE public.import_prepayments SET journal_entry_id = v_journal WHERE id = p_prepayment;
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = ANY (v_tx_ids);
  UPDATE public.payments SET journal_entry_id = v_journal WHERE id = ANY (v_payment_ids);
  RETURN v_journal;
END;
$function$
$def$;
END $coa2$;

-- _imports_cash_coa: cash (1100)
DO $coa2$
BEGIN
  IF to_regprocedure('public._imports_cash_coa(uuid)') IS NULL THEN
    RAISE NOTICE 'COA-2: _imports_cash_coa not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public._imports_cash_coa(p_account_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((SELECT c.code FROM public.accounts a JOIN public.chart_of_accounts c ON c.id = a.coa_id WHERE a.id = p_account_id AND c.is_active), public.gl_account_code_for_role('cash'));
$function$
$def$;
END $coa2$;

-- _imports_cost_lines: vat_input (1410), goods_in_transit (1360), other_expense (6190), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public._imports_cost_lines(import_cost_lines,import_shipments,numeric,numeric,jsonb,date)') IS NULL THEN
    RAISE NOTICE 'COA-2: _imports_cost_lines not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public._imports_cost_lines(p_cost import_cost_lines, p_shipment import_shipments, p_amount numeric, p_vat numeric, p_splits jsonb, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lines   JSONB := '[]'::jsonb;
  v_total   NUMERIC := round(COALESCE(p_amount, 0) + COALESCE(p_vat, 0), 2);
  v_label   TEXT := format('%s — %s', p_shipment.number, COALESCE(NULLIF(p_cost.description, ''), p_cost.cost_type));
  v_partner UUID;
  v_split   JSONB;
  v_sum     NUMERIC := 0;
  v_tx      UUID;
  v_txs     UUID[] := '{}';
  v_payable public.import_payables%ROWTYPE;
  v_rate    NUMERIC := CASE WHEN p_cost.currency_code = 'AZN' THEN 1 ELSE p_cost.rate_to_azn END;
BEGIN
  IF v_total = 0 THEN
    RETURN jsonb_build_object('lines', v_lines, 'transactions', '[]'::jsonb);
  END IF;

  -- Debit side.
  IF p_cost.cost_type = 'customs_vat' THEN
    v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('vat_input'), v_total, 'Gömrük ƏDV-si — ' || v_label);
  ELSE
    IF COALESCE(p_amount, 0) <> 0 THEN
      v_lines := v_lines || public._imports_line(CASE WHEN p_cost.is_capitalized THEN public.gl_account_code_for_role('goods_in_transit') ELSE public.gl_account_code_for_role('other_expense') END, p_amount, v_label);
    END IF;
    IF COALESCE(p_vat, 0) <> 0 THEN
      v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('vat_input'), p_vat, 'ƏDV — ' || v_label);
    END IF;
  END IF;

  -- Credit side: cash now, or the partner's payable.
  IF p_splits IS NOT NULL AND jsonb_typeof(p_splits) = 'array' AND jsonb_array_length(p_splits) > 0 THEN
    IF v_total < 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'imports_refund_not_supported: Azalan xərc nağd qaytarıla bilməz';
    END IF;
    FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits) LOOP
      v_sum := v_sum + round(COALESCE((v_split->>'amount')::numeric, 0), 2);
    END LOOP;
    IF abs(v_sum - v_total) > 0.005 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_splits_mismatch: Ödəniş hissələri (%s) xərcə (%s) bərabər deyil', v_sum, v_total);
    END IF;
    FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits) LOOP
      v_tx := public._imports_cash_out((v_split->>'account_id')::uuid, round((v_split->>'amount')::numeric, 2), 'İdxal xərci — ' || v_label,
                                       p_shipment.id, 'import_cost', p_cost.id);
      v_txs := v_txs || v_tx;
      v_lines := v_lines || public._imports_line(public._imports_cash_coa((v_split->>'account_id')::uuid), -round((v_split->>'amount')::numeric, 2),
                                                 v_label, NULL, (v_split->>'account_id')::uuid);
    END LOOP;
  ELSE
    IF p_cost.partner_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_cost_partner_required: «%s» üçün tərəf (kimə borcludur) seçin və ya indi ödəyin', v_label);
    END IF;
    v_partner := public.resolve_unified_partner_id(NULL, p_cost.partner_id);
    v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('ap_suppliers'), -v_total, 'Kreditor — ' || v_label, v_partner);

    SELECT * INTO v_payable FROM public.import_payables WHERE cost_line_id = p_cost.id AND status <> 'cancelled' FOR UPDATE;
    IF FOUND THEN
      IF v_payable.amount_azn + v_total < v_payable.paid_azn - 0.005 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = 'imports_below_paid: Xərc artıq ödənilmiş məbləğdən az ola bilməz';
      END IF;
      UPDATE public.import_payables
      SET amount_azn = round(amount_azn + v_total, 2),
          amount_fc = round((amount_azn + v_total) / v_rate, 2),
          status = CASE WHEN paid_azn >= round(amount_azn + v_total, 2) - 0.005 THEN 'paid' ELSE 'open' END
      WHERE id = v_payable.id;
    ELSE
      IF v_total < 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = 'imports_refund_not_supported: Azalan xərc üçün açıq borc yoxdur';
      END IF;
      INSERT INTO public.import_payables (shipment_id, partner_id, source, cost_line_id, document_date, currency_code, amount_fc, booking_rate, amount_azn)
      VALUES (p_shipment.id, p_cost.partner_id, 'cost', p_cost.id, p_date, p_cost.currency_code, round(v_total / v_rate, 2), v_rate, v_total);
    END IF;
  END IF;

  RETURN jsonb_build_object('lines', v_lines, 'transactions', to_jsonb(v_txs));
END;
$function$
$def$;
END $coa2$;

-- _imports_true_up: inventory_goods (1300), cogs_legacy (5100), goods_in_transit (1360)
DO $coa2$
BEGIN
  IF to_regprocedure('public._imports_true_up(uuid,uuid,text,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: _imports_true_up not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public._imports_true_up(p_shipment_id uuid, p_cost_line_id uuid, p_key text, p_memo text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r          RECORD;
  v_received RECORD;
  v_landed   NUMERIC;
  v_target   NUMERIC;
  v_delta    NUMERIC;
  v_initial  NUMERIC;
  v_remain   NUMERIC;
  v_stock    NUMERIC;
  v_cogs     NUMERIC;
  v_tot_stock NUMERIC := 0;
  v_tot_cogs  NUMERIC := 0;
  v_postings JSONB := '[]'::jsonb;
  v_lines    JSONB := '[]'::jsonb;
  v_journal  UUID;
  v_number   TEXT := (SELECT number FROM public.import_shipments WHERE id = p_shipment_id);
BEGIN
  FOR r IN SELECT l.* FROM public.import_shipment_lines l WHERE l.shipment_id = p_shipment_id ORDER BY l.position LOOP
    SELECT * INTO v_received FROM public._imports_line_received(r.id);
    IF v_received.qty <= 0 THEN
      CONTINUE;
    END IF;
    v_landed := public._imports_line_landed(r.id);
    v_target := CASE WHEN v_received.qty >= r.qty_stock_unit - 0.0005 THEN round(v_landed, 2)
                     ELSE round(v_landed * v_received.qty / r.qty_stock_unit, 2) END;
    v_delta := v_target - v_received.value;
    IF abs(v_delta) < 0.005 THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(SUM(b.initial_qty), 0), COALESCE(SUM(b.remaining_qty), 0) INTO v_initial, v_remain
    FROM public.import_receipt_lines rl JOIN public.inventory_batches b ON b.id = rl.batch_id
    WHERE rl.shipment_line_id = r.id;

    v_stock := CASE WHEN v_initial > 0 THEN round(v_delta * v_remain / v_initial, 2) ELSE 0 END;
    v_cogs := v_delta - v_stock;

    IF v_stock <> 0 AND v_remain > 0 THEN
      UPDATE public.inventory_batches b
      SET unit_cost = GREATEST(b.unit_cost + v_stock / v_remain, 0)
      FROM public.import_receipt_lines rl
      WHERE rl.shipment_line_id = r.id AND b.id = rl.batch_id AND b.remaining_qty > 0;
    END IF;

    v_tot_stock := v_tot_stock + v_stock;
    v_tot_cogs := v_tot_cogs + v_cogs;
    v_postings := v_postings || jsonb_build_object('line', r.id, 'stock', v_stock, 'cogs', v_cogs);
  END LOOP;

  IF jsonb_array_length(v_postings) = 0 THEN
    RETURN NULL;
  END IF;

  IF v_tot_stock <> 0 THEN
    v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('inventory_goods'), v_tot_stock, 'Anbar dəyəri — ' || v_number || ' — ' || p_memo);
  END IF;
  IF v_tot_cogs <> 0 THEN
    v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('cogs_legacy'), v_tot_cogs, 'Satılmış hissə — ' || v_number || ' — ' || p_memo);
  END IF;
  v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('goods_in_transit'), -(v_tot_stock + v_tot_cogs), 'Yolda olan mallar — ' || v_number);

  v_journal := public.create_journal_entry(jsonb_build_object(
    'document_type', 'import_late_cost',
    'document_id', p_shipment_id,
    'idempotency_key', p_key,
    'description', format('İdxal %s: gecikmiş xərc — %s', v_number, p_memo),
    'lines', v_lines
  ));

  INSERT INTO public.import_late_postings (shipment_id, shipment_line_id, cost_line_id, to_stock_azn, to_cogs_azn, journal_entry_id)
  SELECT p_shipment_id, (p->>'line')::uuid, p_cost_line_id, (p->>'stock')::numeric, (p->>'cogs')::numeric, v_journal
  FROM jsonb_array_elements(v_postings) p;

  RETURN v_journal;
END;
$function$
$def$;
END $coa2$;

-- _post_payment_lines: cash (1100), ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public._post_payment_lines(text,jsonb,text,text,text,uuid,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: _post_payment_lines not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public._post_payment_lines(p_direction text, p_lines jsonb, p_category text, p_notes text, p_source_type text, p_source_id uuid, p_idempotency text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_line    JSONB;
  v_amount  NUMERIC;
  v_total   NUMERIC := 0;
  v_balance NUMERIC;
  v_name    TEXT;
  v_tx      UUID;
  v_txs     UUID[] := '{}';
  v_jl      JSONB := '[]'::jsonb;
  v_counter TEXT;
  v_memo    TEXT;
  v_journal UUID;
  v_in      BOOLEAN := p_direction = 'in';
BEGIN
  v_memo := COALESCE(NULLIF(btrim(p_notes), ''), p_category);
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_amount := (v_line->>'amount')::numeric;
    SELECT balance, name INTO v_balance, v_name FROM public.accounts WHERE id = (v_line->>'account_id')::uuid FOR UPDATE;
    IF NOT v_in AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('Kassa/bank balansı kifayət etmir: %s (lazım: %s, mövcud: %s)', v_name,
          trim(to_char(v_amount, 'FM999999990.00')), trim(to_char(COALESCE(v_balance, 0), 'FM999999990.00')));
    END IF;
    INSERT INTO public.transactions (account_id, type, amount, category, notes, source_type, source_id)
    VALUES ((v_line->>'account_id')::uuid, CASE WHEN v_in THEN 'Mədaxil' ELSE 'Məxaric' END, v_amount, p_category,
            COALESCE(v_line->>'note', v_memo) || ' — ' || (v_line->>'method'), p_source_type, p_source_id)
    RETURNING id INTO v_tx;
    v_txs := v_txs || v_tx;
    UPDATE public.accounts SET balance = COALESCE(v_balance, 0) + CASE WHEN v_in THEN v_amount ELSE -v_amount END
    WHERE id = (v_line->>'account_id')::uuid;
    v_jl := v_jl || jsonb_build_array(jsonb_build_object(
      'coa_code', public.gl_account_code_for_role('cash'),
      'debit', CASE WHEN v_in THEN v_amount ELSE 0 END,
      'credit', CASE WHEN v_in THEN 0 ELSE v_amount END,
      'account_id', v_line->>'account_id',
      'line_memo', COALESCE(v_line->>'note', v_memo) || ' — ' || (v_line->>'method')));
    v_total := v_total + v_amount;
  END LOOP;

  v_counter := CASE WHEN v_in THEN public.coa_credit_for_cash_in(p_category) ELSE public.coa_debit_for_cash_out(p_category) END;
  v_jl := jsonb_build_array(jsonb_build_object(
      'coa_code', v_counter,
      'debit', CASE WHEN v_in THEN 0 ELSE v_total END,
      'credit', CASE WHEN v_in THEN v_total ELSE 0 END,
      'line_memo', p_category)
      -- LED-2: the partner of the paid document on a 1200 / 2100 counter line.
      || public._gl_partner_tag(v_counter, CASE WHEN v_counter IN (public.gl_account_code_for_role('ar_customers'), public.gl_account_code_for_role('ap_suppliers')) THEN public._gl_partner_for_source(p_source_type, p_source_id) END)) || v_jl;
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'payment_lines',
    'source_id', v_txs[1],
    'idempotency_key', COALESCE(p_idempotency, 'payment_lines:' || v_txs[1]::text),
    'memo', v_memo,
    'lines', v_jl));
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = ANY (v_txs);
  RETURN jsonb_build_object('journal_entry_id', v_journal, 'transaction_ids', to_jsonb(v_txs));
END;
$function$
$def$;
END $coa2$;

-- approve_expense_atomic: employee_payable (2400)
DO $coa2$
BEGIN
  IF to_regprocedure('public.approve_expense_atomic(uuid)') IS NULL
     OR to_regclass('public.expenses') IS NULL THEN
    RAISE NOTICE 'COA-2: approve_expense_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.approve_expense_atomic(p_expense_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_exp     public.expenses%ROWTYPE;
  v_journal UUID;
  v_memo    TEXT;
BEGIN
  IF NOT public.require_permission('can_manage_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Xərci təsdiqləmək üçün icazəniz yoxdur';
  END IF;
  SELECT * INTO v_exp FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Xərc sənədi tapılmadı';
  END IF;
  IF v_exp.status <> 'submitted' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Yalnız təsdiq gözləyən xərc təsdiqlənə bilər';
  END IF;

  IF v_exp.payment_mode = 'company' THEN
    PERFORM public.post_expense_internal(v_exp.id);
    UPDATE public.expenses SET approved_at = NOW(), approved_by = auth.uid() WHERE id = v_exp.id;
    RETURN jsonb_build_object('id', v_exp.id, 'status', 'posted');
  END IF;

  -- Employee paid: the expense is booked now, the company owes the employee.
  IF v_exp.employee_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Xərci ödəyən işçi seçilməyib';
  END IF;
  PERFORM public.assert_expense_date_postable(v_exp.expense_date);

  v_memo := public.expense_memo(v_exp.id);
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'expense',
    'source_id', v_exp.id,
    'document_type', 'expense',
    'document_id', v_exp.id,
    'idempotency_key', 'expense:' || v_exp.id::text,
    'entry_date', v_exp.expense_date,
    'memo', v_memo,
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', public.expense_coa_id(v_exp.id), 'debit', v_exp.amount, 'credit', 0,
                         'line_memo', v_exp.category),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('employee_payable'), 'debit', 0, 'credit', v_exp.amount,
                         'partner_type', 'employee', 'partner_id', v_exp.employee_id, 'line_memo', v_memo)
    )
  ));

  UPDATE public.expenses
  SET status = 'approved', journal_entry_id = v_journal,
      approved_at = NOW(), approved_by = auth.uid(), updated_at = NOW()
  WHERE id = v_exp.id;

  RETURN jsonb_build_object('id', v_exp.id, 'status', 'approved', 'journal_entry_id', v_journal);
END;
$function$
$def$;
END $coa2$;

-- check_partner_ledger_integrity: ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.check_partner_ledger_integrity()') IS NULL THEN
    RAISE NOTICE 'COA-2: check_partner_ledger_integrity not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.check_partner_ledger_integrity()
 RETURNS TABLE(partner_id uuid, partner_name text, ledger_balance numeric, stored_balance numeric, gl_balance numeric, delta_stored numeric, delta_gl numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
BEGIN
  PERFORM public._partner_ledger_authorize();
  RETURN QUERY
  WITH ledger AS (
    SELECT m.partner_id, round(sum(m.debit - m.credit), 2) AS bal
    FROM public.partner_ledger_movements m GROUP BY m.partner_id
  ),
  gl AS (
    SELECT l.partner_id, round(sum(l.debit - l.credit), 2) AS bal
    FROM public.journal_entry_lines l
    JOIN public.chart_of_accounts a ON a.id = l.coa_id
    WHERE a.code IN ((SELECT public.gl_account_code_for_role('ar_customers')), (SELECT public.gl_account_code_for_role('ap_suppliers')))
    GROUP BY l.partner_id
  ),
  rows_ AS (
    SELECT p.id AS partner_id, p.name AS partner_name,
           COALESCE(le.bal, 0) AS ledger_balance,
           CASE WHEN p.id IN (SELECT x.partner_id FROM public.sales x WHERE x.partner_id IS NOT NULL
                              UNION SELECT y.partner_id FROM public.purchases y WHERE y.partner_id IS NOT NULL)
                THEN round(COALESCE(public.compute_partner_net_balance(p.id), 0), 2) ELSE 0 END AS stored_balance,
           COALESCE(g.bal, 0) AS gl_balance
    FROM public.partners p
    LEFT JOIN ledger le ON le.partner_id = p.id
    LEFT JOIN gl g ON g.partner_id = p.id
  )
  SELECT r.partner_id, r.partner_name, r.ledger_balance, r.stored_balance, r.gl_balance,
         round(r.ledger_balance - r.stored_balance, 2), round(r.ledger_balance - r.gl_balance, 2)
  FROM rows_ r
  WHERE abs(r.ledger_balance) >= 0.005 OR abs(r.stored_balance) >= 0.005 OR abs(r.gl_balance) >= 0.005
  UNION ALL
  -- GL lines on 1200 / 2100 whose partner_id is empty or not a partners row (LED-2).
  SELECT NULL::uuid, 'GL 1200/2100 without a partners.id', 0::numeric, 0::numeric,
         round(COALESCE(sum(l.debit - l.credit), 0), 2), 0::numeric, round(-COALESCE(sum(l.debit - l.credit), 0), 2)
  FROM public.journal_entry_lines l
  JOIN public.chart_of_accounts a ON a.id = l.coa_id
  WHERE a.code IN ((SELECT public.gl_account_code_for_role('ar_customers')), (SELECT public.gl_account_code_for_role('ap_suppliers')))
    AND (l.partner_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.partners p WHERE p.id = l.partner_id))
  HAVING abs(COALESCE(sum(l.debit - l.credit), 0)) >= 0.005;
END;
$function$
$def$;
END $coa2$;

-- coa_credit_for_cash_in: opening_balance (3900), ar_customers (1200), sales_revenue_legacy (4100), other_income (4990)
DO $coa2$
BEGIN
  IF to_regprocedure('public.coa_credit_for_cash_in(text)') IS NULL THEN
    RAISE NOTICE 'COA-2: coa_credit_for_cash_in not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.coa_credit_for_cash_in(p_category text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_cat TEXT := trim(COALESCE(p_category, ''));
BEGIN
  IF v_cat = 'İlkin Qalıq' THEN
    RETURN public.gl_account_code_for_role('opening_balance');
  END IF;
  IF v_cat IN ('Satış Ödənişi', 'Satış') OR v_cat ILIKE '%satış%' THEN
    RETURN public.gl_account_code_for_role('ar_customers');
  END IF;
  IF v_cat = 'Satış gəliri' THEN
    RETURN public.gl_account_code_for_role('sales_revenue_legacy');
  END IF;
  RETURN public.gl_account_code_for_role('other_income');
END;
$function$
$def$;
END $coa2$;

-- coa_debit_for_cash_out: opening_balance (3900), ap_suppliers (2100), general_expense (6100), other_expense (6190)
DO $coa2$
BEGIN
  IF to_regprocedure('public.coa_debit_for_cash_out(text)') IS NULL THEN
    RAISE NOTICE 'COA-2: coa_debit_for_cash_out not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.coa_debit_for_cash_out(p_category text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_cat TEXT := trim(COALESCE(p_category, ''));
BEGIN
  IF v_cat = 'İlkin Qalıq' THEN
    RETURN public.gl_account_code_for_role('opening_balance');
  END IF;
  IF v_cat IN ('Alış Ödənişi', 'Alış') OR v_cat ILIKE '%alış%' THEN
    RETURN public.gl_account_code_for_role('ap_suppliers');
  END IF;
  IF v_cat IN (
    'İcarə', 'Elektrik', 'Yanacaq', 'İnternet', 'Reklam', 'Təmir', 'Maaş', 'Digər',
    'transport', 'delivery', 'installation', 'tools', 'other'
  ) THEN
    RETURN public.gl_account_code_for_role('general_expense');
  END IF;
  RETURN public.gl_account_code_for_role('other_expense');
END;
$function$
$def$;
END $coa2$;

-- confirm_import_shipment: goods_in_transit (1360), ap_suppliers (2100), fx_loss (6260), fx_gain (4960)
DO $coa2$
BEGIN
  IF to_regprocedure('public.confirm_import_shipment(uuid,date,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: confirm_import_shipment not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.confirm_import_shipment(p_id uuid, p_date date DEFAULT NULL::date, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_done     JSONB := public._imports_op_get(p_idempotency_key);
  v_s        public.import_shipments;
  v_cost     public.import_cost_lines;
  v_date     DATE;
  v_goods    NUMERIC;
  v_goods_fc NUMERIC;
  v_amount   NUMERIC;
  v_part     JSONB;
  v_lines    JSONB := '[]'::jsonb;
  v_txs      JSONB := '[]'::jsonb;
  v_journal  UUID;
  v_partner  UUID;
  v_alloc    NUMERIC;
  v_prep_fc  NUMERIC;
  v_prep_azn NUMERIC;
  v_rate_eff NUMERIC;
  v_payable  UUID;
  v_cp       public.import_payables;
  v_adv_fc   NUMERIC;
  v_adv_azn  NUMERIC;
  v_settle   NUMERIC;
  v_diff     NUMERIC;
  v_clabel   TEXT;
BEGIN
  IF v_done IS NOT NULL THEN RETURN v_done; END IF;
  PERFORM public._imports_require('approve');

  SELECT * INTO v_s FROM public.import_shipments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'imports_not_found: İdxal sənədi tapılmadı';
  END IF;
  IF v_s.status <> 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_not_draft: Yalnız qaralama təsdiqlənə bilər';
  END IF;
  IF v_s.supplier_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_supplier_required: Təchizatçı seçilməyib';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.import_shipment_lines WHERE shipment_id = p_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_no_lines: Məhsul əlavə edilməyib';
  END IF;

  v_date := COALESCE(p_date, v_s.invoice_date, public.document_today());
  PERFORM public.use_document_date(v_date);

  SELECT COALESCE(SUM(round(qty_purchase_unit * unit_price_fc * v_s.invoice_rate, 2)), 0),
         COALESCE(SUM(qty_purchase_unit * unit_price_fc), 0)
  INTO v_goods, v_goods_fc
  FROM public.import_shipment_lines WHERE shipment_id = p_id;
  v_goods_fc := round(v_goods_fc, 2);

  -- Supplier prepayments for the goods (IMP-3): the prepaid part at the prepayment rate.
  SELECT COALESCE(SUM(amount_fc), 0), COALESCE(SUM(amount_azn), 0) INTO v_prep_fc, v_prep_azn
  FROM public.import_prepayments WHERE shipment_id = p_id AND status = 'open' AND cost_line_id IS NULL;
  IF v_prep_fc > v_goods_fc + 0.005 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
      'imports_prepayment_exceeds: Avans (%s %s) malın dəyərindən (%s %s) çoxdur', v_prep_fc, v_s.currency_code, v_goods_fc, v_s.currency_code);
  END IF;
  IF v_prep_fc > 0 AND v_goods_fc > 0 THEN
    v_rate_eff := round((v_prep_azn + (v_goods_fc - v_prep_fc) * v_s.invoice_rate) / v_goods_fc, 6);
    UPDATE public.import_shipments SET goods_rate_azn = v_rate_eff WHERE id = p_id;
    SELECT COALESCE(SUM(round(qty_purchase_unit * unit_price_fc * v_rate_eff, 2)), 0) INTO v_goods
    FROM public.import_shipment_lines WHERE shipment_id = p_id;
  END IF;

  -- Goods: Dr 1360 / Cr 2100 supplier, and the supplier's payable.
  v_partner := public.resolve_unified_partner_id(NULL, v_s.supplier_id);
  IF v_goods > 0 THEN
    v_lines := v_lines
      || public._imports_line(public.gl_account_code_for_role('goods_in_transit'), v_goods, 'Yolda olan mallar — ' || v_s.number)
      || public._imports_line(public.gl_account_code_for_role('ap_suppliers'), -v_goods, 'Təchizatçı — ' || v_s.number || COALESCE(' / ' || v_s.invoice_no, ''), v_partner);
    INSERT INTO public.import_payables (shipment_id, partner_id, source, document_date, currency_code, amount_fc, booking_rate, amount_azn, paid_fc, paid_azn, status)
    VALUES (p_id, v_s.supplier_id, 'goods', v_date, v_s.currency_code, v_goods_fc, v_s.invoice_rate, v_goods,
            v_prep_fc, LEAST(v_prep_azn, v_goods),
            CASE WHEN v_prep_fc > 0 AND v_prep_fc >= v_goods_fc - 0.005 THEN 'paid' ELSE 'open' END)
    RETURNING id INTO v_payable;
    UPDATE public.import_prepayments SET status = 'applied', payable_id = v_payable
    WHERE shipment_id = p_id AND status = 'open' AND cost_line_id IS NULL;
  END IF;

  -- Every cost line: its split must still add up (the split is saved with the draft).
  FOR v_cost IN SELECT * FROM public.import_cost_lines WHERE shipment_id = p_id ORDER BY position LOOP
    v_amount := round(v_cost.amount * (CASE WHEN v_cost.currency_code = 'AZN' THEN 1 ELSE v_cost.rate_to_azn END), 2);
    IF v_cost.is_capitalized AND v_cost.cost_type <> 'customs_vat' THEN
      SELECT COALESCE(SUM(amount_azn), 0) INTO v_alloc FROM public.import_cost_allocations WHERE cost_line_id = v_cost.id;
      IF abs(v_alloc - v_amount) > 0.005 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = 'imports_allocation_stale: Xərc bölgüsü köhnədir, qaralamanı yenidən saxlayın';
      END IF;
    END IF;
    SELECT COALESCE(SUM(amount_fc), 0), COALESCE(SUM(amount_azn), 0) INTO v_adv_fc, v_adv_azn
    FROM public.import_prepayments WHERE cost_line_id = v_cost.id AND status = 'open';
    IF v_adv_fc > 0 AND v_cost.paid_now THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'imports_cost_paid_twice: Ödənilmiş xərc «indi ödənilib» kimi də qeyd olunub; birini götürün';
    END IF;
    IF v_cost.paid_now AND v_cost.cash_account_id IS NOT NULL THEN
      v_part := public._imports_cost_lines(v_cost, v_s, v_amount, v_cost.vat_amount_azn,
        jsonb_build_array(jsonb_build_object('account_id', v_cost.cash_account_id, 'amount', v_amount + v_cost.vat_amount_azn)), v_date);
    ELSE
      v_part := public._imports_cost_lines(v_cost, v_s, v_amount, v_cost.vat_amount_azn, NULL, v_date);
    END IF;
    v_lines := v_lines || (v_part->'lines');
    v_txs := v_txs || (v_part->'transactions');

    -- IMP-5: payments made for this cost while a draft settle its payable now.
    IF v_adv_fc > 0 THEN
      SELECT * INTO v_cp FROM public.import_payables WHERE cost_line_id = v_cost.id AND status <> 'cancelled' FOR UPDATE;
      IF NOT FOUND OR v_adv_fc > v_cp.amount_fc - v_cp.paid_fc + 0.005 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = format('imports_cost_overpaid: «%s» üçün ödənilən (%s %s) xərcdən çoxdur', COALESCE(v_cost.description, v_cost.cost_type), v_adv_fc, v_cost.currency_code);
      END IF;
      v_settle := CASE WHEN v_adv_fc >= v_cp.amount_fc - v_cp.paid_fc - 0.005 THEN round(v_cp.amount_azn - v_cp.paid_azn, 2)
                       ELSE round((v_cp.amount_azn - v_cp.paid_azn) * v_adv_fc / NULLIF(v_cp.amount_fc - v_cp.paid_fc, 0), 2) END;
      v_diff := round(v_adv_azn - v_settle, 2);
      v_clabel := format('%s — %s', v_s.number, COALESCE(NULLIF(v_cost.description, ''), v_cost.cost_type));
      IF v_diff <> 0 THEN
        v_lines := v_lines
          || public._imports_line(public.gl_account_code_for_role('ap_suppliers'), -v_diff, 'Xərc avansı, məzənnə fərqi — ' || v_clabel, public.resolve_unified_partner_id(NULL, v_cost.partner_id))
          || public._imports_line(CASE WHEN v_diff > 0 THEN public.gl_account_code_for_role('fx_loss') ELSE public.gl_account_code_for_role('fx_gain') END, v_diff,
               format('Məzənnə fərqi (%s) — %s', CASE WHEN v_diff > 0 THEN 'zərər' ELSE 'gəlir' END, v_clabel));
      END IF;
      UPDATE public.import_payables
      SET paid_azn = round(paid_azn + v_settle, 2),
          paid_fc = round(paid_fc + v_adv_fc, 2),
          status = CASE WHEN round(paid_fc + v_adv_fc, 2) >= amount_fc - 0.005 THEN 'paid' ELSE 'open' END
      WHERE id = v_cp.id;
      UPDATE public.import_prepayments SET status = 'applied', payable_id = v_cp.id WHERE cost_line_id = v_cost.id AND status = 'open';
    END IF;
  END LOOP;

  IF jsonb_array_length(v_lines) > 0 THEN
    v_journal := public.create_journal_entry(jsonb_build_object(
      'document_type', 'import_confirm',
      'document_id', p_id,
      'idempotency_key', 'import_confirm:' || p_id::text,
      'entry_date', v_date,
      'description', format('İdxal %s təsdiqi%s', v_s.number, COALESCE(' — ' || v_s.invoice_no, '')),
      'lines', v_lines
    ));
    UPDATE public.transactions SET journal_entry_id = v_journal
    WHERE id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(v_txs) x);
    UPDATE public.import_payables SET journal_entry_id = v_journal WHERE shipment_id = p_id AND journal_entry_id IS NULL;
  END IF;

  UPDATE public.import_shipments SET status = 'confirmed', confirmed_at = NOW(), confirm_date = v_date WHERE id = p_id;
  PERFORM public.use_document_date(NULL);
  PERFORM public.refresh_supplier_ap_balance(v_s.supplier_id);
  FOR v_cost IN SELECT DISTINCT ON (partner_id) * FROM public.import_cost_lines WHERE shipment_id = p_id AND partner_id IS NOT NULL LOOP
    PERFORM public.refresh_supplier_ap_balance(v_cost.partner_id);
  END LOOP;

  RETURN public._imports_op_put(p_idempotency_key, 'confirm', p_id,
    jsonb_build_object('success', true, 'shipment_id', p_id, 'status', 'confirmed', 'journal_entry_id', v_journal));
END;
$function$
$def$;
END $coa2$;

-- create_partner_payment: ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.create_partner_payment(jsonb)') IS NULL THEN
    RAISE NOTICE 'COA-2: create_partner_payment not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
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
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501', MESSAGE = 'Maliyyə əməliyyatı üçün icazəniz yoxdur';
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
    RAISE EXCEPTION 'partner_not_found' USING ERRCODE = 'P0002', MESSAGE = 'Tərəfdaş tapılmadı';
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
        RAISE EXCEPTION 'insufficient_balance' USING ERRCODE = '22023', MESSAGE = format('Hesab balansı kifayət etmir: %s', v_name);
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
    RAISE EXCEPTION 'account_not_found' USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı';
  END IF;
  IF v_payment_type = 'out' AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN
    RAISE EXCEPTION 'insufficient_balance' USING ERRCODE = '22023', MESSAGE = 'Hesab balansı kifayət etmir';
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
$function$
$def$;
END $coa2$;

-- get_gl_pl_summary: cogs (5000), cogs_legacy (5100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.get_gl_pl_summary(date,date)') IS NULL THEN
    RAISE NOTICE 'COA-2: get_gl_pl_summary not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.get_gl_pl_summary(p_start_date date, p_end_date date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH lines AS (
    SELECT
      coa.account_type,
      coa.code,
      jel.debit,
      jel.credit
    FROM public.journal_entry_lines jel
    INNER JOIN public.journal_entries je ON je.id = jel.journal_entry_id
    INNER JOIN public.chart_of_accounts coa ON coa.id = jel.coa_id
    WHERE public.journal_entry_date(je) BETWEEN p_start_date AND p_end_date
  )
  SELECT jsonb_build_object(
    'total_revenue',
      COALESCE(SUM(
        CASE WHEN account_type IN ('revenue', 'income') THEN credit - debit ELSE 0 END
      ), 0),
    'total_cogs',
      COALESCE(SUM(
        CASE WHEN code IN ((SELECT public.gl_account_code_for_role('cogs')), (SELECT public.gl_account_code_for_role('cogs_legacy'))) THEN debit - credit ELSE 0 END
      ), 0),
    'total_expenses',
      COALESCE(SUM(
        CASE
          WHEN account_type = 'expense' AND code NOT IN ((SELECT public.gl_account_code_for_role('cogs')), (SELECT public.gl_account_code_for_role('cogs_legacy'))) THEN debit - credit
          ELSE 0
        END
      ), 0)
  )
  FROM lines;
$function$
$def$;
END $coa2$;

-- gl_coa_for_payment_method: cash (1100), cash_legacy (1000)
DO $coa2$
BEGIN
  IF to_regprocedure('public.gl_coa_for_payment_method(text)') IS NULL THEN
    RAISE NOTICE 'COA-2: gl_coa_for_payment_method not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.gl_coa_for_payment_method(p_payment_method text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE
    WHEN lower(trim(COALESCE(p_payment_method, ''))) = 'bank' THEN public.gl_account_code_for_role('cash')
    ELSE public.gl_account_code_for_role('cash_legacy')
  END;
$function$
$def$;
END $coa2$;

-- guard_check_a10: ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.guard_check_a10(jsonb,timestamp with time zone)') IS NULL THEN
    RAISE NOTICE 'COA-2: guard_check_a10 not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.guard_check_a10(p_params jsonb, p_since timestamp with time zone)
 RETURNS TABLE(fingerprint text, severity text, entity_type text, entity_id uuid, doc_no text, doc_date date, partner_type text, partner_id uuid, amount numeric, details jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Dynamic SQL: this migration must apply on a database where the partner-ledger migration
  -- is not applied yet; the rule then fails with a clear message inside guard_scan (logged in
  -- the run, the other rules go on).
  IF to_regprocedure('public.get_partner_balances(date)') IS NULL THEN
    RAISE EXCEPTION 'Run supabase/migrations/20261111100000_partner_ledger.sql (LED-1) first (needs public.get_partner_balances(date))';
  END IF;
  RETURN QUERY EXECUTE $q$
  WITH ledger AS (
    SELECT round(COALESCE(sum(b.receivable), 0), 2) AS receivable, round(COALESCE(sum(b.payable), 0), 2) AS payable
    FROM public.get_partner_balances(public._guard_today()) b
  ),
  gl AS (
    SELECT round(COALESCE(sum(jl.debit - jl.credit) FILTER (WHERE c.code = COALESCE($1 ->> 'receivable_code', (SELECT public.gl_account_code_for_role('ar_customers')))), 0), 2) AS receivable,
           round(COALESCE(sum(jl.credit - jl.debit) FILTER (WHERE c.code = COALESCE($1 ->> 'payable_code', (SELECT public.gl_account_code_for_role('ap_suppliers')))), 0), 2) AS payable
    FROM public.journal_entry_lines jl
    JOIN public.journal_entries je ON je.id = jl.journal_entry_id
    JOIN public.chart_of_accounts c ON c.id = jl.coa_id
    WHERE je.entry_date <= public._guard_today()
  )
  SELECT 'A10:receivable', NULL::text, 'gl_account', NULL::uuid, COALESCE($1 ->> 'receivable_code', (SELECT public.gl_account_code_for_role('ar_customers'))), public._guard_today(),
         NULL::text, NULL::uuid, abs(l.receivable - g.receivable),
         jsonb_build_object('side', 'receivable', 'partner_ledger', l.receivable, 'general_ledger', g.receivable)
  FROM ledger l, gl g
  WHERE abs(l.receivable - g.receivable) > public._guard_num($1, 'tolerance', 0.01)
  UNION ALL
  SELECT 'A10:payable', NULL::text, 'gl_account', NULL::uuid, COALESCE($1 ->> 'payable_code', (SELECT public.gl_account_code_for_role('ap_suppliers'))), public._guard_today(),
         NULL::text, NULL::uuid, abs(l.payable - g.payable),
         jsonb_build_object('side', 'payable', 'partner_ledger', l.payable, 'general_ledger', g.payable)
  FROM ledger l, gl g
  WHERE abs(l.payable - g.payable) > public._guard_num($1, 'tolerance', 0.01);
  $q$ USING p_params;
END;
$function$
$def$;
END $coa2$;

-- guard_check_a9: cash_legacy (1000), cash (1100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.guard_check_a9(jsonb,timestamp with time zone)') IS NULL THEN
    RAISE NOTICE 'COA-2: guard_check_a9 not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.guard_check_a9(p_params jsonb, p_since timestamp with time zone)
 RETURNS TABLE(fingerprint text, severity text, entity_type text, entity_id uuid, doc_no text, doc_date date, partner_type text, partner_id uuid, amount numeric, details jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH codes AS (
    SELECT COALESCE((SELECT array_agg(x) FROM jsonb_array_elements_text(p_params -> 'cash_codes') x), ARRAY[(SELECT public.gl_account_code_for_role('cash_legacy')), (SELECT public.gl_account_code_for_role('cash'))]) AS v
  ),
  gl AS (
    SELECT a.id AS account_id, round(COALESCE(sum(jl.debit - jl.credit), 0), 2) AS gl
    FROM public.accounts a
    LEFT JOIN public.journal_entry_lines jl ON jl.account_id = a.id
    LEFT JOIN public.chart_of_accounts c ON c.id = jl.coa_id
    WHERE jl.id IS NULL OR c.code = ANY ((SELECT v FROM codes)::text[]) OR jl.coa_id = a.coa_id
    GROUP BY a.id
  )
  SELECT 'A9:' || a.id, NULL::text, 'account', a.id, a.code, NULL::date, NULL::text, NULL::uuid,
         abs(round(COALESCE(a.balance, 0), 2) - COALESCE(g.gl, 0)),
         jsonb_build_object('account_name', a.name, 'balance', round(COALESCE(a.balance, 0), 2), 'gl_balance', COALESCE(g.gl, 0))
  FROM public.accounts a
  LEFT JOIN gl g ON g.account_id = a.id
  WHERE abs(round(COALESCE(a.balance, 0), 2) - COALESCE(g.gl, 0)) > public._guard_num(p_params, 'tolerance', 0.01);
$function$
$def$;
END $coa2$;

-- import_shipment_transit_balance: goods_in_transit (1360)
DO $coa2$
BEGIN
  IF to_regprocedure('public.import_shipment_transit_balance(uuid)') IS NULL THEN
    RAISE NOTICE 'COA-2: import_shipment_transit_balance not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.import_shipment_transit_balance(p_shipment_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
  FROM public.journal_entry_lines jl
  JOIN public.journal_entries je ON je.id = jl.journal_entry_id
  JOIN public.chart_of_accounts c ON c.id = jl.coa_id
  WHERE je.document_id = p_shipment_id AND je.document_type LIKE 'import_%' AND c.code = (SELECT public.gl_account_code_for_role('goods_in_transit'));
$function$
$def$;
END $coa2$;

-- inventory_count_post: inventory_goods (1300), inventory_surplus (4950), inventory_shortage (6250)
DO $coa2$
BEGIN
  IF to_regprocedure('public.inventory_count_post(uuid,uuid)') IS NULL
     OR to_regclass('public.inventory_count_items') IS NULL
     OR to_regclass('public.inventory_counts') IS NULL THEN
    RAISE NOTICE 'COA-2: inventory_count_post not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.inventory_count_post(p_count_id uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  DECLARE
    v_actor     UUID := COALESCE(auth.uid(), p_actor);
    v_doc       public.inventory_counts;
    v_line      public.inventory_count_items;
    v_ref       CONSTANT TEXT := 'inventory_adjustment';
    v_polywood  BOOLEAN;
    v_book      NUMERIC;
    v_delta     NUMERIC;
    v_new_qty   NUMERIC;
    v_value     NUMERIC;
    v_surplus   NUMERIC := 0;
    v_shortage  NUMERIC := 0;
    v_moves     INTEGER := 0;
    v_journal   UUID;
    v_lines     JSONB;
    v_key       TEXT;
    -- polywood piece reconciliation
    v_targets   NUMERIC[];
    v_target    NUMERIC;
    v_matched   UUID[];
    v_scanned   UUID[];
    v_piece_id  UUID;
    v_piece     RECORD;
    v_need      NUMERIC;
    v_lengths   JSONB;
  BEGIN
    PERFORM public._inventory_count_authorize('can_post_inventory_count');
    v_doc := public._inventory_count_lock(p_count_id, ARRAY['review']);

    IF public.is_accounting_period_closed(v_doc.count_date) THEN
      RAISE EXCEPTION '%', format(
        'Sənəd tarixi bağlı maliyyə dövrünə düşür (%s). Əvvəlcə dövrü açın.',
        to_char(v_doc.count_date, 'YYYY-MM')
      ) USING ERRCODE = '22023';
    END IF;

    FOR v_line IN
      SELECT * FROM public.inventory_count_items
      WHERE count_id = v_doc.id AND actual_qty IS NOT NULL
      ORDER BY line_no
      FOR UPDATE
    LOOP
      -- LOT-2: a surplus is a new 'count_surplus' lot, a shortage leaves FEFO; Polywood offcuts keep
      -- their piece's lot.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'inventory_count', 'doc_id', v_doc.id, 'doc_line_id', v_line.id, 'doc_no', v_doc.document_number,
        'product_id', v_line.product_id,
        'new_lot', jsonb_build_object('origin_type', 'count_surplus')));
      SELECT inventory_mode = 'polywood' INTO v_polywood
      FROM public.products WHERE id = v_line.product_id FOR UPDATE;
      v_book := public.inventory_count_book_qty(v_line.product_id, v_doc.warehouse_id);

      IF v_line.is_metric THEN
        -- Pieces are physical identities: make the available set equal the
        -- counted set, keeping existing pieces (and their barcodes) wherever a
        -- counted length matches, scanned pieces first.
        SELECT COALESCE(array_agg(value::uuid), '{}') INTO v_scanned
        FROM jsonb_array_elements_text(v_line.scanned_piece_ids);

        SELECT COALESCE(array_agg(len ORDER BY len DESC), '{}') INTO v_targets
        FROM (
          SELECT v_line.full_sheet_length_m AS len
          FROM generate_series(1, COALESCE(v_line.actual_full_sheets, 0))
          UNION ALL
          SELECT value::numeric FROM jsonb_array_elements_text(COALESCE(v_line.actual_cut_pieces, '[]'::jsonb))
        ) t;

        v_matched := '{}';
        FOREACH v_target IN ARRAY v_targets LOOP
          SELECT pp.id INTO v_piece_id
          FROM public.polywood_pieces pp
          WHERE pp.product_id = v_line.product_id
            AND pp.warehouse_id = v_doc.warehouse_id
            AND pp.status = 'available'
            AND abs(pp.length_m - v_target) < 0.0005
            AND NOT (pp.id = ANY (v_matched))
          ORDER BY (pp.id = ANY (v_scanned)) DESC, pp.created_at
          LIMIT 1;

          IF v_piece_id IS NOT NULL THEN
            v_matched := v_matched || v_piece_id;
          ELSE
            INSERT INTO public.polywood_pieces (
              product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at
            ) VALUES (
              v_line.product_id, v_doc.warehouse_id, v_target,
              CASE WHEN abs(v_target - v_line.full_sheet_length_m) < 0.0005 THEN 'full' ELSE 'cut' END,
              'available', 'İnventarizasiya artığı — ' || v_doc.document_number, v_doc.id, NOW()
            )
            RETURNING id INTO v_piece_id;
            v_matched := v_matched || v_piece_id;
          END IF;
        END LOOP;

        UPDATE public.polywood_pieces
        SET status = 'consumed',
            consumed_by_document_id = v_doc.id,
            notes = 'İnventarizasiya çatışmazlığı — ' || v_doc.document_number,
            updated_at = NOW()
        WHERE product_id = v_line.product_id
          AND warehouse_id = v_doc.warehouse_id
          AND status = 'available'
          AND NOT (id = ANY (v_matched));

        SELECT ROUND(COALESCE(SUM(length_m), 0), 3),
               COALESCE(jsonb_agg(length_m ORDER BY length_m DESC), '[]'::jsonb)
        INTO v_new_qty, v_lengths
        FROM public.polywood_pieces
        WHERE product_id = v_line.product_id AND warehouse_id = v_doc.warehouse_id AND status = 'available';

        v_delta := ROUND(v_new_qty - v_book, 3);
        PERFORM public._inventory_count_set_stock(v_line.product_id, v_doc.warehouse_id, v_new_qty, v_delta, v_lengths);
        v_value := ROUND(v_delta * v_line.unit_cost, 2);

      ELSIF v_polywood THEN
        -- Backdated polywood line counted in metres: a surplus becomes one cut
        -- piece; a shortage consumes available pieces shortest first and splits
        -- the last one.
        v_delta := ROUND(v_line.actual_qty - v_line.expected_qty, 3);
        IF v_delta > 0.0005 THEN
          INSERT INTO public.polywood_pieces (
            product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at
          ) VALUES (
            v_line.product_id, v_doc.warehouse_id, v_delta, 'cut', 'available',
            'İnventarizasiya artığı — ' || v_doc.document_number, v_doc.id, NOW()
          );
        ELSIF v_delta < -0.0005 THEN
          v_need := -v_delta;
          FOR v_piece IN
            SELECT id, length_m FROM public.polywood_pieces
            WHERE product_id = v_line.product_id AND warehouse_id = v_doc.warehouse_id AND status = 'available'
            ORDER BY length_m ASC, created_at ASC
            FOR UPDATE
          LOOP
            EXIT WHEN v_need <= 0.0005;
            UPDATE public.polywood_pieces
            SET status = 'consumed',
                consumed_by_document_id = v_doc.id,
                notes = 'İnventarizasiya çatışmazlığı — ' || v_doc.document_number,
                updated_at = NOW()
            WHERE id = v_piece.id;
            IF v_piece.length_m > v_need + 0.0005 THEN
              INSERT INTO public.polywood_pieces (
                product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at
              ) VALUES (
                v_line.product_id, v_doc.warehouse_id, ROUND(v_piece.length_m - v_need, 3), 'cut', 'available',
                'İnventarizasiya qalığı — ' || v_doc.document_number, v_doc.id, NOW()
              );
              v_need := 0;
            ELSE
              v_need := v_need - v_piece.length_m;
            END IF;
          END LOOP;
        END IF;

        SELECT ROUND(COALESCE(SUM(length_m), 0), 3),
               COALESCE(jsonb_agg(length_m ORDER BY length_m DESC), '[]'::jsonb)
        INTO v_new_qty, v_lengths
        FROM public.polywood_pieces
        WHERE product_id = v_line.product_id AND warehouse_id = v_doc.warehouse_id AND status = 'available';

        v_delta := ROUND(v_new_qty - v_book, 3);
        PERFORM public._inventory_count_set_stock(v_line.product_id, v_doc.warehouse_id, v_new_qty, v_delta, v_lengths);
        v_value := ROUND(v_delta * v_line.unit_cost, 2);

      ELSE
        -- Apply the counted difference to today's stock (sales made after the
        -- shelf was counted stay booked).
        v_delta := ROUND(v_line.actual_qty - v_line.expected_qty, 4);
        v_new_qty := GREATEST(v_book + v_delta, 0);
        v_delta := v_new_qty - v_book;

        IF abs(v_delta) > 0.00005 THEN
          PERFORM public._inventory_count_set_stock(v_line.product_id, v_doc.warehouse_id, v_new_qty, v_delta);
        END IF;

        IF v_delta > 0 THEN
          PERFORM public.create_inventory_batch(v_line.product_id, v_doc.id, v_ref, v_line.unit_cost, v_delta);
          v_value := ROUND(v_delta * v_line.unit_cost, 2);
        ELSIF v_delta < 0 THEN
          v_value := -public._fifo_consume_for_document(
            v_line.product_id, -v_delta, v_ref, v_doc.id, v_line.unit_cost
          );
        ELSE
          v_value := 0;
        END IF;
      END IF;

      IF abs(v_delta) > 0.00005 THEN
        INSERT INTO public.stock_movements (
          product_id, warehouse_id, movement_type, quantity, unit,
          reference_type, reference_id, source_line_id, description, created_by
        ) VALUES (
          v_line.product_id, v_doc.warehouse_id,
          CASE WHEN v_delta > 0 THEN 'in' ELSE 'out' END,
          abs(v_delta), v_line.unit, v_ref, v_doc.id, v_line.id,
          'İnventarizasiya — ' || v_doc.document_number, v_actor
        );
        v_moves := v_moves + 1;
      END IF;

      IF v_value > 0 THEN
        v_surplus := v_surplus + v_value;
      ELSE
        v_shortage := v_shortage - v_value;
      END IF;

      UPDATE public.inventory_count_items
      SET applied_qty = v_delta, applied_value = v_value
      WHERE id = v_line.id;
    END LOOP;
    PERFORM public.lot_ctx_end();

    v_lines := '[]'::jsonb;
    IF v_surplus > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_goods'), 'debit', v_surplus, 'credit', 0, 'line_memo', 'İnventarizasiya artığı — anbar')
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_surplus'), 'debit', 0, 'credit', v_surplus, 'line_memo', 'İnventarizasiya artığı');
    END IF;
    IF v_shortage > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_shortage'), 'debit', v_shortage, 'credit', 0, 'line_memo', 'İnventarizasiya çatışmazlığı')
        || jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_goods'), 'debit', 0, 'credit', v_shortage, 'line_memo', 'İnventarizasiya çatışmazlığı — anbar');
    END IF;

    -- A re-post after an unpost gets its own key, or the old (reversed) entry would come back.
    v_key := 'inventory_count:' || v_doc.id::text
      || CASE WHEN v_doc.post_revision > 0 THEN ':' || v_doc.post_revision::text ELSE '' END;

    IF jsonb_array_length(v_lines) > 0 THEN
      v_journal := public.create_journal_entry(jsonb_build_object(
        'document_type', 'inventory_count',
        'document_id', v_doc.id,
        'source_type', 'inventory_count',
        'source_id', v_doc.id,
        'idempotency_key', v_key,
        'entry_date', v_doc.count_date,
        'description', format('İnventarizasiya — %s (%s)', v_doc.document_number, COALESCE(v_doc.warehouse_name, '')),
        'lines', v_lines
      ));
    END IF;

    UPDATE public.inventory_counts
    SET status = 'posted',
        posted_at = NOW(),
        posted_by = v_actor,
        journal_entry_id = v_journal,
        updated_at = NOW()
    WHERE id = v_doc.id;

    PERFORM public.inventory_count_refresh_totals(v_doc.id);

    IF v_doc.post_revision > 0 THEN
      PERFORM public._inventory_count_log(
        v_doc.id, 'INVENTORY_COUNT_REPOST',
        format('Yenidən təsdiqləndi (versiya %s)', v_doc.post_revision),
        v_actor, jsonb_build_object('revision', v_doc.post_revision, 'journal_entry_id', v_journal)
      );
    END IF;

    RETURN jsonb_build_object(
      'document_number', v_doc.document_number,
      'movements', v_moves,
      'surplus_value', v_surplus,
      'shortage_value', v_shortage,
      'journal_entry_id', v_journal
    );
  END;
  $function$
$def$;
END $coa2$;

-- pay_import_payable: ap_suppliers (2100), fx_loss (6260), fx_gain (4960)
DO $coa2$
BEGIN
  IF to_regprocedure('public.pay_import_payable(uuid,date,text,jsonb,text,numeric,numeric)') IS NULL THEN
    RAISE NOTICE 'COA-2: pay_import_payable not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.pay_import_payable(p_payable_id uuid, p_payment_date date, p_note text, p_splits jsonb, p_idempotency_key text DEFAULT NULL::text, p_amount_fc numeric DEFAULT NULL::numeric, p_rate numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_done     JSONB := public._imports_op_get(p_idempotency_key);
  v_p        public.import_payables;
  v_s        public.import_shipments;
  v_split    JSONB;
  v_amount   NUMERIC;
  v_total    NUMERIC := 0;
  v_open_fc  NUMERIC;
  v_open_azn NUMERIC;
  v_fc       NUMERIC;
  v_rate     NUMERIC;
  v_settle   NUMERIC;
  v_diff     NUMERIC;
  v_pay      UUID;
  v_tx       UUID;
  v_lines    JSONB := '[]'::jsonb;
  v_journal  UUID;
  v_partner  UUID;
  v_label    TEXT;
  v_note     TEXT;
  v_payment_ids UUID[] := '{}';
  v_tx_ids   UUID[] := '{}';
  v_date     DATE := COALESCE(p_payment_date, public.document_today());
BEGIN
  IF v_done IS NOT NULL THEN RETURN v_done; END IF;
  PERFORM public._imports_require('manage');

  SELECT * INTO v_p FROM public.import_payables WHERE id = p_payable_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'imports_not_found: Borc tapılmadı';
  END IF;
  SELECT * INTO v_s FROM public.import_shipments WHERE id = v_p.shipment_id;
  IF v_s.status IN ('closed', 'cancelled') OR v_p.status <> 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'imports_cannot_pay: Bu borc ödənilə bilməz (bağlı idxal və ya ödənilib)';
  END IF;
  IF v_date < v_p.document_date THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('imports_payment_before_document: Ödəniş tarixi (%s) borcun tarixindən (%s) əvvəl ola bilməz',
        to_char(v_date, 'DD.MM.YYYY'), to_char(v_p.document_date, 'DD.MM.YYYY'));
  END IF;
  IF p_splits IS NULL OR jsonb_typeof(p_splits) <> 'array' OR jsonb_array_length(p_splits) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_splits_required: Ən azı bir hesab seçin';
  END IF;
  FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits) LOOP
    v_amount := round(COALESCE((v_split->>'amount')::numeric, 0), 2);
    IF v_amount <= 0 OR NULLIF(v_split->>'account_id', '') IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_invalid_split: Hər hissədə hesab və müsbət məbləğ olmalıdır';
    END IF;
    v_total := v_total + v_amount;
  END LOOP;

  v_open_fc := v_p.amount_fc - v_p.paid_fc;
  v_open_azn := v_p.amount_azn - v_p.paid_azn;

  IF v_p.currency_code = 'AZN' THEN
    v_fc := v_total;
    v_rate := 1;
    IF v_total > v_open_azn + 0.005 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_overpay: Ödəniş (%s) qalıq borcdan (%s) çoxdur', v_total, v_open_azn);
    END IF;
    v_settle := v_total;
  ELSE
    v_fc := round(COALESCE(p_amount_fc, 0), 2);
    v_rate := COALESCE(p_rate, 0);
    IF v_fc <= 0 OR v_rate <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_fx_required: %s borcu üçün valyuta məbləği və ödəniş günü məzənnəsi lazımdır', v_p.currency_code);
    END IF;
    IF v_fc > v_open_fc + 0.005 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_overpay: Ödəniş (%s %s) qalıq borcdan (%s %s) çoxdur', v_fc, v_p.currency_code, v_open_fc, v_p.currency_code);
    END IF;
    IF abs(v_total - round(v_fc * v_rate, 2)) > 0.011 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_splits_mismatch: Hesablardan çıxan (%s AZN) %s %s × %s = %s AZN-ə bərabər deyil',
          v_total, v_fc, v_p.currency_code, v_rate, round(v_fc * v_rate, 2));
    END IF;
    v_settle := CASE WHEN v_fc >= v_open_fc - 0.005 THEN v_open_azn
                     ELSE round(v_open_azn * v_fc / NULLIF(v_open_fc, 0), 2) END;
  END IF;
  v_diff := round(v_total - v_settle, 2);

  PERFORM public.use_document_date(v_date);
  v_label := format('%s — %s', v_s.number, COALESCE(NULLIF(btrim(p_note), ''), 'İdxal ödənişi'));
  v_partner := public.resolve_unified_partner_id(NULL, v_p.partner_id);

  INSERT INTO public.import_payments (payable_id, shipment_id, payment_date, note, amount_azn, currency_code, amount_fc, payment_rate, settled_azn, fx_difference_azn)
  VALUES (p_payable_id, v_s.id, v_date, NULLIF(btrim(p_note), ''), v_total, v_p.currency_code, v_fc, v_rate, v_settle, v_diff)
  RETURNING id INTO v_pay;

  v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('ap_suppliers'), v_settle, 'Kreditor ödənişi — ' || v_label, v_partner);
  IF v_diff > 0 THEN
    v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('fx_loss'), v_diff, format('Məzənnə fərqi (zərər) — %s: %s %s, %s → %s', v_label, v_fc, v_p.currency_code, round(v_settle / NULLIF(v_fc, 0), 6), v_rate));
  ELSIF v_diff < 0 THEN
    v_lines := v_lines || public._imports_line(public.gl_account_code_for_role('fx_gain'), v_diff, format('Məzənnə fərqi (gəlir) — %s: %s %s, %s → %s', v_label, v_fc, v_p.currency_code, round(v_settle / NULLIF(v_fc, 0), 6), v_rate));
  END IF;

  FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits) LOOP
    v_amount := round((v_split->>'amount')::numeric, 2);
    v_note := 'İdxal ödənişi — ' || v_label || COALESCE(' · ' || NULLIF(btrim(v_split->>'note'), ''), '');
    v_tx := public._imports_cash_out((v_split->>'account_id')::uuid, v_amount, v_note, v_s.id, 'import_payment', v_pay);
    v_tx_ids := v_tx_ids || v_tx;
    INSERT INTO public.import_payment_splits (payment_id, account_id, amount_azn, transaction_id)
    VALUES (v_pay, (v_split->>'account_id')::uuid, v_amount, v_tx);
    v_lines := v_lines || public._imports_line(public._imports_cash_coa((v_split->>'account_id')::uuid), -v_amount, v_label, NULL, (v_split->>'account_id')::uuid);
    IF v_partner IS NOT NULL THEN
      INSERT INTO public.payments (payment_date, partner_id, amount, payment_type, payment_method, reference_note, cash_account_id, transaction_id, idempotency_key, created_by)
      VALUES (COALESCE(public.document_timestamp(), NOW()), v_partner, v_amount, 'out',
              public._imports_payment_method((v_split->>'account_id')::uuid, v_split->>'method'),
              v_note, (v_split->>'account_id')::uuid, v_tx,
              'import_payment:' || v_pay::text || ':' || v_tx::text, auth.uid())
      RETURNING id INTO v_tx;
      v_payment_ids := v_payment_ids || v_tx;
    END IF;
  END LOOP;

  v_journal := public.create_journal_entry(jsonb_build_object(
    'document_type', 'import_payment',
    'document_id', v_s.id,
    'idempotency_key', 'import_payment:' || v_pay::text,
    'entry_date', v_date,
    'description', format('İdxal %s: ödəniş%s', v_s.number,
      CASE WHEN v_p.currency_code <> 'AZN' THEN format(' %s %s × %s', v_fc, v_p.currency_code, v_rate) ELSE '' END),
    'lines', v_lines
  ));
  UPDATE public.import_payments SET journal_entry_id = v_journal WHERE id = v_pay;
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = ANY (v_tx_ids);
  UPDATE public.payments SET journal_entry_id = v_journal WHERE id = ANY (v_payment_ids);
  UPDATE public.import_payables
  SET paid_azn = round(paid_azn + v_settle, 2),
      paid_fc = round(paid_fc + v_fc, 2),
      status = CASE WHEN round(paid_fc + v_fc, 2) >= amount_fc - 0.005 THEN 'paid' ELSE 'open' END
  WHERE id = p_payable_id;
  PERFORM public.use_document_date(NULL);
  PERFORM public.refresh_supplier_ap_balance(v_p.partner_id);

  RETURN public._imports_op_put(p_idempotency_key, 'pay', v_s.id, jsonb_build_object(
    'success', true, 'payment_id', v_pay, 'journal_entry_id', v_journal, 'amount_azn', v_total,
    'amount_fc', v_fc, 'settled_azn', v_settle, 'fx_difference_azn', v_diff,
    'remaining_fc', round(v_open_fc - v_fc, 2), 'remaining_azn', round(v_open_azn - v_settle, 2)));
END;
$function$
$def$;
END $coa2$;

-- post_cash_transaction: cash (1100), ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_cash_transaction(uuid,text,numeric,text,text,uuid,text,uuid)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_cash_transaction not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_cash_transaction(p_account_id uuid, p_type text, p_amount numeric, p_category text, p_notes text DEFAULT NULL::text, p_production_order_id uuid DEFAULT NULL::uuid, p_source_type text DEFAULT NULL::text, p_source_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance NUMERIC;
  v_tx_id UUID;
  v_type TEXT;
  v_category TEXT;
  v_journal_id UUID;
  v_counter_coa TEXT;
  v_memo TEXT;
BEGIN
  IF p_account_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı mütləqdir';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
  END IF;

  v_type := trim(COALESCE(p_type, ''));
  -- Legacy migrations stored Azerbaijani labels with broken encoding (MÉ™daxil / MÉ™xaric).
  IF v_type LIKE 'M%daxil' THEN
    v_type := 'Mədaxil';
  ELSIF v_type LIKE 'M%xaric' THEN
    v_type := 'Məxaric';
  END IF;

  IF v_type IS DISTINCT FROM 'Mədaxil' AND v_type IS DISTINCT FROM 'Məxaric' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Əməliyyat növü Mədaxil və ya Məxaric olmalıdır';
  END IF;

  v_category := COALESCE(NULLIF(trim(p_category), ''), 'Digər');
  v_memo := COALESCE(NULLIF(trim(p_notes), ''), v_category);

  IF public.resolve_coa_id(public.gl_account_code_for_role('cash')) IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0002',
      MESSAGE = 'Hesab planında 1100 (Kassa/Bank) tapılmadı — chart-of-accounts miqrasiyasını yoxlayın';
  END IF;

  SELECT balance INTO v_balance
  FROM public.accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı';
  END IF;

  IF v_type = 'Məxaric' AND COALESCE(v_balance, 0) + 0.0001 < p_amount THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank balansı kifayət etmir';
  END IF;

  INSERT INTO public.transactions (
    account_id, type, amount, category, notes, production_order_id, source_type, source_id
  )
  VALUES (
    p_account_id,
    v_type,
    p_amount,
    v_category,
    NULLIF(trim(p_notes), ''),
    p_production_order_id,
    NULLIF(trim(p_source_type), ''),
    p_source_id
  )
  RETURNING id INTO v_tx_id;

  IF v_type = 'Mədaxil' THEN
    UPDATE public.accounts
    SET balance = COALESCE(v_balance, 0) + p_amount
    WHERE id = p_account_id;

    v_counter_coa := public.coa_credit_for_cash_in(v_category);
    v_journal_id := public.post_journal_entry(
      jsonb_build_object(
        'source_type', 'cash_transaction',
        'source_id', v_tx_id,
        'idempotency_key', 'cash_tx:' || v_tx_id::text,
        'memo', v_memo,
        'lines', jsonb_build_array(
          jsonb_build_object(
            'coa_code', public.gl_account_code_for_role('cash'),
            'debit', p_amount,
            'credit', 0,
            'account_id', p_account_id,
            'line_memo', v_memo
          ),
          jsonb_build_object(
            'coa_code', v_counter_coa,
            'debit', 0,
            'credit', p_amount,
            'line_memo', v_category
          -- LED-2: the partner of the paid document on a 1200 / 2100 counter line.
          ) || public._gl_partner_tag(v_counter_coa, CASE WHEN v_counter_coa IN (public.gl_account_code_for_role('ar_customers'), public.gl_account_code_for_role('ap_suppliers')) THEN public._gl_partner_for_source(p_source_type, p_source_id) END)
        )
      )
    );
  ELSE
    UPDATE public.accounts
    SET balance = COALESCE(v_balance, 0) - p_amount
    WHERE id = p_account_id;

    v_counter_coa := public.coa_debit_for_cash_out(v_category);
    v_journal_id := public.post_journal_entry(
      jsonb_build_object(
        'source_type', 'cash_transaction',
        'source_id', v_tx_id,
        'idempotency_key', 'cash_tx:' || v_tx_id::text,
        'memo', v_memo,
        'lines', jsonb_build_array(
          jsonb_build_object(
            'coa_code', v_counter_coa,
            'debit', p_amount,
            'credit', 0,
            'line_memo', v_category
          -- LED-2: the partner of the paid document on a 1200 / 2100 counter line.
          ) || public._gl_partner_tag(v_counter_coa, CASE WHEN v_counter_coa IN (public.gl_account_code_for_role('ar_customers'), public.gl_account_code_for_role('ap_suppliers')) THEN public._gl_partner_for_source(p_source_type, p_source_id) END),
          jsonb_build_object(
            'coa_code', public.gl_account_code_for_role('cash'),
            'debit', 0,
            'credit', p_amount,
            'account_id', p_account_id,
            'line_memo', v_memo
          )
        )
      )
    );
  END IF;

  UPDATE public.transactions
  SET journal_entry_id = v_journal_id
  WHERE id = v_tx_id;

  RETURN v_tx_id;
END;
$function$
$def$;
END $coa2$;

-- post_cash_transfer: cash (1100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_cash_transfer(jsonb)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_cash_transfer not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_cash_transfer(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key      TEXT := NULLIF(btrim(p_payload ->> 'idempotency_key'), '');
  v_from     UUID;
  v_to       UUID;
  v_amount   NUMERIC(14,2);
  v_fee      NUMERIC(14,2);
  v_date     DATE;
  v_notes    TEXT := NULLIF(btrim(p_payload ->> 'notes'), '');
  v_existing public.cash_transfers%ROWTYPE;
  v_allowed  JSONB;
  v_from_acc public.accounts%ROWTYPE;
  v_to_acc   public.accounts%ROWTYPE;
  v_id       UUID := gen_random_uuid();
  v_no       TEXT;
  v_desc     TEXT;
  v_out      UUID;
  v_in       UUID;
  v_fee_tx   UUID;
  v_journal  UUID;
BEGIN
  IF NOT public.require_permission('can_manage_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Pul köçürməsi üçün icazəniz yoxdur';
  END IF;

  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.cash_transfers WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('success', true, 'transfer_id', v_existing.id, 'transfer_no', v_existing.transfer_no,
        'out_tx_id', v_existing.out_tx_id, 'in_tx_id', v_existing.in_tx_id, 'journal_entry_id', v_existing.journal_entry_id, 'replayed', true);
    END IF;
  END IF;

  BEGIN
    v_from := NULLIF(p_payload ->> 'from_account_id', '')::uuid;
    v_to := NULLIF(p_payload ->> 'to_account_id', '')::uuid;
    v_amount := round(COALESCE(NULLIF(p_payload ->> 'amount', '')::numeric, 0), 2);
    v_fee := round(COALESCE(NULLIF(p_payload ->> 'fee_amount', '')::numeric, 0), 2);
    v_date := COALESCE(NULLIF(p_payload ->> 'transfer_date', '')::date, public.document_today());
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Köçürmə məlumatları düzgün deyil';
  END;

  IF v_from IS NULL OR v_to IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Hansı hesabdan və hansı hesaba köçürüləcəyini seçin';
  END IF;
  IF v_from = v_to THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Eyni hesaba köçürmə etmək olmaz';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
  END IF;
  IF v_fee < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Komissiya mənfi ola bilməz';
  END IF;
  IF v_date > public.document_today() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gələcək tarixlə köçürmə etmək olmaz';
  END IF;

  v_allowed := public._cash_transfer_allowed_accounts();
  IF jsonb_array_length(v_allowed) > 0 AND (NOT v_allowed ? v_from::text OR NOT v_allowed ? v_to::text) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bu hesablarla işləmək icazəniz yoxdur';
  END IF;

  -- Closed period refused here; the dated rows and journals follow this date.
  PERFORM public.use_document_date(v_date);

  -- Both accounts locked in id order: two transfers that cross never deadlock.
  PERFORM 1 FROM public.accounts WHERE id IN (v_from, v_to) ORDER BY id FOR UPDATE;
  SELECT * INTO v_from_acc FROM public.accounts WHERE id = v_from;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı'; END IF;
  SELECT * INTO v_to_acc FROM public.accounts WHERE id = v_to;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı'; END IF;
  IF COALESCE(v_from_acc.balance, 0) + 0.0001 < v_amount + v_fee THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank balansı kifayət etmir';
  END IF;

  v_no := 'KT-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.cash_transfer_no_seq')::text, 6, '0');
  v_desc := v_no || ': ' || COALESCE(v_from_acc.name, '?') || ' → ' || COALESCE(v_to_acc.name, '?');

  PERFORM set_config('app.cash_transfer_write', 'on', true);

  INSERT INTO public.cash_transfers (id, transfer_no, transfer_date, from_account_id, to_account_id, amount, fee_amount, notes, idempotency_key, created_by)
  VALUES (v_id, v_no, v_date, v_from, v_to, v_amount, v_fee, v_notes, v_key, auth.uid());

  INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
  VALUES (v_from, 'Məxaric', v_amount, 'Hesablararası köçürmə', v_notes, v_desc, 'TRANSFER', 'cash_transfer', v_id, 'cash_transfer', v_id, auth.uid())
  RETURNING id INTO v_out;
  INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
  VALUES (v_to, 'Mədaxil', v_amount, 'Hesablararası köçürmə', v_notes, v_desc, 'TRANSFER', 'cash_transfer', v_id, 'cash_transfer', v_id, auth.uid())
  RETURNING id INTO v_in;

  UPDATE public.accounts SET balance = COALESCE(balance, 0) - v_amount WHERE id = v_from;
  UPDATE public.accounts SET balance = COALESCE(balance, 0) + v_amount WHERE id = v_to;

  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'cash_transfer',
    'source_id', v_id,
    'idempotency_key', 'cash_transfer:' || v_id::text,
    'memo', v_desc,
    'lines', jsonb_build_array(
      jsonb_build_object('coa_code', COALESCE(public.gl_coa_for_cash_account(v_to, NULL), public.gl_account_code_for_role('cash')), 'debit', v_amount, 'credit', 0, 'account_id', v_to, 'line_memo', v_desc),
      jsonb_build_object('coa_code', COALESCE(public.gl_coa_for_cash_account(v_from, NULL), public.gl_account_code_for_role('cash')), 'debit', 0, 'credit', v_amount, 'account_id', v_from, 'line_memo', v_desc)
    )
  ));
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id IN (v_out, v_in);

  IF v_fee > 0 THEN
    -- The bank's fee: a normal expense of the source account (post_cash_transaction books it against an expense account).
    v_fee_tx := public.post_cash_transaction(v_from, 'Məxaric', v_fee, 'Bank xərcləri', v_no || ': bank komissiyası', NULL, 'cash_transfer', v_id);
    UPDATE public.transactions SET unified_type = 'EXPENSE', reference_type = 'cash_transfer', reference_id = v_id, description = v_no || ': bank komissiyası', created_by = auth.uid()
    WHERE id = v_fee_tx;
  END IF;

  UPDATE public.cash_transfers SET out_tx_id = v_out, in_tx_id = v_in, fee_tx_id = v_fee_tx, journal_entry_id = v_journal WHERE id = v_id;
  PERFORM set_config('app.cash_transfer_write', '', true);

  RETURN jsonb_build_object('success', true, 'transfer_id', v_id, 'transfer_no', v_no, 'out_tx_id', v_out, 'in_tx_id', v_in, 'journal_entry_id', v_journal, 'fee_tx_id', v_fee_tx);
END;
$function$
$def$;
END $coa2$;

-- post_expense_internal: cash (1100), vat_input (1410)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_expense_internal(uuid)') IS NULL
     OR to_regclass('public.expenses') IS NULL THEN
    RAISE NOTICE 'COA-2: post_expense_internal not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_expense_internal(p_expense_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_exp      public.expenses%ROWTYPE;
  v_tx_id    UUID;
  v_vat_tx   UUID;
  v_journal  UUID;
  v_memo     TEXT;
  v_split    BOOLEAN;
  v_main     NUMERIC(14,2);
  v_vat      NUMERIC(14,2);
  v_lines    JSONB;
BEGIN
  SELECT * INTO v_exp FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Xərc sənədi tapılmadı';
  END IF;
  IF v_exp.payment_mode = 'employee' THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'İşçinin ödədiyi xərc təsdiqlənir, sonra işçiyə kompensasiya ödənilir';
  END IF;
  IF v_exp.status NOT IN ('draft', 'submitted') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Yalnız qaralama və ya təsdiq gözləyən xərc ödənilə bilər';
  END IF;
  IF v_exp.account_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı seçilməlidir';
  END IF;
  IF COALESCE(v_exp.amount, 0) <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
  END IF;
  PERFORM public.assert_expense_date_postable(v_exp.expense_date);
  IF public.resolve_coa_id(public.gl_account_code_for_role('cash')) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
      MESSAGE = 'Hesab planında 1100 (Kassa/Bank) tapılmadı — chart-of-accounts miqrasiyasını yoxlayın';
  END IF;

  v_vat   := COALESCE(v_exp.vat_amount, 0);
  v_split := v_exp.vat_account_id IS NOT NULL AND v_vat > 0;
  IF v_split AND v_exp.vat_account_id = v_exp.account_id THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ƏDV hesabı əsas hesabdan fərqli olmalıdır';
  END IF;
  IF v_split AND public.resolve_coa_id(public.gl_account_code_for_role('vat_input')) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
      MESSAGE = 'Hesab planında 1410 (Əvəzləşdirilən ƏDV) tapılmadı';
  END IF;
  v_main := CASE WHEN v_split THEN v_exp.amount - v_vat ELSE v_exp.amount END;

  v_memo := public.expense_memo(v_exp.id);
  -- Lock both accounts in a fixed order so two payments never deadlock.
  IF v_split AND v_exp.vat_account_id < v_exp.account_id THEN
    v_vat_tx := public.expense_cash_out(v_exp.id, v_exp.vat_account_id, v_vat, v_exp.expense_date, v_memo || ' (ƏDV)');
    v_tx_id  := public.expense_cash_out(v_exp.id, v_exp.account_id, v_main, v_exp.expense_date, v_memo);
  ELSE
    v_tx_id := public.expense_cash_out(v_exp.id, v_exp.account_id, v_main, v_exp.expense_date, v_memo);
    IF v_split THEN
      v_vat_tx := public.expense_cash_out(v_exp.id, v_exp.vat_account_id, v_vat, v_exp.expense_date, v_memo || ' (ƏDV)');
    END IF;
  END IF;

  IF v_split THEN
    v_lines := jsonb_build_array(
      jsonb_build_object('coa_id', public.expense_coa_id(v_exp.id), 'debit', v_main, 'credit', 0,
                         'line_memo', v_exp.category),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('vat_input'), 'debit', v_vat, 'credit', 0,
                         'line_memo', 'ƏDV — ' || v_exp.code),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('cash'), 'debit', 0, 'credit', v_main,
                         'account_id', v_exp.account_id, 'line_memo', v_memo),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('cash'), 'debit', 0, 'credit', v_vat,
                         'account_id', v_exp.vat_account_id, 'line_memo', v_memo || ' (ƏDV)')
    );
  ELSE
    v_lines := jsonb_build_array(
      jsonb_build_object('coa_id', public.expense_coa_id(v_exp.id), 'debit', v_exp.amount, 'credit', 0,
                         'line_memo', v_exp.category),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('cash'), 'debit', 0, 'credit', v_exp.amount,
                         'account_id', v_exp.account_id, 'line_memo', v_memo)
    );
  END IF;

  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'expense',
    'source_id', v_exp.id,
    'document_type', 'expense',
    'document_id', v_exp.id,
    'idempotency_key', 'expense:' || v_exp.id::text,
    'entry_date', v_exp.expense_date,
    'memo', v_memo,
    'lines', v_lines
  ));

  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id IN (v_tx_id, v_vat_tx);

  UPDATE public.expenses
  SET status = 'posted',
      transaction_id = v_tx_id,
      vat_transaction_id = v_vat_tx,
      journal_entry_id = v_journal,
      posted_at = NOW(),
      posted_by = auth.uid(),
      updated_at = NOW()
  WHERE id = v_exp.id;

  RETURN v_tx_id;
END;
$function$
$def$;
END $coa2$;

-- post_initial_balance_journal: grni (2150), opening_balance (3900), inventory_goods (1300)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_initial_balance_journal(uuid)') IS NULL
     OR to_regclass('public.inventory_initial_balances') IS NULL THEN
    RAISE NOTICE 'COA-2: post_initial_balance_journal not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_initial_balance_journal(p_document_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_doc       public.inventory_initial_balances%ROWTYPE;
  v_existing  UUID;
  v_amount    NUMERIC;
  v_counter   TEXT;
  v_label     TEXT;
  v_cycle     INTEGER;
BEGIN
  SELECT * INTO v_doc
  FROM public.inventory_initial_balances
  WHERE id = p_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'İlkin qalıq sənədi tapılmadı';
  END IF;

  IF v_doc.status NOT IN ('draft', 'posted') THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('%s: ləğv edilmiş sənəd üçün mühasibat yazılışı edilmir', v_doc.document_number);
  END IF;

  SELECT id INTO v_existing
  FROM public.journal_entries
  WHERE COALESCE(document_id, source_id) = p_document_id
    AND reversal_of IS NULL
    AND reversed_by IS NULL
  LIMIT 1;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  SELECT round(SUM(initial_qty * unit_cost), 2) INTO v_amount
  FROM public.inventory_batches
  WHERE document_id = p_document_id;

  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('%s: FIFO partiyası tapılmadı — mühasibat yazılışı edilmədi', v_doc.document_number);
  END IF;

  IF v_doc.entry_type = 'receipt' THEN
    v_counter := public.gl_account_code_for_role('grni');
    v_label := 'Stok qəbulu';
  ELSE
    v_counter := public.gl_account_code_for_role('opening_balance');
    v_label := 'İlkin qalıq';
  END IF;

  SELECT COUNT(*) + 1 INTO v_cycle
  FROM public.journal_entries
  WHERE COALESCE(document_id, source_id) = p_document_id
    AND reversal_of IS NULL;

  RETURN public.create_journal_entry(
    jsonb_build_object(
      'entry_date', v_doc.doc_date,
      'source_type', 'inventory_initial_balance',
      'source_id', p_document_id,
      'document_type', 'inventory_initial_balance',
      'document_id', p_document_id,
      'idempotency_key', format('inventory_initial_balance:%s:%s', p_document_id, v_cycle),
      'memo', format('%s — %s', v_label, v_doc.document_number),
      'lines', jsonb_build_array(
        jsonb_build_object('coa_code', public.gl_account_code_for_role('inventory_goods'), 'debit', v_amount, 'credit', 0,
                           'line_memo', v_doc.document_number),
        jsonb_build_object('coa_code', v_counter, 'debit', 0, 'credit', v_amount,
                           'line_memo', v_doc.document_number)
      )
    )
  );
END;
$function$
$def$;
END $coa2$;

-- post_owner_transaction: owner_capital (3000), owner_loan (2500), owner_drawings (3100), cash (1100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_owner_transaction(jsonb)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_owner_transaction not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_owner_transaction(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key     TEXT := NULLIF(btrim(p_payload ->> 'idempotency_key'), '');
  v_kind    TEXT := btrim(COALESCE(p_payload ->> 'kind', ''));
  v_owner   UUID;
  v_account UUID;
  v_amount  NUMERIC(14,2);
  v_date    DATE;
  v_notes   TEXT := NULLIF(btrim(p_payload ->> 'notes'), '');
  v_existing public.owner_transactions%ROWTYPE;
  v_allowed JSONB;
  v_balance NUMERIC;
  v_out     BOOLEAN;
  v_counter TEXT;
  v_cash    TEXT;
  v_cat     TEXT;
  v_name    TEXT;
  v_id      UUID := gen_random_uuid();
  v_no      TEXT;
  v_desc    TEXT;
  v_tx      UUID;
  v_journal UUID;
BEGIN
  IF NOT public.require_permission('can_manage_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bu əməliyyat üçün icazəniz yoxdur';
  END IF;
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.owner_transactions WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('success', true, 'id', v_existing.id, 'doc_no', v_existing.doc_no, 'replayed', true);
    END IF;
  END IF;
  IF v_kind NOT IN ('capital_in', 'loan_in', 'loan_repay', 'drawing') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Əməliyyat növünü seçin';
  END IF;
  BEGIN
    v_owner := NULLIF(p_payload ->> 'owner_id', '')::uuid;
    v_account := NULLIF(p_payload ->> 'account_id', '')::uuid;
    v_amount := round(COALESCE(NULLIF(p_payload ->> 'amount', '')::numeric, 0), 2);
    v_date := COALESCE(NULLIF(p_payload ->> 'doc_date', '')::date, public.document_today());
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məlumatlar düzgün deyil';
  END;
  IF v_owner IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Təsisçini seçin'; END IF;
  IF v_account IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa və ya bank hesabını seçin'; END IF;
  IF v_amount <= 0 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır'; END IF;
  IF v_date > public.document_today() THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gələcək tarixlə əməliyyat etmək olmaz'; END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(company_name), ''), name) INTO v_name FROM public.partners WHERE id = v_owner AND COALESCE(is_deleted, false) = false;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Təsisçi tapılmadı'; END IF;

  v_allowed := public._cash_transfer_allowed_accounts();
  IF jsonb_array_length(v_allowed) > 0 AND NOT v_allowed ? v_account::text THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bu hesabla işləmək icazəniz yoxdur';
  END IF;

  PERFORM public.use_document_date(v_date);

  -- One operation per owner at a time (loan balance), then the account.
  PERFORM 1 FROM public.partners WHERE id = v_owner FOR UPDATE;
  SELECT balance INTO v_balance FROM public.accounts WHERE id = v_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı'; END IF;

  v_out := v_kind IN ('loan_repay', 'drawing');
  IF v_out AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank balansı kifayət etmir';
  END IF;
  IF v_kind = 'loan_repay' AND public._owner_loan_outstanding(v_owner) + 0.0001 < v_amount THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Şirkətin %s qarşısında borcu %s AZN-dir; daha çox qaytarmaq olmaz',
      v_name, round(public._owner_loan_outstanding(v_owner), 2));
  END IF;

  v_counter := CASE v_kind WHEN 'capital_in' THEN public.gl_account_code_for_role('owner_capital') WHEN 'loan_in' THEN public.gl_account_code_for_role('owner_loan') WHEN 'loan_repay' THEN public.gl_account_code_for_role('owner_loan') ELSE public.gl_account_code_for_role('owner_drawings') END;
  v_cat := CASE v_kind WHEN 'capital_in' THEN 'Təsisçi kapitalı' WHEN 'loan_in' THEN 'Təsisçidən borc' WHEN 'loan_repay' THEN 'Təsisçiyə borcun qaytarılması' ELSE 'Təsisçinin götürməsi' END;
  v_cash := COALESCE(public.gl_coa_for_cash_account(v_account, NULL), public.gl_account_code_for_role('cash'));
  v_no := 'TS-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.owner_transaction_no_seq')::text, 6, '0');
  v_desc := v_no || ': ' || v_cat || ' — ' || COALESCE(v_name, '?');

  PERFORM set_config('app.owner_tx_write', 'on', true);
  INSERT INTO public.owner_transactions (id, doc_no, kind, owner_id, account_id, amount, doc_date, notes, idempotency_key, created_by)
  VALUES (v_id, v_no, v_kind, v_owner, v_account, v_amount, v_date, v_notes, v_key, auth.uid());

  INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
  VALUES (v_account, CASE WHEN v_out THEN 'Məxaric' ELSE 'Mədaxil' END, v_amount, v_cat, v_notes, v_desc, 'TRANSFER',
          'owner_transaction', v_id, 'owner_transaction', v_id, auth.uid())
  RETURNING id INTO v_tx;
  UPDATE public.accounts SET balance = COALESCE(balance, 0) + CASE WHEN v_out THEN -v_amount ELSE v_amount END WHERE id = v_account;

  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'owner_transaction',
    'source_id', v_id,
    'idempotency_key', 'owner_transaction:' || v_id::text,
    'memo', v_desc,
    'lines', CASE WHEN v_out THEN jsonb_build_array(
        jsonb_build_object('coa_code', v_counter, 'debit', v_amount, 'credit', 0, 'line_memo', v_desc),
        jsonb_build_object('coa_code', v_cash, 'debit', 0, 'credit', v_amount, 'account_id', v_account, 'line_memo', v_desc))
      ELSE jsonb_build_array(
        jsonb_build_object('coa_code', v_cash, 'debit', v_amount, 'credit', 0, 'account_id', v_account, 'line_memo', v_desc),
        jsonb_build_object('coa_code', v_counter, 'debit', 0, 'credit', v_amount, 'line_memo', v_desc)) END
  ));
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = v_tx;
  UPDATE public.owner_transactions SET tx_id = v_tx, journal_entry_id = v_journal WHERE id = v_id;
  PERFORM set_config('app.owner_tx_write', '', true);

  RETURN jsonb_build_object('success', true, 'id', v_id, 'doc_no', v_no, 'tx_id', v_tx, 'journal_entry_id', v_journal);
END;
$function$
$def$;
END $coa2$;

-- post_partner_payment_gl_journal: ar_customers (1200), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_partner_payment_gl_journal(uuid,uuid,numeric,text,text,uuid,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_partner_payment_gl_journal not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_partner_payment_gl_journal(p_payment_id uuid, p_partner_id uuid, p_amount numeric, p_payment_type text, p_payment_method text, p_cash_account_id uuid, p_reference_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_coa_cash TEXT;
  v_memo TEXT;
BEGIN
  -- GL-1: the chosen cash / bank account's own ledger (accounts.coa_id), like invoices and imports;
  -- the method only decides when the account has no ledger of its own.
  v_coa_cash := public.gl_coa_for_cash_account(p_cash_account_id, p_payment_method);
  v_memo := COALESCE(NULLIF(trim(p_reference_note), ''), 'Tərəfdaş ödənişi');

  IF p_payment_type = 'in' THEN
    RETURN public.create_journal_entry(
      jsonb_build_object(
        'document_type', 'payment_receipt',
        'document_id', p_payment_id,
        'source_type', 'payment_receipt',
        'source_id', p_payment_id,
        'idempotency_key', 'partner_payment:' || p_payment_id::text,
        'description', v_memo,
        'memo', v_memo,
        'lines', jsonb_build_array(
          jsonb_build_object(
            'account_code', v_coa_cash,
            'debit', p_amount,
            'credit', 0,
            'cash_account_id', p_cash_account_id,
            'line_memo', v_memo
          ),
          jsonb_build_object(
            'account_code', public.gl_account_code_for_role('ar_customers'),
            'debit', 0,
            'credit', p_amount,
            'partner_type', 'partner',
            'partner_id', p_partner_id,
            'line_memo', 'Alacaq azaldılması — ' || v_memo
          )
        )
      )
    );
  END IF;

  RETURN public.create_journal_entry(
    jsonb_build_object(
      'document_type', 'payment_disbursement',
      'document_id', p_payment_id,
      'source_type', 'payment_disbursement',
      'source_id', p_payment_id,
      'idempotency_key', 'partner_payment:' || p_payment_id::text,
      'description', v_memo,
      'memo', v_memo,
      'lines', jsonb_build_array(
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('ap_suppliers'),
          'debit', p_amount,
          'credit', 0,
          'partner_type', 'partner',
          'partner_id', p_partner_id,
          'line_memo', 'Öhdəlik azaldılması — ' || v_memo
        ),
        jsonb_build_object(
          'account_code', v_coa_cash,
          'debit', 0,
          'credit', p_amount,
          'cash_account_id', p_cash_account_id,
          'line_memo', v_memo
        )
      )
    )
  );
END;
$function$
$def$;
END $coa2$;

-- post_purchase_bill_gl_journal: inventory_goods (1300), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_purchase_bill_gl_journal(uuid,text,numeric,uuid,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_purchase_bill_gl_journal not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_purchase_bill_gl_journal(p_purchase_id uuid, p_invoice_number text, p_total numeric, p_supplier_id uuid, p_idempotency text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID;
BEGIN
  v_partner_id := public.resolve_unified_partner_id(NULL, p_supplier_id);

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
$function$
$def$;
END $coa2$;

-- post_sale_cogs_journal: cogs (5000), inventory_goods (1300)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_sale_cogs_journal(uuid,text,numeric,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_sale_cogs_journal not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_sale_cogs_journal(p_sale_id uuid, p_doc_no text, p_total_cogs numeric, p_idempotency text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_amount NUMERIC := ROUND(COALESCE(p_total_cogs, 0), 2);
BEGIN
  IF v_amount <= 0 THEN
    RETURN NULL;
  END IF;

  RETURN public.create_journal_entry(
    jsonb_build_object(
      'document_type', 'sale_cogs',
      'document_id', p_sale_id,
      'source_type', 'sale_cogs',
      'source_id', p_sale_id,
      'idempotency_key', COALESCE(p_idempotency, 'sale_cogs:' || p_sale_id::text),
      'description', format('Satış COGS — %s', COALESCE(p_doc_no, p_sale_id::text)),
      'memo', format('Satış COGS — %s', COALESCE(p_doc_no, p_sale_id::text)),
      'lines', jsonb_build_array(
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('cogs'),
          'debit', v_amount,
          'credit', 0,
          'line_memo', 'Maya dəyəri (COGS)'
        ),
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('inventory_goods'),
          'debit', 0,
          'credit', v_amount,
          'line_memo', 'Anbar ehtiyatları'
        )
      )
    )
  );
END;
$function$
$def$;
END $coa2$;

-- post_sale_invoice_gl_journal: ar_customers (1200), sales_revenue (4000)
DO $coa2$
BEGIN
  IF to_regprocedure('public.post_sale_invoice_gl_journal(uuid,text,numeric,uuid,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: post_sale_invoice_gl_journal not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_sale_invoice_gl_journal(p_sale_id uuid, p_doc_no text, p_total numeric, p_customer_id uuid, p_idempotency text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID;
BEGIN
  v_partner_id := public.resolve_unified_partner_id(p_customer_id, NULL);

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
$function$
$def$;
END $coa2$;

-- process_production_delivery_event: ar_customers (1200), sales_revenue_legacy (4100), cogs_legacy (5100), inventory_goods (1300), wip (1350)
DO $coa2$
BEGIN
  IF to_regprocedure('public.process_production_delivery_event(uuid,uuid)') IS NULL THEN
    RAISE NOTICE 'COA-2: process_production_delivery_event not present, skipped';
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
    RAISE EXCEPTION 'order_required'
      USING ERRCODE = '22023',
            MESSAGE = 'İstehsal sifarişi identifikatoru tələb olunur';
  END IF;

  v_idempotency := 'production_delivery:' || p_order_id::text;
  v_cached := public.find_erp_event_by_idempotency(v_idempotency);
  IF v_cached IS NOT NULL THEN
    RETURN v_cached->'result';
  END IF;

  IF NOT public.user_has_permission('can_manage_production') THEN
    RAISE EXCEPTION 'forbidden'
      USING ERRCODE = '42501',
            MESSAGE = 'İcazəniz yoxdur';
  END IF;

  SELECT * INTO v_order
  FROM production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'production_order_not_found'
      USING ERRCODE = 'P0002',
            MESSAGE = 'İstehsal sifarişi tapılmadı';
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
    RAISE EXCEPTION 'duplicate_sale_orphan'
      USING ERRCODE = '23505',
            MESSAGE = 'Bu sifariş üçün satış fakturası artıq mövcuddur, lakin sifariş bağlanmayıb. Administratorla əlaqə saxlayın.';
  END IF;

  IF v_order.status IS DISTINCT FROM 'Ready' THEN
    RAISE EXCEPTION 'order_not_ready'
      USING ERRCODE = '22023',
            MESSAGE = 'Təhvil yalnız «Hazır» statusundan verilə bilər';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM production_materials
    WHERE production_order_id = p_order_id
      AND COALESCE(issued, false) = false
  ) THEN
    RAISE EXCEPTION 'materials_pending'
      USING ERRCODE = '22023',
            MESSAGE = 'Bütün material sətirləri verilməlidir';
  END IF;

  v_qty := GREATEST(COALESCE(v_order.quantity, 1), 1);

  IF v_order.type = 'Series' THEN
    IF NOT COALESCE(v_order.finished_goods_posted, false) THEN
      RAISE EXCEPTION 'finished_goods_not_posted'
        USING ERRCODE = '22023',
              MESSAGE = 'Hazır məhsul anbara yazılmayıb. Ævvəlcə «Hazır» statusuna keçin.';
    END IF;

    IF v_order.finished_product_id IS NULL THEN
      RAISE EXCEPTION 'finished_product_required'
        USING ERRCODE = '22023',
              MESSAGE = 'Seriya sifarişi üçün hazır məhsul təyin edilməyib';
    END IF;

    v_product_id := v_order.finished_product_id;
    v_create_sale := v_order.customer_id IS NOT NULL;

    SELECT code, name, unit, COALESCE(sell_price, 0)
    INTO v_product_code, v_product_name, v_product_unit, v_sell_price
    FROM products
    WHERE id = v_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'finished_product_not_found'
        USING ERRCODE = 'P0002',
              MESSAGE = 'Hazır məhsul tapılmadı';
    END IF;

    SELECT stock INTO v_stock FROM products WHERE id = v_product_id FOR UPDATE;
    IF COALESCE(v_stock, 0) + 0.0001 < v_qty THEN
      RAISE EXCEPTION 'insufficient_finished_stock'
        USING ERRCODE = '22023',
              MESSAGE = format(
                'Hazır məhsul stok kifayət etmir (mövcud: %s, tələb: %s)',
                COALESCE(v_stock, 0),
                v_qty
              );
    END IF;

    v_total_cost := public.compute_production_wip_cost(p_order_id);

    IF v_create_sale THEN
      IF v_order.customer_id IS NULL THEN
        RAISE EXCEPTION 'customer_required'
          USING ERRCODE = '22023',
                MESSAGE = 'Təhvil üçün müştəri seçilməlidir';
      END IF;

      v_project_price := COALESCE(NULLIF(v_order.total_project_price, 0), v_sell_price * v_qty);
      IF v_project_price <= 0 THEN
        RAISE EXCEPTION 'invalid_total_price'
          USING ERRCODE = '22023',
                MESSAGE = 'Satış qiyməti sıfırdan böyük olmalıdır';
      END IF;

      v_install_fee := COALESCE(v_order.installation_fee, 0);
      v_subtotal := v_project_price + v_install_fee;
      v_advance := GREATEST(COALESCE(v_order.advance_payment, 0), 0);
      v_remaining := GREATEST(v_subtotal - v_advance, 0);

      IF v_advance > 0.0001 AND p_account_id IS NULL THEN
        RAISE EXCEPTION 'advance_account_required'
          USING ERRCODE = '22023',
                MESSAGE = 'Avans ödənişi üçün kassa/bank hesabı seçilməlidir';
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

      v_doc_no := 'SF-' || to_char(CURRENT_DATE, 'YYYY') || '-' || floor(10000 + random() * 90000)::int;

      INSERT INTO sales (
        doc_no, invoice_number, doc_date, customer_id, customer_name,
        seller_id, seller_name, warehouse_name, subtotal, discount_total, vat_total,
        total_amount, paid_amount, remaining_balance, delivery_type, delivery_fee,
        note, notes, production_order_id, payments
      )
      VALUES (
        v_doc_no, v_doc_no, CURRENT_DATE, v_order.customer_id, v_order.customer_name,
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
        COALESCE(v_product_unit, 'Ædəd'),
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
      RAISE EXCEPTION 'customer_required'
        USING ERRCODE = '22023',
              MESSAGE = 'Təhvil üçün müştəri seçilməlidir';
    END IF;

    v_project_price := COALESCE(v_order.total_project_price, 0);
    IF v_project_price <= 0 THEN
      RAISE EXCEPTION 'invalid_total_price'
        USING ERRCODE = '22023',
              MESSAGE = 'Layihə qiyməti sıfırdan böyük olmalıdır';
    END IF;

    v_install_fee := COALESCE(v_order.installation_fee, 0);
    v_subtotal := v_project_price + v_install_fee;
    v_advance := GREATEST(COALESCE(v_order.advance_payment, 0), 0);
    v_remaining := GREATEST(v_subtotal - v_advance, 0);

    IF v_advance > 0.0001 AND p_account_id IS NULL THEN
      RAISE EXCEPTION 'advance_account_required'
        USING ERRCODE = '22023',
              MESSAGE = 'Avans ödənişi üçün kassa/bank hesabı seçilməlidir';
    END IF;

    IF v_advance > 0.0001 THEN
      PERFORM id FROM accounts WHERE id = p_account_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'account_not_found'
          USING ERRCODE = 'P0002',
                MESSAGE = 'Seçilmiş kassa/bank hesabı tapılmadı';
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
        RAISE EXCEPTION 'finished_product_not_found'
          USING ERRCODE = 'P0002',
                MESSAGE = 'Hazır məhsul tapılmadı';
      END IF;
    ELSE
      v_product_code := 'MTO-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      v_product_name := COALESCE(NULLIF(btrim(v_order.project_name), ''), v_order.order_no);
      v_product_unit := 'Ædəd';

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

    v_doc_no := 'SF-' || to_char(CURRENT_DATE, 'YYYY') || '-' || floor(10000 + random() * 90000)::int;

    INSERT INTO sales (
      doc_no, invoice_number, doc_date, customer_id, customer_name,
      seller_id, seller_name, warehouse_name, subtotal, discount_total, vat_total,
      total_amount, paid_amount, remaining_balance, delivery_type, delivery_fee,
      note, notes, production_order_id, payments
    )
    VALUES (
      v_doc_no, v_doc_no, CURRENT_DATE, v_order.customer_id, v_order.customer_name,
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
      COALESCE(v_product_unit, 'Ædəd'),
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
      RAISE EXCEPTION 'insufficient_finished_stock'
        USING ERRCODE = '22023',
              MESSAGE = 'Hazır məhsul stok çıxışı mümkün deyil';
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
    RAISE EXCEPTION 'invalid_order_type'
      USING ERRCODE = '22023',
            MESSAGE = 'Naməlum istehsal sifarişi tipi';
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
END $coa2$;

-- process_production_material_issue_event: wip (1350), inventory_goods (1300)
DO $coa2$
BEGIN
  IF to_regprocedure('public.process_production_material_issue_event(uuid,uuid[],boolean)') IS NULL
     OR to_regclass('public.production_materials') IS NULL THEN
    RAISE NOTICE 'COA-2: process_production_material_issue_event not present, skipped';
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
    RAISE EXCEPTION 'order_required'
      USING ERRCODE = '22023',
            MESSAGE = 'İstehsal sifarişi identifikatoru tələb olunur';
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
    RAISE EXCEPTION 'forbidden'
      USING ERRCODE = '42501',
            MESSAGE = 'İcazəniz yoxdur';
  END IF;

  SELECT * INTO v_order
  FROM production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'production_order_not_found'
      USING ERRCODE = 'P0002',
            MESSAGE = 'İstehsal sifarişi tapılmadı';
  END IF;

  IF v_update_status AND v_order.status IS DISTINCT FROM 'Draft' AND v_order.status IS DISTINCT FROM 'In-Progress' THEN
    RAISE EXCEPTION 'invalid_status'
      USING ERRCODE = '22023',
            MESSAGE = 'Material verilməsi yalnız «Layihə» və ya «İstehsalda» statusundan mümkündür';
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
      RAISE EXCEPTION 'product_not_found'
        USING ERRCODE = 'P0002',
              MESSAGE = format('Material çıxışı: %s — məhsul tapılmadı', COALESCE(v_material.product_display_name, v_material.product_id::text));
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
      RAISE EXCEPTION 'materials_not_found'
        USING ERRCODE = 'P0002',
              MESSAGE = 'Verilməmiş material tapılmadı';
    END IF;
    RAISE EXCEPTION 'materials_required'
      USING ERRCODE = '22023',
            MESSAGE = 'Material çıxışı: BOM material sətri tapılmadı';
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
END $coa2$;

-- process_production_ready_event: inventory_goods (1300), wip (1350)
DO $coa2$
BEGIN
  IF to_regprocedure('public.process_production_ready_event(uuid)') IS NULL THEN
    RAISE NOTICE 'COA-2: process_production_ready_event not present, skipped';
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
    RAISE EXCEPTION 'order_required'
      USING ERRCODE = '22023',
            MESSAGE = 'İstehsal sifarişi identifikatoru tələb olunur';
  END IF;

  v_idempotency := 'production_ready:' || p_order_id::text;
  v_cached := public.find_erp_event_by_idempotency(v_idempotency);
  IF v_cached IS NOT NULL THEN
    RETURN v_cached->'result';
  END IF;

  IF NOT public.user_has_permission('can_manage_production') THEN
    RAISE EXCEPTION 'forbidden'
      USING ERRCODE = '42501',
            MESSAGE = 'İcazəniz yoxdur';
  END IF;

  SELECT * INTO v_order
  FROM production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'production_order_not_found'
      USING ERRCODE = 'P0002',
            MESSAGE = 'İstehsal sifarişi tapılmadı';
  END IF;

  IF v_order.type IS DISTINCT FROM 'Series' THEN
    RAISE EXCEPTION 'invalid_order_type'
      USING ERRCODE = '22023',
            MESSAGE = 'Hazır statusu yalnız seriya sifarişləri üçün aktivdir';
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
    RAISE EXCEPTION 'invalid_status'
      USING ERRCODE = '22023',
            MESSAGE = 'Hazır statusu yalnız «İstehsalda» statusundan aktivdir';
  END IF;

  IF v_order.finished_product_id IS NULL THEN
    RAISE EXCEPTION 'finished_product_required'
      USING ERRCODE = '22023',
            MESSAGE = 'Hazır məhsul təyin edilməyib';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM production_materials
    WHERE production_order_id = p_order_id
      AND COALESCE(issued, false) = false
  ) THEN
    RAISE EXCEPTION 'materials_pending'
      USING ERRCODE = '22023',
            MESSAGE = 'Bütün BOM materialları verilməlidir';
  END IF;

  v_qty := GREATEST(COALESCE(v_order.quantity, 1), 1);

  SELECT stock INTO v_stock
  FROM products
  WHERE id = v_order.finished_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'finished_product_not_found'
      USING ERRCODE = 'P0002',
            MESSAGE = 'Hazır məhsul tapılmadı';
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
END $coa2$;

-- receive_import_shipment: inventory_goods (1300), goods_in_transit (1360)
DO $coa2$
BEGIN
  IF to_regprocedure('public.receive_import_shipment(uuid,jsonb,date,text,text)') IS NULL THEN
    RAISE NOTICE 'COA-2: receive_import_shipment not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.receive_import_shipment(p_id uuid, p_lines jsonb, p_date date DEFAULT NULL::date, p_note text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  -- LOT-2
  v_lots     JSONB;
  v_lotj     JSONB;
  v_lot_sum  NUMERIC;
  v_last_k   INT;
  v_k        INT;
  v_lqty     NUMERIC;
  v_lvalue   NUMERIC;
  v_lunit    NUMERIC;
  v_vleft    NUMERIC;
  v_f        JSONB;
  v_lot      UUID;
  v_lot_new  BOOLEAN;
  v_expected NUMERIC;
  v_lsheets  NUMERIC;
  v_done    JSONB := public._imports_op_get(p_idempotency_key);
  v_s       public.import_shipments;
  v_entry   JSONB;
  v_line    RECORD;
  v_qty     NUMERIC;
  v_wh      UUID;
  v_landed  NUMERIC;
  v_rec     RECORD;
  v_value   NUMERIC;
  v_unit    NUMERIC;
  v_sheets  NUMERIC;
  v_receipt UUID;
  v_number  TEXT;
  v_year    INT;
  v_no      INT;
  v_total   NUMERIC := 0;
  v_rl      UUID;
  v_batch   UUID;
  v_journal UUID;
  v_date    DATE;
  v_status  TEXT;
  i         INT;
BEGIN
  IF v_done IS NOT NULL THEN RETURN v_done; END IF;
  PERFORM public._imports_require('approve');

  SELECT * INTO v_s FROM public.import_shipments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'imports_not_found: İdxal sənədi tapılmadı';
  END IF;
  IF v_s.status NOT IN ('confirmed', 'cleared', 'partially_received') THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'imports_cannot_receive: Yalnız təsdiqlənmiş idxal anbara qəbul edilə bilər';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_receipt_empty: Qəbul ediləcək sətir yoxdur';
  END IF;

  v_date := COALESCE(p_date, public.document_today());
  IF v_date < COALESCE(v_s.confirm_date, v_date) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'imports_date_before_confirm: Qəbul tarixi təsdiq tarixindən əvvəl ola bilməz';
  END IF;
  PERFORM public.use_document_date(v_date);

  v_year := EXTRACT(YEAR FROM v_date)::int;
  INSERT INTO public.document_number_counters (doc_type, year, last_no) VALUES ('import_receipt', v_year, 1)
  ON CONFLICT (doc_type, year) DO UPDATE SET last_no = public.document_number_counters.last_no + 1
  RETURNING last_no INTO v_no;
  v_number := 'IMR-' || v_year::text || '-' || lpad(v_no::text, 4, '0');

  INSERT INTO public.import_receipts (shipment_id, number, receipt_date, note)
  VALUES (p_id, v_number, v_date, NULLIF(btrim(p_note), '')) RETURNING id INTO v_receipt;

  FOR i IN 0 .. jsonb_array_length(p_lines) - 1 LOOP
    v_entry := p_lines -> i;
    v_qty := round(COALESCE((v_entry->>'qty_stock_unit')::numeric, 0), 3);
    IF v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT l.*, p.inventory_mode, p.full_sheet_length_m, p.name AS product_name, p.unit AS product_unit
    INTO v_line
    FROM public.import_shipment_lines l JOIN public.products p ON p.id = l.product_id
    WHERE l.id = (v_entry->>'shipment_line_id')::uuid AND l.shipment_id = p_id
    FOR UPDATE OF l;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'imports_line_not_found: Sətir bu idxala aid deyil';
    END IF;

    SELECT * INTO v_rec FROM public._imports_line_received(v_line.id);
    IF v_rec.qty + v_qty > v_line.qty_stock_unit + 0.0005 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('imports_over_receipt: %s: qəbul (%s) gözləniləndən (%s) çoxdur',
          v_line.product_name, v_rec.qty + v_qty, v_line.qty_stock_unit);
    END IF;

    v_wh := COALESCE(NULLIF(v_entry->>'warehouse_id', '')::uuid, v_line.warehouse_id, v_s.default_warehouse_id, public.stock_default_warehouse());
    IF v_wh IS NULL OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_wh) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_warehouse_required: Anbar seçilməyib';
    END IF;

    -- The latest allocation; the last receipt of a line takes exactly what is left.
    v_landed := public._imports_line_landed(v_line.id);
    IF v_rec.qty + v_qty >= v_line.qty_stock_unit - 0.0005 THEN
      v_value := round(v_landed, 2) - v_rec.value;
    ELSE
      v_value := round(v_landed * v_qty / v_line.qty_stock_unit, 2);
    END IF;
    v_value := GREATEST(v_value, 0);
    v_unit := round(v_value / v_qty, 4);

    IF v_line.inventory_mode = 'polywood' THEN
      v_sheets := v_qty / NULLIF(v_line.full_sheet_length_m, 0);
      IF v_sheets IS NULL OR abs(v_sheets - round(v_sheets)) > 0.001 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = format('imports_whole_sheets: %s yalnız tam vərəqlə qəbul edilir (%s m)', v_line.product_name, v_line.full_sheet_length_m);
      END IF;
    END IF;

    -- LOT-2: the entry's lots [{qty_stock_unit, lot_no?, supplier_batch_no?, mfg_date?, exp_date?}]
    -- summing to the entry; without them one lot with the line's planned values. One receipt line
    -- per lot, each with its share of the value and its own FIFO layer.
    v_lots := CASE WHEN jsonb_typeof(v_entry -> 'lots') = 'array' AND jsonb_array_length(v_entry -> 'lots') > 0
                   THEN v_entry -> 'lots' ELSE jsonb_build_array(jsonb_build_object('qty_stock_unit', v_qty)) END;
    SELECT COALESCE(SUM(round(COALESCE(NULLIF(x ->> 'qty_stock_unit', '')::numeric, 0), 3)), 0),
           MAX(o) FILTER (WHERE round(COALESCE(NULLIF(x ->> 'qty_stock_unit', '')::numeric, 0), 3) > 0)
    INTO v_lot_sum, v_last_k
    FROM jsonb_array_elements(v_lots) WITH ORDINALITY AS e(x, o);
    IF abs(v_lot_sum - v_qty) > 0.0005 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('lot_split_sum: %s: lotların cəmi (%s) qəbul miqdarına (%s) bərabər deyil', v_line.product_name, v_lot_sum, v_qty);
    END IF;
    v_vleft := v_value;
    v_expected := NULLIF(v_entry->>'expected_qty_stock_unit', '')::numeric;

    FOR v_lotj, v_k IN SELECT x, o::int FROM jsonb_array_elements(v_lots) WITH ORDINALITY AS e(x, o) LOOP
      v_lqty := round(COALESCE(NULLIF(v_lotj ->> 'qty_stock_unit', '')::numeric, 0), 3);
      CONTINUE WHEN v_lqty <= 0;
      v_lvalue := CASE WHEN v_k = v_last_k THEN v_vleft ELSE round(v_value * v_lqty / v_qty, 2) END;
      v_vleft := v_vleft - v_lvalue;
      v_lunit := round(v_lvalue / v_lqty, 4);

      -- Its fields: what the receipt gives, else the line's plan (the planned number goes to the first lot).
      v_f := public._lot_inbound_fields(v_line.product_id, jsonb_build_object(
        'lot_no', COALESCE(NULLIF(btrim(v_lotj ->> 'lot_no'), ''), CASE WHEN v_k = 1 THEN v_line.lot_no_planned END),
        'supplier_batch_no', COALESCE(NULLIF(btrim(v_lotj ->> 'supplier_batch_no'), ''), v_line.supplier_batch_no),
        'mfg_date', COALESCE(NULLIF(v_lotj ->> 'mfg_date', ''), v_line.mfg_date::text),
        'exp_date', COALESCE(NULLIF(v_lotj ->> 'exp_date', ''), v_line.exp_date::text)));

      -- The lot: a given number (an existing lot of this product, or a new one with that number);
      -- an unsplit entry without a number adds to the lot this shipment line already received into.
      v_lot := NULL;
      v_lot_new := false;
      IF v_f ->> 'lot_no' IS NOT NULL THEN
        v_lot := public._lot_resolve_named(v_line.product_id, v_f ->> 'lot_no');
      ELSIF jsonb_array_length(v_lots) = 1 THEN
        SELECT rl.lot_id INTO v_lot
        FROM public.import_receipt_lines rl
        JOIN public.import_receipts rc ON rc.id = rl.receipt_id
        WHERE rl.shipment_line_id = v_line.id AND rl.lot_id IS NOT NULL
        ORDER BY rc.created_at DESC, rl.id DESC
        LIMIT 1;
      END IF;
      IF v_lot IS NULL THEN
        v_lot := public._lot_create(v_line.product_id, v_f || jsonb_build_object(
          'origin_type', 'import', 'origin_doc_type', 'import_receipt', 'origin_doc_id', v_receipt,
          'origin_doc_no', v_number, 'supplier_id', v_s.supplier_id, 'import_shipment_id', p_id,
          'customs_declaration_no', v_s.customs_declaration_no, 'received_date', v_date, 'qty_received', 0));
        v_lot_new := true;
      END IF;
      UPDATE public.stock_lots SET qty_received = qty_received + v_lqty, updated_at = NOW() WHERE id = v_lot;

      INSERT INTO public.import_receipt_lines (receipt_id, shipment_line_id, warehouse_id, qty_stock_unit, expected_qty_stock_unit, unit_cost_azn, value_azn, lot_id)
      VALUES (v_receipt, v_line.id, v_wh, v_lqty,
              CASE WHEN v_k = 1 AND v_expected IS NOT NULL THEN v_lqty + (v_expected - v_qty) END,
              v_lunit, v_lvalue, v_lot)
      RETURNING id INTO v_rl;
      IF v_lot_new THEN
        UPDATE public.stock_lots SET origin_line_id = v_rl WHERE id = v_lot;
      END IF;

      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'import_receipt', 'doc_id', v_receipt, 'doc_line_id', v_rl, 'doc_no', v_number,
        'product_id', v_line.product_id, 'counterparty_type', 'supplier', 'counterparty_id', v_s.supplier_id,
        'lots', jsonb_build_array(jsonb_build_object('lot_id', v_lot, 'qty', v_lqty))));
      IF v_line.inventory_mode = 'polywood' THEN
        v_lsheets := v_lqty / NULLIF(v_line.full_sheet_length_m, 0);
        IF v_lsheets IS NULL OR abs(v_lsheets - round(v_lsheets)) > 0.001 THEN
          RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = format('imports_whole_sheets: %s yalnız tam vərəqlə qəbul edilir (%s m)', v_line.product_name, v_line.full_sheet_length_m);
        END IF;
        INSERT INTO public.polywood_pieces (product_id, warehouse_id, length_m, piece_type, status, notes, source_document_id, updated_at, lot_id)
        SELECT v_line.product_id, v_wh, v_line.full_sheet_length_m, 'full', 'available', 'İdxal — ' || v_number, v_receipt, NOW(), v_lot
        FROM generate_series(1, round(v_lsheets)::int);
        PERFORM public.stock_sync_use_warehouse(v_wh);
        UPDATE public.products SET stock = COALESCE(stock, 0) + v_lqty WHERE id = v_line.product_id;
      ELSE
        PERFORM public.stock_move(v_line.product_id, v_wh, v_lqty, false);
      END IF;
      PERFORM public.lot_ctx_end();

      INSERT INTO public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, source_line_id, description, created_by)
      VALUES (v_line.product_id, v_wh, 'in', v_lqty, CASE WHEN v_line.inventory_mode = 'polywood' THEN 'm' ELSE v_line.product_unit END,
              'import', v_receipt, v_rl, 'İdxal qəbulu — ' || v_number || ' (' || v_s.number || ')', auth.uid());

      v_batch := public.create_inventory_batch(v_line.product_id, v_receipt, 'import', v_lunit, v_lqty);
      UPDATE public.import_receipt_lines SET batch_id = v_batch WHERE id = v_rl;
      UPDATE public.inventory_batches SET lot_id = v_lot WHERE id = v_batch;
      UPDATE public.stock_lots SET inventory_batch_id = COALESCE(inventory_batch_id, v_batch) WHERE id = v_lot;
    END LOOP;
    v_total := v_total + v_value;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM public.import_receipt_lines WHERE receipt_id = v_receipt) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'imports_receipt_empty: Qəbul ediləcək sətir yoxdur';
  END IF;

  IF v_total > 0 THEN
    v_journal := public.create_journal_entry(jsonb_build_object(
      'document_type', 'import_receipt',
      'document_id', p_id,
      'idempotency_key', 'import_receipt:' || v_receipt::text,
      'entry_date', v_date,
      'description', format('İdxal %s: anbara qəbul %s', v_s.number, v_number),
      'lines', jsonb_build_array(
        public._imports_line(public.gl_account_code_for_role('inventory_goods'), v_total, 'Anbara qəbul — ' || v_number),
        public._imports_line(public.gl_account_code_for_role('goods_in_transit'), -v_total, 'Yolda olan mallar — ' || v_s.number)
      )
    ));
    UPDATE public.import_receipts SET journal_entry_id = v_journal WHERE id = v_receipt;
  END IF;

  v_status := CASE WHEN EXISTS (
      SELECT 1 FROM public.import_shipment_lines l
      WHERE l.shipment_id = p_id
        AND l.qty_stock_unit - COALESCE((SELECT SUM(rl.qty_stock_unit) FROM public.import_receipt_lines rl WHERE rl.shipment_line_id = l.id), 0) > 0.0005
    ) THEN 'partially_received' ELSE 'received' END;
  UPDATE public.import_shipments SET status = v_status WHERE id = p_id;
  PERFORM public.stock_sync_use_warehouse(NULL);
  PERFORM public.use_document_date(NULL);

  RETURN public._imports_op_put(p_idempotency_key, 'receive', p_id, jsonb_build_object(
    'success', true, 'shipment_id', p_id, 'receipt_id', v_receipt, 'receipt_number', v_number,
    'status', v_status, 'value_azn', v_total, 'journal_entry_id', v_journal));
END;
$function$
$def$;
END $coa2$;

-- reimburse_expense_atomic: employee_payable (2400), cash (1100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.reimburse_expense_atomic(uuid,uuid,date)') IS NULL
     OR to_regclass('public.expenses') IS NULL THEN
    RAISE NOTICE 'COA-2: reimburse_expense_atomic not present, skipped';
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
  v_date    DATE := COALESCE(p_pay_date, CURRENT_DATE);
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
END $coa2$;

-- set_customer_opening_balance_atomic: ar_customers (1200), opening_balance (3900)
DO $coa2$
BEGIN
  IF to_regprocedure('public.set_customer_opening_balance_atomic(uuid,numeric)') IS NULL THEN
    RAISE NOTICE 'COA-2: set_customer_opening_balance_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.set_customer_opening_balance_atomic(p_customer_id uuid, p_opening_balance numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old NUMERIC;
  v_new NUMERIC := GREATEST(COALESCE(p_opening_balance, 0), 0);
  v_delta NUMERIC;
BEGIN
  PERFORM public._opening_balance_authorize();

  SELECT COALESCE(opening_balance, 0) INTO v_old
  FROM public.customers
  WHERE id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Müştəri tapılmadı';
  END IF;

  v_delta := v_new - v_old;

  UPDATE public.customers
  SET opening_balance = v_new
  WHERE id = p_customer_id;

  IF abs(v_delta) > 0.0001 THEN
    PERFORM public.create_journal_entry(jsonb_build_object(
      'document_type', 'customer_opening_balance',
      'document_id', p_customer_id,
      'description', 'Müştəri ilkin qalığı',
      'lines', jsonb_build_array(
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('ar_customers'),
          'debit', GREATEST(v_delta, 0),
          'credit', GREATEST(-v_delta, 0)
        ) || public._gl_partner_tag(public.gl_account_code_for_role('ar_customers'), public._partner_ledger_partner(p_customer_id, NULL)),
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('opening_balance'),
          'debit', GREATEST(-v_delta, 0),
          'credit', GREATEST(v_delta, 0)
        )
      )
    ));
  END IF;

  RETURN public.refresh_customer_ar_balance(p_customer_id);
END;
$function$
$def$;
END $coa2$;

-- set_supplier_opening_balance_atomic: opening_balance (3900), ap_suppliers (2100)
DO $coa2$
BEGIN
  IF to_regprocedure('public.set_supplier_opening_balance_atomic(uuid,numeric)') IS NULL THEN
    RAISE NOTICE 'COA-2: set_supplier_opening_balance_atomic not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.set_supplier_opening_balance_atomic(p_supplier_id uuid, p_opening_balance numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old NUMERIC;
  v_new NUMERIC := GREATEST(COALESCE(p_opening_balance, 0), 0);
  v_delta NUMERIC;
BEGIN
  PERFORM public._opening_balance_authorize();

  SELECT COALESCE(opening_balance, 0) INTO v_old
  FROM public.suppliers
  WHERE id = p_supplier_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Təchizatçı tapılmadı';
  END IF;

  v_delta := v_new - v_old;

  UPDATE public.suppliers
  SET opening_balance = v_new
  WHERE id = p_supplier_id;

  IF abs(v_delta) > 0.0001 THEN
    PERFORM public.create_journal_entry(jsonb_build_object(
      'document_type', 'supplier_opening_balance',
      'document_id', p_supplier_id,
      'description', 'Təchizatçı ilkin qalığı',
      'lines', jsonb_build_array(
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('opening_balance'),
          'debit', GREATEST(v_delta, 0),
          'credit', GREATEST(-v_delta, 0)
        ),
        jsonb_build_object(
          'account_code', public.gl_account_code_for_role('ap_suppliers'),
          'debit', GREATEST(-v_delta, 0),
          'credit', GREATEST(v_delta, 0)
        ) || public._gl_partner_tag(public.gl_account_code_for_role('ap_suppliers'), public._partner_ledger_partner(NULL, p_supplier_id))
      )
    ));
  END IF;

  RETURN public.refresh_supplier_ap_balance(p_supplier_id);
END;
$function$
$def$;
END $coa2$;
