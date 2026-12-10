-- CUR-5 (MULTI_CURRENCY): partner balances per currency, and the exchange difference of a payment.
--   * transactions.settled_amount: the AZN a payment takes off its invoice, when that is not the AZN that moved.
--     A dollar payment of a dollar invoice settles it at the INVOICE's rate; the rest is an exchange gain or
--     loss (roles fx_gain / fx_loss) in the same balanced journal entry. Paying the same dollars closes the invoice.
--   * partner_ledger_movements: purchases and payments carry their document's currency, as sales do.
--     party_currency_balances and get_partner_statement give the balance per currency next to AZN.
--   * home_top_revenue, guard_check_b6 and assistant_watch_context add lines up in AZN.
--   * process_purchase_receipt_event stores the document's and the lines' currency and values stock in AZN.
-- AZN documents and payments work as before. Safe to run twice.

alter table public.transactions add column if not exists settled_amount numeric;
alter table public.transactions drop constraint if exists transactions_settled_amount_check;
alter table public.transactions add constraint transactions_settled_amount_check check (settled_amount is null or settled_amount > 0);
comment on column public.transactions.settled_amount is 'AZN this payment took off its invoice, when it is not amount (CUR-5): a payment in the invoice''s currency settles at the invoice''s rate. Null = amount.';

-- 1. The exchange difference ---------------------------------------------------------------------

-- AZN per unit a foreign invoice is booked at: its total over its total in the currency, else its rate. Null for AZN.
create or replace function public._document_booking_rate(p_currency text, p_rate numeric, p_total numeric, p_total_fc numeric)
returns numeric
language sql
immutable
set search_path to 'public'
as $$
  select case
    when upper(coalesce(nullif(btrim(p_currency), ''), 'AZN')) = 'AZN' then null
    when p_total > 0 and p_total_fc > 0 then p_total / p_total_fc
    when p_rate > 0 then p_rate
  end
$$;
-- partner_ledger_movements runs with the reader's rights.
revoke all on function public._document_booking_rate(text, numeric, numeric, numeric) from public, anon;
grant execute on function public._document_booking_rate(text, numeric, numeric, numeric) to authenticated, service_role;

-- The payment's lines with "settled" on those in the invoice's own foreign currency.
create or replace function public._settle_payment_lines(p_lines jsonb, p_currency text, p_booking_rate numeric, p_open numeric)
returns jsonb
language plpgsql
stable
set search_path to 'public'
as $$
declare
  v_line    jsonb;
  v_out     jsonb := '[]'::jsonb;
  v_left    numeric := round(coalesce(p_open, 0), 2);
  v_settled numeric;
begin
  if p_lines is null or coalesce(p_booking_rate, 0) <= 0 then
    return p_lines;
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_settled := null;
    if v_line->>'amount_fc' is not null and exists (
      select 1 from public.accounts a where a.id = (v_line->>'account_id')::uuid and a.currency_code = upper(btrim(p_currency))
    ) then
      v_settled := round((v_line->>'amount_fc')::numeric * p_booking_rate, 2);
      -- The cent lost in rounding does not keep the invoice open.
      if abs(v_settled - v_left) <= 0.01 then
        v_settled := v_left;
      end if;
      if v_settled > 0 then
        v_line := v_line || jsonb_build_object('settled', v_settled);
      else
        v_settled := null;
      end if;
    end if;
    v_left := v_left - coalesce(v_settled, (v_line->>'amount')::numeric);
    v_out := v_out || jsonb_build_array(v_line);
  end loop;
  return v_out;
end;
$$;
revoke all on function public._settle_payment_lines(jsonb, text, numeric, numeric) from public, anon, authenticated;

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
  -- CUR-5: what the payment takes off the document; the cash less it is an exchange gain or loss.
  v_settled NUMERIC := 0;
  v_diff    NUMERIC;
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
    IF NOT v_in AND public._cash_short((v_line->>'account_id')::uuid, v_amount, (v_line->>'amount_fc')::numeric) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('Kassa/bank balansı kifayət etmir: %s (lazım: %s, mövcud: %s)', v_name,
          trim(to_char(COALESCE((v_line->>'amount_fc')::numeric, v_amount), 'FM999999999999990.00')),
          trim(to_char((SELECT CASE WHEN a.currency_code = 'AZN' THEN COALESCE(a.balance, 0) ELSE a.balance_fc END
                          FROM public.accounts a WHERE a.id = (v_line->>'account_id')::uuid), 'FM999999999999990.00')));
    END IF;
    INSERT INTO public.transactions (account_id, type, amount, amount_fc, rate, settled_amount, category, notes, source_type, source_id)
    VALUES ((v_line->>'account_id')::uuid, CASE WHEN v_in THEN 'Mədaxil' ELSE 'Məxaric' END, v_amount,
            (v_line->>'amount_fc')::numeric, (v_line->>'rate')::numeric, NULLIF((v_line->>'settled')::numeric, v_amount), p_category,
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
    v_settled := v_settled + COALESCE((v_line->>'settled')::numeric, v_amount);
  END LOOP;
  v_counter := CASE WHEN v_in THEN public.coa_credit_for_cash_in(p_category) ELSE public.coa_debit_for_cash_out(p_category) END;
  v_jl := jsonb_build_array(jsonb_build_object(
      'coa_code', v_counter,
      'debit', CASE WHEN v_in THEN 0 ELSE v_settled END,
      'credit', CASE WHEN v_in THEN v_settled ELSE 0 END,
      'line_memo', p_category)
      -- LED-2: the partner of the paid document on a 1200 / 2100 counter line.
      || public._gl_partner_tag(v_counter, CASE WHEN v_counter IN (public.gl_account_code_for_role('ar_customers'), public.gl_account_code_for_role('ap_suppliers')) THEN public._gl_partner_for_source(p_source_type, p_source_id) END)) || v_jl;
  -- More AZN in, or less AZN out, than the document was booked at is a gain.
  v_diff := CASE WHEN v_in THEN v_total - v_settled ELSE v_settled - v_total END;
  IF v_diff <> 0 THEN
    v_jl := v_jl || jsonb_build_array(jsonb_build_object(
      'coa_code', public.gl_account_code_for_role(CASE WHEN v_diff > 0 THEN 'fx_gain' ELSE 'fx_loss' END),
      'debit', GREATEST(-v_diff, 0),
      'credit', GREATEST(v_diff, 0),
      'line_memo', 'Məzənnə fərqi — ' || v_memo));
  END IF;
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'payment_lines',
    'source_id', v_txs[1],
    'idempotency_key', COALESCE(p_idempotency, 'payment_lines:' || v_txs[1]::text),
    'memo', v_memo,
    'lines', v_jl));
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = ANY (v_txs);
  RETURN jsonb_build_object('journal_entry_id', v_journal, 'transaction_ids', to_jsonb(v_txs), 'settled_amount', v_settled, 'fx_difference', v_diff);
END;
$function$;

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
  -- CUR-5: the document's currency and the AZN this payment takes off it.
  v_currency TEXT;
  v_rate NUMERIC;
  v_total_fc NUMERIC;
  v_settled NUMERIC;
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
    SELECT total_amount, paid_amount, remaining_balance, customer_id, doc_no, payments, doc_date, currency, exchange_rate, total_fc
    INTO v_total_amount, v_paid_amount, v_remaining, v_customer_id, v_doc_label, v_payments, v_doc_date, v_currency, v_rate, v_total_fc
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
    v_lines := public._settle_payment_lines(v_lines, v_currency, public._document_booking_rate(v_currency, v_rate, v_total_amount, v_total_fc), v_remaining);
    v_settled := COALESCE((SELECT SUM(COALESCE((x->>'settled')::numeric, (x->>'amount')::numeric)) FROM jsonb_array_elements(v_lines) x), v_amount);
    IF v_settled > v_remaining + 0.0001 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'overpayment: ' || format('Qalan borc: %s AZN', trim(to_char(v_remaining, 'FM999999990.00')));
    END IF;
    v_new_paid := v_paid_amount + v_settled;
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
          'account_id', v_line->>'account_id', 'method', v_line->>'method', 'amount', COALESCE(v_line->>'settled', v_line->>'amount')::numeric,
          'date', v_payment_date::text)
          || CASE WHEN v_line->>'amount_fc' IS NULL THEN '{}'::jsonb
                  ELSE jsonb_build_object('amount_fc', (v_line->>'amount_fc')::numeric, 'rate', (v_line->>'rate')::numeric) END);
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
      'fx_difference', COALESCE((v_posted->>'fx_difference')::numeric, 0),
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
    SELECT total_amount, paid_amount, debt_amount, supplier_id, invoice_number, doc_date, currency, exchange_rate, total_fc
    INTO v_total_amount, v_paid_amount, v_debt_amount, v_supplier_id, v_doc_label, v_doc_date, v_currency, v_rate, v_total_fc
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
    v_lines := public._settle_payment_lines(v_lines, v_currency, public._document_booking_rate(v_currency, v_rate, v_total_amount, v_total_fc), v_debt_amount);
    v_settled := COALESCE((SELECT SUM(COALESCE((x->>'settled')::numeric, (x->>'amount')::numeric)) FROM jsonb_array_elements(v_lines) x), v_amount);
    IF v_settled > v_debt_amount + 0.0001 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'overpayment: ' || format('Qalan borc: %s AZN', trim(to_char(v_debt_amount, 'FM999999990.00')));
    END IF;
    v_new_paid := v_paid_amount + v_settled;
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
      'fx_difference', COALESCE((v_posted->>'fx_difference')::numeric, 0),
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

-- 2. Balances per currency -----------------------------------------------------------------------

-- The view of 20261211100000_coa_national_chart.sql; changed: the currency of purchases and payments, and the
-- settled amount of a payment. Its grants and security_invoker option are kept.
CREATE OR REPLACE VIEW public.partner_ledger_movements
WITH (security_invoker = true)
AS
WITH
sale_docs AS (
  SELECT s.*, COALESCE(s.partner_id, public._partner_ledger_partner(s.customer_id, NULL)) AS ledger_partner
  FROM public.sales s
),
purchase_docs AS (
  SELECT p.*, COALESCE(p.partner_id, public._partner_ledger_partner(NULL, p.supplier_id)) AS ledger_partner
  FROM public.purchases p
),
-- Cash rows paid against an invoice or a production order (flows 7, 8, 22). post_cash_transaction
-- and _post_payment_lines link them with source_type / source_id; older rows may carry
-- reference_type / reference_id instead. Extra costs paid with an invoice ("Əlavə Xərc…") go to
-- third parties, not to the partner, and are left out.
invoice_cash_base AS (
  SELECT t.id, t.type, t.amount, COALESCE(t.transaction_date, t.created_at) AS moved_at, t.created_at, t.notes,
         -- CUR-5: the AZN off the document, and the cash in its own currency.
         COALESCE(t.settled_amount, t.amount) AS settled, t.currency_code AS cash_currency, t.amount_fc AS cash_fc,
         CASE WHEN t.reference_type IN ('sale', 'purchase') THEN t.reference_type ELSE t.source_type END AS doc_kind,
         CASE WHEN t.reference_type IN ('sale', 'purchase') THEN t.reference_id ELSE t.source_id END AS doc_id
  FROM public.transactions t
  WHERE COALESCE(t.reference_type, '') <> 'storno'
    AND ((t.reference_type IN ('sale', 'purchase') AND t.reference_id IS NOT NULL)
      OR (t.source_type IN ('sale', 'purchase', 'production') AND t.source_id IS NOT NULL))
    AND COALESCE(t.category, '') NOT LIKE 'Əlavə Xərc%'
    AND COALESCE(t.amount, 0) > 0
),
-- ... and their storno rows (flow 9): the reversal of a payment, dated its own day.
invoice_cash AS (
  SELECT b.*, 'payment'::text AS kind FROM invoice_cash_base b
  UNION ALL
  SELECT r.id, r.type, r.amount, COALESCE(r.transaction_date, r.created_at), r.created_at, r.notes,
         CASE WHEN r.amount = b.amount THEN b.settled ELSE r.amount END, b.cash_currency,
         CASE WHEN r.amount = b.amount THEN b.cash_fc END,
         b.doc_kind, b.doc_id, 'storno'
  FROM public.transactions r
  JOIN invoice_cash_base b ON b.id = r.reference_id
  WHERE r.reference_type = 'storno'
),
-- Import journal lines with a partner (flows 11-16). A reversal belongs to the entry it reverses.
import_lines AS (
  SELECT l.id, l.partner_id, l.debit, l.credit, l.line_memo,
         e.id AS entry_id, COALESCE(e.reversal_of, e.id) AS source_entry, e.entry_date, e.document_type,
         e.document_id, e.created_by, COALESCE(e.posted_at, e.date) AS posted_at, e.reversal_of
  FROM public.journal_entry_lines l
  JOIN public.journal_entries e ON e.id = l.journal_entry_id
  JOIN public.chart_of_accounts a ON a.id = l.coa_id
  WHERE e.document_type LIKE 'import%'
    AND a.code IN ((SELECT public.gl_account_code_for_role('ar_customers')), (SELECT public.gl_account_code_for_role('ap_suppliers')))  -- COA-3: was ('1200', '2100')
    AND l.partner_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.partners pa WHERE pa.id = l.partner_id)
)
-- 1. Customer opening balance. Opening balances are what was owed before the ERP: dated
-- 1900-01-01 so they come before every movement and are in every as-of balance.
SELECT
  public._partner_ledger_partner(c.id, NULL) AS partner_id,
  DATE '1900-01-01' AS entry_date,
  'opening_customer'::text AS source_type,
  c.id AS source_id,
  NULL::text AS doc_no,
  'Müştəri ilkin qalığı'::text AS description,
  round(GREATEST(c.opening_balance, 0), 2) AS debit,
  round(GREATEST(-c.opening_balance, 0), 2) AS credit,
  'AZN'::text AS currency_code,
  round(c.opening_balance, 2) AS amount_fc,
  1::numeric AS rate,
  NULL::date AS due_date,
  NULL::uuid AS created_by,
  c.created_at AS created_at,
  'receivable'::text AS side
FROM public.customers c
WHERE COALESCE(c.opening_balance, 0) <> 0
  AND public._partner_ledger_partner(c.id, NULL) IS NOT NULL

UNION ALL
-- 2. Supplier opening balance (positive = we owe them).
SELECT
  public._partner_ledger_partner(NULL, su.id),
  DATE '1900-01-01',
  'opening_supplier',
  su.id,
  NULL,
  'Təchizatçı ilkin qalığı',
  round(GREATEST(-su.opening_balance, 0), 2),
  round(GREATEST(su.opening_balance, 0), 2),
  'AZN',
  round(-su.opening_balance, 2),
  1,
  NULL,
  NULL,
  su.created_at,
  'payable'
FROM public.suppliers su
WHERE COALESCE(su.opening_balance, 0) <> 0
  AND public._partner_ledger_partner(NULL, su.id) IS NOT NULL

UNION ALL
-- 3. Posted sales invoices (AZN total; the header currency is informational).
SELECT
  s.ledger_partner,
  COALESCE(s.doc_date, public._partner_ledger_day(s.created_at)),
  'sale',
  s.id,
  COALESCE(NULLIF(btrim(s.doc_no), ''), NULLIF(btrim(s.invoice_number), ''), left(s.id::text, 8)),
  'Satış fakturası',
  round(COALESCE(s.total_amount, 0), 2),
  0,
  CASE WHEN upper(COALESCE(NULLIF(btrim(s.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(s.exchange_rate, 0) > 0
       THEN upper(btrim(s.currency)) ELSE 'AZN' END,
  CASE WHEN upper(COALESCE(NULLIF(btrim(s.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(s.exchange_rate, 0) > 0
       THEN COALESCE(s.total_fc, round(COALESCE(s.total_amount, 0) / s.exchange_rate, 2)) ELSE round(COALESCE(s.total_amount, 0), 2) END,
  CASE WHEN upper(COALESCE(NULLIF(btrim(s.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(s.exchange_rate, 0) > 0
       THEN s.exchange_rate ELSE 1 END,
  s.due_date,
  s.created_by,
  s.created_at,
  'receivable'
FROM sale_docs s
WHERE s.ledger_partner IS NOT NULL
  AND (public._partner_ledger_doc_live(s.status)
       -- LED-2: a production delivery's invoice is booked (revenue, stock, advance) although
       -- process_production_delivery_event saves it with the column default 'draft'.
       OR (s.production_order_id IS NOT NULL AND lower(btrim(COALESCE(s.status, ''))) = 'draft'))
  AND COALESCE(s.total_amount, 0) <> 0

UNION ALL
-- 4. Posted purchase invoices.
SELECT
  p.ledger_partner,
  COALESCE(p.doc_date, public._partner_ledger_day(p.created_at)),
  'purchase',
  p.id,
  COALESCE(NULLIF(btrim(p.invoice_number), ''), left(p.id::text, 8)),
  'Alış fakturası',
  0,
  round(COALESCE(p.total_amount, 0), 2),
  -- CUR-5: the document's currency, as on sales.
  CASE WHEN upper(COALESCE(NULLIF(btrim(p.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(p.exchange_rate, 0) > 0
       THEN upper(btrim(p.currency)) ELSE 'AZN' END,
  CASE WHEN upper(COALESCE(NULLIF(btrim(p.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(p.exchange_rate, 0) > 0
       THEN COALESCE(p.total_fc, round(COALESCE(p.total_amount, 0) / p.exchange_rate, 2)) ELSE round(COALESCE(p.total_amount, 0), 2) END,
  CASE WHEN upper(COALESCE(NULLIF(btrim(p.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(p.exchange_rate, 0) > 0
       THEN p.exchange_rate ELSE 1 END,
  p.due_date,
  p.created_by,
  p.created_at,
  'payable'
FROM purchase_docs p
WHERE p.ledger_partner IS NOT NULL
  AND public._partner_ledger_doc_live(p.status)
  AND COALESCE(p.total_amount, 0) <> 0

UNION ALL
-- 5-9, 22. Invoice and production-order payments and their reversals. Money in reduces
-- what the partner owes (credit), money out increases it (debit). Cash counts even on a
-- draft or cancelled invoice: the money moved (a refund comes as its storno row).
SELECT
  COALESCE(sd.ledger_partner, pd.ledger_partner, po.partner_id),
  public._partner_ledger_day(ic.moved_at),
  CASE WHEN ic.kind = 'storno' THEN ic.doc_kind || '_payment_reversal' ELSE ic.doc_kind || '_payment' END,
  ic.id,
  COALESCE(NULLIF(btrim(sd.doc_no), ''), NULLIF(btrim(sd.invoice_number), ''), NULLIF(btrim(pd.invoice_number), ''), po.order_no, left(ic.doc_id::text, 8)),
  COALESCE(NULLIF(btrim(ic.notes), ''), CASE WHEN ic.doc_kind = 'purchase' THEN 'Alış ödənişi' ELSE 'Satış ödənişi' END),
  CASE WHEN ic.type LIKE 'M%daxil' THEN 0 ELSE round(ic.settled, 2) END,
  CASE WHEN ic.type LIKE 'M%daxil' THEN round(ic.settled, 2) ELSE 0 END,
  -- CUR-5: a payment counts in its invoice's currency (an AZN payment too, at the invoice's rate).
  COALESCE(dc.currency_code, 'AZN'),
  CASE WHEN dc.currency_code IS NULL THEN round(ic.settled, 2)
       WHEN ic.cash_currency = dc.currency_code AND ic.cash_fc IS NOT NULL THEN ic.cash_fc
       ELSE round(ic.settled / dc.rate, 2) END,
  COALESCE(dc.rate, 1),
  NULL::date,
  NULL::uuid,
  ic.created_at,
  CASE WHEN ic.doc_kind = 'purchase' THEN 'payable' ELSE 'receivable' END
FROM invoice_cash ic
LEFT JOIN sale_docs sd ON ic.doc_kind = 'sale' AND sd.id = ic.doc_id
LEFT JOIN purchase_docs pd ON ic.doc_kind = 'purchase' AND pd.id = ic.doc_id
LEFT JOIN LATERAL public._partner_ledger_production_order(CASE WHEN ic.doc_kind = 'production' THEN ic.doc_id END) po ON TRUE
LEFT JOIN LATERAL (
  SELECT upper(btrim(x.currency)) AS currency_code, x.rate
  FROM (
    SELECT COALESCE(sd.currency, pd.currency)::text AS currency,
           public._document_booking_rate(COALESCE(sd.currency, pd.currency)::text, COALESCE(sd.exchange_rate, pd.exchange_rate),
                                         COALESCE(sd.total_amount, pd.total_amount), COALESCE(sd.total_fc, pd.total_fc)) AS rate
  ) x
  WHERE x.rate > 0
) dc ON TRUE
WHERE COALESCE(sd.ledger_partner, pd.ledger_partner, po.partner_id) IS NOT NULL
  AND COALESCE(ic.amount, 0) > 0

UNION ALL
-- 10. Partner payments not tied to an invoice. The copies written by import payments and
-- advances (their cash row has an import source) come from the import journal lines
-- below, at the settled amount.
SELECT
  pay.partner_id,
  public._partner_ledger_day(pay.payment_date),
  'partner_payment',
  pay.id,
  NULL,
  COALESCE(NULLIF(btrim(pay.reference_note), ''), CASE WHEN pay.payment_type = 'in' THEN 'Ödəniş qəbul edildi' ELSE 'Ödəniş edildi' END),
  CASE WHEN pay.payment_type = 'out' THEN round(pay.amount, 2) ELSE 0 END,
  CASE WHEN pay.payment_type = 'in' THEN round(pay.amount, 2) ELSE 0 END,
  COALESCE(pay.currency_code, 'AZN'),
  COALESCE(pay.amount_fc, round(pay.amount, 2)),
  COALESCE(pay.rate, 1),
  NULL,
  pay.created_by,
  pay.created_at,
  -- A refund stays on the partner's own side; only a partner who is both goes by direction.
  CASE WHEN pr.is_supplier AND NOT pr.is_customer THEN 'payable'
       WHEN pr.is_customer AND NOT pr.is_supplier THEN 'receivable'
       WHEN pay.payment_type = 'in' THEN 'receivable' ELSE 'payable' END
FROM public.payments pay
LEFT JOIN public.partners pr ON pr.id = pay.partner_id
WHERE NOT EXISTS (
    SELECT 1 FROM public.transactions t
    WHERE t.id = pay.transaction_id AND COALESCE(t.source_type, '') LIKE 'import%'
  )

UNION ALL
-- 11-16. Imports, from their journal lines on 1200 / 2100 (settled amounts and FX
-- corrections are only there). Currency details when the entry belongs to exactly
-- one import payment, prepayment or payable of this partner.
SELECT
  il.partner_id,
  il.entry_date,
  CASE WHEN il.reversal_of IS NOT NULL THEN il.document_type || '_reversal' ELSE il.document_type END,
  il.id,
  sh.number,
  COALESCE(NULLIF(btrim(il.line_memo), ''), 'İdxal'),
  round(il.debit, 2),
  round(il.credit, 2),
  COALESCE(fx.currency_code, 'AZN'),
  COALESCE(fx.amount_fc, round(il.debit + il.credit, 2)),
  COALESCE(fx.rate, 1),
  NULL::date,
  il.created_by,
  il.posted_at,
  'payable'
FROM import_lines il
LEFT JOIN public.import_shipments sh ON sh.id = il.document_id
LEFT JOIN LATERAL (
  -- One row only when exactly one import document matches (else AZN, see the spec).
  SELECT min(x.currency_code) AS currency_code, min(x.amount_fc) AS amount_fc, min(x.rate) AS rate
  FROM (
    SELECT ip.currency_code, ip.amount_fc, ip.payment_rate AS rate
    FROM public.import_payments ip WHERE ip.journal_entry_id = il.source_entry
    UNION ALL
    SELECT pp.currency_code, pp.amount_fc, pp.rate
    FROM public.import_prepayments pp WHERE pp.journal_entry_id = il.source_entry
    UNION ALL
    SELECT py.currency_code, py.amount_fc, py.booking_rate
    FROM public.import_payables py
    WHERE py.journal_entry_id = il.source_entry
      AND public._partner_ledger_partner(NULL, py.partner_id) = il.partner_id
  ) x
  HAVING count(*) = 1
) fx ON TRUE;

CREATE OR REPLACE FUNCTION public.get_partner_statement(p_partner_id uuid, p_from date, p_to date, p_side text DEFAULT 'net'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_side    TEXT := lower(btrim(COALESCE(p_side, 'net')));
  v_from    DATE := COALESCE(p_from, '-infinity'::date);
  v_to      DATE := COALESCE(p_to, public._partner_ledger_day(NOW()));
  v_partner public.partners;
  v_opening NUMERIC;
  v_debit   NUMERIC;
  v_credit  NUMERIC;
  v_lines   JSONB;
  v_ccy     JSONB;
BEGIN
  PERFORM public._partner_ledger_authorize();
  IF v_side NOT IN ('net', 'receivable', 'payable') THEN
    RAISE EXCEPTION '%', 'p_side must be net, receivable or payable' USING ERRCODE = '22023';
  END IF;
  IF v_from > v_to THEN
    RAISE EXCEPTION '%', 'p_from is after p_to' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%', 'Tərəfdaş tapılmadı' USING ERRCODE = 'P0002';
  END IF;

  -- The partner's movements up to p_to (on the chosen side), once.
  WITH rows_ AS MATERIALIZED (
    SELECT m.* FROM public.partner_ledger_movements m
    WHERE m.partner_id = p_partner_id AND (v_side = 'net' OR m.side = v_side) AND m.entry_date <= v_to
  ),
  opening AS (
    SELECT round(COALESCE(sum(r.debit - r.credit), 0), 2) AS bal FROM rows_ r WHERE r.entry_date < v_from
  ),
  period AS (
    SELECT r.*, row_number() OVER w AS n,
           round((SELECT bal FROM opening) + sum(r.debit - r.credit) OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), 2) AS balance
    FROM rows_ r
    WHERE r.entry_date >= v_from
    WINDOW w AS (ORDER BY r.entry_date, r.created_at NULLS FIRST, r.source_type, r.source_id)
  ),
  -- The document each period line opens, and its author (lines of the period only).
  detailed AS (
    SELECT x.*, d.doc_kind, d.doc_id,
           COALESCE(x.created_by, d.cash_author) AS author
    FROM period x
    LEFT JOIN LATERAL (
      SELECT CASE
               WHEN x.source_type IN ('sale', 'purchase') THEN x.source_type
               WHEN x.source_type LIKE 'import%' THEN 'import'
               WHEN x.source_type ~ '^(sale|purchase|production)_payment(_reversal)?$' THEN split_part(x.source_type, '_', 1)
             END AS doc_kind,
             CASE
               WHEN x.source_type IN ('sale', 'purchase') THEN x.source_id
               WHEN x.source_type LIKE 'import%' THEN
                 (SELECT e.document_id FROM public.journal_entry_lines l
                  JOIN public.journal_entries e ON e.id = l.journal_entry_id WHERE l.id = x.source_id)
               WHEN x.source_type ~ '^(sale|purchase|production)_payment(_reversal)?$' THEN
                 (SELECT CASE WHEN b.reference_type IN ('sale', 'purchase') THEN b.reference_id ELSE b.source_id END
                  FROM public.transactions t
                  JOIN public.transactions b ON b.id = CASE WHEN t.reference_type = 'storno' THEN t.reference_id ELSE t.id END
                  WHERE t.id = x.source_id)
             END AS doc_id,
             CASE WHEN x.source_type ~ '^(sale|purchase|production)_payment(_reversal)?$' THEN
               -- The cash row's author, else its journal entry's (payments carry it there).
               (SELECT COALESCE(t.created_by, e.created_by) FROM public.transactions t
                LEFT JOIN public.journal_entries e ON e.id = t.journal_entry_id
                WHERE t.id = x.source_id)
             END AS cash_author
    ) d ON TRUE
  )
  SELECT
    (SELECT bal FROM opening),
    (SELECT round(COALESCE(sum(x.debit), 0), 2) FROM period x),
    (SELECT round(COALESCE(sum(x.credit), 0), 2) FROM period x),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'entry_date', x.entry_date, 'source_type', x.source_type, 'source_id', x.source_id,
              'doc_no', x.doc_no, 'description', x.description, 'debit', x.debit, 'credit', x.credit,
              'currency_code', x.currency_code, 'amount_fc', x.amount_fc, 'rate', x.rate,
              'due_date', x.due_date, 'side', x.side, 'balance', x.balance,
              'doc_kind', x.doc_kind, 'doc_id', x.doc_id,
              'created_by', x.author,
              'created_by_name', COALESCE(NULLIF(btrim(pf.full_name), ''), pf.email)
            ) ORDER BY x.n), '[]'::jsonb)
     FROM detailed x
     LEFT JOIN public.profiles pf ON pf.id = x.author),
    -- Per currency: the balance before, the period and the balance after, in AZN and in the currency (signed).
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'currency_code', c.currency_code, 'debit', c.debit, 'credit', c.credit, 'net_fc', c.net_fc,
              'opening', c.opening, 'opening_fc', c.opening_fc,
              'closing', c.opening + c.debit - c.credit, 'closing_fc', c.opening_fc + c.net_fc
            ) ORDER BY c.currency_code), '[]'::jsonb)
     FROM (
       SELECT x.currency_code,
              round(COALESCE(sum(x.debit) FILTER (WHERE x.entry_date >= v_from), 0), 2) AS debit,
              round(COALESCE(sum(x.credit) FILTER (WHERE x.entry_date >= v_from), 0), 2) AS credit,
              round(COALESCE(sum(x.fc) FILTER (WHERE x.entry_date >= v_from), 0), 2) AS net_fc,
              round(COALESCE(sum(x.debit - x.credit) FILTER (WHERE x.entry_date < v_from), 0), 2) AS opening,
              round(COALESCE(sum(x.fc) FILTER (WHERE x.entry_date < v_from), 0), 2) AS opening_fc,
              bool_or(x.entry_date >= v_from) AS in_period
       FROM (
         SELECT r.*, CASE WHEN r.debit >= r.credit THEN abs(r.amount_fc) ELSE -abs(r.amount_fc) END AS fc FROM rows_ r
       ) x
       GROUP BY x.currency_code
     ) c
     WHERE c.in_period OR c.opening <> 0 OR c.opening_fc <> 0)
  INTO v_opening, v_debit, v_credit, v_lines, v_ccy;

  RETURN jsonb_build_object(
    'partner', jsonb_build_object(
      'id', v_partner.id, 'name', v_partner.name, 'full_name', v_partner.full_name,
      'company_name', v_partner.company_name, 'voen', v_partner.voen,
      'is_customer', v_partner.is_customer, 'is_supplier', v_partner.is_supplier,
      'is_deleted', v_partner.is_deleted, 'payment_terms_days', v_partner.payment_terms_days,
      'phone', v_partner.phone, 'email', v_partner.email, 'address', v_partner.address,
      'credit_limit', v_partner.credit_limit
    ),
    'from', CASE WHEN p_from IS NULL THEN NULL ELSE v_from END,
    'to', v_to,
    'side', v_side,
    'opening_balance', v_opening,
    'lines', v_lines,
    'period_debit', v_debit,
    'period_credit', v_credit,
    'closing_balance', round(v_opening + v_debit - v_credit, 2),
    'currencies', v_ccy
  );
END;
$function$;

-- A party's balances per currency (or every party's), the sides the user may see: as party_balances.
-- receivable / payable are AZN, *_fc the same in the currency. Currencies with nothing open are left out.
CREATE OR REPLACE FUNCTION public.party_currency_balances(p_party_id uuid DEFAULT NULL, p_as_of date DEFAULT NULL)
 RETURNS TABLE(party_id uuid, currency_code text, receivable numeric, receivable_fc numeric, payable numeric, payable_fc numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_as_of date := coalesce(p_as_of, public._partner_ledger_day(now()));
  v_rec boolean;
  v_pay boolean;
BEGIN
  SELECT a.see_receivable, a.see_payable INTO v_rec, v_pay FROM public._party_balance_access() a;
  IF NOT (v_rec OR v_pay) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  RETURN QUERY
  WITH sums AS (
    SELECT m.partner_id, m.currency_code,
           round(coalesce(sum(m.debit - m.credit) FILTER (WHERE m.side = 'receivable'), 0), 2) AS rec,
           round(coalesce(sum(CASE WHEN m.debit >= m.credit THEN abs(m.amount_fc) ELSE -abs(m.amount_fc) END) FILTER (WHERE m.side = 'receivable'), 0), 2) AS rec_fc,
           round(coalesce(sum(m.credit - m.debit) FILTER (WHERE m.side = 'payable'), 0), 2) AS pay,
           round(coalesce(sum(CASE WHEN m.debit >= m.credit THEN -abs(m.amount_fc) ELSE abs(m.amount_fc) END) FILTER (WHERE m.side = 'payable'), 0), 2) AS pay_fc
    FROM public.partner_ledger_movements m
    JOIN public.partners p ON p.id = m.partner_id AND p.is_deleted IS NOT TRUE AND p.merged_into_id IS NULL
    WHERE m.entry_date <= v_as_of AND (p_party_id IS NULL OR m.partner_id = p_party_id)
    GROUP BY m.partner_id, m.currency_code
  )
  SELECT s.partner_id, s.currency_code,
         CASE WHEN v_rec THEN s.rec END, CASE WHEN v_rec THEN s.rec_fc END,
         CASE WHEN v_pay THEN s.pay END, CASE WHEN v_pay THEN s.pay_fc END
  FROM sums s
  WHERE (v_rec AND (s.rec <> 0 OR s.rec_fc <> 0)) OR (v_pay AND (s.pay <> 0 OR s.pay_fc <> 0))
  ORDER BY s.partner_id, s.currency_code;
END;
$function$;
REVOKE ALL ON FUNCTION public.party_currency_balances(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.party_currency_balances(uuid, date) TO authenticated, service_role;

-- 3. Reports add lines up in AZN -----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.home_top_revenue(p_kind text, p_from date, p_to date, p_limit integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_len integer := p_to - p_from + 1;
  v_prev_from date := p_from - (p_to - p_from + 1);
  v_prev_to date := p_from - 1;
  v_limit integer := greatest(1, least(coalesce(p_limit, 5), 20));
  v_rows jsonb;
begin
  perform public.home_require_financials();
  if p_from is null or p_to is null or v_len < 1 or v_len > 800 then
    raise exception 'invalid period' using errcode = '22023';
  end if;
  if to_regclass('public.sales') is null then
    return '[]'::jsonb;
  end if;
  if p_kind = 'customers' then
    with r as (
      select s.customer_id as key, min(coalesce(nullif(s.customer_name, ''), '—')) as name,
             sum(s.total_amount) filter (where coalesce(s.doc_date, s.created_at::date) between p_from and p_to) as cur,
             sum(s.total_amount) filter (where coalesce(s.doc_date, s.created_at::date) between v_prev_from and v_prev_to) as prev
        from public.sales s
       where public.home_doc_counts(s.status) and coalesce(s.doc_date, s.created_at::date) between v_prev_from and p_to
       group by s.customer_id
    ), ranked as (
      select key, name, coalesce(cur, 0) as cur,
             rank() over (order by coalesce(cur, 0) desc) as rank_now,
             case when coalesce(prev, 0) > 0 then rank() over (order by coalesce(prev, 0) desc) end as rank_prev_raw,
             coalesce(prev, 0) as prev
        from r
    )
    select coalesce(jsonb_agg(jsonb_build_object('key', key, 'name', name, 'amount', round(cur, 2), 'rank', rank_now, 'previous_rank', case when prev > 0 then rank_prev_raw end) order by rank_now), '[]'::jsonb)
      into v_rows
      from (select * from ranked where cur > 0 order by rank_now limit v_limit) x;
  elsif p_kind = 'products' then
    if to_regclass('public.sale_items') is null then
      return '[]'::jsonb;
    end if;
    with r as (
      select coalesce(si.product_id::text, si.product_name) as key, min(coalesce(nullif(si.product_name, ''), '—')) as name,
             sum(coalesce(si.line_total, si.total_amount, si.total_price, si.quantity * si.unit_price, 0) * public._line_rate(si.currency, si.exchange_rate)) filter (where coalesce(s.doc_date, s.created_at::date) between p_from and p_to) as cur,
             sum(coalesce(si.line_total, si.total_amount, si.total_price, si.quantity * si.unit_price, 0) * public._line_rate(si.currency, si.exchange_rate)) filter (where coalesce(s.doc_date, s.created_at::date) between v_prev_from and v_prev_to) as prev
        from public.sale_items si
        join public.sales s on s.id = si.sale_id
       where public.home_doc_counts(s.status) and coalesce(s.doc_date, s.created_at::date) between v_prev_from and p_to
       group by 1
    ), ranked as (
      select key, name, coalesce(cur, 0) as cur, coalesce(prev, 0) as prev,
             rank() over (order by coalesce(cur, 0) desc) as rank_now,
             rank() over (order by coalesce(prev, 0) desc) as rank_prev_raw
        from r
    )
    select coalesce(jsonb_agg(jsonb_build_object('key', key, 'name', name, 'amount', round(cur, 2), 'rank', rank_now, 'previous_rank', case when prev > 0 then rank_prev_raw end) order by rank_now), '[]'::jsonb)
      into v_rows
      from (select * from ranked where cur > 0 order by rank_now limit v_limit) x;
  else
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  return v_rows;
end;
$function$;

CREATE OR REPLACE FUNCTION public.guard_check_b6(p_params jsonb, p_since timestamp with time zone)
 RETURNS TABLE(fingerprint text, severity text, entity_type text, entity_id uuid, doc_no text, doc_date date, partner_type text, partner_id uuid, amount numeric, details jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH l AS (
    SELECT si.id AS line_id, si.product_id, si.product_name, si.quantity, si.unit_price, si.discount_percent,
           COALESCE(si.line_total, si.total_price, si.quantity * si.unit_price) * public._line_rate(si.currency, si.exchange_rate) AS net, si.cogs_amount,
           s.id AS sale_id, COALESCE(s.doc_no, s.invoice_number) AS no, s.doc_date, s.partner_id
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    WHERE s.status = 'posted' AND COALESCE(si.quantity, 0) > 0
      AND (p_since IS NULL OR s.created_at >= p_since OR s.updated_at >= p_since OR s.posted_at >= p_since)
  )
  SELECT 'B6:below_cost:' || l.line_id, NULL::text, 'sale', l.sale_id, l.no, l.doc_date, 'partner', l.partner_id,
         round(l.cogs_amount - l.net, 2),
         jsonb_build_object('kind', 'below_cost', 'line_id', l.line_id, 'product_id', l.product_id, 'product_name', l.product_name,
                            'line_net', round(l.net, 2), 'line_cost', round(l.cogs_amount, 2))
  FROM l WHERE COALESCE(l.cogs_amount, 0) > 0 AND l.net < l.cogs_amount - public._guard_num(p_params, 'tolerance', 0.01)
  UNION ALL
  SELECT 'B6:zero_price:' || l.line_id, NULL::text, 'sale', l.sale_id, l.no, l.doc_date, 'partner', l.partner_id,
         NULL::numeric,
         jsonb_build_object('kind', 'zero_price', 'line_id', l.line_id, 'product_id', l.product_id, 'product_name', l.product_name,
                            'quantity', l.quantity)
  FROM l WHERE COALESCE(l.unit_price, 0) = 0
  UNION ALL
  SELECT 'B6:discount:' || l.line_id, NULL::text, 'sale', l.sale_id, l.no, l.doc_date, 'partner', l.partner_id,
         NULL::numeric,
         jsonb_build_object('kind', 'high_discount', 'line_id', l.line_id, 'product_id', l.product_id, 'product_name', l.product_name,
                            'discount_percent', l.discount_percent, 'max_discount_pct', public._guard_num(p_params, 'max_discount_pct', 30))
  FROM l WHERE COALESCE(l.discount_percent, 0) > public._guard_num(p_params, 'max_discount_pct', 30);
$function$;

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
          SELECT pi.unit_price * public._line_rate(pi.currency, pi.exchange_rate) AS unit_price, pi.quantity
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

-- 4. The immediate purchase ------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.process_purchase_receipt_event(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lot_ctx JSONB;
  v_batch_id UUID;
  v_doc_date DATE;
  v_pay_date DATE;
  v_idempotency TEXT;
  v_cached JSONB;
  v_header JSONB;
  v_items JSONB;
  v_payments JSONB;
  v_supplier_id UUID;
  v_purchase_id UUID;
  v_invoice_number TEXT;
  v_total_amount NUMERIC;
  v_paid_amount NUMERIC;
  v_debt_amount NUMERIC;
  v_item JSONB;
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
  v_event_id UUID;
  v_result JSONB;
  v_add_exp_total NUMERIC;
  -- FIX-1: line values per product and the invoice's additional expenses, for the FIFO layer cost.
  v_value_map JSONB := '{}'::jsonb;
  v_items_value NUMERIC := 0;
  v_exp_total NUMERIC := 0;
  v_paid_exp NUMERIC := 0;
  v_layer_cost NUMERIC;
  -- CUR-5: the document's currency and AZN per unit, as in save_purchase_invoice_draft.
  v_currency TEXT;
  v_rate NUMERIC;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_payload: Alış event payload göndərilməyib';
  END IF;

  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');
  IF v_idempotency IS NOT NULL THEN
    v_cached := public.find_erp_event_by_idempotency(v_idempotency);
    IF v_cached IS NOT NULL THEN
      RETURN v_cached->'result';
    END IF;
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

  v_total_amount := COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0);
  v_paid_amount := COALESCE(NULLIF(v_header->>'paid_amount', '')::numeric, 0);
  v_debt_amount := COALESCE(
    NULLIF(v_header->>'debt_amount', '')::numeric,
    GREATEST(v_total_amount - v_paid_amount, 0)
  );

  IF v_total_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'invalid_total_amount: Alış məbləği sıfırdan böyük olmalıdır';
  END IF;

  IF v_paid_amount > v_total_amount + 0.0001 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'overpaid: Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';
  END IF;

  IF abs((v_paid_amount + v_debt_amount) - v_total_amount) > 0.01 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'amount_mismatch: Ödənilən və borc məbləğlərinin cəmi ümumi məbləğə bərabər olmalıdır';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
    v_qty := COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 0);
    -- CUR-5: the price in AZN, so the FIFO layer and the buy price are too.
    v_unit_price := COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0)
      * public._line_rate(trim(v_item->>'currency'), NULLIF(v_item->>'exchange_rate', '')::numeric);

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

  FOR v_key IN SELECT jsonb_object_keys(v_stock_demand)
  LOOP
    PERFORM id FROM products WHERE id = v_key::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002',
              MESSAGE = 'product_not_found: ' || 'Məhsul tapılmadı: ' || v_key;
    END IF;
  END LOOP;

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

  v_invoice_number := COALESCE(
    NULLIF(trim(v_header->>'invoice_number'), ''),
    NULLIF(trim(p_payload->>'invoice_number'), ''),
    'PUR-' || to_char(public.document_today(), 'YYYY') || '-' || floor(10000 + random() * 90000)::int
  );

  INSERT INTO purchases (
    invoice_number, supplier_id, warehouse_id, doc_date, responsible_id, responsible_name,
    total_amount, paid_amount, debt_amount, status, notes,
    -- FIX-3: the official / VAT fields in the same INSERT, as save_purchase_invoice_draft stores them, so the
    -- posting below (VAT-1 reads vat_amount) and the stored invoice never run without them.
    is_official, contract_id, vat_mode, subtotal_amount, vat_rate, vat_amount, grand_total,
    currency, exchange_rate, total_fc
  )
  VALUES (
    v_invoice_number,
    v_supplier_id,
    NULLIF(v_header->>'warehouse_id', '')::uuid,
    COALESCE(NULLIF(v_header->>'doc_date', '')::date, public.document_today()),
    NULLIF(v_header->>'responsible_id', '')::uuid,
    NULLIF(trim(v_header->>'responsible_name'), ''),
    v_total_amount,
    v_paid_amount,
    v_debt_amount,
    'posted',
    NULLIF(trim(v_header->>'notes'), ''),
    COALESCE((v_header->>'is_official')::boolean, false),
    NULLIF(v_header->>'contract_id', '')::uuid,
    COALESCE(NULLIF(trim(v_header->>'vat_mode'), ''), 'none'),
    NULLIF(v_header->>'subtotal_amount', '')::numeric,
    COALESCE(NULLIF(v_header->>'vat_rate', '')::numeric, 18),
    COALESCE(NULLIF(v_header->>'vat_amount', '')::numeric, 0),
    NULLIF(v_header->>'grand_total', '')::numeric,
    v_currency, v_rate,
    public._document_total_fc(v_currency, v_rate, v_total_amount, v_header->>'total_fc', jsonb_array_length(v_items))
  )
  RETURNING id INTO v_purchase_id;

  -- Every record of this posting carries the invoice date (fix F1).
  v_doc_date := COALESCE(NULLIF(v_header->>'doc_date', '')::date, public.document_today());
  PERFORM public.use_document_date(v_doc_date);

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    INSERT INTO purchase_items (
      purchase_id, product_id, product_code, product_name, quantity, unit, unit_price, total_price,
      lot_no, supplier_batch_no, mfg_date, exp_date,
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
      COALESCE(NULLIF(trim(v_item->>'currency'), ''), 'AZN'),
      public._line_rate(trim(v_item->>'currency'), NULLIF(v_item->>'exchange_rate', '')::numeric)
    );
  END LOOP;

  SELECT e.total INTO v_exp_total FROM public._purchase_expense_totals(COALESCE(p_payload->'additional_expenses', '[]'::jsonb)) e;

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
    v_lot_ctx := public._lot_purchase_ctx(v_purchase_id, v_product_id, v_qty);
    PERFORM public.lot_ctx_begin(v_lot_ctx);
    -- Into the purchase warehouse (fix F3); the buy price as before.
    PERFORM public._stock_move_doc(v_product_id, NULLIF(v_header->>'warehouse_id', '')::uuid, v_qty, false);
    PERFORM public.lot_ctx_end();
    UPDATE products SET buy_price = v_unit_price WHERE id = v_product_id;

    v_batch_id := public.create_inventory_batch(
      v_product_id,
      v_purchase_id,
      'purchase',
      v_layer_cost,
      v_qty
    );
    PERFORM public._lot_link_batch('purchase', v_purchase_id, v_product_id, v_batch_id);
  END LOOP;

  IF jsonb_typeof(v_payments) = 'array' THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)
    LOOP
      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);
      IF v_pay_amount <= 0 THEN
        CONTINUE;
      END IF;

      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;
      v_pay_date := public.invoice_payment_date(v_pay, v_doc_date);
      PERFORM public.use_document_date(v_pay_date);

      SELECT name INTO v_account_name
      FROM accounts
      WHERE id = v_account_id;

      v_pay_note := COALESCE(
        NULLIF(trim(v_pay->>'note'), ''),
        format('Alış fakturası %s', v_invoice_number)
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
        v_purchase_id
      );
      PERFORM public.use_document_date(v_doc_date);
    END LOOP;
  END IF;

  v_add_exp_total := public.apply_document_additional_expenses(
    COALESCE(p_payload->'additional_expenses', '[]'::jsonb),
    'purchase',
    v_purchase_id,
    v_invoice_number
  );

  UPDATE purchases
  SET additional_expenses = COALESCE(p_payload->'additional_expenses', '[]'::jsonb),
      additional_expenses_total = v_add_exp_total
  WHERE id = v_purchase_id;

  -- FIX-1: additional expenses paid on the spot settle that part of the invoice (see post_purchase_invoice_draft).
  IF NOT COALESCE(public.invoice_amend_in_progress(), false) THEN
    SELECT e.paid INTO v_paid_exp FROM public._purchase_expense_totals(COALESCE(p_payload->'additional_expenses', '[]'::jsonb)) e;
    IF v_paid_exp > 0 THEN
      UPDATE purchases
      SET paid_amount = LEAST(COALESCE(paid_amount, 0) + v_paid_exp, COALESCE(total_amount, 0)),
          debt_amount = GREATEST(COALESCE(total_amount, 0) - COALESCE(paid_amount, 0) - v_paid_exp, 0)
      WHERE id = v_purchase_id
      RETURNING paid_amount, debt_amount INTO v_paid_amount, v_debt_amount;
    END IF;
  END IF;

  v_journal_id := public.post_purchase_bill_gl_journal(
    v_purchase_id,
    v_invoice_number,
    v_total_amount,
    v_supplier_id,
    v_idempotency
  );

  PERFORM public.refresh_supplier_ap_balance(v_supplier_id);

  PERFORM public.use_document_date(NULL);

  v_result := jsonb_build_object(
    'success', true,
    'event_type', 'purchase_receipt',
    'purchase_id', v_purchase_id,
    'invoice_number', v_invoice_number,
    'journal_entry_id', v_journal_id,
    'total_amount', v_total_amount,
    'paid_amount', v_paid_amount,
    'debt_amount', v_debt_amount
  );

  v_event_id := public.log_erp_event(
    'purchase_receipt',
    'purchases',
    v_purchase_id,
    p_payload,
    v_journal_id,
    v_idempotency,
    v_result
  );

  RETURN v_result || jsonb_build_object('event_id', v_event_id);
END;
$function$;
