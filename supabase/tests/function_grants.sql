-- Checks supabase/migrations/20261205100000_revoke_anon_function_execute.sql (SEC-1) on a database
-- built with scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line
-- prints ALL CHECKS PASSED.
--
-- 1. No non-trigger function in schema public is executable by anon, except the allowlist below
--    (keep it equal to anon_allowlist in the migration; a new entry needs a reason there).
-- 2. Every SECURITY DEFINER function in public has a fixed search_path.
-- 3. Logged-in users can still execute the functions the sales, purchases, cash and payments
--    pages call (internal helpers that were closed to authenticated before stay closed).
-- 4. anon really is refused (a write function called as anon fails with insufficient_privilege).
-- This also fails when a later migration adds a function and forgets
-- "revoke execute on function ... from public, anon".

begin;

do $$
declare
  anon_allowlist constant text[] := array[]::text[];
  bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by 1) into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
     and has_function_privilege('anon', p.oid, 'EXECUTE')
     and not exists (select 1 from unnest(anon_allowlist) a
                      where to_regprocedure(a) = p.oid);
  if bad is not null then
    raise exception 'FAIL functions executable by anon (revoke execute ... from public, anon, or allowlist with a reason): %', bad;
  end if;

  select string_agg(p.oid::regprocedure::text, ', ' order by 1) into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c
                      where c like 'search_path=%');
  if bad is not null then
    raise exception 'FAIL SECURITY DEFINER functions without a fixed search_path: %', bad;
  end if;

  select string_agg(s, ', ' order by s) into bad
    from unnest(array[
      'public.save_sales_invoice_draft(jsonb)',
      'public.post_sales_invoice_draft(uuid)',
      'public.cancel_sales_invoice_atomic(uuid,text)',
      'public.save_purchase_invoice_draft(jsonb)',
      'public.post_purchase_invoice_draft(uuid)',
      'public.cancel_purchase_invoice_atomic(uuid,text)',
      'public.post_cash_transaction(jsonb)',
      'public.post_cash_transfer(jsonb)',
      'public.create_partner_payment(jsonb)',
      'public.peek_next_sales_doc_no(text)',
      'public.peek_next_purchase_doc_no(text)',
      'public.user_has_permission(text)'
    ]) s
   where to_regprocedure(s) is null
      or not has_function_privilege('authenticated', to_regprocedure(s), 'EXECUTE')
      or not has_function_privilege('service_role', to_regprocedure(s), 'EXECUTE');
  if bad is not null then
    raise exception 'FAIL app functions missing or not executable by authenticated / service_role: %', bad;
  end if;
end $$;

-- anon calling a SECURITY DEFINER write function is refused before the body runs.
set local role anon;
do $$
begin
  begin
    perform public.delete_document_cash_transactions('SEC1-TEST', '00000000-0000-0000-5ec1-000000000001'::uuid, null);
    raise exception 'FAIL anon executed delete_document_cash_transactions';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'ALL CHECKS PASSED';
rollback;
