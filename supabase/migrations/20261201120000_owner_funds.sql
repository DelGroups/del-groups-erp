-- ============================================================================
-- OWN-1: money between the company and its owners / founders.
--
-- Four operations, each one cash row (Mədaxil / Məxaric, unified_type TRANSFER: not income, not expense)
-- and one balanced journal entry, in one database transaction:
--   capital_in   the owner puts money in as capital (no repayment)   Dr cash   / Cr 3000 Nizamnamə kapitalı
--   loan_in      the owner lends money to the company (repaid later) Dr cash   / Cr 2500 Təsisçilərə borclar
--   loan_repay   the company repays the owner's loan                 Dr 2500   / Cr cash
--   drawing      the owner takes money out for himself               Dr 3100 Təsisçinin götürmələri / Cr cash
-- A loan repayment cannot exceed what the company still owes that owner; money out cannot exceed the
-- account's balance. Cancel writes a storno row and reverses the journal; nothing is deleted.
--
-- The owner is a partner record (partners: a person or company, neither customer nor supplier is needed).
-- Behind the app flag OWNER_FUNDS; only can_manage_finance posts or cancels. Safe to re-run.
-- ============================================================================

-- Ledger accounts (kept if they already exist).
INSERT INTO public.chart_of_accounts (code, name, account_type, is_active) VALUES
  ('2500', 'Təsisçilərə borclar (təsisçi borcu)', 'liability', true),
  ('3000', 'Nizamnamə kapitalı', 'equity', true),
  ('3100', 'Təsisçinin götürmələri', 'equity', true)
ON CONFLICT (code) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS public.owner_transaction_no_seq;
REVOKE ALL ON SEQUENCE public.owner_transaction_no_seq FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.owner_transactions (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no                  TEXT NOT NULL UNIQUE,
  kind                    TEXT NOT NULL,
  owner_id                UUID NOT NULL REFERENCES public.partners (id),
  account_id              UUID NOT NULL REFERENCES public.accounts (id),
  amount                  NUMERIC(14,2) NOT NULL,
  doc_date                DATE NOT NULL,
  notes                   TEXT,
  status                  TEXT NOT NULL DEFAULT 'posted',
  tx_id                   UUID,
  journal_entry_id        UUID,
  idempotency_key         TEXT UNIQUE,
  created_by              UUID DEFAULT auth.uid(),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at            TIMESTAMPTZ,
  cancelled_by            UUID,
  cancel_reason           TEXT,
  cancel_journal_entry_id UUID,
  CONSTRAINT owner_transactions_kind_check CHECK (kind IN ('capital_in', 'loan_in', 'loan_repay', 'drawing')),
  CONSTRAINT owner_transactions_amount_positive CHECK (amount > 0),
  CONSTRAINT owner_transactions_status_check CHECK (status IN ('posted', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_owner_transactions_owner ON public.owner_transactions (owner_id, doc_date DESC);
CREATE INDEX IF NOT EXISTS idx_owner_transactions_date ON public.owner_transactions (doc_date DESC);

ALTER TABLE public.owner_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_transactions_select ON public.owner_transactions;
CREATE POLICY owner_transactions_select ON public.owner_transactions FOR SELECT TO authenticated
  USING (public.require_permission('can_view_finance'));
REVOKE ALL ON public.owner_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.owner_transactions TO authenticated;
GRANT ALL ON public.owner_transactions TO service_role;

-- What the company still owes an owner (posted loans minus posted repayments).
CREATE OR REPLACE FUNCTION public._owner_loan_outstanding(p_owner UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(CASE WHEN kind = 'loan_in' THEN amount WHEN kind = 'loan_repay' THEN -amount ELSE 0 END), 0)
  FROM public.owner_transactions WHERE owner_id = p_owner AND status = 'posted';
$$;
REVOKE ALL ON FUNCTION public._owner_loan_outstanding(UUID) FROM PUBLIC, anon, authenticated;

-- The cash rows of these operations are changed only by these functions (cancel = storno).
CREATE OR REPLACE FUNCTION public._owner_tx_row_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('app.owner_tx_write', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.source_type = 'owner_transaction' THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Təsisçi əməliyyatının sətri silinə bilməz. Əməliyyatı ləğv edin.';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.source_type = 'owner_transaction'
     AND (NEW.amount IS DISTINCT FROM OLD.amount OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.type IS DISTINCT FROM OLD.type
          OR NEW.source_type IS DISTINCT FROM OLD.source_type OR NEW.source_id IS DISTINCT FROM OLD.source_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Təsisçi əməliyyatının sətri dəyişdirilə bilməz. Əməliyyatı ləğv edin.';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_owner_tx_row_guard ON public.transactions;
CREATE TRIGGER trg_owner_tx_row_guard BEFORE UPDATE OR DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public._owner_tx_row_guard();

-- ─── Post ───────────────────────────────────────────────────────────────────
-- p_payload: {kind, owner_id, account_id, amount, doc_date?, notes?, idempotency_key?}
CREATE OR REPLACE FUNCTION public.post_owner_transaction(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

  v_counter := CASE v_kind WHEN 'capital_in' THEN '3000' WHEN 'loan_in' THEN '2500' WHEN 'loan_repay' THEN '2500' ELSE '3100' END;
  v_cat := CASE v_kind WHEN 'capital_in' THEN 'Təsisçi kapitalı' WHEN 'loan_in' THEN 'Təsisçidən borc' WHEN 'loan_repay' THEN 'Təsisçiyə borcun qaytarılması' ELSE 'Təsisçinin götürməsi' END;
  v_cash := COALESCE(public.gl_coa_for_cash_account(v_account, NULL), '1100');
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
$$;

-- ─── Cancel ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cancel_owner_transaction(p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;

-- ─── Balances per owner ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.owner_fund_balances()
RETURNS TABLE (owner_id UUID, owner_name TEXT, capital NUMERIC, loans_in NUMERIC, loans_repaid NUMERIC, loan_outstanding NUMERIC, drawings NUMERIC, last_date DATE)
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
  SELECT o.owner_id,
         COALESCE(NULLIF(btrim(p.full_name), ''), NULLIF(btrim(p.company_name), ''), p.name)::text,
         COALESCE(SUM(o.amount) FILTER (WHERE o.kind = 'capital_in'), 0),
         COALESCE(SUM(o.amount) FILTER (WHERE o.kind = 'loan_in'), 0),
         COALESCE(SUM(o.amount) FILTER (WHERE o.kind = 'loan_repay'), 0),
         COALESCE(SUM(o.amount) FILTER (WHERE o.kind = 'loan_in'), 0) - COALESCE(SUM(o.amount) FILTER (WHERE o.kind = 'loan_repay'), 0),
         COALESCE(SUM(o.amount) FILTER (WHERE o.kind = 'drawing'), 0),
         MAX(o.doc_date)
  FROM public.owner_transactions o
  JOIN public.partners p ON p.id = o.owner_id
  WHERE o.status = 'posted'
  GROUP BY o.owner_id, p.full_name, p.company_name, p.name
  ORDER BY 2;
END;
$$;

REVOKE ALL ON FUNCTION public.post_owner_transaction(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_owner_transaction(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.owner_fund_balances() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_owner_transaction(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_owner_transaction(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.owner_fund_balances() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
