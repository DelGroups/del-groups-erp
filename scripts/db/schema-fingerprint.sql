-- TEST-1: one line per object of the public schema that a re-run migration can change:
--   <kind>|<name>|<md5>   for functions (definition, sorted grants, owner), views (definition, options,
--   grants), triggers, row-level policies, column defaults and the grants / RLS flag of tables and sequences.
-- CI saves it right after the build and again after the SQL test suite; the two must be equal (a test that
-- re-runs an older migration and keeps it would leave an older body behind for every later test).
--   psql "$DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 -f scripts/db/schema-fingerprint.sql > before.txt
select kind || '|' || name || '|' || md5(body) from (
  select 'function' as kind, p.oid::regprocedure::text as name,
         pg_get_functiondef(p.oid) || coalesce(array(select a::text from unnest(p.proacl) a order by 1)::text, 'default')
           || pg_get_userbyid(p.proowner) as body
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
  union all
  select 'view', c.oid::regclass::text,
         pg_get_viewdef(c.oid) || coalesce(c.reloptions::text, '') || coalesce(array(select a::text from unnest(c.relacl) a order by 1)::text, 'default')
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
  union all
  select 'trigger', t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
  union all
  select 'policy', tablename || '.' || policyname, row(permissive, roles, cmd, qual, with_check)::text
  from pg_policies where schemaname = 'public'
  union all
  select 'default', c.oid::regclass::text || '.' || a.attname, pg_get_expr(d.adbin, d.adrelid)
  from pg_attrdef d
  join pg_class c on c.oid = d.adrelid
  join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
  where c.relnamespace = 'public'::regnamespace
  union all
  select 'grants', c.oid::regclass::text,
         coalesce(array(select a::text from unnest(c.relacl) a order by 1)::text, 'default') || c.relrowsecurity::text
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'S', 'f')
) x
order by 1;
