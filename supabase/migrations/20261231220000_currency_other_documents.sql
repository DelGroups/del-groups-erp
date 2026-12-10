-- CUR-6 (MULTI_CURRENCY): the currency and rate of expenses, contracts and quotations, as sales and purchases
-- have them (CUR-4): the amounts of the row are AZN at the document's rate, total_fc is the total in its currency.
--   * expenses: currency, exchange_rate, total_fc; paid from a foreign-currency account (amount_fc and rate on the
--     cash row, AZN in the ledger); an employee paid back in the expense's own currency books the exchange difference.
--   * contracts, quotations: currency, exchange_rate, total_fc, kept in step by a trigger.
-- Documents without a currency are AZN and work as before. Safe to run twice.

do $cur6$
declare
  v_table text;
begin
  foreach v_table in array array['expenses', 'contracts', 'quotations'] loop
    continue when to_regclass('public.' || v_table) is null;
    execute format('alter table public.%I add column if not exists currency text not null default ''AZN''', v_table);
    execute format('alter table public.%I add column if not exists exchange_rate numeric not null default 1', v_table);
    execute format('alter table public.%I add column if not exists total_fc numeric(18,2)', v_table);
    execute format('comment on column public.%I.total_fc is ''The total in the document''''s currency (CUR-6); null for AZN. The other amounts are AZN.''', v_table);
  end loop;
  if to_regclass('public.quotations') is not null then
    alter table public.quotations add column if not exists discount_fc numeric(18,2);
    alter table public.quotations add column if not exists tax_fc numeric(18,2);
    comment on column public.quotations.discount_fc is 'The discount in the quotation''s currency, as tax_fc the tax (CUR-6); null for AZN. The lines (items_json) are in that currency.';
  end if;
  if to_regclass('public.expenses') is not null then
    alter table public.expenses add column if not exists payment_rate numeric;
    comment on column public.expenses.payment_rate is 'AZN per unit of the foreign-currency account the expense is paid from, when that is not the document''s currency (CUR-6). Null: the rate of the expense date.';
    -- An expense can be paid from a foreign-currency account now; the cash row still checks its amount and rate.
    -- The VAT deposit account (vat_account_id) stays an AZN one.
    drop trigger if exists trg_foreign_account_account_id on public.expenses;
  end if;
end $cur6$;

-- The rate of a document: 1 for AZN; a foreign currency must have one.
create or replace function public._document_rate(p_currency text, p_rate numeric)
returns numeric
language plpgsql
immutable
set search_path to 'public'
as $$
begin
  if p_currency = 'AZN' then
    return 1;
  end if;
  if p_currency not in ('USD', 'EUR', 'TRY', 'RUB', 'IRR') then
    raise exception using errcode = '22023', message = 'currency_unknown: ' || coalesce(p_currency, '');
  end if;
  if coalesce(p_rate, 0) <= 0 then
    raise exception using errcode = '22023', message = 'fc_rate_required: Məzənnə tələb olunur: ' || p_currency;
  end if;
  return p_rate;
end;
$$;
revoke all on function public._document_rate(text, numeric) from public, anon, authenticated;

-- What an account pays in its own currency for p_azn; nothing for an AZN account. p_total_fc: the whole total
-- of a document in that same currency.
create or replace function public._expense_account_amount(p_account uuid, p_azn numeric, p_currency text, p_doc_rate numeric, p_total_fc numeric, p_rate numeric, p_date date)
returns table (amount_fc numeric, rate numeric)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_currency text;
begin
  select a.currency_code into v_currency from public.accounts a where a.id = p_account;
  if coalesce(v_currency, 'AZN') = 'AZN' then
    return query select null::numeric, null::numeric;
    return;
  end if;
  if v_currency = p_currency then
    rate := p_doc_rate;
    amount_fc := p_total_fc;
  else
    rate := coalesce(p_rate, public._currency_rate(v_currency, p_date));
  end if;
  rate := public._document_rate(v_currency, rate);
  -- The cash row allows only the rounding of the foreign amount (_fc_check).
  if amount_fc is null or abs(p_azn - amount_fc * rate) > 0.01 + 0.005 * rate then
    amount_fc := round(p_azn / rate, 2);
  end if;
  return next;
end;
$$;
revoke all on function public._expense_account_amount(uuid, numeric, text, numeric, numeric, numeric, date) from public, anon, authenticated;

-- Contracts and quotations are written straight to their tables.
create or replace function public._document_currency_fields()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  new.currency := upper(coalesce(nullif(btrim(new.currency), ''), 'AZN'));
  new.exchange_rate := public._document_rate(new.currency, new.exchange_rate);
  new.total_fc := case when new.total_amount is null then null
    else public._document_total_fc(new.currency, new.exchange_rate, new.total_amount, new.total_fc::text, 0) end;
  return new;
end;
$$;
revoke all on function public._document_currency_fields() from public, anon, authenticated;

do $cur6$
declare
  v_table text;
begin
  foreach v_table in array array['contracts', 'quotations'] loop
    continue when to_regclass('public.' || v_table) is null;
    execute format('drop trigger if exists trg_document_currency on public.%I', v_table);
    execute format('create trigger trg_document_currency before insert or update of currency, exchange_rate, total_amount, total_fc on public.%I for each row execute function public._document_currency_fields()', v_table);
  end loop;
end $cur6$;

-- Expenses ---------------------------------------------------------------------------------------

do $cur6$
begin
  -- Both get new optional arguments.
  drop function if exists public.expense_cash_out(uuid, uuid, numeric, date, text);
  drop function if exists public.reimburse_expense_atomic(uuid, uuid, date);
end $cur6$;

do $cur6$
begin
  if to_regclass('public.expenses') is null then
    return;
  end if;
  execute $def$
CREATE OR REPLACE FUNCTION public.expense_cash_out(p_expense_id uuid, p_account_id uuid, p_amount numeric, p_date date, p_memo text, p_fc numeric DEFAULT NULL::numeric, p_rate numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_exp     public.expenses%ROWTYPE;
  v_balance NUMERIC;
  v_tx_id   UUID;
BEGIN
  SELECT * INTO v_exp FROM public.expenses WHERE id = p_expense_id;
  SELECT balance INTO v_balance FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı';
  END IF;
  -- CUR-6: a foreign-currency account is short when its own currency is.
  IF public._cash_short(p_account_id, p_amount, p_fc) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('Kassa/bank balansı kifayət etmir (lazım: %s, mövcud: %s)',
        trim(to_char(COALESCE(p_fc, p_amount), 'FM999999999999990.00')),
        trim(to_char((SELECT CASE WHEN a.currency_code = 'AZN' THEN COALESCE(a.balance, 0) ELSE a.balance_fc END
                        FROM public.accounts a WHERE a.id = p_account_id), 'FM999999999999990.00')));
  END IF;
  INSERT INTO public.transactions (
    account_id, type, amount, amount_fc, rate, category, category_id, notes, description,
    source_type, source_id, reference_type, reference_id,
    unified_type, transaction_date, created_by, production_order_id
  )
  VALUES (
    p_account_id, 'Məxaric', p_amount, p_fc, p_rate, v_exp.category, v_exp.category_id,
    NULLIF(trim(v_exp.notes), ''), p_memo,
    'expense', v_exp.id, 'expense', v_exp.id,
    'EXPENSE', p_date::timestamptz, auth.uid(), v_exp.production_order_id
  )
  RETURNING id INTO v_tx_id;
  UPDATE public.accounts SET balance = COALESCE(v_balance, 0) - p_amount WHERE id = p_account_id;
  RETURN v_tx_id;
END;
$function$
  $def$;
end $cur6$;

do $cur6$
begin
  if to_regclass('public.expenses') is null then
    return;
  end if;
  execute $def$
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
  v_fc       NUMERIC;  -- CUR-6: the amount taken from a foreign-currency account, and its rate
  v_rate     NUMERIC;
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
  -- CUR-6: what the account pays in its own currency. The cost stays the AZN of the document.
  SELECT x.amount_fc, x.rate INTO v_fc, v_rate
    FROM public._expense_account_amount(v_exp.account_id, v_main, v_exp.currency, v_exp.exchange_rate,
           CASE WHEN v_split THEN NULL ELSE v_exp.total_fc END, v_exp.payment_rate, v_exp.expense_date) x;

  v_memo := public.expense_memo(v_exp.id);
  -- Lock both accounts in a fixed order so two payments never deadlock.
  IF v_split AND v_exp.vat_account_id < v_exp.account_id THEN
    v_vat_tx := public.expense_cash_out(v_exp.id, v_exp.vat_account_id, v_vat, v_exp.expense_date, v_memo || ' (ƏDV)');
    v_tx_id  := public.expense_cash_out(v_exp.id, v_exp.account_id, v_main, v_exp.expense_date, v_memo, v_fc, v_rate);
  ELSE
    v_tx_id := public.expense_cash_out(v_exp.id, v_exp.account_id, v_main, v_exp.expense_date, v_memo, v_fc, v_rate);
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
end $cur6$;

do $cur6$
begin
  if to_regclass('public.expenses') is null then
    return;
  end if;
  execute $def$
CREATE OR REPLACE FUNCTION public.reimburse_expense_atomic(p_expense_id uuid, p_account_id uuid, p_pay_date date DEFAULT NULL::date, p_rate numeric DEFAULT NULL::numeric)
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
  v_fc      NUMERIC;
  v_rate    NUMERIC;
  v_cash    NUMERIC;  -- the AZN that leaves the account; v_diff: what is owed less it
  v_diff    NUMERIC;
  v_lines   JSONB;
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
  -- CUR-6: dollars for a dollar expense pay its dollars, whatever they are worth today: the rest is an
  -- exchange gain or loss. Any other account pays the AZN owed.
  v_cash := v_exp.amount;
  SELECT x.amount_fc, x.rate INTO v_fc, v_rate
    FROM public._expense_account_amount(p_account_id, v_exp.amount, 'AZN', NULL, NULL, p_rate, v_date) x;
  IF v_fc IS NOT NULL AND v_exp.total_fc > 0
     AND EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_account_id AND a.currency_code = v_exp.currency) THEN
    v_fc := v_exp.total_fc;
    v_cash := round(v_fc * v_rate, 2);
  END IF;
  v_diff := v_exp.amount - v_cash;
  v_tx_id := public.expense_cash_out(v_exp.id, p_account_id, v_cash, v_date, v_memo, v_fc, v_rate);
  v_lines := jsonb_build_array(
    jsonb_build_object('coa_code', public.gl_account_code_for_role('employee_payable'), 'debit', v_exp.amount, 'credit', 0,
                       'partner_type', 'employee', 'partner_id', v_exp.employee_id, 'line_memo', v_memo),
    jsonb_build_object('coa_code', public.gl_account_code_for_role('cash'), 'debit', 0, 'credit', v_cash,
                       'account_id', p_account_id, 'line_memo', v_memo));
  IF v_diff <> 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'coa_code', public.gl_account_code_for_role(CASE WHEN v_diff > 0 THEN 'fx_gain' ELSE 'fx_loss' END),
      'debit', GREATEST(-v_diff, 0), 'credit', GREATEST(v_diff, 0), 'line_memo', 'Məzənnə fərqi — ' || v_memo));
  END IF;
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'expense',
    'source_id', v_exp.id,
    'document_type', 'expense',
    'document_id', v_exp.id,
    'idempotency_key', 'expense-reimburse:' || v_exp.id::text,
    'entry_date', v_date,
    'memo', v_memo,
    'lines', v_lines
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
end $cur6$;

do $cur6$
begin
  if to_regclass('public.expenses') is null then
    return;
  end if;
  execute $def$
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
  -- CUR-6: the document's currency and its rate. The amounts of the payload and of the row are AZN.
  v_currency    TEXT := upper(COALESCE(NULLIF(btrim(p_payload->>'currency'), ''), 'AZN'));
  v_rate        NUMERIC;
  v_total_fc    NUMERIC;
  v_pay_rate    NUMERIC := NULLIF(p_payload->>'payment_rate', '')::numeric;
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
  v_rate := public._document_rate(v_currency, NULLIF(p_payload->>'exchange_rate', '')::numeric);
  v_total_fc := public._document_total_fc(v_currency, v_rate, v_total, p_payload->>'total_fc', 0);
  IF v_mode = 'employee' OR v_pay_rate <= 0 THEN
    v_pay_rate := NULL;
  END IF;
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
        currency            = v_currency,
        exchange_rate       = v_rate,
        total_fc            = v_total_fc,
        payment_rate        = v_pay_rate,
        updated_at          = NOW()
    WHERE id = v_id;
    v_code := v_existing.code;
    v_status := v_existing.status;
  ELSE
    v_code := public.next_expense_doc_no(v_date);
    INSERT INTO public.expenses (
      code, expense_date, category_id, category, payment_mode, employee_id, account_id, vat_account_id,
      supplier_id, payee, reference_no, description, notes, department_id, production_order_id,
      net_amount, vat_rate, vat_amount, amount, status, created_by,
      currency, exchange_rate, total_fc, payment_rate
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
      v_net, v_vat_rate, v_vat, v_total, 'draft', auth.uid(),
      v_currency, v_rate, v_total_fc, v_pay_rate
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
end $cur6$;

do $cur6$
begin
  if to_regclass('public.expenses') is null then
    return;
  end if;
  revoke all on function public.expense_cash_out(uuid, uuid, numeric, date, text, numeric, numeric) from public, anon, authenticated;
  grant execute on function public.expense_cash_out(uuid, uuid, numeric, date, text, numeric, numeric) to service_role;
  revoke all on function public.reimburse_expense_atomic(uuid, uuid, date, numeric) from public, anon;
  grant execute on function public.reimburse_expense_atomic(uuid, uuid, date, numeric) to authenticated, service_role;
end $cur6$;

notify pgrst, 'reload schema';
