-- SEC-1: the anon role (a visitor who is not logged in) may no longer execute
-- functions in schema public.
--
-- Before this file, about 167-216 functions in public were executable by anon, either
-- through an explicit "grant execute ... to anon" (supabase/baseline/11_grants.sql mirrors
-- production) or through the default EXECUTE grant to PUBLIC. 99 of them are SECURITY
-- DEFINER, so anyone holding the public anon key could call them through
-- /rest/v1/rpc/<name> without logging in, and they bypass RLS.
--
-- What this file does (idempotent, safe to run twice):
--   a. revoke EXECUTE from PUBLIC and anon on every function in public;
--   b. give authenticated and service_role a direct EXECUTE grant on every non-trigger
--      function they could execute before (often only through PUBLIC), so logged-in
--      users and the server lose nothing. Functions earlier migrations deliberately closed
--      to authenticated are NOT reopened. Trigger functions keep their authenticated /
--      service_role grants as they are (triggers fire without an EXECUTE check);
--   c. re-grant anon only for the allowlist below;
--   d. stop default privileges from giving anon EXECUTE on functions created later;
--   e. pin search_path on the 7 SECURITY DEFINER functions that had none.
-- No function body changes.

do $$
declare
  -- Functions the app calls while nobody is logged in. Each entry: the identity
  -- signature as regprocedure text, plus a comment saying why anon needs it.
  -- SEC-1 audit (login, forgot / update / set password, auth callback,
  -- /api/public-config, tenant resolution, proxy, cron routes, workflows): none.
  -- The tenant lookup (erp_tenant_runtime) lives in the control-plane database and
  -- is called there with its service-role key, not here.
  anon_allowlist constant text[] := array[]::text[];

  fn record;
  sig text;
  auth_had boolean;
  svc_had boolean;
begin
  for fn in
    select p.oid,
           p.proname,
           pg_get_function_identity_arguments(p.oid) as args,
           p.prorettype in ('trigger'::regtype, 'event_trigger'::regtype) as is_trigger
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind in ('f', 'p')
       -- functions installed by an extension keep the extension's own grants
       and not exists (
         select 1 from pg_depend d
          where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
       )
  loop
    sig := format('public.%I(%s)', fn.proname, fn.args);

    -- What authenticated / service_role can execute today, directly or through PUBLIC.
    -- Internal helpers that earlier migrations deliberately closed to authenticated
    -- (stock_move, _lot_check_choice, _imports_cash_out, guard internals, ...) stay closed.
    auth_had := has_function_privilege('authenticated', fn.oid, 'EXECUTE');
    svc_had := has_function_privilege('service_role', fn.oid, 'EXECUTE');

    -- a. not PUBLIC, not anon.
    execute format('revoke execute on function %s from public, anon', sig);

    -- b. logged-in users and the server keep exactly the access they had, now as a
    --    direct grant instead of through PUBLIC; RLS and the function's own checks still
    --    decide what they may do.
    if not fn.is_trigger then
      if auth_had then
        execute format('grant execute on function %s to authenticated', sig);
      end if;
      if svc_had then
        execute format('grant execute on function %s to service_role', sig);
      end if;
    end if;
  end loop;

  -- c. allowlist
  foreach sig in array anon_allowlist loop
    if to_regprocedure(sig) is null then
      raise notice 'SEC-1: allowlisted function % does not exist, skipped', sig;
    else
      execute format('grant execute on function %s to anon', to_regprocedure(sig));
    end if;
  end loop;
end
$$;

-- d. Functions created later. On Supabase, postgres (and supabase_admin) have per-schema
-- default privileges that grant EXECUTE on new functions in public to anon. Remove anon
-- (and PUBLIC, for the per-schema entry) for every function-creating role we can act for.
-- Note: Postgres' global default (EXECUTE to PUBLIC on every new function) cannot be
-- removed per schema; supabase/tests/function_grants.sql fails CI when a new migration
-- leaves a function executable by anon, so every migration must revoke it explicitly.
do $$
declare
  r text;
begin
  foreach r in array array['postgres', 'supabase_admin'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      continue;
    end if;
    if not pg_has_role(current_user, r, 'USAGE') then
      raise notice 'SEC-1: % cannot change default privileges of %, skipped', current_user, r;
      continue;
    end if;
    execute format(
      'alter default privileges for role %I in schema public revoke execute on functions from public, anon', r);
  end loop;
end
$$;

-- e. Fixed search_path on SECURITY DEFINER functions that had none.
do $$
declare
  sig text;
begin
  foreach sig in array array[
    'public._apply_table_rls(regclass,text,text,text)',
    'public.check_payment_permissions(uuid,text)',
    'public.post_cash_transaction(jsonb)',
    'public.post_sale(uuid,uuid,uuid,uuid,jsonb,numeric,text)',
    'public.void_sale_invoice(uuid)',
    'public.complete_custom_production_delivery_atomic(uuid,uuid)',
    'public.void_purchase_invoice(uuid)'
  ] loop
    if to_regprocedure(sig) is null then
      raise notice 'SEC-1: % no longer exists, search_path not set', sig;
    else
      execute format('alter function %s set search_path = public, pg_temp', to_regprocedure(sig));
    end if;
  end loop;
end
$$;
