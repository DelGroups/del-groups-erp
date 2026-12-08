-- PARTY-7: one Tərəfdaş lookup with a role filter (row 7 of docs/generalization/PARTY-unification-plan.md).
-- Needs PARTY-2 (20261230100000) and PARTY-5 (20261231120000, party_migration_log in use).
--
-- A customer field that is typed "COMPETO" also finds the counterparty COMPETO that so far is only a supplier
-- (and the other way round). Picking it adds the missing role to that same counterparty instead of creating a
-- second card: this is the main way new duplicates are stopped.
--
-- party_lookup_others(p_role, p_query, p_limit DEFAULT 8)
--   Live counterparties (not deleted, not merged) that match the typed text (name, company, code, VÖEN, phone,
--   also phone digits) and do NOT have the role yet, with the roles they have. Empty for fewer than 2
--   characters, or when the user may not add that role (then the lookup only shows the usual list).
-- party_add_role(p_partner, p_role) RETURNS uuid
--   Gives the counterparty the role: creates its customer (or supplier) record from the counterparty's details,
--   links it, and returns the new customer (supplier) id for the form. Returns the existing id when the role is
--   already there. Needs can_manage_customers (can_manage_suppliers) or admin. Logged in party_migration_log
--   (step PARTY-7) so it can be traced.
--
-- Roles handled here: customer and supplier (the lookups of sales, purchases, expenses, imports, production,
-- CRM). Callable by signed-in users (the lookups run in the browser); the checks are inside. Safe to re-run.

CREATE OR REPLACE FUNCTION public._party_role_permission(p_role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN true
    WHEN public._guard_is_admin() THEN true
    WHEN p_role = 'customer' THEN public.has_permission('can_manage_customers')
    WHEN p_role = 'supplier' THEN public.has_permission('can_manage_suppliers')
    ELSE false
  END;
$$;

REVOKE ALL ON FUNCTION public._party_role_permission(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._party_role_permission(text) TO service_role;

-- ─── party_lookup_others ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_lookup_others(p_role text, p_query text, p_limit integer DEFAULT 8)
RETURNS TABLE (partner_id uuid, name text, company_name text, voen text, phone text, code text, roles text[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_q text := btrim(coalesce(p_query, ''));
  v_like text;
  v_digits text;
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('customer', 'supplier') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_role: Rol yanlışdır';
  END IF;
  IF char_length(v_q) < 2 OR NOT public._party_role_permission(p_role) THEN
    RETURN;
  END IF;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_digits := regexp_replace(v_q, '\D', '', 'g');

  RETURN QUERY
  SELECT p.id,
         coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.name), ''), p.company_name)::text,
         p.company_name::text,
         p.voen::text,
         p.phone::text,
         p.code::text,
         array_remove(ARRAY[
           CASE WHEN p.customer_id IS NOT NULL THEN 'customer' END,
           CASE WHEN p.supplier_id IS NOT NULL THEN 'supplier' END,
           CASE WHEN p.is_consignee THEN 'consignee' END,
           CASE WHEN p.is_owner THEN 'owner' END,
           CASE WHEN p.is_carrier THEN 'carrier' END,
           CASE WHEN p.is_broker THEN 'broker' END
         ], NULL)
  FROM public.partners p
  WHERE p.is_deleted IS NOT TRUE
    AND p.merged_into_id IS NULL
    AND CASE p_role WHEN 'customer' THEN p.customer_id IS NULL ELSE p.supplier_id IS NULL END
    AND (p.name ILIKE v_like OR p.full_name ILIKE v_like OR p.company_name ILIKE v_like
         OR p.code ILIKE v_like OR p.voen ILIKE v_like OR p.phone ILIKE v_like
         OR (char_length(v_digits) >= 5 AND regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') LIKE '%' || v_digits || '%'))
  ORDER BY 2
  LIMIT greatest(1, least(coalesce(p_limit, 8), 20));
END;
$$;

COMMENT ON FUNCTION public.party_lookup_others(text, text, integer) IS
  'PARTY-7: counterparties matching the text that lack the role (customer / supplier), for the lookups'' "Other counterparties".';

REVOKE ALL ON FUNCTION public.party_lookup_others(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.party_lookup_others(text, text, integer) TO authenticated, service_role;

-- ─── party_add_role ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.party_add_role(p_partner uuid, p_role text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  p public.partners;
  v_new uuid;
  v_code text;
  v_name text;
  i integer := 0;
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('customer', 'supplier') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_role: Rol yanlışdır';
  END IF;
  IF NOT public._party_role_permission(p_role) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  SELECT * INTO p FROM public.partners x
  WHERE x.id = p_partner AND x.is_deleted IS NOT TRUE AND x.merged_into_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';
  END IF;

  -- Already has it (a second click, or another user just did it).
  IF p_role = 'customer' AND p.customer_id IS NOT NULL THEN RETURN p.customer_id; END IF;
  IF p_role = 'supplier' AND p.supplier_id IS NOT NULL THEN RETURN p.supplier_id; END IF;

  v_name := coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.name), ''), nullif(btrim(p.company_name), ''), 'Partner');
  -- A free code like the quick-create forms make (CUST-1234 / SUP-1234).
  LOOP
    i := i + 1;
    v_code := CASE p_role WHEN 'customer' THEN 'CUST-' ELSE 'SUP-' END
              || CASE WHEN i <= 20 THEN (1000 + floor(random() * 9000))::int::text ELSE substr(gen_random_uuid()::text, 1, 8) END;
    EXIT WHEN p_role = 'customer' AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.code = v_code)
           OR p_role = 'supplier' AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.code = v_code);
  END LOOP;

  IF p_role = 'customer' THEN
    INSERT INTO public.customers (code, full_name, name, company_name, phone, voen, address, entity_type,
                                  director_name, default_price_tier)
    VALUES (v_code, v_name, v_name, p.company_name, p.phone, p.voen, p.address,
            CASE WHEN p.entity_type IN ('legal', 'physical') THEN p.entity_type ELSE 'physical' END,
            p.director_name, coalesce(p.default_price_tier, 'retail'))
    RETURNING id INTO v_new;
    -- The insert trigger made a partner of its own for the new customer; this counterparty is the one.
    DELETE FROM public.partners x WHERE x.customer_id = v_new AND x.id <> p_partner;
    UPDATE public.partners x SET customer_id = v_new, is_customer = true WHERE x.id = p_partner;
  ELSE
    INSERT INTO public.suppliers (code, full_name, company_name, phone, voen, address, entity_type)
    VALUES (v_code, v_name, coalesce(p.company_name, ''), coalesce(p.phone, ''), p.voen, coalesce(p.address, ''),
            CASE WHEN p.entity_type IN ('legal', 'physical') THEN p.entity_type ELSE 'physical' END)
    RETURNING id INTO v_new;
    DELETE FROM public.partners x WHERE x.supplier_id = v_new AND x.id <> p_partner;
    UPDATE public.partners x SET supplier_id = v_new, is_supplier = true WHERE x.id = p_partner;
  END IF;

  INSERT INTO public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value, created_by)
  VALUES ('PARTY-7', gen_random_uuid(), 'partners', p_partner, p_role || '_id', 'null'::jsonb, to_jsonb(v_new), auth.uid());
  RETURN v_new;
END;
$$;

COMMENT ON FUNCTION public.party_add_role(uuid, text) IS
  'PARTY-7: adds the customer / supplier role to a counterparty (creates and links the role record from its details); returns the role record id.';

REVOKE ALL ON FUNCTION public.party_add_role(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.party_add_role(uuid, text) TO authenticated, service_role;
