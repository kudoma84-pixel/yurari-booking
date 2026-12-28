-- /first の画面ごとの記録を受け入れるため、form_events.kind に値の制限（CHECK制約）があれば、新しい種類を足して作り直す。
-- 制限が無ければ何も変えない。記録済みのデータは変わらない。何度流しても同じ結果になる。PRのマージ前に流す。
do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'kind'
    where c.conrelid = 'public.form_events'::regclass
      and c.contype = 'c'
      and c.conkey = array[a.attnum]   -- kind だけを見ている制約に限る
  loop
    execute format('alter table public.form_events drop constraint %I', r.conname);
    n := n + 1;
  end loop;
  if n > 0 then
    alter table public.form_events add constraint form_events_kind_check check (kind in (
      'arrive', 'done',
      'step_line_tap', 'step_email_tap', 'step_terms', 'step_store',
      'step_menu', 'step_slot', 'step_profile', 'step_confirm'
    ));
  end if;
end $$;

-- 確認：form_events に残っている制約の一覧（読み取りだけ）
select conname as "制約", pg_get_constraintdef(oid) as "内容"
from pg_constraint
where conrelid = 'public.form_events'::regclass
order by conname;
