-- PARTY-8: balances from the ledger (row 8 of docs/generalization/PARTY-unification-plan.md, "PARTY-7 balances
-- from the ledger" in the doc's own labels). Needs the partner ledger (20261111100000, partner_ledger_movements)
-- and PARTY-2 (20261230100000).
--
-- The customer and supplier screens show customers.balance / suppliers.balance, stored totals that functions
-- refresh after each document and that can drift. The partner ledger (partner_ledger_movements, the same maths
-- as get_partner_balances and the statements) is computed from what happened and does not drift.
--
-- party_balances(p_as_of DEFAULT today)
--   One row per live counterparty (Tərəfdaş): its customer and supplier ids, receivable (what they owe us),
--   payable (what we owe them) and net, from the ledger. Receivable is shown to users who see customers,
--   payable to users who see suppliers (both with financial reports); the other side reads NULL. The app
--   reads it behind the PARTY_BALANCES flag; nothing else changes.
-- party_balance_differences(p_as_of DEFAULT today)
--   The comparison report: every counterparty where the stored balance of its customer / supplier differs
--   from the ledger by 0.01 or more. To be clean before the screens switch for good (PARTY-10 drops the
--   stored columns). Financial reports or admin.
--
-- Read-only: no table, no data change. Safe to re-run.

CREATE OR REPLACE FUNCTION public._party_balance_access()
RETURNS TABLE (see_receivable boolean, see_payable boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    auth.uid() IS NULL OR (public.is_active_user() AND (public.user_is_admin()
      OR public.has_permission('can_view_financial_reports') OR public.has_permission('can_view_customers'))),
    auth.uid() IS NULL OR (public.is_active_user() AND (public.user_is_admin()
      OR public.has_permission('can_view_financial_reports') OR public.has_permission('can_view_suppliers')));
$$;

REVOKE ALL ON FUNCTION public._party_balance_access() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._party_balance_access() TO service_role;

-- ─── party_balances ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_balances(p_as_of date DEFAULT NULL)
RETURNS TABLE (party_id uuid, customer_id uuid, supplier_id uuid, receivable numeric, payable numeric, net numeric, as_of date)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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
    SELECT m.partner_id,
           round(sum(CASE WHEN m.side = 'receivable' THEN m.debit - m.credit ELSE 0 END), 2) AS receivable,
           round(sum(CASE WHEN m.side = 'payable' THEN m.credit - m.debit ELSE 0 END), 2) AS payable
    FROM public.partner_ledger_movements m
    WHERE m.entry_date <= v_as_of
    GROUP BY m.partner_id
  )
  SELECT p.id, p.customer_id, p.supplier_id,
         CASE WHEN v_rec THEN coalesce(s.receivable, 0) END,
         CASE WHEN v_pay THEN coalesce(s.payable, 0) END,
         CASE WHEN v_rec AND v_pay THEN round(coalesce(s.receivable, 0) - coalesce(s.payable, 0), 2) END,
         v_as_of
  FROM public.partners p
  LEFT JOIN sums s ON s.partner_id = p.id
  WHERE p.is_deleted IS NOT TRUE AND p.merged_into_id IS NULL;
END;
$$;

COMMENT ON FUNCTION public.party_balances(date) IS
  'PARTY-8: receivable, payable and net per counterparty from the partner ledger (read by the customer / supplier screens behind PARTY_BALANCES).';

REVOKE ALL ON FUNCTION public.party_balances(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.party_balances(date) TO authenticated, service_role;

-- ─── party_balance_differences ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_balance_differences(p_as_of date DEFAULT NULL)
RETURNS TABLE (party_id uuid, party_name text, customer_id uuid, supplier_id uuid,
               ledger_receivable numeric, stored_receivable numeric, ledger_payable numeric, stored_payable numeric,
               delta_receivable numeric, delta_payable numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  PERFORM public._partner_ledger_authorize();
  RETURN QUERY
  WITH b AS (
    SELECT x.* FROM public.party_balances(p_as_of) x
  ),
  r AS (
    SELECT b.party_id, p.name AS party_name, b.customer_id, b.supplier_id,
           CASE WHEN b.customer_id IS NOT NULL THEN b.receivable END AS ledger_receivable,
           round(c.balance, 2) AS stored_receivable,
           CASE WHEN b.supplier_id IS NOT NULL THEN b.payable END AS ledger_payable,
           round(s.balance, 2) AS stored_payable
    FROM b
    JOIN public.partners p ON p.id = b.party_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.suppliers s ON s.id = b.supplier_id
  )
  SELECT r.party_id, r.party_name::text, r.customer_id, r.supplier_id,
         r.ledger_receivable, r.stored_receivable, r.ledger_payable, r.stored_payable,
         round(coalesce(r.ledger_receivable, 0) - coalesce(r.stored_receivable, 0), 2),
         round(coalesce(r.ledger_payable, 0) - coalesce(r.stored_payable, 0), 2)
  FROM r
  WHERE abs(coalesce(r.ledger_receivable, 0) - coalesce(r.stored_receivable, 0)) >= 0.01
     OR abs(coalesce(r.ledger_payable, 0) - coalesce(r.stored_payable, 0)) >= 0.01
  ORDER BY greatest(abs(coalesce(r.ledger_receivable, 0) - coalesce(r.stored_receivable, 0)),
                    abs(coalesce(r.ledger_payable, 0) - coalesce(r.stored_payable, 0))) DESC, r.party_name;
END;
$$;

COMMENT ON FUNCTION public.party_balance_differences(date) IS
  'PARTY-8: counterparties whose stored customer / supplier balance differs from the partner ledger (review before switching screens).';

REVOKE ALL ON FUNCTION public.party_balance_differences(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.party_balance_differences(date) TO authenticated, service_role;
