-- SEARCH-1: global search in the command palette (Ctrl+K) — documents by number, partners, products.
--
-- Until now the palette only knew the menu: "SS-2026-00039" or a customer name found nothing.
-- global_search(query) looks in the database and returns at most p_limit hits per group:
--   sale            sales.invoice_number / doc_no
--   purchase        purchases.invoice_number
--   import          import_shipments.number / invoice_no / customs_declaration_no
--   inventory_count inventory_counts.document_number
--   stock_transfer  stock_transfers.reference_number
--   cash_transfer   cash_transfers.transfer_no
--   partner         partners (customers and suppliers): name, company / full name, code, VÖEN, phone
--   product         products: name, code, barcode
--
-- Matching uses search_key(): lower case, Azerbaijani letters folded to Latin (ə→e, ı/İ→i, ö→o, ü→u, ğ→g,
-- ş→s, ç→c), everything but letters and digits dropped. So "00039", "ss2026 00039" and "SS-2026-00039" all
-- find SS-2026-00039, and "Şirkət" finds "SIRKET". The query needs 2+ characters after that.
--
-- SECURITY INVOKER: every group reads its table as the caller, so row level security decides what is found
-- (sales need can_view_sales and the own-rows rule, purchases can_view_purchases, …). A group the caller
-- may not read at all, or a module table the tenant does not have, is skipped, not an error. The app shows it only with GLOBAL_SEARCH=true (env).
-- No index: the tables are small and the palette waits 250 ms between keystrokes; pg_trgm can come later.

CREATE OR REPLACE FUNCTION public.search_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT regexp_replace(
           lower(translate(coalesce(p_text, ''), 'ƏəİIıÖöÜüĞğŞşÇç', 'eeiiioouuggsscc')),
           '[^a-z0-9а-яё]', '', 'g')
$$;

REVOKE ALL ON FUNCTION public.search_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_key(text) TO authenticated, service_role;

COMMENT ON FUNCTION public.search_key(text) IS
  'SEARCH-1: text folded for search (lower case, Azerbaijani letters to Latin, only letters and digits).';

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

  RETURN hits;
END;
$$;

REVOKE ALL ON FUNCTION public.global_search(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.global_search(text, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.global_search(text, integer) IS
  'SEARCH-1: documents by number, partners and products for the command palette; row level security applies (SECURITY INVOKER).';
