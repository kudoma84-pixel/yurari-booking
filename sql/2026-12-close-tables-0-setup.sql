-- 公開キーから表を閉じる・戻すための道具を用意する（これだけでは何も閉じない。データも変えない）。
-- オーナーが Supabase の SQL エディタで1回実行する。何度実行しても同じ結果になる。
--
--   閉じる： select ops_private.close_table('表の名前');
--   戻す　： select ops_private.reopen_table('表の名前');
--
-- 閉じる直前の権限（RLS・ポリシー・表の権限）を ops_private.closed_objects に自動で控え、戻すときはそのとおりに戻す。
-- ops_private は公開キーからも中継APIからも見えない。

create schema if not exists ops_private;
revoke all on schema ops_private from public, anon, authenticated;

create table if not exists ops_private.closed_objects (
  name        text primary key,
  restore_sql text[] not null,
  closed_at   timestamptz not null default now()
);

-- p_keep_insert = true … 公開キーからの「追加」だけを残す（ログイン失敗の記録 auth_error_logs 用）
create or replace function ops_private.close_table(p_table text, p_keep_insert boolean default false)
returns text language plpgsql set search_path = pg_catalog as $$
declare
  rel   regclass := to_regclass(format('public.%I', p_table));
  sqls  text[] := '{}';
  r     record;
begin
  if rel is null then raise exception '表 % がありません', p_table; end if;
  if exists (select 1 from ops_private.closed_objects where name = p_table) then
    return p_table || ' はすでに閉じています（何もしていません）';
  end if;

  -- 1. 今の状態に戻すSQLを控える
  select format('alter table public.%I %s row level security', p_table, case when c.relrowsecurity then 'enable' else 'disable' end) as q
    into r from pg_class c where c.oid = rel;
  sqls := sqls || r.q;
  for r in select * from pg_policies where schemaname = 'public' and tablename = p_table loop
    sqls := sqls || (format('create policy %I on public.%I as %s for %s to %s', r.policyname, p_table, r.permissive, r.cmd,
        (select string_agg(case when x = 'public' then 'public' else quote_ident(x) end, ', ') from unnest(r.roles) x))
      || coalesce(' using (' || r.qual || ')', '') || coalesce(' with check (' || r.with_check || ')', ''));
  end loop;
  for r in select a.privilege_type p, a.is_grantable g, case when a.grantee = 0 then 'public' else quote_ident(a.grantee::regrole::text) end who
             from pg_class c, aclexplode(c.relacl) a
            where c.oid = rel and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole)) loop
    sqls := sqls || format('grant %s on public.%I to %s%s', r.p, p_table, r.who, case when r.g then ' with grant option' else '' end);
  end loop;
  for r in select t.attname col, a.privilege_type p, case when a.grantee = 0 then 'public' else quote_ident(a.grantee::regrole::text) end who
             from pg_attribute t, aclexplode(t.attacl) a
            where t.attrelid = rel and t.attacl is not null and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole)) loop
    sqls := sqls || format('grant %s (%I) on public.%I to %s', r.p, r.col, p_table, r.who);
  end loop;
  insert into ops_private.closed_objects(name, restore_sql) values (p_table, sqls);

  -- 2. 閉じる
  if p_keep_insert then
    execute format('revoke select, update, delete, truncate, references, trigger on public.%I from public, anon, authenticated', p_table);
    return p_table || ' は公開キーからの追加だけを残して閉じました';
  end if;
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = p_table loop
    execute format('drop policy %I on public.%I', r.policyname, p_table);
  end loop;
  execute format('alter table public.%I enable row level security', p_table);
  execute format('revoke all on public.%I from public, anon, authenticated', p_table);
  return p_table || ' を閉じました';
end $$;

create or replace function ops_private.reopen_table(p_table text)
returns text language plpgsql set search_path = pg_catalog as $$
declare
  sqls text[];
  s    text;
  r    record;
begin
  select restore_sql into sqls from ops_private.closed_objects where name = p_table for update;
  if not found then return p_table || ' は閉じていません（何もしていません）'; end if;
  -- 閉じたあとに付いたポリシー・権限を外してから、控えのとおりに戻す
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = p_table loop
    execute format('drop policy %I on public.%I', r.policyname, p_table);
  end loop;
  execute format('revoke all on public.%I from public, anon, authenticated', p_table);
  foreach s in array sqls loop execute s; end loop;
  delete from ops_private.closed_objects where name = p_table;
  return p_table || ' を閉じる前の状態に戻しました';
end $$;

-- DBの関数（顧客番号の採番・ポイント加算）を、公開キーから呼べないようにする／戻す
create or replace function ops_private.close_functions()
returns text language plpgsql set search_path = pg_catalog as $$
declare
  f record;
  r record;
  sqls text[];
begin
  for f in select oid, oid::regprocedure::text sig, proacl, proowner from pg_proc
            where pronamespace = 'public'::regnamespace and proname in ('assign_customer_number', 'increment_points') loop
    continue when exists (select 1 from ops_private.closed_objects where name = 'function ' || f.sig);
    sqls := '{}';
    for r in select case when a.grantee = 0 then 'public' else quote_ident(a.grantee::regrole::text) end who
               from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
              where a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole) loop
      sqls := sqls || format('grant execute on function %s to %s', f.sig, r.who);
    end loop;
    insert into ops_private.closed_objects(name, restore_sql) values ('function ' || f.sig, sqls);
    execute format('grant execute on function %s to service_role', f.sig);
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
  return '関数を閉じました';
end $$;

create or replace function ops_private.reopen_functions()
returns text language plpgsql set search_path = pg_catalog as $$
declare
  o record;
  s text;
begin
  for o in select * from ops_private.closed_objects where name like 'function %' loop
    foreach s in array o.restore_sql loop execute s; end loop;
    delete from ops_private.closed_objects where name = o.name;
  end loop;
  return '関数を閉じる前の状態に戻しました';
end $$;

revoke all on all functions in schema ops_private from public, anon, authenticated;
revoke all on all tables    in schema ops_private from public, anon, authenticated;
