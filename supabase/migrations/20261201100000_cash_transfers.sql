-- ============================================================================
-- TR-1: money transfers between cash and bank accounts (docs/prompts/TRANSFERS-CASH-AND-STOCK-2026-11-13.md).
--
-- One transfer document = two linked cash rows (Məxaric from the source, Mədaxil into the destination,
-- unified_type 'TRANSFER') + one balanced journal (Dr destination / Cr source, account_id on each line),
-- all in one database transaction. An optional bank fee is a normal expense row of the source account.
-- Cancelling writes storno rows and reverses the journals; nothing is deleted.
--
-- Behind the app flag CASH_TRANSFERS (the screens); the functions exist either way but only users with
-- can_manage_finance can post or cancel. Safe to re-run.
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.cash_transfer_no_seq;

CREATE TABLE IF NOT EXISTS public.cash_transfers (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_no             TEXT NOT NULL UNIQUE,
  transfer_date           DATE NOT NULL,
  from_account_id         UUID NOT NULL REFERENCES public.accounts (id),
  to_account_id           UUID NOT NULL REFERENCES public.accounts (id),
  amount                  NUMERIC(14,2) NOT NULL,
  fee_amount              NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes                   TEXT,
  status                  TEXT NOT NULL DEFAULT 'posted',
  out_tx_id               UUID,
  in_tx_id                UUID,
  fee_tx_id               UUID,
  journal_entry_id        UUID,
  idempotency_key         TEXT UNIQUE,
  created_by              UUID DEFAULT auth.uid(),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at            TIMESTAMPTZ,
  cancelled_by            UUID,
  cancel_reason           TEXT,
  cancel_journal_entry_id UUID,
  CONSTRAINT cash_transfers_accounts_differ CHECK (from_account_id <> to_account_id),
  CONSTRAINT cash_transfers_amount_positive CHECK (amount > 0),
  CONSTRAINT cash_transfers_fee_nonnegative CHECK (fee_amount >= 0),
  CONSTRAINT cash_transfers_status_check CHECK (status IN ('posted', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_cash_transfers_date ON public.cash_transfers (transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_cash_transfers_from ON public.cash_transfers (from_account_id);
CREATE INDEX IF NOT EXISTS idx_cash_transfers_to ON public.cash_transfers (to_account_id);

ALTER TABLE public.cash_transfers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_transfers_select ON public.cash_transfers;
CREATE POLICY cash_transfers_select ON public.cash_transfers FOR SELECT TO authenticated
  USING (public.require_permission('can_view_finance'));
REVOKE ALL ON public.cash_transfers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.cash_transfers TO authenticated;
GRANT ALL ON public.cash_transfers TO service_role;
REVOKE ALL ON SEQUENCE public.cash_transfer_no_seq FROM PUBLIC, anon, authenticated;

-- ─── Helpers ────────────────────────────────────────────────────────────────

-- The caller's allowed_financial_accounts (profile override first, then the role); empty = all.
-- Admins and the server (no auth.uid()) are never limited.
CREATE OR REPLACE FUNCTION public._cash_transfer_allowed_accounts()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL OR public.user_is_admin() THEN '[]'::jsonb
    ELSE COALESCE((
      SELECT CASE
               WHEN jsonb_typeof(p.scope_overrides -> 'allowed_financial_accounts') = 'array'
                    AND jsonb_array_length(p.scope_overrides -> 'allowed_financial_accounts') > 0
                 THEN p.scope_overrides -> 'allowed_financial_accounts'
               WHEN jsonb_typeof(r.scopes -> 'allowed_financial_accounts') = 'array'
                 THEN r.scopes -> 'allowed_financial_accounts'
               ELSE '[]'::jsonb
             END
        FROM public.profiles p LEFT JOIN public.roles r ON r.id = p.role_id
       WHERE p.id = auth.uid()), '[]'::jsonb)
  END;
$$;

-- Legs of a transfer may only be changed by the transfer functions themselves.
CREATE OR REPLACE FUNCTION public._cash_transfer_leg_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('app.cash_transfer_write', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.source_type = 'cash_transfer' THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Köçürmənin sətri silinə bilməz. Köçürməni ləğv edin.';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.source_type = 'cash_transfer'
     AND (NEW.amount IS DISTINCT FROM OLD.amount OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.type IS DISTINCT FROM OLD.type
          OR NEW.source_type IS DISTINCT FROM OLD.source_type OR NEW.source_id IS DISTINCT FROM OLD.source_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Köçürmənin sətri dəyişdirilə bilməz. Köçürməni ləğv edin.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cash_transfer_leg_guard ON public.transactions;
CREATE TRIGGER trg_cash_transfer_leg_guard
  BEFORE UPDATE OR DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public._cash_transfer_leg_guard();

-- ─── Post ───────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.post_cash_transfer(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
      jsonb_build_object('coa_code', COALESCE(public.gl_coa_for_cash_account(v_to, NULL), '1100'), 'debit', v_amount, 'credit', 0, 'account_id', v_to, 'line_memo', v_desc),
      jsonb_build_object('coa_code', COALESCE(public.gl_coa_for_cash_account(v_from, NULL), '1100'), 'debit', 0, 'credit', v_amount, 'account_id', v_from, 'line_memo', v_desc)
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
$$;

-- ─── Cancel ─────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.cancel_cash_transfer(p_transfer_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason  TEXT := NULLIF(btrim(p_reason), '');
  v_t       public.cash_transfers%ROWTYPE;
  v_to_bal  NUMERIC;
  v_today   DATE := public.document_today();
  v_row     public.transactions%ROWTYPE;
  v_journal UUID;
  v_fee_j   UUID;
BEGIN
  IF NOT public.require_permission('can_manage_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Pul köçürməsi üçün icazəniz yoxdur';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ləğv etmə səbəbini yazın';
  END IF;

  SELECT * INTO v_t FROM public.cash_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Köçürmə tapılmadı'; END IF;
  IF v_t.status <> 'posted' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Köçürmə artıq ləğv edilib'; END IF;

  PERFORM public.use_document_date(v_today);
  PERFORM 1 FROM public.accounts WHERE id IN (v_t.from_account_id, v_t.to_account_id) ORDER BY id FOR UPDATE;
  SELECT balance INTO v_to_bal FROM public.accounts WHERE id = v_t.to_account_id;
  IF COALESCE(v_to_bal, 0) + 0.0001 < v_t.amount THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Köçürülən pul artıq xərclənib: hesabda %s qalıb, %s lazımdır', round(COALESCE(v_to_bal, 0), 2), v_t.amount);
  END IF;

  PERFORM set_config('app.cash_transfer_write', 'on', true);

  -- Storno rows: the opposite type, reference to the cancelled row (_is_storno_pair sees both).
  FOR v_row IN SELECT * FROM public.transactions WHERE id IN (v_t.out_tx_id, v_t.in_tx_id, v_t.fee_tx_id) LOOP
    INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
    VALUES (v_row.account_id, CASE WHEN v_row.type = 'Mədaxil' THEN 'Məxaric' ELSE 'Mədaxil' END, v_row.amount, v_row.category,
            v_reason, 'Ləğv: ' || COALESCE(v_row.description, v_t.transfer_no), v_row.unified_type, 'storno', v_row.id, 'cash_transfer', v_t.id, auth.uid());
  END LOOP;

  UPDATE public.accounts SET balance = COALESCE(balance, 0) + v_t.amount + v_t.fee_amount WHERE id = v_t.from_account_id;
  UPDATE public.accounts SET balance = COALESCE(balance, 0) - v_t.amount WHERE id = v_t.to_account_id;

  IF v_t.journal_entry_id IS NOT NULL THEN
    v_journal := public.reverse_journal_entry(v_t.journal_entry_id, 'Köçürmə ləğv edildi: ' || v_reason, v_today);
  END IF;
  IF v_t.fee_tx_id IS NOT NULL THEN
    SELECT journal_entry_id INTO v_fee_j FROM public.transactions WHERE id = v_t.fee_tx_id;
    IF v_fee_j IS NOT NULL THEN
      PERFORM public.reverse_journal_entry(v_fee_j, 'Köçürmə ləğv edildi: ' || v_reason, v_today);
    END IF;
  END IF;

  UPDATE public.cash_transfers
  SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = v_reason, cancel_journal_entry_id = v_journal
  WHERE id = v_t.id;
  PERFORM set_config('app.cash_transfer_write', '', true);

  RETURN jsonb_build_object('success', true, 'transfer_id', v_t.id, 'cancel_journal_entry_id', v_journal);
END;
$$;

REVOKE ALL ON FUNCTION public._cash_transfer_allowed_accounts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.post_cash_transfer(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_cash_transfer(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_cash_transfer(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_cash_transfer(UUID, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
