-- 【記録用・読み取りだけ】今の権限設定（RLS・ポリシー・表と関数の権限）を1つのJSONで書き出す。
-- Supabase の SQL エディタで実行し、結果を保存しておく。DBは何も変わらない。お客様の情報は含まれない。
select jsonb_pretty(jsonb_build_object(
  'recorded_at', now(),
  'tables', (select jsonb_agg(jsonb_build_object('table', c.relname, 'kind', c.relkind, 'rls', c.relrowsecurity, 'force_rls', c.relforcerowsecurity, 'acl', c.relacl::text) order by c.relname)
               from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')),
  'column_acl', (select jsonb_agg(jsonb_build_object('table', a.attrelid::regclass::text, 'column', a.attname, 'acl', a.attacl::text))
               from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'public'::regnamespace and a.attacl is not null),
  'policies', (select jsonb_agg(to_jsonb(p) order by p.tablename, p.policyname) from pg_policies p where p.schemaname = 'public'),
  'functions', (select jsonb_agg(jsonb_build_object('function', f.oid::regprocedure::text, 'security_definer', f.prosecdef, 'acl', f.proacl::text) order by f.proname)
               from pg_proc f where f.pronamespace = 'public'::regnamespace),
  'foreign_keys', (select jsonb_agg(jsonb_build_object('table', k.conrelid::regclass::text, 'def', pg_get_constraintdef(k.oid)))
               from pg_constraint k where k.contype = 'f' and k.connamespace = 'public'::regnamespace),
  'realtime', (select jsonb_agg(tablename) from pg_publication_tables where pubname = 'supabase_realtime')
)) as permissions;
