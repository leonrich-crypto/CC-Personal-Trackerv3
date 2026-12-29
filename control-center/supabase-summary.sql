-- Control Center: one read-only summary of this Supabase project.
-- NOT RUN YET. Leon reviews it first, then runs it in Supabase > SQL Editor.
--
-- What it returns: database size, table names, whether row level security is on,
-- access-rule names, query shapes with their speed, and when the tracker last saved.
-- What it never returns: rows, balances, sync codes, or any saved value.
--
-- It changes no table and no access rule. It adds one private schema with one
-- row (a scrambled copy of the key) and one function. To undo it, see the end.

begin;

create schema if not exists control_center;
revoke all on schema control_center from public, anon, authenticated;

create table if not exists control_center.monitor_key (
  only_row boolean primary key default true check (only_row),
  key_hash text not null
);
alter table control_center.monitor_key enable row level security;
revoke all on control_center.monitor_key from public, anon, authenticated;

create or replace function public.control_center_summary(monitor_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
as $$
declare
  shapes jsonb := '[]'::jsonb;
begin
  -- The key is compared as a SHA-256 fingerprint, so the key itself is never stored.
  if monitor_key is null or length(monitor_key) < 60 or not exists (
    select 1 from control_center.monitor_key k
    where k.key_hash = encode(sha256(convert_to(monitor_key, 'UTF8')), 'hex')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Query speed needs an optional extension. Without it the list is empty.
  begin
    execute $q$
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select left(regexp_replace(regexp_replace(regexp_replace(s.query, '''[^'']*''', '?', 'g'), '\m\d+(\.\d+)?\M', '?', 'g'), '\s+', ' ', 'g'), 160) as shape,
               s.calls, round(s.mean_exec_time::numeric, 2) as avg_ms
        from extensions.pg_stat_statements s
        where s.dbid = (select oid from pg_catalog.pg_database where datname = current_database())
          and s.query ~* '^\s*(select|with|insert|update|delete)\M' and s.query ~* 'tracker_sync' and s.calls > 4
        order by s.mean_exec_time desc limit 5
      ) x $q$ into shapes;
  exception when others then
    shapes := '[]'::jsonb;
  end;

  return jsonb_build_object(
    'version', current_setting('server_version'),
    'database_bytes', pg_catalog.pg_database_size(current_database()),
    'connections', (select count(*) from pg_catalog.pg_stat_activity where datname = current_database()),
    'commits', (select xact_commit from pg_catalog.pg_stat_database where datname = current_database()),
    'rollbacks', (select xact_rollback from pg_catalog.pg_stat_database where datname = current_database()),
    'stats_since', (select stats_reset from pg_catalog.pg_stat_database where datname = current_database()),
    'tracker_saved_at', (select max(updated_at) from public.tracker_sync),
    'tracker_writes', (select n_tup_ins + n_tup_upd from pg_catalog.pg_stat_user_tables where schemaname = 'public' and relname = 'tracker_sync'),
    'tables', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'name', c.relname, 'rls', c.relrowsecurity,
        'bytes', pg_catalog.pg_total_relation_size(c.oid),
        -- Exposed means the public key is allowed to try. The access rules then decide.
        'exposed', n.nspname = 'public' and (pg_catalog.has_table_privilege('anon', c.oid, 'select') or pg_catalog.has_table_privilege('anon', c.oid, 'insert') or pg_catalog.has_table_privilege('anon', c.oid, 'update') or pg_catalog.has_table_privilege('anon', c.oid, 'delete')),
        'policies', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'name', p.policyname, 'command', p.cmd,
            'open', p.permissive = 'PERMISSIVE' and p.roles && array['public', 'anon']::name[]
                    and coalesce(p.qual, 'true') = 'true' and coalesce(p.with_check, 'true') = 'true')), '[]'::jsonb)
          from pg_catalog.pg_policies p where p.schemaname = n.nspname and p.tablename = c.relname)
      ) order by n.nspname, c.relname), '[]'::jsonb)
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname in ('public', 'backup')),
    -- Functions that run with the owner's rights and can be called with the public key.
    'definer_functions', (
      select coalesce(jsonb_agg(f.proname order by f.proname), '[]'::jsonb)
      from pg_catalog.pg_proc f join pg_catalog.pg_namespace n on n.oid = f.pronamespace
      where n.nspname = 'public' and f.prosecdef and f.proname <> 'control_center_summary'
        and pg_catalog.has_function_privilege('anon', f.oid, 'execute')),
    'queries', shapes
  );
end;
$$;

revoke all on function public.control_center_summary(text) from public, authenticated;
grant execute on function public.control_center_summary(text) to anon;

commit;

-- Second step, run on its own: makes a new key and shows it once.
-- Copy the result straight into Cloudflare as SUPABASE_MONITOR_KEY. Don't save it
-- anywhere else or paste it into a chat. Running it again replaces the old key.
--
--   with k as (select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as key),
--   saved as (
--     insert into control_center.monitor_key (only_row, key_hash)
--     select true, encode(sha256(convert_to(key, 'UTF8')), 'hex') from k
--     on conflict (only_row) do update set key_hash = excluded.key_hash returning 1)
--   select key from k, saved;
--
-- To undo everything:
--
--   drop function if exists public.control_center_summary(text);
--   drop schema if exists control_center cascade;
