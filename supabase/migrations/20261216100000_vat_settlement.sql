-- ============================================================================
-- VAT-2: VAT settlement — monthly input VAT offset and VAT paid to the budget from the ƏDV deposit account.
-- Needs 20261213100000_vat_gl_split.sql (VAT-1). Works only while vat_gl_enabled() is true. Safe to re-run.
--
--   offset      Dt vat_output 521.01 / Kt vat_input 241.01
--               at most the month's open payable and its open receivable (default: the smaller of the two)
--   pay_budget  Dt vat_output 521.01 / Kt the deposit account's own 223 sub-account (gl_coa_for_cash_account)
--               at most the month's open payable and the deposit account's balance; the account must be an
--               ƏDV deposit account (accounts.is_vat_account); one cash row (Məxaric) leaves it
--   refund      not in this migration (later)
--
-- No vat_deposit role: every payment names its deposit account, and the account already carries its own
-- 223 sub-account (COA-3), so the credit line takes that code. A role would only duplicate it.
--
-- A month's figures come from the ledger (vat_month_summary):
--   output VAT   net credit of 521.01 in the month, every source but these settlements
--   input VAT    net debit of 241.01 in the month, every source but these settlements
--   offsets / paid to budget   settlement journals (and their storno) of that period month
--   open payable = output − offsets − paid; open receivable = input − offsets
-- Summed over all months they equal the 521.01 credit balance and the 241.01 debit balance.
--
-- Every write: SECURITY DEFINER, admin or can_manage_finance, closed periods refused, no future date,
-- idempotent (idempotency_key), one audit_logs row. Cancel reverses the journal (and the cash row).
-- ============================================================================

-- ─── 1. Table ───────────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS public.vat_settlement_no_seq;
REVOKE ALL ON SEQUENCE public.vat_settlement_no_seq FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.vat_settlements (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no                  TEXT NOT NULL UNIQUE,
  kind                    TEXT NOT NULL,
  period_month            DATE NOT NULL,
  doc_date                DATE NOT NULL,
  amount                  NUMERIC(14,2) NOT NULL,
  account_id              UUID REFERENCES public.accounts (id),
  notes                   TEXT,
  status                  TEXT NOT NULL DEFAULT 'posted',
  journal_entry_id        UUID,
  tx_id                   UUID,
  idempotency_key         TEXT UNIQUE,
  created_by              UUID DEFAULT auth.uid(),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at            TIMESTAMPTZ,
  cancelled_by            UUID,
  cancel_reason           TEXT,
  cancel_journal_entry_id UUID,
  CONSTRAINT vat_settlements_kind_check CHECK (kind IN ('offset', 'pay_budget')),
  CONSTRAINT vat_settlements_month_check CHECK (period_month = date_trunc('month', period_month)::date),
  CONSTRAINT vat_settlements_amount_positive CHECK (amount > 0),
  CONSTRAINT vat_settlements_status_check CHECK (status IN ('posted', 'cancelled')),
  CONSTRAINT vat_settlements_account_check CHECK ((kind = 'pay_budget') = (account_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_vat_settlements_month ON public.vat_settlements (period_month DESC, doc_date DESC);

ALTER TABLE public.vat_settlements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vat_settlements_select ON public.vat_settlements;
CREATE POLICY vat_settlements_select ON public.vat_settlements FOR SELECT TO authenticated
  USING (public.require_permission('can_view_finance'));
REVOKE ALL ON public.vat_settlements FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vat_settlements TO authenticated;
GRANT ALL ON public.vat_settlements TO service_role;

-- The cash rows of VAT payments change only through these functions (cancel = storno).
CREATE OR REPLACE FUNCTION public._vat_settlement_row_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('app.vat_settlement_write', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.source_type = 'vat_settlement' THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'vat_row_locked: ƏDV ödənişinin sətri silinə bilməz. Əməliyyatı ləğv edin.';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.source_type = 'vat_settlement'
     AND (NEW.amount IS DISTINCT FROM OLD.amount OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.type IS DISTINCT FROM OLD.type
          OR NEW.source_type IS DISTINCT FROM OLD.source_type OR NEW.source_id IS DISTINCT FROM OLD.source_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'vat_row_locked: ƏDV ödənişinin sətri dəyişdirilə bilməz. Əməliyyatı ləğv edin.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_settlement_row_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_vat_settlement_row_guard ON public.transactions;
CREATE TRIGGER trg_vat_settlement_row_guard BEFORE UPDATE OR DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public._vat_settlement_row_guard();

-- ─── 2. Guards ──────────────────────────────────────────────────────────────
-- An admin or can_manage_finance (service role and SQL run by the owner pass), and the VAT split on.
CREATE OR REPLACE FUNCTION public._vat_settlement_check()
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    PERFORM public._require_any_permission(ARRAY['can_manage_finance']);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'vat_forbidden: ƏDV hesablaşmasını yalnız administrator və ya maliyyə meneceri apara bilər.';
  END;
  IF NOT public.vat_gl_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_gl_disabled: ƏDV-nin baş kitabda ayrılması (vat_gl_enabled) söndürülüb.';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_settlement_check() FROM PUBLIC, anon, authenticated;

-- ─── 3. Months from the ledger ──────────────────────────────────────────────
-- Months between p_from and p_to (either may be NULL = open) with any 521.01 / 241.01 line.
CREATE OR REPLACE FUNCTION public._vat_month_rows(p_from DATE, p_to DATE)
RETURNS TABLE (month DATE, output_vat NUMERIC, input_vat NUMERIC, offsets NUMERIC, paid_to_budget NUMERIC,
               open_payable NUMERIC, open_receivable NUMERIC)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_out UUID := public.resolve_coa_id(public.gl_account_code_for_role('vat_output'));
  v_in  UUID := public.resolve_coa_id(public.gl_account_code_for_role('vat_input'));
  v_from DATE := date_trunc('month', p_from)::date;
  v_to   DATE := date_trunc('month', p_to)::date;
BEGIN
  RETURN QUERY
  WITH gl AS (
    SELECT CASE WHEN s.id IS NOT NULL THEN s.period_month ELSE date_trunc('month', e.entry_date)::date END AS m,
           s.kind,
           l.coa_id,
           COALESCE(l.debit, 0) AS dr,
           COALESCE(l.credit, 0) AS cr
    FROM public.journal_entry_lines l
    JOIN public.journal_entries e ON e.id = l.journal_entry_id
    LEFT JOIN public.vat_settlements s ON e.source_type = 'vat_settlement' AND s.id = e.source_id
    WHERE l.coa_id IN (v_out, v_in)
  ),
  agg AS (
    SELECT gl.m,
           ROUND(COALESCE(SUM(gl.cr - gl.dr) FILTER (WHERE gl.coa_id = v_out AND gl.kind IS NULL), 0), 2) AS o,
           ROUND(COALESCE(SUM(gl.dr - gl.cr) FILTER (WHERE gl.coa_id = v_in AND gl.kind IS NULL), 0), 2) AS i,
           ROUND(COALESCE(SUM(gl.dr - gl.cr) FILTER (WHERE gl.coa_id = v_out AND gl.kind = 'offset'), 0), 2) AS off_out,
           ROUND(COALESCE(SUM(gl.cr - gl.dr) FILTER (WHERE gl.coa_id = v_in AND gl.kind = 'offset'), 0), 2) AS off_in,
           ROUND(COALESCE(SUM(gl.dr - gl.cr) FILTER (WHERE gl.coa_id = v_out AND gl.kind = 'pay_budget'), 0), 2) AS paid
    FROM gl
    WHERE gl.m IS NOT NULL
      AND (v_from IS NULL OR gl.m >= v_from)
      AND (v_to IS NULL OR gl.m <= v_to)
    GROUP BY gl.m
  )
  SELECT agg.m, agg.o, agg.i, agg.off_out, agg.paid, agg.o - agg.off_out - agg.paid, agg.i - agg.off_in
  FROM agg
  ORDER BY agg.m;
END;
$$;
REVOKE ALL ON FUNCTION public._vat_month_rows(DATE, DATE) FROM PUBLIC, anon, authenticated;

-- ─── 4. Month summary (grid) ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.vat_month_summary(p_from DATE DEFAULT NULL, p_to DATE DEFAULT NULL)
RETURNS TABLE (month DATE, output_vat NUMERIC, input_vat NUMERIC, offsets NUMERIC, paid_to_budget NUMERIC,
               open_payable NUMERIC, open_receivable NUMERIC)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public._vat_settlement_check();
  RETURN QUERY SELECT * FROM public._vat_month_rows(p_from, p_to);
END;
$$;
REVOKE ALL ON FUNCTION public.vat_month_summary(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_month_summary(DATE, DATE) TO authenticated, service_role;

-- ─── 5. Preview of one month ────────────────────────────────────────────────
-- The month's figures, the default offset, the GL codes and the ƏDV deposit accounts with their balance
-- and 223 sub-account. The page builds the journal preview from this (src/lib/finance/vatSettlement.ts).
CREATE OR REPLACE FUNCTION public.vat_settlement_preview(p_month DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month DATE := date_trunc('month', p_month)::date;
  v_row   RECORD;
  v_out   NUMERIC := 0;
  v_in    NUMERIC := 0;
  v_off   NUMERIC := 0;
  v_paid  NUMERIC := 0;
  v_pay   NUMERIC := 0;
  v_rec   NUMERIC := 0;
BEGIN
  PERFORM public._vat_settlement_check();
  IF v_month IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_month_required: Dövrü (ayı) seçin.';
  END IF;
  SELECT * INTO v_row FROM public._vat_month_rows(v_month, v_month);
  IF FOUND THEN
    v_out := v_row.output_vat; v_in := v_row.input_vat; v_off := v_row.offsets; v_paid := v_row.paid_to_budget;
    v_pay := v_row.open_payable; v_rec := v_row.open_receivable;
  END IF;
  RETURN jsonb_build_object(
    'month', v_month,
    'output_vat', v_out,
    'input_vat', v_in,
    'offsets', v_off,
    'paid_to_budget', v_paid,
    'open_payable', v_pay,
    'open_receivable', v_rec,
    'offset_default', GREATEST(LEAST(v_pay, v_rec), 0),
    'vat_output_code', public.gl_account_code_for_role('vat_output'),
    'vat_input_code', public.gl_account_code_for_role('vat_input'),
    'deposit_accounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', a.id, 'name', a.name, 'balance', ROUND(COALESCE(a.balance, 0), 2),
               'coa_code', public.gl_coa_for_cash_account(a.id, NULL)) ORDER BY a.name)
      FROM public.accounts a
      WHERE COALESCE(a.is_vat_account, false)
    ), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.vat_settlement_preview(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_settlement_preview(DATE) TO authenticated, service_role;

-- ─── 6. Post ────────────────────────────────────────────────────────────────
-- p_payload: {kind, period_month, doc_date?, amount, account_id? (pay_budget), notes?, idempotency_key?}
CREATE OR REPLACE FUNCTION public.vat_settlement_post(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key      TEXT := NULLIF(btrim(p_payload ->> 'idempotency_key'), '');
  v_kind     TEXT := btrim(COALESCE(p_payload ->> 'kind', ''));
  v_notes    TEXT := NULLIF(btrim(p_payload ->> 'notes'), '');
  v_month    DATE;
  v_date     DATE;
  v_amount   NUMERIC(14,2);
  v_account  UUID;
  v_existing public.vat_settlements%ROWTYPE;
  v_acc      public.accounts%ROWTYPE;
  v_allowed  JSONB;
  v_row      RECORD;
  v_payable  NUMERIC := 0;
  v_receiv   NUMERIC := 0;
  v_out_code TEXT;
  v_credit   TEXT;
  v_id       UUID := gen_random_uuid();
  v_no       TEXT;
  v_desc     TEXT;
  v_tx       UUID;
  v_journal  UUID;
BEGIN
  PERFORM public._vat_settlement_check();

  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.vat_settlements WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('success', true, 'id', v_existing.id, 'doc_no', v_existing.doc_no,
                                'journal_entry_id', v_existing.journal_entry_id, 'replayed', true);
    END IF;
  END IF;

  IF v_kind NOT IN ('offset', 'pay_budget') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_kind_required: Əməliyyat növünü seçin.';
  END IF;
  BEGIN
    v_month := date_trunc('month', NULLIF(p_payload ->> 'period_month', '')::date)::date;
    v_date := COALESCE(NULLIF(p_payload ->> 'doc_date', '')::date, public.document_today());
    v_amount := round(COALESCE(NULLIF(p_payload ->> 'amount', '')::numeric, 0), 2);
    v_account := NULLIF(p_payload ->> 'account_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_invalid: Məlumatlar düzgün deyil.';
  END;
  IF v_month IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_month_required: Dövrü (ayı) seçin.';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_amount_required: Məbləğ sıfırdan böyük olmalıdır.';
  END IF;
  IF v_date > public.document_today() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_future_date: Gələcək tarixlə əməliyyat etmək olmaz.';
  END IF;
  IF v_date < v_month THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_date_before_period: Tarix seçilmiş dövrdən əvvəl ola bilməz.';
  END IF;
  IF v_kind = 'pay_budget' AND v_account IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_account_required: ƏDV depozit hesabını seçin.';
  END IF;
  IF v_kind = 'offset' THEN
    v_account := NULL;
  END IF;

  -- Closed periods are refused here (and by the journal guard).
  PERFORM public.use_document_date(v_date);

  -- One settlement at a time: the open balances below must not move under us.
  PERFORM pg_advisory_xact_lock(hashtext('public.vat_settlements'));

  SELECT * INTO v_row FROM public._vat_month_rows(v_month, v_month);
  IF FOUND THEN
    v_payable := v_row.open_payable;
    v_receiv := v_row.open_receivable;
  END IF;

  IF v_amount > GREATEST(v_payable, 0) + 0.005 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
      'vat_above_payable: Bu dövr üçün ödənilməli ƏDV %s AZN-dir; daha çox ola bilməz.', round(GREATEST(v_payable, 0), 2));
  END IF;

  IF v_kind = 'offset' THEN
    IF v_amount > GREATEST(v_receiv, 0) + 0.005 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_above_receivable: Bu dövr üçün əvəzləşdirilməmiş giriş ƏDV-si %s AZN-dir; daha çox ola bilməz.', round(GREATEST(v_receiv, 0), 2));
    END IF;
  ELSE
    v_allowed := public._cash_transfer_allowed_accounts();
    IF jsonb_array_length(v_allowed) > 0 AND NOT v_allowed ? v_account::text THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'vat_account_forbidden: Bu hesabla işləmək icazəniz yoxdur.';
    END IF;
    SELECT * INTO v_acc FROM public.accounts WHERE id = v_account FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'vat_account_not_found: Hesab tapılmadı.';
    END IF;
    IF NOT COALESCE(v_acc.is_vat_account, false) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_not_deposit_account: ƏDV büdcəyə yalnız ƏDV depozit hesabından ödənilir.';
    END IF;
    IF COALESCE(v_acc.balance, 0) + 0.005 < v_amount THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'vat_deposit_insufficient: ƏDV depozit hesabında %s AZN var; daha çox ödəmək olmaz.', round(COALESCE(v_acc.balance, 0), 2));
    END IF;
  END IF;

  v_out_code := public.gl_account_code_for_role('vat_output');
  v_credit := CASE WHEN v_kind = 'offset' THEN public.gl_account_code_for_role('vat_input')
                   ELSE COALESCE(public.gl_coa_for_cash_account(v_account, NULL), public.gl_account_code_for_role('cash')) END;
  v_no := 'EDV-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.vat_settlement_no_seq')::text, 6, '0');
  v_desc := v_no || ': ' || CASE WHEN v_kind = 'offset' THEN 'Giriş ƏDV-nin əvəzləşdirilməsi' ELSE 'ƏDV-nin büdcəyə ödənilməsi' END
            || ' — ' || to_char(v_month, 'YYYY-MM');

  PERFORM set_config('app.vat_settlement_write', 'on', true);
  INSERT INTO public.vat_settlements (id, doc_no, kind, period_month, doc_date, amount, account_id, notes, idempotency_key, created_by)
  VALUES (v_id, v_no, v_kind, v_month, v_date, v_amount, v_account, v_notes, v_key, auth.uid());

  IF v_kind = 'pay_budget' THEN
    INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id,
                                     source_type, source_id, created_by)
    VALUES (v_account, 'Məxaric', v_amount, 'ƏDV büdcəyə ödəniş', v_notes, v_desc, 'TRANSFER', 'vat_settlement', v_id,
            'vat_settlement', v_id, auth.uid())
    RETURNING id INTO v_tx;
    UPDATE public.accounts SET balance = COALESCE(balance, 0) - v_amount WHERE id = v_account;
  END IF;

  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'vat_settlement',
    'source_id', v_id,
    'document_type', 'vat_settlement',
    'document_id', v_id,
    'entry_date', v_date,
    'idempotency_key', 'vat_settlement:' || v_id::text,
    'memo', v_desc,
    'lines', jsonb_build_array(
      jsonb_build_object('coa_code', v_out_code, 'debit', v_amount, 'credit', 0, 'line_memo', v_desc),
      CASE WHEN v_kind = 'offset'
        THEN jsonb_build_object('coa_code', v_credit, 'debit', 0, 'credit', v_amount, 'line_memo', v_desc)
        ELSE jsonb_build_object('coa_code', v_credit, 'debit', 0, 'credit', v_amount, 'account_id', v_account, 'line_memo', v_desc) END
    )
  ));
  IF v_tx IS NOT NULL THEN
    UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = v_tx;
  END IF;
  UPDATE public.vat_settlements SET tx_id = v_tx, journal_entry_id = v_journal WHERE id = v_id;
  PERFORM set_config('app.vat_settlement_write', '', true);

  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'CREATE', 'FINANCE', 'vat_settlements', v_id, NULL,
          jsonb_build_object('operation', 'vat_settlement_post', 'doc_no', v_no, 'kind', v_kind, 'period_month', v_month,
                             'doc_date', v_date, 'amount', v_amount, 'account_id', v_account, 'journal_entry_id', v_journal));

  RETURN jsonb_build_object('success', true, 'id', v_id, 'doc_no', v_no, 'tx_id', v_tx, 'journal_entry_id', v_journal);
END;
$$;
REVOKE ALL ON FUNCTION public.vat_settlement_post(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_settlement_post(JSONB) TO authenticated, service_role;

-- ─── 7. Cancel (storno) ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.vat_settlement_cancel(p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason  TEXT := NULLIF(btrim(p_reason), '');
  v_s       public.vat_settlements%ROWTYPE;
  v_row     public.transactions%ROWTYPE;
  v_today   DATE := public.document_today();
  v_journal UUID;
BEGIN
  PERFORM public._vat_settlement_check();
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_reason_required: Ləğv etmə səbəbini yazın.';
  END IF;
  SELECT * INTO v_s FROM public.vat_settlements WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'vat_not_found: Əməliyyat tapılmadı.';
  END IF;
  IF v_s.status <> 'posted' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'vat_already_cancelled: Əməliyyat artıq ləğv edilib.';
  END IF;

  PERFORM public.use_document_date(v_today);
  PERFORM pg_advisory_xact_lock(hashtext('public.vat_settlements'));

  PERFORM set_config('app.vat_settlement_write', 'on', true);
  IF v_s.kind = 'pay_budget' THEN
    PERFORM 1 FROM public.accounts WHERE id = v_s.account_id FOR UPDATE;
    SELECT * INTO v_row FROM public.transactions WHERE id = v_s.tx_id;
    IF FOUND THEN
      INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id,
                                       source_type, source_id, created_by)
      VALUES (v_row.account_id, 'Mədaxil', v_row.amount, v_row.category, v_reason, 'Ləğv: ' || COALESCE(v_row.description, v_s.doc_no),
              v_row.unified_type, 'storno', v_row.id, 'vat_settlement', v_s.id, auth.uid());
    END IF;
    UPDATE public.accounts SET balance = COALESCE(balance, 0) + v_s.amount WHERE id = v_s.account_id;
  END IF;
  IF v_s.journal_entry_id IS NOT NULL THEN
    v_journal := public.reverse_journal_entry(v_s.journal_entry_id, 'ƏDV əməliyyatı ləğv edildi: ' || v_reason, v_today);
  END IF;
  UPDATE public.vat_settlements
  SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = v_reason, cancel_journal_entry_id = v_journal
  WHERE id = v_s.id;
  PERFORM set_config('app.vat_settlement_write', '', true);

  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'UPDATE', 'FINANCE', 'vat_settlements', v_s.id,
          jsonb_build_object('doc_no', v_s.doc_no, 'status', v_s.status),
          jsonb_build_object('operation', 'vat_settlement_cancel', 'doc_no', v_s.doc_no, 'status', 'cancelled',
                             'reason', v_reason, 'cancel_journal_entry_id', v_journal));

  RETURN jsonb_build_object('success', true, 'id', v_s.id, 'cancel_journal_entry_id', v_journal);
END;
$$;
REVOKE ALL ON FUNCTION public.vat_settlement_cancel(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vat_settlement_cancel(UUID, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
