-- PARTY-1b: the counterparty report (PARTY-1, 20261229100000) no longer groups records by our own company.
--
-- On real data one "same name" group held 14 unrelated private customers: their company field holds our own
-- company name ("Del Groups"), and the name key used every name field of a record. Now a matching key is
-- ignored when it is
--   * our own company: its name (company_profile display / legal name, company_settings, settings), its
--     VÖEN or its phone;
--   * a placeholder written instead of a name: Partner, Müştəri, Alıcı, Fiziki şəxs, Nağd, Yoxdur, Naməlum.
-- So a record is matched by the person or company name it is known by. Everything else is unchanged.
--
-- Replaces the function only (same signature, same result columns). Reads only, writes nothing; safe to
-- re-run. Self-contained: needs the helpers of DUP-1 (duplicate_party_name, duplicate_name_key,
-- duplicate_digits, duplicate_phone_key), as PARTY-1 does.

CREATE OR REPLACE FUNCTION public.party_unification_report()
RETURNS TABLE (
  section       text,
  kind          text,
  group_key     text,
  entity_key    text,
  partner_id    uuid,
  customer_id   uuid,
  supplier_id   uuid,
  consignee_ids uuid[],
  roles         text[],
  name          text,
  voen          text,
  phone         text,
  documents     bigint,
  receivable    numeric,
  payable       numeric,
  details       text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_cons jsonb := '[]'::jsonb;
  -- Keys that say nothing about who a record is (PARTY-1b): our own company, and placeholders.
  v_skip_names text[];
  v_skip_voens text[] := '{}';
  v_skip_phones text[] := '{}';
  v_own_names text[] := '{}';
  v_own_voens text[] := '{}';
  v_own_phones text[] := '{}';
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._guard_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;

  -- Our own company, wherever the settings keep it.
  IF to_regclass('public.company_profile') IS NOT NULL THEN
    SELECT v_own_names || coalesce(array_agg(x.n), '{}'), v_own_voens || coalesce(array_agg(x.v), '{}'),
           v_own_phones || coalesce(array_agg(x.p), '{}')
      INTO v_own_names, v_own_voens, v_own_phones
    FROM (SELECT cp.display_name AS n, cp.voen AS v, cp.phone AS p FROM public.company_profile cp
          UNION ALL SELECT cp.legal_name, NULL, NULL FROM public.company_profile cp) x;
  END IF;
  IF to_regclass('public.company_settings') IS NOT NULL THEN
    SELECT v_own_names || coalesce(array_agg(cs.company_name), '{}'), v_own_voens || coalesce(array_agg(cs.voen), '{}'),
           v_own_phones || coalesce(array_agg(cs.phone), '{}')
      INTO v_own_names, v_own_voens, v_own_phones
    FROM public.company_settings cs;
  END IF;
  IF to_regclass('public.settings') IS NOT NULL THEN
    SELECT v_own_names || coalesce(array_agg(st.company_name), '{}'), v_own_voens || coalesce(array_agg(st.voen), '{}'),
           v_own_phones || coalesce(array_agg(st.phone), '{}')
      INTO v_own_names, v_own_voens, v_own_phones
    FROM public.settings st;
  END IF;

  SELECT coalesce(array_agg(DISTINCT k) FILTER (WHERE length(k) >= 3), '{}') INTO v_skip_names
  FROM unnest(v_own_names || ARRAY['Partner', 'Müştəri', 'Alıcı', 'Fiziki şəxs', 'Nağd', 'Yoxdur', 'Naməlum']) n,
       LATERAL (SELECT public.duplicate_name_key(public.duplicate_party_name(n)) AS k) kk;
  SELECT coalesce(array_agg(DISTINCT d) FILTER (WHERE length(d) >= 7), '{}') INTO v_skip_voens
  FROM unnest(v_own_voens) v, LATERAL (SELECT public.duplicate_digits(v) AS d) dd;
  SELECT coalesce(array_agg(DISTINCT k) FILTER (WHERE k IS NOT NULL), '{}') INTO v_skip_phones
  FROM unnest(v_own_phones) p, LATERAL (SELECT public.duplicate_phone_key(p) AS k) kk;

  -- Consignment shops (module): id, customer, names, phone, VÖEN and their dispatches.
  IF to_regclass('public.consignment_partners') IS NOT NULL THEN
    IF to_regclass('public.consignment_dispatches') IS NOT NULL THEN
      EXECUTE $q$
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', cp.id, 'customer_id', cp.customer_id, 'name', cp.name, 'company_name', cp.company_name,
                 'phone', cp.phone, 'voen', cp.voen,
                 'docs', (SELECT count(*) FROM public.consignment_dispatches d WHERE d.partner_id = cp.id))), '[]'::jsonb)
        FROM public.consignment_partners cp
      $q$ INTO v_cons;
    ELSE
      EXECUTE $q$
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', cp.id, 'customer_id', cp.customer_id, 'name', cp.name, 'company_name', cp.company_name,
                 'phone', cp.phone, 'voen', cp.voen, 'docs', 0)), '[]'::jsonb)
        FROM public.consignment_partners cp
      $q$ INTO v_cons;
    END IF;
  END IF;

  RETURN QUERY
  WITH live AS (
    SELECT p.* FROM public.partners p WHERE p.is_deleted IS NOT TRUE
  ),
  cust_partner AS (
    SELECT DISTINCT ON (l.customer_id) l.customer_id, l.id AS pid
    FROM live l WHERE l.customer_id IS NOT NULL
    ORDER BY l.customer_id, l.created_at NULLS LAST, l.id
  ),
  supp_partner AS (
    SELECT DISTINCT ON (l.supplier_id) l.supplier_id, l.id AS pid
    FROM live l WHERE l.supplier_id IS NOT NULL
    ORDER BY l.supplier_id, l.created_at NULLS LAST, l.id
  ),
  cons AS (
    SELECT x.id, x.customer_id, x.name, x.company_name, x.phone, x.voen, x.docs
    FROM jsonb_to_recordset(v_cons) AS x(id uuid, customer_id uuid, name text, company_name text, phone text, voen text, docs bigint)
  ),
  -- Every source record with the counterparty (entity) it belongs to.
  recs AS (
    SELECT 'p:' || l.id AS ek, 'partner'::text AS src, l.id AS pid, NULL::uuid AS cid, NULL::uuid AS sid, NULL::uuid AS kid,
           l.name AS n1, l.full_name AS n2, l.company_name AS n3, l.phone, l.voen, 0::bigint AS docs
    FROM live l
    UNION ALL
    SELECT coalesce('p:' || cpn.pid, 'c:' || c.id), 'customer', cpn.pid, c.id, NULL, NULL,
           c.name, c.full_name, c.company_name, c.phone, c.voen, 0
    FROM public.customers c LEFT JOIN cust_partner cpn ON cpn.customer_id = c.id
    UNION ALL
    SELECT coalesce('p:' || spn.pid, 's:' || s.id), 'supplier', spn.pid, NULL, s.id, NULL,
           NULL, s.full_name, s.company_name, s.phone, s.voen, 0
    FROM public.suppliers s LEFT JOIN supp_partner spn ON spn.supplier_id = s.id
    UNION ALL
    SELECT coalesce('p:' || cpn.pid, 'c:' || c.id, 'k:' || k.id), 'consignee', cpn.pid, c.id, NULL, k.id,
           k.name, NULL, k.company_name, k.phone, k.voen, k.docs
    FROM cons k
    LEFT JOIN public.customers c ON c.id = k.customer_id
    LEFT JOIN cust_partner cpn ON cpn.customer_id = k.customer_id
  ),
  ent AS (
    SELECT r.ek,
           (array_agg(r.pid) FILTER (WHERE r.pid IS NOT NULL))[1] AS pid,
           (array_agg(r.cid) FILTER (WHERE r.cid IS NOT NULL))[1] AS cid,
           (array_agg(r.sid) FILTER (WHERE r.sid IS NOT NULL))[1] AS sid,
           coalesce(array_agg(DISTINCT r.kid) FILTER (WHERE r.kid IS NOT NULL), '{}'::uuid[]) AS kids,
           (array_agg(coalesce(nullif(btrim(r.n2), ''), nullif(btrim(r.n3), ''), nullif(btrim(r.n1), ''))
                      ORDER BY r.src = 'partner' DESC, r.src)
              FILTER (WHERE coalesce(nullif(btrim(r.n2), ''), nullif(btrim(r.n3), ''), nullif(btrim(r.n1), '')) IS NOT NULL))[1] AS disp,
           (array_agg(public.duplicate_digits(r.voen)) FILTER (WHERE length(public.duplicate_digits(r.voen)) >= 7))[1] AS voen,
           (array_agg(btrim(r.phone)) FILTER (WHERE nullif(btrim(r.phone), '') IS NOT NULL))[1] AS phone,
           sum(r.docs)::bigint AS cons_docs
    FROM recs r
    GROUP BY r.ek
  ),
  ent_full AS (
    SELECT e.*,
           array_remove(ARRAY[
             CASE WHEN e.cid IS NOT NULL OR coalesce((SELECT l.is_customer FROM live l WHERE l.id = e.pid), false) THEN 'customer' END,
             CASE WHEN e.sid IS NOT NULL OR coalesce((SELECT l.is_supplier FROM live l WHERE l.id = e.pid), false) THEN 'supplier' END,
             CASE WHEN cardinality(e.kids) > 0 THEN 'consignee' END,
             CASE WHEN e.pid IS NOT NULL AND EXISTS (SELECT 1 FROM public.owner_transactions o WHERE o.owner_id = e.pid) THEN 'owner' END
           ], NULL) AS role_list,
           e.cons_docs
             + (SELECT count(*) FROM public.sales x WHERE (e.cid IS NOT NULL AND x.customer_id = e.cid) OR (e.pid IS NOT NULL AND x.partner_id = e.pid))
             + (SELECT count(*) FROM public.purchases x WHERE (e.sid IS NOT NULL AND x.supplier_id = e.sid) OR (e.pid IS NOT NULL AND x.partner_id = e.pid))
             + (SELECT count(*) FROM public.payments x WHERE e.pid IS NOT NULL AND x.partner_id = e.pid) AS doc_count,
           (SELECT c.balance FROM public.customers c WHERE c.id = e.cid) AS recv,
           (SELECT s.balance FROM public.suppliers s WHERE s.id = e.sid) AS pay
    FROM ent e
  ),
  -- Matching keys of each counterparty, from all of its records.
  keys AS (
    SELECT DISTINCT r.ek, 'same_name'::text AS k, public.duplicate_name_key(public.duplicate_party_name(v.n)) AS key
    FROM recs r CROSS JOIN LATERAL (VALUES (r.n1), (r.n2), (r.n3)) v(n)
    WHERE length(public.duplicate_name_key(public.duplicate_party_name(v.n))) >= 3
      -- Not our own company, not a placeholder ('Partner' is what the triggers write when there is no name).
      AND public.duplicate_name_key(public.duplicate_party_name(v.n)) <> ALL (v_skip_names)
    UNION
    SELECT r.ek, 'same_voen', public.duplicate_digits(r.voen) FROM recs r
    WHERE length(public.duplicate_digits(r.voen)) >= 7 AND public.duplicate_digits(r.voen) <> ALL (v_skip_voens)
    UNION
    SELECT r.ek, 'same_phone', public.duplicate_phone_key(r.phone) FROM recs r
    WHERE public.duplicate_phone_key(r.phone) IS NOT NULL AND public.duplicate_phone_key(r.phone) <> ALL (v_skip_phones)
  ),
  groups AS (
    SELECT k.k, k.key FROM keys k GROUP BY k.k, k.key HAVING count(DISTINCT k.ek) >= 2
  ),
  links AS (
    SELECT 'customer_no_partner'::text AS kind, 'c:' || c.id AS ek,
           CASE WHEN EXISTS (SELECT 1 FROM public.partners d WHERE d.customer_id = c.id) THEN 'deleted_partner' END AS info
    FROM public.customers c WHERE NOT EXISTS (SELECT 1 FROM cust_partner x WHERE x.customer_id = c.id)
    UNION ALL
    SELECT 'supplier_no_partner', 's:' || s.id,
           CASE WHEN EXISTS (SELECT 1 FROM public.partners d WHERE d.supplier_id = s.id) THEN 'deleted_partner' END
    FROM public.suppliers s WHERE NOT EXISTS (SELECT 1 FROM supp_partner x WHERE x.supplier_id = s.id)
    UNION ALL
    SELECT 'partner_out_of_date', 'p:' || l.id, d.fields
    FROM live l
    LEFT JOIN public.customers c ON c.id = l.customer_id
    LEFT JOIN public.suppliers s ON s.id = l.supplier_id
    CROSS JOIN LATERAL (
      SELECT nullif(concat_ws(',',
        CASE WHEN (c.id IS NOT NULL AND public.duplicate_name_key(l.full_name) IS DISTINCT FROM public.duplicate_name_key(c.full_name))
               OR (s.id IS NOT NULL AND public.duplicate_name_key(l.full_name) IS DISTINCT FROM public.duplicate_name_key(s.full_name)) THEN 'name' END,
        CASE WHEN (c.id IS NOT NULL AND public.duplicate_name_key(l.company_name) IS DISTINCT FROM public.duplicate_name_key(c.company_name))
               OR (s.id IS NOT NULL AND public.duplicate_name_key(l.company_name) IS DISTINCT FROM public.duplicate_name_key(s.company_name)) THEN 'company' END,
        CASE WHEN (c.id IS NOT NULL AND nullif(public.duplicate_digits(l.voen), '') IS DISTINCT FROM nullif(public.duplicate_digits(c.voen), ''))
               OR (s.id IS NOT NULL AND nullif(public.duplicate_digits(l.voen), '') IS DISTINCT FROM nullif(public.duplicate_digits(s.voen), '')) THEN 'voen' END,
        CASE WHEN (c.id IS NOT NULL AND public.duplicate_phone_key(l.phone) IS DISTINCT FROM public.duplicate_phone_key(c.phone))
               OR (s.id IS NOT NULL AND public.duplicate_phone_key(l.phone) IS DISTINCT FROM public.duplicate_phone_key(s.phone)) THEN 'phone' END
      ), '') AS fields
    ) d
    WHERE (c.id IS NOT NULL OR s.id IS NOT NULL) AND d.fields IS NOT NULL
    UNION ALL
    SELECT 'consignee_unlinked', 'k:' || k.id, NULL
    FROM cons k WHERE k.customer_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = k.customer_id)
  ),
  -- A record the counterparties above do not describe: described from its source table.
  extra AS (
    SELECT 'p:' || l.id AS ek, l.id AS pid, l.customer_id AS cid, l.supplier_id AS sid, '{}'::uuid[] AS kids,
           coalesce(nullif(btrim(l.full_name), ''), nullif(btrim(l.company_name), ''), l.name) AS disp,
           nullif(public.duplicate_digits(l.voen), '') AS voen, l.phone,
           array_remove(ARRAY[CASE WHEN l.is_customer THEN 'customer' END, CASE WHEN l.is_supplier THEN 'supplier' END], NULL) AS role_list
    FROM live l
    UNION ALL
    SELECT 'k:' || k.id, NULL, NULL, NULL, ARRAY[k.id], coalesce(nullif(btrim(k.company_name), ''), k.name),
           nullif(public.duplicate_digits(k.voen), ''), k.phone, ARRAY['consignee']
    FROM cons k
  )
  SELECT 'duplicate'::text, g.k, g.k || ':' || g.key, e.ek, e.pid, e.cid, e.sid, e.kids, e.role_list,
         e.disp, e.voen, e.phone, e.doc_count, e.recv, e.pay, NULL::text
  FROM groups g
  JOIN keys k ON k.k = g.k AND k.key = g.key
  JOIN ent_full e ON e.ek = k.ek
  UNION ALL
  SELECT 'link', li.kind, li.kind, li.ek,
         coalesce(e.pid, x.pid), coalesce(e.cid, x.cid), coalesce(e.sid, x.sid), coalesce(e.kids, x.kids),
         coalesce(e.role_list, x.role_list), coalesce(e.disp, x.disp), coalesce(e.voen, x.voen), coalesce(e.phone, x.phone),
         coalesce(e.doc_count, 0), e.recv, e.pay, li.info
  FROM links li
  LEFT JOIN ent_full e ON e.ek = li.ek
  LEFT JOIN extra x ON x.ek = li.ek
  ORDER BY 1, 2, 3, 10;
END;
$function$;

COMMENT ON FUNCTION public.party_unification_report() IS
  'PARTY-1: read-only report of duplicate counterparties (same VÖEN / name / phone) and unlinked customer, supplier, partner and consignment-shop records. Our own company and placeholder names are not matching keys (PARTY-1b). Admins only.';

REVOKE ALL ON FUNCTION public.party_unification_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.party_unification_report() TO service_role;
