-- GLOBAL_SEARCH_DOCS: global search (SEARCH-1, migration 20261221100000) also finds
--   quotation      quotations.quote_number (opens its CRM deal)
--   contract       contracts.contract_number
--   expense        expenses.code / reference_no
--   payment        payments.reference_note (partner payments have no number)
--   journal_entry  journal_entries.entry_no (opens the document it was posted for)
--
-- The same function, replaced: same arguments, same groups as before, then the new ones. Still SECURITY
-- INVOKER, so row level security decides what each caller finds. The app shows the new groups only with
-- GLOBAL_SEARCH_DOCS=true (env); without it an older app ignores kinds it does not know.

CREATE OR REPLACE FUNCTION public.global_search(p_query text, p_limit integer DEFAULT 5)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  q       text := public.search_key(left(coalesce(p_query, ''), 80));
  lim     integer := LEAST(GREATEST(coalesce(p_limit, 5), 1), 10);
  pat     text;
  hits    jsonb := '[]'::jsonb;
  part    jsonb;
BEGIN
  IF length(q) < 2 THEN
    RETURN hits;
  END IF;
  pat := '%' || q || '%';

  -- Each group: {kind, id, title, subtitle, date}; exact and prefix matches first, then the newest.
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'sale', 'id', s.id,
               'title', coalesce(nullif(s.invoice_number, ''), s.doc_no),
               'subtitle', s.customer_name, 'date', s.doc_date, 'status', s.status) AS h
      FROM public.sales s
      WHERE public.search_key(s.invoice_number) LIKE pat OR public.search_key(s.doc_no) LIKE pat
      ORDER BY (public.search_key(s.invoice_number) = q OR public.search_key(s.doc_no) = q) DESC,
               s.doc_date DESC NULLS LAST, s.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'purchase', 'id', p.id, 'title', p.invoice_number,
               'subtitle', coalesce(nullif(sp.company_name, ''), sp.full_name), 'date', p.doc_date, 'status', p.status) AS h
      FROM public.purchases p
      LEFT JOIN public.suppliers sp ON sp.id = p.supplier_id
      WHERE public.search_key(p.invoice_number) LIKE pat
      ORDER BY (public.search_key(p.invoice_number) = q) DESC, p.doc_date DESC NULLS LAST, p.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'import', 'id', i.id, 'title', i.number,
               'subtitle', concat_ws(' · ', nullif(i.invoice_no, ''), nullif(i.customs_declaration_no, '')),
               'date', i.invoice_date, 'status', i.status) AS h
      FROM public.import_shipments i
      WHERE public.search_key(i.number) LIKE pat OR public.search_key(i.invoice_no) LIKE pat
         OR public.search_key(i.customs_declaration_no) LIKE pat
      ORDER BY (public.search_key(i.number) = q) DESC, i.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  -- inventory_counts and stock_transfers belong to the inventory module, which a tenant may not have.
  IF to_regclass('public.inventory_counts') IS NOT NULL THEN
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'inventory_count', 'id', c.id, 'title', c.document_number,
               'subtitle', c.warehouse_name, 'date', c.count_date, 'status', c.status) AS h
      FROM public.inventory_counts c
      WHERE public.search_key(c.document_number) LIKE pat
      ORDER BY (public.search_key(c.document_number) = q) DESC, c.count_date DESC NULLS LAST, c.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;
  END IF;

  IF to_regclass('public.stock_transfers') IS NOT NULL THEN
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'stock_transfer', 'id', t.id, 'title', t.reference_number,
               'subtitle', concat_ws(' → ', wf.name, wt.name), 'date', t.transfer_date, 'status', t.status) AS h
      FROM public.stock_transfers t
      LEFT JOIN public.warehouses wf ON wf.id = t.from_warehouse_id
      LEFT JOIN public.warehouses wt ON wt.id = t.to_warehouse_id
      WHERE public.search_key(t.reference_number) LIKE pat
      ORDER BY (public.search_key(t.reference_number) = q) DESC, t.transfer_date DESC NULLS LAST, t.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;
  END IF;

  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'cash_transfer', 'id', ct.id, 'title', ct.transfer_no,
               'subtitle', NULL::text, 'date', ct.transfer_date, 'status', ct.status) AS h
      FROM public.cash_transfers ct
      WHERE public.search_key(ct.transfer_no) LIKE pat
      ORDER BY (public.search_key(ct.transfer_no) = q) DESC, ct.transfer_date DESC NULLS LAST, ct.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'partner', 'id', pa.id,
               'title', coalesce(nullif(pa.name, ''), nullif(pa.company_name, ''), pa.full_name),
               'subtitle', concat_ws(' · ', nullif(pa.voen, ''), nullif(pa.phone, '')),
               'date', NULL::date, 'status', CASE WHEN pa.is_customer AND pa.is_supplier THEN 'both'
                                            WHEN pa.is_supplier THEN 'supplier' ELSE 'customer' END) AS h
      FROM public.partners pa
      WHERE NOT coalesce(pa.is_deleted, false)
        AND (public.search_key(pa.name) LIKE pat OR public.search_key(pa.company_name) LIKE pat
             OR public.search_key(pa.full_name) LIKE pat OR public.search_key(pa.code) LIKE pat
             OR public.search_key(pa.voen) LIKE pat OR public.search_key(pa.phone) LIKE pat)
      ORDER BY (public.search_key(pa.name) LIKE q || '%' OR public.search_key(pa.voen) = q) DESC,
               coalesce(nullif(pa.name, ''), pa.company_name, pa.full_name)
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'product', 'id', pr.id, 'title', pr.name,
               'subtitle', concat_ws(' · ', nullif(pr.code, ''), nullif(pr.barcode, '')),
               'date', NULL::date, 'status', NULL::text) AS h
      FROM public.products pr
      WHERE public.search_key(pr.name) LIKE pat OR public.search_key(pr.code) LIKE pat
         OR public.search_key(pr.barcode) LIKE pat
      ORDER BY (public.search_key(pr.code) = q OR public.search_key(pr.barcode) = q) DESC,
               (public.search_key(pr.name) LIKE q || '%') DESC, pr.name
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  -- GLOBAL_SEARCH_DOCS: quotations, contracts and expenses belong to modules a tenant may not have.
  IF to_regclass('public.quotations') IS NOT NULL AND to_regclass('public.deals') IS NOT NULL THEN
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'quotation', 'id', qt.id, 'title', qt.quote_number,
               'subtitle', d.title, 'date', (qt.created_at AT TIME ZONE 'Asia/Baku')::date, 'status', qt.status,
               'open_id', qt.deal_id) AS h
      FROM public.quotations qt
      LEFT JOIN public.deals d ON d.id = qt.deal_id
      WHERE public.search_key(qt.quote_number) LIKE pat
      ORDER BY (public.search_key(qt.quote_number) = q) DESC, qt.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;
  END IF;

  IF to_regclass('public.contracts') IS NOT NULL THEN
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'contract', 'id', ko.id, 'title', ko.contract_number,
               'subtitle', concat_ws(' · ', nullif(ko.party_name, ''), nullif(ko.title, '')),
               'date', ko.contract_date, 'status', ko.status) AS h
      FROM public.contracts ko
      WHERE public.search_key(ko.contract_number) LIKE pat
      ORDER BY (public.search_key(ko.contract_number) = q) DESC, ko.contract_date DESC NULLS LAST, ko.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;
  END IF;

  IF to_regclass('public.expenses') IS NOT NULL THEN
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'expense', 'id', e.id, 'title', e.code,
               'subtitle', concat_ws(' · ', nullif(e.reference_no, ''), nullif(e.payee, ''), nullif(e.category, '')),
               'date', e.expense_date, 'status', e.status) AS h
      FROM public.expenses e
      WHERE public.search_key(e.code) LIKE pat OR public.search_key(e.reference_no) LIKE pat
      ORDER BY (public.search_key(e.code) = q OR public.search_key(e.reference_no) = q) DESC,
               e.expense_date DESC NULLS LAST, e.created_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;
  END IF;

  -- A partner payment has no number of its own: its document number is typed in the reference note.
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'payment', 'id', py.id, 'title', py.reference_note,
               'subtitle', coalesce(nullif(pa.name, ''), nullif(pa.company_name, ''), pa.full_name),
               'date', (py.payment_date AT TIME ZONE 'Asia/Baku')::date, 'status', py.payment_type) AS h
      FROM public.payments py
      LEFT JOIN public.partners pa ON pa.id = py.partner_id
      WHERE public.search_key(py.reference_note) LIKE pat
      ORDER BY (public.search_key(py.reference_note) = q) DESC, py.payment_date DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  -- A journal entry has no screen of its own: open_kind / open_id name the document it was posted for.
  BEGIN
    SELECT coalesce(jsonb_agg(h), '[]'::jsonb) INTO part FROM (
      SELECT jsonb_build_object('kind', 'journal_entry', 'id', j.id, 'title', j.entry_no,
               'subtitle', coalesce(nullif(j.description, ''), j.memo), 'date', j.entry_date, 'status', NULL::text,
               'open_kind', CASE WHEN j.document_type IN ('invoice', 'sale_cogs') THEN 'sale'
                                 WHEN j.document_type = 'bill' THEN 'purchase'
                                 WHEN j.document_type LIKE 'import\_%' THEN 'import'
                                 WHEN j.document_type IN ('payment_receipt', 'payment_disbursement') THEN 'payment'
                                 WHEN j.document_type IN ('cash_transfer', 'expense', 'inventory_count') THEN j.document_type END,
               'open_id', j.document_id) AS h
      FROM public.journal_entries j
      WHERE public.search_key(j.entry_no) LIKE pat
      ORDER BY (public.search_key(j.entry_no) = q) DESC, j.entry_date DESC, j.posted_at DESC
      LIMIT lim) x;
    hits := hits || part;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN NULL;
  END;

  RETURN hits;
END;
$$;

REVOKE ALL ON FUNCTION public.global_search(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.global_search(text, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.global_search(text, integer) IS
  'SEARCH-1: documents by number, partners and products for the command palette; row level security applies (SECURITY INVOKER).';
