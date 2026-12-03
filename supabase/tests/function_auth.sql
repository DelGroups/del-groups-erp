-- Checks supabase/migrations/20261208100000_function_permission_checks.sql (SEC-2) on a database
-- built with scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line
-- prints ALL CHECKS PASSED.
--
-- 1. No SECURITY DEFINER function in public that writes data is executable by logged-in users
--    without a check on the caller (auth.uid(), a permission helper). Fails when a later migration
--    adds one and forgets the check or "revoke execute ... from authenticated".
-- 2. The functions SEC-2 closed are not executable by authenticated, still by service_role.
-- 3. A logged-in user without the permission is refused by each checked function (42501); a user
--    with it, an admin and the service role get past the check.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select v.name, v.perms::jsonb, 'SEC-2 test', false
  from (values
    ('SEC2 test: none', '{}'),
    ('SEC2 test: expenses', '{"can_manage_expenses": true}'),
    ('SEC2 test: purchases', '{"can_create_purchase": true}'),
    ('SEC2 test: sales', '{"can_create_invoice": true}'),
    ('SEC2 test: production', '{"can_manage_production": true}')
  ) as v(name, perms)
 where not exists (select 1 from public.roles r where r.name = v.name);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-5ec2-00000000000a', 'sec2-a@example.test', '{"full_name": "SEC2 Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-5ec2-000000000000', 'sec2-n@example.test', '{"full_name": "SEC2 None", "role_name": "SEC2 test: none"}'),
  ('00000000-0000-0000-5ec2-00000000000e', 'sec2-e@example.test', '{"full_name": "SEC2 Expenses", "role_name": "SEC2 test: expenses"}'),
  ('00000000-0000-0000-5ec2-00000000000b', 'sec2-b@example.test', '{"full_name": "SEC2 Purchases", "role_name": "SEC2 test: purchases"}'),
  ('00000000-0000-0000-5ec2-000000000005', 'sec2-s@example.test', '{"full_name": "SEC2 Sales", "role_name": "SEC2 test: sales"}'),
  ('00000000-0000-0000-5ec2-00000000000f', 'sec2-p@example.test', '{"full_name": "SEC2 Production", "role_name": "SEC2 test: production"}')
on conflict (id) do nothing;
update public.profiles set is_active = true,
       role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
 where id = '00000000-0000-0000-5ec2-00000000000a';
update public.profiles p set is_active = true, role_id = r.id
  from (values
    ('00000000-0000-0000-5ec2-000000000000'::uuid, 'SEC2 test: none'),
    ('00000000-0000-0000-5ec2-00000000000e'::uuid, 'SEC2 test: expenses'),
    ('00000000-0000-0000-5ec2-00000000000b'::uuid, 'SEC2 test: purchases'),
    ('00000000-0000-0000-5ec2-000000000005'::uuid, 'SEC2 test: sales'),
    ('00000000-0000-0000-5ec2-00000000000f'::uuid, 'SEC2 test: production')
  ) as v(id, role_name)
  join public.roles r on r.name = v.role_name
 where p.id = v.id;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.as_server() returns void language sql as $$
  select set_config('request.jwt.claims', '', true);
$$;
-- The SQLSTATE a statement fails with ('ok' when it succeeds). Runs as the role set before it.
create or replace function pg_temp.state_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
grant execute on function pg_temp.state_of(text) to authenticated;

-- 1 + 2: grants -------------------------------------------------------------------------------
do $$
declare
  bad text;
begin
  -- Writers callable by authenticated must check the caller themselves or through a helper.
  select string_agg(p.oid::regprocedure::text, ', ' order by 1) into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prokind = 'f'
     and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
     and has_function_privilege('authenticated', p.oid, 'EXECUTE')
     and regexp_replace(p.prosrc, '--[^\n]*', '', 'g') ~* '\m(insert\s+into|update\s+[a-z_.]+\s+(as\s+\w+\s+)?set|delete\s+from)'
     and regexp_replace(p.prosrc, '--[^\n]*', '', 'g') !~* '(auth\.(uid|role|jwt)|has_permission|require_permission|_require_any_permission|user_is_admin|\mis_admin\s*\(|_authorize\s*\(|_require\s*\(|_is_admin\s*\(|_can\w*\s*\(|\m\w+_can\s*\(|check_payment_permissions|current_user_permissions|effective_user_permissions|is_active_user|current_user_role_name)';
  if bad is not null then
    raise exception 'FAIL SECURITY DEFINER writers executable by authenticated with no caller check: %', bad;
  end if;

  select string_agg(s, ', ' order by s) into bad
    from unnest(array[
      'public.stock_move(uuid,uuid,numeric,boolean)',
      'public.post_cash_transaction(uuid,text,numeric,text,text,uuid,text,uuid)',
      'public.refresh_customer_ar_balance(uuid)',
      'public.refresh_supplier_ap_balance(uuid)',
      'public.reverse_document_cash_transactions(text,uuid,text,text)',
      'public.log_erp_event(text,text,uuid,jsonb,uuid,text,jsonb)',
      'public.next_sales_doc_no(text)',
      'public.next_purchase_doc_no(text)',
      'public.adjust_warehouse_stock(uuid,uuid,numeric)',
      'public.merge_partners(uuid,uuid)',
      'public.create_product_with_bom_atomic(jsonb,jsonb,boolean)',
      'public.import_shipment_save_draft(uuid,jsonb,jsonb,jsonb,jsonb,uuid)',
      'public.rollback_mixed_dimensional_sale(uuid)'
    ]) s
   where to_regprocedure(s) is null
      or has_function_privilege('authenticated', to_regprocedure(s), 'EXECUTE')
      or not has_function_privilege('service_role', to_regprocedure(s), 'EXECUTE');
  if bad is not null then
    raise exception 'FAIL closed functions missing, executable by authenticated or not by service_role: %', bad;
  end if;

  select string_agg(s, ', ' order by s) into bad
    from unnest(array[
      'public.create_manual_expense_transaction(text,numeric,uuid,text,text,uuid)',
      'public.rate_supplier_delivery(uuid,integer,integer,text)',
      'public.process_mixed_dimensional_sale(uuid,uuid,text,text,numeric,integer,uuid)',
      'public.post_production_expense_cash(uuid,numeric,text,text,uuid,uuid)'
    ]) s
   where to_regprocedure(s) is null
      or not has_function_privilege('authenticated', to_regprocedure(s), 'EXECUTE');
  if bad is not null then
    raise exception 'FAIL checked functions missing or not executable by authenticated: %', bad;
  end if;
end $$;

-- 3: callers ------------------------------------------------------------------------------------
do $$
declare
  n uuid := '00000000-0000-0000-5ec2-000000000000';
  calls constant text[] := array[
    -- [function, call, user with the permission]
    'create_manual_expense_transaction', $q$select public.create_manual_expense_transaction('SEC2', 1, '00000000-0000-0000-5ec2-0000000000c1')$q$, '00000000-0000-0000-5ec2-00000000000e',
    'rate_supplier_delivery', $q$select public.rate_supplier_delivery('00000000-0000-0000-5ec2-0000000000c2', 5, 5)$q$, '00000000-0000-0000-5ec2-00000000000b',
    'process_mixed_dimensional_sale', $q$select public.process_mixed_dimensional_sale('00000000-0000-0000-5ec2-0000000000c3', '00000000-0000-0000-5ec2-0000000000c4', 'dimensional', 'full_sheet', 1, 1, null)$q$, '00000000-0000-0000-5ec2-000000000005',
    'post_production_expense_cash', $q$select public.post_production_expense_cash('00000000-0000-0000-5ec2-0000000000c1', 1, 'SEC2', 'SEC2', '00000000-0000-0000-5ec2-0000000000c5')$q$, '00000000-0000-0000-5ec2-00000000000f'
  ];
  i int;
  st text;
begin
  for i in 1 .. array_length(calls, 1) / 3 loop
    -- Without the permission: refused.
    perform pg_temp.as_user(n);
    execute 'set local role authenticated';
    st := pg_temp.state_of(calls[i * 3 - 1]);
    execute 'reset role';
    if st <> '42501' then
      raise exception 'FAIL % without the permission: % (expected 42501)', calls[i * 3 - 2], st;
    end if;

    -- With it, as admin and as the service role: past the check (the made-up ids fail later, or not at all).
    perform pg_temp.as_user(calls[i * 3]::uuid);
    execute 'set local role authenticated';
    st := pg_temp.state_of(calls[i * 3 - 1]);
    execute 'reset role';
    if st = '42501' then raise exception 'FAIL % refused a user with the permission', calls[i * 3 - 2]; end if;

    perform pg_temp.as_user('00000000-0000-0000-5ec2-00000000000a');
    execute 'set local role authenticated';
    st := pg_temp.state_of(calls[i * 3 - 1]);
    execute 'reset role';
    if st = '42501' then raise exception 'FAIL % refused an admin', calls[i * 3 - 2]; end if;

    perform pg_temp.as_server();
    execute 'set local role service_role';
    st := pg_temp.state_of(calls[i * 3 - 1]);
    execute 'reset role';
    if st = '42501' then raise exception 'FAIL % refused the service role', calls[i * 3 - 2]; end if;
  end loop;

  -- A closed function called by a logged-in user is refused before its body runs.
  perform pg_temp.as_user('00000000-0000-0000-5ec2-00000000000a');
  execute 'set local role authenticated';
  st := pg_temp.state_of($q$select public.stock_move('00000000-0000-0000-5ec2-0000000000c3', '00000000-0000-0000-5ec2-0000000000c4', 1, false)$q$);
  execute 'reset role';
  if st <> '42501' then raise exception 'FAIL authenticated executed stock_move: %', st; end if;

  -- anon claims never pass the helper.
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  st := pg_temp.state_of($q$select public._require_any_permission(array['can_view_sales'])$q$);
  if st <> '42501' then raise exception 'FAIL anon passed _require_any_permission: %', st; end if;
  perform pg_temp.as_server();
end $$;

select 'ALL CHECKS PASSED';
rollback;
