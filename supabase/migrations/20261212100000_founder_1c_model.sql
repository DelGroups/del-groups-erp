-- ============================================================================
-- COA-5: founder operations the 1C way (behind the app flag FOUNDER_1C).
--
-- The database cannot read FOUNDER_1C, so the server action sends p_payload.model = '1c' when the flag is
-- on. Without it post_owner_transaction and cancel_owner_transaction behave exactly as before (OWN-1,
-- COA-2): the four old kinds post the same lines. With it, every kind below posts on the national chart
-- through gl_account_roles; every line on a founder account carries the founder as partner_id.
--
--   kind               Dt                                    Kt                                   cash
--   capital_register   owner_capital_unpaid (302.01)         owner_capital (301.01)               -
--   capital_in         cash                                  302.01 up to the unpaid part, 301.01 in
--   loan_in            cash                                  owner_loan (504.01)                  in
--   loan_repay         504.01                                cash                                 out
--   loan_out           loan_to_owner (233.01)                cash                                 out
--   loan_out_return    cash                                  233.01                               in
--   dividend_declare   retained_earnings_prior (343.01)      dividends_payable (534.01)           -
--   dividend_pay       534.01                                cash                                 out
--   drawing            504.01 up to what is owed, rest 217.01 cash                                out
--   product_withdrawal sale: owner_receivable (211.02)        sales_revenue + vat_output; cogs / inventory_goods;
--                      settle loan: 504.01 / 211.02, dividend: 534.01 / 211.02 (each only up to what is owed)
--                      free: other_expense / inventory_goods (cost), other_expense / vat_output (VAT on price)
--   offset             504.01 or 534.01                       217.01, 233.01 or 211.02             -
--
-- Balances come from the ledger (founder_balances()): journal lines on the founder accounts whose
-- partner is the founder, or (untagged) whose entry belongs to one of the founder's operations.
-- Old OWN-1 lines get the founder tag here (amounts and accounts unchanged).
-- Needs 20261211100000_coa_national_chart.sql (COA-3). Safe to re-run.
-- ============================================================================

-- ─── 1. Accounts and roles ──────────────────────────────────────────────────
-- 211.02: what the founder owes for goods taken (under 211, like the customer receivables).
INSERT INTO public.chart_of_accounts (code, name, account_type, is_active, parent_id, is_group, normal_side, statement, is_system, name_i18n)
SELECT '211.02', 'Təsisçinin borcu (məhsul)', 'asset', true,
       (SELECT id FROM public.chart_of_accounts WHERE code = '211'), false, 'debit', 'balance', true,
       jsonb_build_object('az', 'Təsisçinin borcu (məhsul)', 'en', 'Founder''s debt (goods taken)', 'ru', 'Долг учредителя (товары)')
WHERE NOT EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE code = '211.02');

-- 302.01 and 343.01 exist since COA-3; created here only on a database without them.
INSERT INTO public.chart_of_accounts (code, name, account_type, is_active, parent_id, is_group, normal_side, statement, is_system, name_i18n)
SELECT v.code, v.name, v.account_type, true, (SELECT id FROM public.chart_of_accounts WHERE code = v.parent), false, v.side, 'balance', true,
       jsonb_build_object('az', v.name, 'en', v.en, 'ru', v.ru)
FROM (VALUES
  ('302.01', '302', 'Nizamnamə kapitalının ödənilməmiş hissəsi', 'contra', 'debit', 'Unpaid charter capital', 'Неоплаченная часть уставного капитала'),
  ('343.01', '343', 'Keçmiş illər üzrə bölüşdürülməmiş mənfəət', 'equity', 'credit', 'Retained earnings of prior years', 'Нераспределённая прибыль прошлых лет')
) AS v(code, parent, name, account_type, side, en, ru)
WHERE NOT EXISTS (SELECT 1 FROM public.chart_of_accounts c WHERE c.code = v.code);

-- New roles (kept when they exist; an admin may have pointed them elsewhere).
-- retained_earnings (COA-3) is 341.01, the current period's profit; dividends are declared from prior
-- years' retained earnings (343.01), hence a role of their own.
INSERT INTO public.gl_account_roles (role_key, coa_id, description)
SELECT v.role_key, c.id, v.description
FROM (VALUES
  ('owner_capital_unpaid',    '302.01', 'Registered charter capital not yet paid by the founder (COA-5)'),
  ('owner_receivable',        '211.02', 'What the founder owes for goods taken (COA-5)'),
  ('retained_earnings_prior', '343.01', 'Retained earnings of prior years: dividends are declared from here (COA-5)')
) AS v(role_key, code, description)
JOIN public.chart_of_accounts c ON c.code = v.code
ON CONFLICT (role_key) DO NOTHING;

UPDATE public.chart_of_accounts c SET is_system = true
WHERE NOT c.is_system AND c.id IN (SELECT coa_id FROM public.gl_account_roles WHERE role_key IN ('owner_capital_unpaid', 'owner_receivable', 'retained_earnings_prior'));

-- ─── 2. Operations: new kinds and columns ───────────────────────────────────
ALTER TABLE public.owner_transactions DROP CONSTRAINT IF EXISTS owner_transactions_kind_check;
ALTER TABLE public.owner_transactions ADD CONSTRAINT owner_transactions_kind_check CHECK (kind IN (
  'capital_in', 'loan_in', 'loan_repay', 'drawing',
  'capital_register', 'loan_out', 'loan_out_return', 'dividend_declare', 'dividend_pay', 'product_withdrawal', 'offset'));
-- Operations without money (registration, dividend decision, goods, offset) have no cash account.
ALTER TABLE public.owner_transactions ALTER COLUMN account_id DROP NOT NULL;
-- own1 = posted the OWN-1 way (also every row from before this migration); 1c = posted by COA-5.
ALTER TABLE public.owner_transactions ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT 'own1';
ALTER TABLE public.owner_transactions ADD COLUMN IF NOT EXISTS mode TEXT;
ALTER TABLE public.owner_transactions ADD COLUMN IF NOT EXISTS settle TEXT;
ALTER TABLE public.owner_transactions ADD COLUMN IF NOT EXISTS settled_amount NUMERIC(14,2);
ALTER TABLE public.owner_transactions ADD COLUMN IF NOT EXISTS offset_from TEXT;
ALTER TABLE public.owner_transactions ADD COLUMN IF NOT EXISTS offset_to TEXT;
ALTER TABLE public.owner_transactions DROP CONSTRAINT IF EXISTS owner_transactions_model_check;
ALTER TABLE public.owner_transactions ADD CONSTRAINT owner_transactions_model_check CHECK (model IN ('own1', '1c'));
ALTER TABLE public.owner_transactions DROP CONSTRAINT IF EXISTS owner_transactions_mode_check;
ALTER TABLE public.owner_transactions ADD CONSTRAINT owner_transactions_mode_check CHECK (mode IS NULL OR mode IN ('sale', 'free'));
ALTER TABLE public.owner_transactions DROP CONSTRAINT IF EXISTS owner_transactions_settle_check;
ALTER TABLE public.owner_transactions ADD CONSTRAINT owner_transactions_settle_check CHECK (settle IS NULL OR settle IN ('loan', 'dividend', 'debt'));
ALTER TABLE public.owner_transactions DROP CONSTRAINT IF EXISTS owner_transactions_offset_check;
ALTER TABLE public.owner_transactions ADD CONSTRAINT owner_transactions_offset_check CHECK (
  (offset_from IS NULL OR offset_from IN ('owner_drawings', 'loan_to_owner', 'owner_receivable'))
  AND (offset_to IS NULL OR offset_to IN ('owner_loan', 'dividends_payable')));
ALTER TABLE public.owner_transactions DROP CONSTRAINT IF EXISTS owner_transactions_cash_account_check;
ALTER TABLE public.owner_transactions ADD CONSTRAINT owner_transactions_cash_account_check CHECK (
  account_id IS NOT NULL OR kind IN ('capital_register', 'dividend_declare', 'product_withdrawal', 'offset'));

-- The goods of a product withdrawal: a child table (not a jsonb column) so that each line keeps its
-- product and warehouse as real references, its FIFO cost, and its lots for the cancel.
CREATE TABLE IF NOT EXISTS public.owner_transaction_lines (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_transaction_id UUID NOT NULL REFERENCES public.owner_transactions (id),
  line_no              INTEGER NOT NULL,
  product_id           UUID NOT NULL REFERENCES public.products (id),
  warehouse_id         UUID REFERENCES public.warehouses (id),
  quantity             NUMERIC(14,4) NOT NULL CHECK (quantity > 0),
  unit                 TEXT,
  price                NUMERIC(14,4) NOT NULL CHECK (price >= 0),
  net_amount           NUMERIC(14,2) NOT NULL DEFAULT 0,
  vat_amount           NUMERIC(14,2) NOT NULL DEFAULT 0,
  cost_amount          NUMERIC(14,2) NOT NULL DEFAULT 0,
  lots                 JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_transaction_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_owner_transaction_lines_tx ON public.owner_transaction_lines (owner_transaction_id);
ALTER TABLE public.owner_transaction_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_transaction_lines_select ON public.owner_transaction_lines;
CREATE POLICY owner_transaction_lines_select ON public.owner_transaction_lines FOR SELECT TO authenticated
  USING (public.require_permission('can_view_finance'));
REVOKE ALL ON public.owner_transaction_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.owner_transaction_lines TO authenticated;
GRANT ALL ON public.owner_transaction_lines TO service_role;

-- ─── 3. Old OWN-1 lines carry the founder ───────────────────────────────────
-- The non-cash lines of the founder operations (and of their reversals, same source) get the founder as
-- partner. Amounts and accounts do not change.
UPDATE public.journal_entry_lines l
   SET partner_id = o.owner_id
  FROM public.journal_entries e
  JOIN public.owner_transactions o ON o.id = e.source_id
 WHERE e.id = l.journal_entry_id
   AND e.source_type = 'owner_transaction'
   AND l.account_id IS NULL
   AND l.partner_id IS NULL;

-- ─── 4. Ledger balance of a founder on a role's account ─────────────────────
-- Debit minus credit of the founder's lines (partner tag, or an untagged line of one of the founder's
-- operations, e.g. posted with the flag off). Raises gl_role_missing:<role> when the role is missing.
CREATE OR REPLACE FUNCTION public._founder_gl_net(p_owner UUID, p_role TEXT)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(l.debit - l.credit), 0)
  FROM public.journal_entry_lines l
  JOIN public.journal_entries e ON e.id = l.journal_entry_id
  LEFT JOIN public.owner_transactions o ON e.source_type = 'owner_transaction' AND o.id = e.source_id
  WHERE l.coa_id = public.gl_account_for_role(p_role)
    AND l.account_id IS NULL
    AND COALESCE(l.partner_id, o.owner_id) = p_owner;
$$;
REVOKE ALL ON FUNCTION public._founder_gl_net(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- VAT rate of the company settings (tax_payroll_config.default_vat_rate: 18, 0 or exempt), else 18.
CREATE OR REPLACE FUNCTION public._founder_vat_rate()
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v NUMERIC;
BEGIN
  BEGIN
    SELECT CASE WHEN lower(btrim(value ->> 'default_vat_rate')) = 'exempt' THEN 0
                ELSE NULLIF(btrim(value ->> 'default_vat_rate'), '')::numeric END
      INTO v FROM public.system_settings WHERE key = 'tax_payroll_config';
  EXCEPTION WHEN invalid_text_representation THEN
    v := NULL;
  END;
  RETURN CASE WHEN v IS NULL OR v < 0 OR v > 100 THEN 18 ELSE v END;
END;
$$;
REVOKE ALL ON FUNCTION public._founder_vat_rate() FROM PUBLIC, anon, authenticated;

-- ─── 5. Post the 1C way ─────────────────────────────────────────────────────
-- Called by post_owner_transaction when p_payload.model = '1c'. p_payload:
--   {kind, owner_id, account_id?, amount?, doc_date?, notes?, idempotency_key?,
--    mode?, settle?, offset_from?, offset_to?, lines?: [{product_id, warehouse_id, quantity, price, unit?, lots?}]}
CREATE OR REPLACE FUNCTION public._post_owner_transaction_1c(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key      TEXT := NULLIF(btrim(p_payload ->> 'idempotency_key'), '');
  v_kind     TEXT := btrim(COALESCE(p_payload ->> 'kind', ''));
  v_owner    UUID;
  v_account  UUID;
  v_amount   NUMERIC(14,2) := 0;
  v_date     DATE;
  v_notes    TEXT := NULLIF(btrim(p_payload ->> 'notes'), '');
  v_mode     TEXT;
  v_settle   TEXT;
  v_from     TEXT;
  v_to       TEXT;
  v_existing public.owner_transactions%ROWTYPE;
  v_allowed  JSONB;
  v_balance  NUMERIC;
  v_cash_op  BOOLEAN;
  v_out      BOOLEAN;
  v_name     TEXT;
  v_id       UUID := gen_random_uuid();
  v_no       TEXT;
  v_cat      TEXT;
  v_desc     TEXT;
  v_tx       UUID;
  v_journal  UUID;
  v_cash     TEXT;
  v_lines    JSONB := '[]'::jsonb;
  v_open     NUMERIC;
  v_open2    NUMERIC;
  v_part     NUMERIC(14,2) := 0;
  v_settled  NUMERIC(14,2);
  -- goods
  v_items    JSONB;
  v_item     JSONB;
  v_idx      INTEGER := 0;
  v_product  UUID;
  v_wh       UUID;
  v_qty      NUMERIC;
  v_price    NUMERIC;
  v_pname    TEXT;
  v_punit    TEXT;
  v_service  BOOLEAN;
  v_pmode    TEXT;
  v_rate     NUMERIC;
  v_net      NUMERIC(14,2) := 0;
  v_vat      NUMERIC(14,2) := 0;
  v_cost     NUMERIC(14,2) := 0;
  v_line_net NUMERIC(14,2);
  v_line_cost NUMERIC(14,2);
  v_line_id  UUID;
  v_demand   JSONB;
  v_dkey     TEXT;
  v_dpid     UUID;
  v_dqty     NUMERIC;
  v_fallback NUMERIC;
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
  IF v_kind NOT IN ('capital_register', 'capital_in', 'loan_in', 'loan_repay', 'loan_out', 'loan_out_return',
                    'dividend_declare', 'dividend_pay', 'drawing', 'product_withdrawal', 'offset') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Əməliyyat növünü seçin';
  END IF;
  v_cash_op := v_kind NOT IN ('capital_register', 'dividend_declare', 'product_withdrawal', 'offset');
  v_out := v_kind IN ('loan_repay', 'loan_out', 'dividend_pay', 'drawing');
  BEGIN
    v_owner := NULLIF(p_payload ->> 'owner_id', '')::uuid;
    v_account := CASE WHEN v_cash_op THEN NULLIF(p_payload ->> 'account_id', '')::uuid END;
    IF v_kind <> 'product_withdrawal' THEN
      v_amount := round(COALESCE(NULLIF(p_payload ->> 'amount', '')::numeric, 0), 2);
    END IF;
    v_date := COALESCE(NULLIF(p_payload ->> 'doc_date', '')::date, public.document_today());
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məlumatlar düzgün deyil';
  END;
  IF v_owner IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Təsisçini seçin'; END IF;
  IF v_cash_op AND v_account IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa və ya bank hesabını seçin'; END IF;
  IF v_kind <> 'product_withdrawal' AND v_amount <= 0 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır'; END IF;
  IF v_date > public.document_today() THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gələcək tarixlə əməliyyat etmək olmaz'; END IF;

  IF v_kind = 'product_withdrawal' THEN
    v_mode := COALESCE(NULLIF(btrim(p_payload ->> 'mode'), ''), 'sale');
    IF v_mode NOT IN ('sale', 'free') THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məhsul götürmə növünü seçin'; END IF;
    IF v_mode = 'sale' THEN
      v_settle := COALESCE(NULLIF(btrim(p_payload ->> 'settle'), ''), 'debt');
      IF v_settle NOT IN ('loan', 'dividend', 'debt') THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş üsulunu seçin'; END IF;
    END IF;
    v_items := p_payload -> 'lines';
    IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ən azı bir məhsul sətri əlavə edin';
    END IF;
  ELSIF v_kind = 'offset' THEN
    v_from := NULLIF(btrim(p_payload ->> 'offset_from'), '');
    v_to := NULLIF(btrim(p_payload ->> 'offset_to'), '');
    IF v_from IS NULL OR v_from NOT IN ('owner_drawings', 'loan_to_owner', 'owner_receivable') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bağlanan təsisçi borcunu seçin';
    END IF;
    IF v_to IS NULL OR v_to NOT IN ('owner_loan', 'dividends_payable') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Şirkətin təsisçiyə borcunu seçin';
    END IF;
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(company_name), ''), name) INTO v_name FROM public.partners WHERE id = v_owner AND COALESCE(is_deleted, false) = false;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Təsisçi tapılmadı'; END IF;

  IF v_cash_op THEN
    v_allowed := public._cash_transfer_allowed_accounts();
    IF jsonb_array_length(v_allowed) > 0 AND NOT v_allowed ? v_account::text THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bu hesabla işləmək icazəniz yoxdur';
    END IF;
  END IF;

  PERFORM public.use_document_date(v_date);

  -- One operation per founder at a time (balances), then the account.
  PERFORM 1 FROM public.partners WHERE id = v_owner FOR UPDATE;
  IF v_cash_op THEN
    SELECT balance INTO v_balance FROM public.accounts WHERE id = v_account FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kassa/bank hesabı tapılmadı'; END IF;
    IF v_out AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank balansı kifayət etmir';
    END IF;
    v_cash := COALESCE(public.gl_coa_for_cash_account(v_account, NULL), public.gl_account_code_for_role('cash'));
  END IF;

  v_cat := CASE v_kind
    WHEN 'capital_register' THEN 'Kapitalın qeydiyyatı'
    WHEN 'capital_in' THEN 'Təsisçi kapitalı'
    WHEN 'loan_in' THEN 'Təsisçidən borc'
    WHEN 'loan_repay' THEN 'Təsisçiyə borcun qaytarılması'
    WHEN 'loan_out' THEN 'Təsisçiyə borc verildi'
    WHEN 'loan_out_return' THEN 'Təsisçi borcunu qaytardı'
    WHEN 'dividend_declare' THEN 'Dividend qərarı'
    WHEN 'dividend_pay' THEN 'Dividend ödənişi'
    WHEN 'drawing' THEN 'Təsisçinin götürməsi'
    WHEN 'product_withdrawal' THEN 'Məhsul götürmə'
    ELSE 'Qarşılıqlı əvəzləşdirmə' END;
  v_no := 'TS-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.owner_transaction_no_seq')::text, 6, '0');
  v_desc := v_no || ': ' || v_cat || ' — ' || COALESCE(v_name, '?');

  -- Open balances and limits (ledger, before this operation).
  IF v_kind = 'loan_repay' THEN
    v_open := -public._founder_gl_net(v_owner, 'owner_loan');
    IF v_open + 0.0001 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Şirkətin %s qarşısında borcu %s AZN-dir; daha çox qaytarmaq olmaz', v_name, round(GREATEST(v_open, 0), 2));
    END IF;
  ELSIF v_kind = 'loan_out_return' THEN
    v_open := public._founder_gl_net(v_owner, 'loan_to_owner');
    IF v_open + 0.0001 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s şirkətə %s AZN borcludur; daha çox qaytarmaq olmaz', v_name, round(GREATEST(v_open, 0), 2));
    END IF;
  ELSIF v_kind = 'dividend_pay' THEN
    v_open := -public._founder_gl_net(v_owner, 'dividends_payable');
    IF v_open + 0.0001 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s üçün ödənilməmiş dividend %s AZN-dir; daha çox ödəmək olmaz', v_name, round(GREATEST(v_open, 0), 2));
    END IF;
  ELSIF v_kind = 'offset' THEN
    v_open := public._founder_gl_net(v_owner, v_from);
    v_open2 := -public._founder_gl_net(v_owner, v_to);
    IF v_open + 0.0001 < v_amount OR v_open2 + 0.0001 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Əvəzləşdirmə %s AZN-dən çox ola bilməz', round(GREATEST(LEAST(v_open, v_open2), 0), 2));
    END IF;
  END IF;

  PERFORM set_config('app.owner_tx_write', 'on', true);
  INSERT INTO public.owner_transactions (id, doc_no, kind, owner_id, account_id, amount, doc_date, notes, idempotency_key, created_by,
                                         model, mode, settle, offset_from, offset_to)
  VALUES (v_id, v_no, v_kind, v_owner, v_account, GREATEST(v_amount, 0.01), v_date, v_notes, v_key, auth.uid(),
          '1c', v_mode, v_settle, v_from, v_to);

  -- Goods out, like a sale: stock (lots: the chosen ones, else FEFO) and the FIFO cost.
  IF v_kind = 'product_withdrawal' THEN
    v_rate := public._founder_vat_rate();
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
      v_idx := v_idx + 1;
      BEGIN
        v_product := NULLIF(v_item ->> 'product_id', '')::uuid;
        v_wh := NULLIF(v_item ->> 'warehouse_id', '')::uuid;
        v_qty := COALESCE(NULLIF(v_item ->> 'quantity', '')::numeric, 0);
        v_price := COALESCE(NULLIF(v_item ->> 'price', '')::numeric, 0);
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məlumatlar düzgün deyil';
      END;
      IF v_product IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Sətir %s: məhsulu seçin', v_idx); END IF;
      IF v_qty <= 0 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Sətir %s: miqdar sıfırdan böyük olmalıdır', v_idx); END IF;
      IF v_price < 0 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Sətir %s: qiymət mənfi ola bilməz', v_idx); END IF;
      SELECT name, unit, COALESCE(is_service, false), inventory_mode, COALESCE(buy_price, 0)
        INTO v_pname, v_punit, v_service, v_pmode, v_fallback
        FROM public.products WHERE id = v_product;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = format('Sətir %s: məhsul tapılmadı', v_idx); END IF;
      IF v_service OR v_pmode = 'polywood' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Sətir %s: %s bu əməliyyatla götürülə bilməz (xidmət və ya ölçülü məhsul)', v_idx, v_pname);
      END IF;
      IF jsonb_typeof(v_item -> 'lots') = 'array' AND jsonb_array_length(v_item -> 'lots') > 0 THEN
        PERFORM public._lot_check_choice(v_product, public._lot_wh(v_wh), v_qty, v_item -> 'lots');
      END IF;

      v_line_id := gen_random_uuid();
      v_line_cost := 0;
      v_demand := public.build_and_validate_sale_stock_demand(jsonb_build_array(jsonb_build_object(
        'product_id', v_product, 'warehouse_id', v_wh, 'quantity', v_qty)));
      FOR v_dkey IN SELECT jsonb_object_keys(COALESCE(v_demand, '{}'::jsonb)) LOOP
        v_dpid := split_part(v_dkey, ':', 1)::uuid;
        v_dqty := COALESCE((v_demand ->> v_dkey)::numeric, 0);
        PERFORM public.lot_ctx_begin(jsonb_build_object(
          'doc_type', 'owner_transaction', 'doc_id', v_id, 'doc_line_id', v_line_id, 'doc_no', v_no, 'product_id', v_dpid,
          'counterparty_type', 'partner', 'counterparty_id', v_owner)
          || CASE WHEN v_dpid = v_product AND jsonb_typeof(v_item -> 'lots') = 'array' AND jsonb_array_length(v_item -> 'lots') > 0
                  THEN jsonb_build_object('lots', v_item -> 'lots') ELSE '{}'::jsonb END);
        PERFORM public.stock_move_key(v_dkey, -v_dqty, true);
        PERFORM public.lot_ctx_end();
        v_line_cost := v_line_cost + public._fifo_consume_for_document(
          v_dpid, v_dqty, 'owner_transaction', v_id,
          CASE WHEN v_dpid = v_product THEN v_fallback ELSE (SELECT COALESCE(buy_price, 0) FROM public.products WHERE id = v_dpid) END);
        INSERT INTO public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, source_line_id, description, created_by)
        VALUES (v_dpid, NULLIF(split_part(v_dkey, ':', 2), '')::uuid, 'out', v_dqty, COALESCE(NULLIF(v_item ->> 'unit', ''), v_punit, 'Ədəd'),
                'owner_withdrawal', v_id, v_line_id, v_desc || ' — ' || COALESCE(v_pname, ''), auth.uid());
      END LOOP;

      v_line_net := round(v_qty * v_price, 2);
      INSERT INTO public.owner_transaction_lines (id, owner_transaction_id, line_no, product_id, warehouse_id, quantity, unit, price,
                                                  net_amount, vat_amount, cost_amount, lots)
      VALUES (v_line_id, v_id, v_idx, v_product, v_wh, v_qty, COALESCE(NULLIF(v_item ->> 'unit', ''), v_punit), v_price,
              v_line_net, round(v_line_net * v_rate / 100, 2), round(v_line_cost, 2),
              CASE WHEN jsonb_typeof(v_item -> 'lots') = 'array' AND jsonb_array_length(v_item -> 'lots') > 0 THEN v_item -> 'lots' END);
      v_net := v_net + v_line_net;
      v_cost := v_cost + round(v_line_cost, 2);
    END LOOP;
    v_vat := round(v_net * v_rate / 100, 2);
    v_amount := CASE WHEN v_mode = 'sale' THEN v_net + v_vat ELSE v_cost + v_vat END;
    IF v_amount <= 0 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır'; END IF;
  END IF;

  -- The journal lines. Founder accounts carry the founder (partner_id); cash carries its account.
  v_lines := CASE v_kind
    WHEN 'capital_register' THEN jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_capital_unpaid'), 'debit', v_amount, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_capital'), 'debit', 0, 'credit', v_amount, 'partner_id', v_owner, 'line_memo', v_desc))
    WHEN 'loan_in' THEN jsonb_build_array(
      jsonb_build_object('coa_code', v_cash, 'debit', v_amount, 'credit', 0, 'account_id', v_account, 'line_memo', v_desc),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_loan'), 'debit', 0, 'credit', v_amount, 'partner_id', v_owner, 'line_memo', v_desc))
    WHEN 'loan_repay' THEN jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_loan'), 'debit', v_amount, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc),
      jsonb_build_object('coa_code', v_cash, 'debit', 0, 'credit', v_amount, 'account_id', v_account, 'line_memo', v_desc))
    WHEN 'loan_out' THEN jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role('loan_to_owner'), 'debit', v_amount, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc),
      jsonb_build_object('coa_code', v_cash, 'debit', 0, 'credit', v_amount, 'account_id', v_account, 'line_memo', v_desc))
    WHEN 'loan_out_return' THEN jsonb_build_array(
      jsonb_build_object('coa_code', v_cash, 'debit', v_amount, 'credit', 0, 'account_id', v_account, 'line_memo', v_desc),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('loan_to_owner'), 'debit', 0, 'credit', v_amount, 'partner_id', v_owner, 'line_memo', v_desc))
    WHEN 'dividend_declare' THEN jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role('retained_earnings_prior'), 'debit', v_amount, 'credit', 0, 'line_memo', v_desc),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('dividends_payable'), 'debit', 0, 'credit', v_amount, 'partner_id', v_owner, 'line_memo', v_desc))
    WHEN 'dividend_pay' THEN jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role('dividends_payable'), 'debit', v_amount, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc),
      jsonb_build_object('coa_code', v_cash, 'debit', 0, 'credit', v_amount, 'account_id', v_account, 'line_memo', v_desc))
    WHEN 'offset' THEN jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role(v_to), 'debit', v_amount, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc),
      jsonb_build_object('coa_code', public.gl_account_code_for_role(v_from), 'debit', 0, 'credit', v_amount, 'partner_id', v_owner, 'line_memo', v_desc))
    ELSE '[]'::jsonb END;

  IF v_kind = 'capital_in' THEN
    -- Registered capital not yet paid is paid first (302), the rest is new capital (301).
    v_part := LEAST(v_amount, GREATEST(public._founder_gl_net(v_owner, 'owner_capital_unpaid'), 0));
    v_lines := jsonb_build_array(jsonb_build_object('coa_code', v_cash, 'debit', v_amount, 'credit', 0, 'account_id', v_account, 'line_memo', v_desc));
    IF v_part > 0 THEN
      v_lines := v_lines || jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_capital_unpaid'), 'debit', 0, 'credit', v_part, 'partner_id', v_owner, 'line_memo', v_desc);
    END IF;
    IF v_amount - v_part > 0 THEN
      v_lines := v_lines || jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_capital'), 'debit', 0, 'credit', v_amount - v_part, 'partner_id', v_owner, 'line_memo', v_desc);
    END IF;
    v_settled := v_part;
  ELSIF v_kind = 'drawing' THEN
    -- What the company owes the founder is taken first (504), the rest is a drawing (217).
    v_part := LEAST(v_amount, GREATEST(-public._founder_gl_net(v_owner, 'owner_loan'), 0));
    v_lines := '[]'::jsonb;
    IF v_part > 0 THEN
      v_lines := v_lines || jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_loan'), 'debit', v_part, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc);
    END IF;
    IF v_amount - v_part > 0 THEN
      v_lines := v_lines || jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_drawings'), 'debit', v_amount - v_part, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc);
    END IF;
    v_lines := v_lines || jsonb_build_object('coa_code', v_cash, 'debit', 0, 'credit', v_amount, 'account_id', v_account, 'line_memo', v_desc);
    v_settled := v_part;
  ELSIF v_kind = 'product_withdrawal' AND v_mode = 'sale' THEN
    v_lines := jsonb_build_array(
      jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_receivable'), 'debit', v_amount, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc),
      jsonb_build_object('coa_code', public.gl_account_code_for_role('sales_revenue'), 'debit', 0, 'credit', v_net, 'line_memo', v_desc));
    IF v_vat > 0 THEN
      v_lines := v_lines || jsonb_build_object('coa_code', public.gl_account_code_for_role('vat_output'), 'debit', 0, 'credit', v_vat, 'line_memo', v_desc || ' — ƏDV');
    END IF;
    IF v_cost > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('coa_code', public.gl_account_code_for_role('cogs'), 'debit', v_cost, 'credit', 0, 'line_memo', v_desc || ' — maya dəyəri')
        || jsonb_build_object('coa_code', public.gl_account_code_for_role('inventory_goods'), 'debit', 0, 'credit', v_cost, 'line_memo', v_desc || ' — anbar');
    END IF;
    -- Settlement: against the founder's loan or unpaid dividends, only up to what the company owes.
    IF v_settle IN ('loan', 'dividend') THEN
      v_part := LEAST(v_amount, GREATEST(-public._founder_gl_net(v_owner, CASE v_settle WHEN 'loan' THEN 'owner_loan' ELSE 'dividends_payable' END), 0));
      IF v_part > 0 THEN
        v_lines := v_lines
          || jsonb_build_object('coa_code', public.gl_account_code_for_role(CASE v_settle WHEN 'loan' THEN 'owner_loan' ELSE 'dividends_payable' END),
                                'debit', v_part, 'credit', 0, 'partner_id', v_owner, 'line_memo', v_desc || ' — əvəzləşdirmə')
          || jsonb_build_object('coa_code', public.gl_account_code_for_role('owner_receivable'), 'debit', 0, 'credit', v_part, 'partner_id', v_owner, 'line_memo', v_desc || ' — əvəzləşdirmə');
      END IF;
    END IF;
    v_settled := v_part;
  ELSIF v_kind = 'product_withdrawal' THEN
    -- Free: the goods are an expense at cost; VAT is due on the market value entered as the price.
    IF v_cost > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('coa_code', public.gl_account_code_for_role('other_expense'), 'debit', v_cost, 'credit', 0, 'line_memo', v_desc)
        || jsonb_build_object('coa_code', public.gl_account_code_for_role('inventory_goods'), 'debit', 0, 'credit', v_cost, 'line_memo', v_desc || ' — anbar');
    END IF;
    IF v_vat > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('coa_code', public.gl_account_code_for_role('other_expense'), 'debit', v_vat, 'credit', 0, 'line_memo', v_desc || ' — ƏDV')
        || jsonb_build_object('coa_code', public.gl_account_code_for_role('vat_output'), 'debit', 0, 'credit', v_vat, 'line_memo', v_desc || ' — ƏDV');
    END IF;
  END IF;

  IF v_cash_op THEN
    INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
    VALUES (v_account, CASE WHEN v_out THEN 'Məxaric' ELSE 'Mədaxil' END, v_amount, v_cat, v_notes, v_desc, 'TRANSFER',
            'owner_transaction', v_id, 'owner_transaction', v_id, auth.uid())
    RETURNING id INTO v_tx;
    UPDATE public.accounts SET balance = COALESCE(balance, 0) + CASE WHEN v_out THEN -v_amount ELSE v_amount END WHERE id = v_account;
  END IF;

  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'owner_transaction',
    'source_id', v_id,
    'idempotency_key', 'owner_transaction:' || v_id::text,
    'memo', v_desc,
    'lines', v_lines
  ));
  IF v_tx IS NOT NULL THEN
    UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = v_tx;
  END IF;
  UPDATE public.owner_transactions
     SET amount = v_amount, tx_id = v_tx, journal_entry_id = v_journal, settled_amount = v_settled
   WHERE id = v_id;
  PERFORM set_config('app.owner_tx_write', '', true);

  RETURN jsonb_build_object('success', true, 'id', v_id, 'doc_no', v_no, 'tx_id', v_tx, 'journal_entry_id', v_journal,
                            'amount', v_amount, 'settled', v_settled);
END;
$$;
REVOKE ALL ON FUNCTION public._post_owner_transaction_1c(JSONB) FROM PUBLIC, anon, authenticated;

-- ─── 6. Cancel the 1C way ───────────────────────────────────────────────────
-- Reverses the journal, the cash row and (goods) the stock, the lots and the FIFO layers. A cancel that
-- would leave a founder balance on the wrong side (a repaid loan, a paid dividend, an offset made later)
-- is refused: cancel the later operation first.
CREATE OR REPLACE FUNCTION public._cancel_owner_transaction_1c(p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_o       public.owner_transactions%ROWTYPE;
  v_row     public.transactions%ROWTYPE;
  v_balance NUMERIC;
  v_today   DATE := public.document_today();
  v_journal UUID;
  v_in      BOOLEAN;
  v_line    RECORD;
  v_key     TEXT;
  v_role    TEXT;
  v_net     NUMERIC;
BEGIN
  SELECT * INTO v_o FROM public.owner_transactions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Əməliyyat tapılmadı'; END IF;
  IF v_o.status <> 'posted' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Əməliyyat artıq ləğv edilib'; END IF;

  PERFORM public.use_document_date(v_today);
  PERFORM 1 FROM public.partners WHERE id = v_o.owner_id FOR UPDATE;
  v_in := v_o.kind IN ('capital_in', 'loan_in', 'loan_out_return');
  IF v_o.account_id IS NOT NULL THEN
    SELECT balance INTO v_balance FROM public.accounts WHERE id = v_o.account_id FOR UPDATE;
    IF v_in AND COALESCE(v_balance, 0) + 0.0001 < v_o.amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bu pul artıq hesabdan xərclənib; əməliyyat ləğv edilə bilməz';
    END IF;
  END IF;

  PERFORM set_config('app.owner_tx_write', 'on', true);
  IF v_o.tx_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public.transactions WHERE id = v_o.tx_id;
    IF FOUND THEN
      INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
      VALUES (v_row.account_id, CASE WHEN v_row.type = 'Mədaxil' THEN 'Məxaric' ELSE 'Mədaxil' END, v_row.amount, v_row.category,
              p_reason, 'Ləğv: ' || COALESCE(v_row.description, v_o.doc_no), v_row.unified_type, 'storno', v_row.id, 'owner_transaction', v_o.id, auth.uid());
    END IF;
    UPDATE public.accounts SET balance = COALESCE(balance, 0) + CASE WHEN v_in THEN -v_o.amount ELSE v_o.amount END WHERE id = v_o.account_id;
  END IF;

  IF v_o.kind = 'product_withdrawal' THEN
    -- Goods back into their warehouse, onto the lots they left, and back into their FIFO layers.
    -- (each stock row it wrote: a kit's components included).
    FOR v_line IN
      SELECT m.product_id, m.warehouse_id, m.quantity, m.unit, m.source_line_id, p.name AS product_name
      FROM public.stock_movements m JOIN public.products p ON p.id = m.product_id
      WHERE m.reference_type = 'owner_withdrawal' AND m.reference_id = v_o.id AND m.movement_type = 'out'
      ORDER BY m.created_at, m.id
    LOOP
      v_key := v_line.product_id::text || ':' || COALESCE(v_line.warehouse_id::text, '');
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'owner_transaction', 'doc_id', v_o.id, 'doc_line_id', v_line.source_line_id, 'doc_no', v_o.doc_no,
        'product_id', v_line.product_id, 'mode', 'reverse',
        'counterparty_type', 'partner', 'counterparty_id', v_o.owner_id,
        'reverse_of', jsonb_build_object('doc_type', 'owner_transaction', 'doc_id', v_o.id, 'doc_line_id', v_line.source_line_id)));
      PERFORM public.stock_move_key(v_key, v_line.quantity, false);
      PERFORM public.lot_ctx_end();
      INSERT INTO public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, source_line_id, description, created_by)
      VALUES (v_line.product_id, v_line.warehouse_id, 'in', v_line.quantity, v_line.unit, 'owner_withdrawal_void', v_o.id, v_line.source_line_id,
              format('Ləğv: %s — %s', v_o.doc_no, COALESCE(v_line.product_name, '')), auth.uid());
    END LOOP;
    UPDATE public.inventory_batches b
       SET remaining_qty = b.remaining_qty + c.qty
      FROM (SELECT batch_id, SUM(quantity) AS qty FROM public.inventory_batch_consumptions
             WHERE source_type = 'owner_transaction' AND source_id = v_o.id AND batch_id IS NOT NULL GROUP BY batch_id) c
     WHERE b.id = c.batch_id;
    DELETE FROM public.inventory_batch_consumptions WHERE source_type = 'owner_transaction' AND source_id = v_o.id;
  END IF;

  IF v_o.journal_entry_id IS NOT NULL THEN
    v_journal := public.reverse_journal_entry(v_o.journal_entry_id, 'Təsisçi əməliyyatı ləğv edildi: ' || p_reason, v_today);
  END IF;

  -- No founder balance may end on the wrong side.
  FOREACH v_role IN ARRAY ARRAY['owner_capital_unpaid', 'loan_to_owner', 'owner_receivable', 'owner_drawings'] LOOP
    IF EXISTS (SELECT 1 FROM public.gl_account_roles WHERE role_key = v_role) THEN
      v_net := public._founder_gl_net(v_o.owner_id, v_role);
      IF v_net < -0.005 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bu əməliyyatdan sonra edilən ödəniş və ya əvəzləşdirmə var; əvvəlcə onları ləğv edin';
      END IF;
    END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['owner_loan', 'dividends_payable'] LOOP
    IF EXISTS (SELECT 1 FROM public.gl_account_roles WHERE role_key = v_role) THEN
      v_net := public._founder_gl_net(v_o.owner_id, v_role);
      IF v_net > 0.005 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bu əməliyyatdan sonra edilən ödəniş və ya əvəzləşdirmə var; əvvəlcə onları ləğv edin';
      END IF;
    END IF;
  END LOOP;

  UPDATE public.owner_transactions
     SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = p_reason, cancel_journal_entry_id = v_journal
   WHERE id = v_o.id;
  PERFORM set_config('app.owner_tx_write', '', true);
  RETURN jsonb_build_object('success', true, 'id', v_o.id);
END;
$$;
REVOKE ALL ON FUNCTION public._cancel_owner_transaction_1c(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ─── 7. post_owner_transaction / cancel_owner_transaction ───────────────────
-- The latest bodies (COA-2 / OWN-1), unchanged but for one branch to the 1C functions.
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
  -- COA-5: the server sends model = '1c' when FOUNDER_1C is on.
  IF COALESCE(p_payload ->> 'model', '') = '1c' THEN
    RETURN public._post_owner_transaction_1c(p_payload);
  END IF;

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

$function$;

CREATE OR REPLACE FUNCTION public.cancel_owner_transaction(p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_reason  TEXT := NULLIF(btrim(p_reason), '');

  v_o       public.owner_transactions%ROWTYPE;

  v_row     public.transactions%ROWTYPE;

  v_balance NUMERIC;

  v_today   DATE := public.document_today();

  v_journal UUID;

  v_in      BOOLEAN;

BEGIN

  IF NOT public.require_permission('can_manage_finance') THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bu əməliyyat üçün icazəniz yoxdur';

  END IF;

  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ləğv etmə səbəbini yazın';

  END IF;

  SELECT * INTO v_o FROM public.owner_transactions WHERE id = p_id FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Əməliyyat tapılmadı'; END IF;

  IF v_o.status <> 'posted' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Əməliyyat artıq ləğv edilib'; END IF;
  -- COA-5: operations posted the 1C way are cancelled the 1C way; older rows as before.
  IF v_o.model = '1c' THEN
    RETURN public._cancel_owner_transaction_1c(v_o.id, v_reason);
  END IF;



  PERFORM public.use_document_date(v_today);

  PERFORM 1 FROM public.partners WHERE id = v_o.owner_id FOR UPDATE;

  SELECT balance INTO v_balance FROM public.accounts WHERE id = v_o.account_id FOR UPDATE;

  v_in := v_o.kind IN ('capital_in', 'loan_in');

  IF v_in AND COALESCE(v_balance, 0) + 0.0001 < v_o.amount THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bu pul artıq hesabdan xərclənib; əməliyyat ləğv edilə bilməz';

  END IF;

  -- A loan whose repayments already exceed the rest cannot be cancelled first.

  IF v_o.kind = 'loan_in' AND public._owner_loan_outstanding(v_o.owner_id) + 0.0001 < v_o.amount THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bu borcun bir hissəsi artıq qaytarılıb; əvvəlcə qaytarmaları ləğv edin';

  END IF;



  PERFORM set_config('app.owner_tx_write', 'on', true);

  SELECT * INTO v_row FROM public.transactions WHERE id = v_o.tx_id;

  IF FOUND THEN

    INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)

    VALUES (v_row.account_id, CASE WHEN v_row.type = 'Mədaxil' THEN 'Məxaric' ELSE 'Mədaxil' END, v_row.amount, v_row.category,

            v_reason, 'Ləğv: ' || COALESCE(v_row.description, v_o.doc_no), v_row.unified_type, 'storno', v_row.id, 'owner_transaction', v_o.id, auth.uid());

  END IF;

  UPDATE public.accounts SET balance = COALESCE(balance, 0) + CASE WHEN v_in THEN -v_o.amount ELSE v_o.amount END WHERE id = v_o.account_id;

  IF v_o.journal_entry_id IS NOT NULL THEN

    v_journal := public.reverse_journal_entry(v_o.journal_entry_id, 'Təsisçi əməliyyatı ləğv edildi: ' || v_reason, v_today);

  END IF;

  UPDATE public.owner_transactions

  SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = v_reason, cancel_journal_entry_id = v_journal

  WHERE id = v_o.id;

  PERFORM set_config('app.owner_tx_write', '', true);

  RETURN jsonb_build_object('success', true, 'id', v_o.id);

END;

$function$;

-- ─── 8. Founder balances from the ledger ────────────────────────────────────
-- Per founder (a partner with an operation, or with lines on a founder account):
--   capital: registered (301, credit) and unpaid (302, debit);
--   the company owes the founder: loan (504) + dividends (534);
--   the founder owes the company: drawings (217) + loan given (233) + goods (211.02);
--   net = owes founder - founder owes.
-- A missing role counts as 0 here (the page still opens); postings raise gl_role_missing.
CREATE OR REPLACE FUNCTION public.founder_balances()
RETURNS TABLE (owner_id UUID, owner_name TEXT, capital_registered NUMERIC, capital_unpaid NUMERIC,
               loan_payable NUMERIC, dividends_payable NUMERIC, drawings NUMERIC, loan_receivable NUMERIC, goods_receivable NUMERIC,
               company_owes NUMERIC, founder_owes NUMERIC, net NUMERIC, last_date DATE)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.require_permission('can_view_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Maliyyə məlumatlarına baxmaq icazəniz yoxdur';
  END IF;
  RETURN QUERY
  WITH roles AS (
    SELECT r.role_key, r.coa_id FROM public.gl_account_roles r
    WHERE r.role_key IN ('owner_capital', 'owner_capital_unpaid', 'owner_loan', 'dividends_payable', 'owner_drawings', 'loan_to_owner', 'owner_receivable')
  ),
  lines AS (
    SELECT COALESCE(l.partner_id, o.owner_id) AS founder, ro.role_key, l.debit - l.credit AS dc
    FROM public.journal_entry_lines l
    JOIN roles ro ON ro.coa_id = l.coa_id
    JOIN public.journal_entries e ON e.id = l.journal_entry_id
    LEFT JOIN public.owner_transactions o ON e.source_type = 'owner_transaction' AND o.id = e.source_id
    WHERE l.account_id IS NULL AND COALESCE(l.partner_id, o.owner_id) IS NOT NULL
  ),
  founders AS (
    SELECT DISTINCT t.owner_id AS founder FROM public.owner_transactions t
    UNION
    SELECT DISTINCT founder FROM lines
  ),
  sums AS (
    SELECT f.founder,
           round(-COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'owner_capital'), 0), 2) AS cap,
           round(COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'owner_capital_unpaid'), 0), 2) AS unpaid,
           round(-COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'owner_loan'), 0), 2) AS loan,
           round(-COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'dividends_payable'), 0), 2) AS div,
           round(COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'owner_drawings'), 0), 2) AS draw,
           round(COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'loan_to_owner'), 0), 2) AS lent,
           round(COALESCE(SUM(li.dc) FILTER (WHERE li.role_key = 'owner_receivable'), 0), 2) AS goods
    FROM founders f
    LEFT JOIN lines li ON li.founder = f.founder
    GROUP BY f.founder
  )
  SELECT s.founder,
         COALESCE(NULLIF(btrim(p.full_name), ''), NULLIF(btrim(p.company_name), ''), p.name)::text,
         s.cap, s.unpaid, s.loan, s.div, s.draw, s.lent, s.goods,
         s.loan + s.div,
         s.draw + s.lent + s.goods,
         (s.loan + s.div) - (s.draw + s.lent + s.goods),
         (SELECT MAX(t.doc_date) FROM public.owner_transactions t WHERE t.owner_id = s.founder AND t.status = 'posted')
  FROM sums s
  JOIN public.partners p ON p.id = s.founder
  ORDER BY 2;
END;
$$;
REVOKE ALL ON FUNCTION public.founder_balances() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.founder_balances() TO authenticated, service_role;

-- Dt / Kt codes of each operation's journal (the operations grid).
CREATE OR REPLACE FUNCTION public.owner_transaction_codes()
RETURNS TABLE (id UUID, debit_codes TEXT, credit_codes TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.require_permission('can_view_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Maliyyə məlumatlarına baxmaq icazəniz yoxdur';
  END IF;
  RETURN QUERY
  SELECT o.id,
         string_agg(DISTINCT c.code, ', ' ORDER BY c.code) FILTER (WHERE l.debit > 0),
         string_agg(DISTINCT c.code, ', ' ORDER BY c.code) FILTER (WHERE l.credit > 0)
  FROM public.owner_transactions o
  JOIN public.journal_entry_lines l ON l.journal_entry_id = o.journal_entry_id
  JOIN public.chart_of_accounts c ON c.id = l.coa_id
  GROUP BY o.id;
END;
$$;
REVOKE ALL ON FUNCTION public.owner_transaction_codes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_transaction_codes() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
