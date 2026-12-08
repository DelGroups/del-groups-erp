-- DUP-1: warn before a product, customer, supplier or partner is created twice by accident.
--
-- Production has "Aren 2.3 Ag" and "Aren-2.3-Ag" (one item, two products), COMPETO three times and UMICO
-- twice. The create forms (full forms and the quick-create dialogs) call find_duplicate_candidates() while
-- the user types and show what already exists, with "Use this one" and "Create anyway". Nothing is
-- blocked and no data changes; the app calls it only with DUPLICATE_WARNING=true (env).
--
-- Matching:
--   exact   duplicate_name_key() of the names is equal: guard_normalize_name() (lower case, Azerbaijani
--           letters and Cyrillic look-alikes to Latin, punctuation to spaces), then search_key() (only
--           letters and digits). "Aren 2.3 Ag", "Aren-2.3-Ag" and "AREN 2.3AG" are one key.
--   voen    customers / suppliers / partners: the same VÖEN (digits only, 7 or more).
--   phone   customers / suppliers / partners: the same last 9 digits of the phone ("+994 50 123 45 67"
--           and "050-123-45-67" are one number), 7 or more digits typed.
--   similar pg_trgm similarity of the normalised names >= 0.45 (duplicate_name_similarity()). Without
--           pg_trgm: one key contains the other (4+ characters), scored 0.6.
-- Customers and partners are compared on name, full name and company name, without the legal form
-- (duplicate_party_name(): "UMICO MMC" = "Umico"); deleted partners are left out.
--
-- SECURITY INVOKER: the tables are read as the caller, so row level security decides what is seen (a user
-- who cannot see suppliers gets no supplier matches). One database per company, so nothing else is needed
-- for company scope. Read-only; safe to re-run.

-- ─── 1. The keys ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.duplicate_name_key(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT public.search_key(public.guard_normalize_name(p_name))
$$;

-- A customer / supplier / partner name without its legal form: "UMICO MMC", "Umico" and "Şirkət Umico"
-- are one party. Words dropped: mmc, asc, qsc, llc, ltd, mtk, ooo, tov, sirket(i), firma(si).
CREATE OR REPLACE FUNCTION public.duplicate_party_name(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT btrim(regexp_replace(
           regexp_replace(public.guard_normalize_name(p_name),
                          '\m(mmc|asc|qsc|llc|ltd|mtk|ooo|tov|sirketi|sirket|firmasi|firma)\M', ' ', 'g'),
           '[[:space:]]+', ' ', 'g'))
$$;

-- Only the digits of a VÖEN or phone number.
CREATE OR REPLACE FUNCTION public.duplicate_digits(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT regexp_replace(coalesce(p_text, ''), '[^0-9]', '', 'g')
$$;

-- The last 9 digits of a phone number (operator code + number), NULL when fewer than 7 digits.
CREATE OR REPLACE FUNCTION public.duplicate_phone_key(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE WHEN length(public.duplicate_digits(p_phone)) >= 7 THEN right(public.duplicate_digits(p_phone), 9) END
$$;

-- ─── 2. Similarity: pg_trgm when the database has it, else "one key contains the other" ──────────

DO $$
DECLARE
  v_schema text;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF v_schema IS NOT NULL THEN
    EXECUTE format($f$
      CREATE OR REPLACE FUNCTION public.duplicate_name_similarity(p_a text, p_b text)
      RETURNS numeric
      LANGUAGE sql
      IMMUTABLE
      PARALLEL SAFE
      SET search_path = public
      AS $body$
        SELECT round(%I.similarity(public.guard_normalize_name(p_a), public.guard_normalize_name(p_b))::numeric, 3)
      $body$
    $f$, v_schema);
  ELSE
    CREATE OR REPLACE FUNCTION public.duplicate_name_similarity(p_a text, p_b text)
    RETURNS numeric
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
    SET search_path = public
    AS $body$
      SELECT CASE
               WHEN public.duplicate_name_key(p_a) = '' OR public.duplicate_name_key(p_b) = '' THEN 0
               WHEN public.duplicate_name_key(p_a) = public.duplicate_name_key(p_b) THEN 1
               WHEN least(length(public.duplicate_name_key(p_a)), length(public.duplicate_name_key(p_b))) >= 4
                    AND (strpos(public.duplicate_name_key(p_a), public.duplicate_name_key(p_b)) > 0
                         OR strpos(public.duplicate_name_key(p_b), public.duplicate_name_key(p_a)) > 0) THEN 0.6
               ELSE 0
             END::numeric
    $body$;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.duplicate_name_key(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.duplicate_party_name(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.duplicate_digits(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.duplicate_phone_key(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.duplicate_name_similarity(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.duplicate_name_key(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.duplicate_party_name(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.duplicate_digits(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.duplicate_phone_key(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.duplicate_name_similarity(text, text) TO authenticated, service_role;

-- ─── 3. The candidates ──────────────────────────────────────────────────────

-- p_entity: 'product', 'customer', 'supplier' or 'partner'. p_exclude_id: the record being edited.
-- One row per existing record, best reason first: exact, voen, phone, then similar by score.
-- amount = stock (products) or balance (customers, suppliers); partners have none.
CREATE OR REPLACE FUNCTION public.find_duplicate_candidates(
  p_entity text,
  p_name text,
  p_voen text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_exclude_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 5
)
RETURNS TABLE (
  id uuid,
  code text,
  name text,
  detail text,
  amount numeric,
  match text,
  score numeric
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_name  text := left(btrim(coalesce(p_name, '')), 200);
  v_key   text := public.duplicate_name_key(left(coalesce(p_name, ''), 200));
  v_voen  text := public.duplicate_digits(p_voen);
  v_phone text := public.duplicate_phone_key(p_phone);
  v_lim   integer := LEAST(GREATEST(coalesce(p_limit, 5), 1), 10);
  v_min   numeric := 0.45;
  v_party text;
  v_pkey  text;
BEGIN
  IF length(v_key) < 3 THEN
    v_key := NULL;
  END IF;
  IF length(v_voen) < 7 THEN
    v_voen := NULL;
  END IF;
  IF v_key IS NULL AND v_voen IS NULL AND v_phone IS NULL THEN
    RETURN;
  END IF;

  IF p_entity = 'product' THEN
    IF v_key IS NULL THEN
      RETURN;
    END IF;
    BEGIN
      RETURN QUERY
      SELECT c.id, c.code, c.name, c.detail, c.amount, c.match, c.score
      FROM (
        SELECT pr.id, pr.code::text, pr.name::text, pr.unit::text AS detail, pr.stock::numeric AS amount,
               CASE WHEN public.duplicate_name_key(pr.name) = v_key THEN 'exact' ELSE 'similar' END AS match,
               CASE WHEN public.duplicate_name_key(pr.name) = v_key THEN 1::numeric
                    ELSE public.duplicate_name_similarity(pr.name, v_name) END AS score
        FROM public.products pr
        WHERE pr.id IS DISTINCT FROM p_exclude_id
      ) c
      WHERE c.score >= v_min
      ORDER BY (c.match = 'exact') DESC, c.score DESC, c.name
      LIMIT v_lim;
    EXCEPTION WHEN insufficient_privilege THEN
      RETURN;
    END;
    RETURN;
  END IF;

  IF p_entity NOT IN ('customer', 'supplier', 'partner') THEN
    RAISE EXCEPTION 'find_duplicate_candidates: unknown entity %', p_entity USING ERRCODE = '22023';
  END IF;

  v_party := public.duplicate_party_name(v_name);
  v_pkey := public.search_key(v_party);
  IF length(v_pkey) < 3 THEN
    v_pkey := NULL;
  END IF;

  BEGIN
    RETURN QUERY
    WITH cand AS (
      SELECT cu.id, cu.code::text, coalesce(nullif(cu.name, ''), nullif(cu.full_name, ''), cu.company_name)::text AS name,
             ARRAY[cu.name, cu.full_name, cu.company_name]::text[] AS names, cu.voen::text, cu.phone::text, cu.balance::numeric AS amount
      FROM public.customers cu
      WHERE p_entity = 'customer'
      UNION ALL
      SELECT su.id, su.code::text, coalesce(nullif(su.full_name, ''), su.company_name)::text,
             ARRAY[su.full_name, su.company_name]::text[], su.voen::text, su.phone::text, su.balance::numeric
      FROM public.suppliers su
      WHERE p_entity = 'supplier'
      UNION ALL
      SELECT pa.id, pa.code::text, coalesce(nullif(pa.name, ''), nullif(pa.company_name, ''), pa.full_name)::text,
             ARRAY[pa.name, pa.full_name, pa.company_name]::text[], pa.voen::text, pa.phone::text, NULL::numeric
      FROM public.partners pa
      WHERE p_entity = 'partner' AND NOT coalesce(pa.is_deleted, false)
    ),
    scored AS (
      SELECT r.*,
             (v_pkey IS NOT NULL AND EXISTS (
                SELECT 1 FROM unnest(r.names) n WHERE public.search_key(public.duplicate_party_name(n)) = v_pkey)) AS same_name,
             (v_voen IS NOT NULL AND public.duplicate_digits(r.voen) = v_voen) AS same_voen,
             (v_phone IS NOT NULL AND public.duplicate_phone_key(r.phone) = v_phone) AS same_phone,
             CASE WHEN v_pkey IS NULL THEN 0::numeric
                  ELSE coalesce((SELECT max(public.duplicate_name_similarity(public.duplicate_party_name(n), v_party))
                                 FROM unnest(r.names) n WHERE coalesce(btrim(n), '') <> ''), 0) END AS sim
      FROM cand r
      WHERE r.id IS DISTINCT FROM p_exclude_id
    )
    SELECT s.id, s.code, s.name,
           nullif(concat_ws(' · ', nullif(btrim(s.voen), ''), nullif(btrim(s.phone), '')), '') AS detail,
           s.amount,
           CASE WHEN s.same_name THEN 'exact' WHEN s.same_voen THEN 'voen' WHEN s.same_phone THEN 'phone'
                ELSE 'similar' END AS match,
           CASE WHEN s.same_name OR s.same_voen THEN 1::numeric WHEN s.same_phone THEN 0.9 ELSE s.sim END AS score
    FROM scored s
    WHERE s.same_name OR s.same_voen OR s.same_phone OR s.sim >= v_min
    ORDER BY CASE WHEN s.same_name THEN 0 WHEN s.same_voen THEN 1 WHEN s.same_phone THEN 2 ELSE 3 END,
             s.sim DESC, s.name
    LIMIT v_lim;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.find_duplicate_candidates(text, text, text, text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_duplicate_candidates(text, text, text, text, uuid, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.find_duplicate_candidates(text, text, text, text, uuid, integer) IS
  'DUP-1: existing products / customers / suppliers / partners that look like the one being created (same normalised name, VÖEN, phone, or a similar name); row level security applies (SECURITY INVOKER).';
