-- 顧客の統合・完全削除を、DB側の1つの処理にまとめる（途中で1つでも失敗したら、すべて取り消される）。
-- 管理画面が中継API（/api/admin/db/rest/v1/rpc/*）から呼ぶ。公開キー（anon / authenticated）からは呼べない。
-- オーナーが Supabase の SQL エディタで実行する。何度実行しても同じ結果になる。既存のデータは変えない。
--
-- 顧客に紐付く表を新しく作ったとき（からだの通信簿など）は、必ず両方の処理に加えること。
-- 加え忘れた表に外部キーがあれば、統合・削除は失敗してすべて取り消される（データは壊れない）。

create or replace function public.admin_merge_customers(p_target uuid, p_source uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  src public.customers%rowtype;
  n int;
begin
  if p_target is null or p_source is null or p_target = p_source then
    raise exception '統合するお客様の指定が正しくありません';
  end if;
  -- 同時に会計などでポイントが変わらないよう、2人とも押さえる（順番を固定してデッドロックを防ぐ）
  perform 1 from customers where id in (p_target, p_source) order by id for update;
  get diagnostics n = row_count;
  if n <> 2 then raise exception '統合するお客様が見つかりません'; end if;
  select * into src from customers where id = p_source;

  update bookings            set customer_id = p_target where customer_id = p_source;
  update payments            set customer_id = p_target where customer_id = p_source;
  update gift_tickets        set customer_id = p_target where customer_id = p_source;
  update gift_ticket_logs    set customer_id = p_target where customer_id = p_source;
  update notifications       set customer_id = p_target where customer_id = p_source;
  update admin_notifications set customer_id = p_target where customer_id = p_source;
  update line_messages       set customer_id = p_target where customer_id = p_source;
  update intake_forms        set customer_id = p_target where customer_id = p_source;

  -- 同じ端末の通知登録が両方にあるときは、統合先の分を残す
  delete from push_subscriptions s using push_subscriptions t
   where s.customer_id = p_source and t.customer_id = p_target and s.endpoint = t.endpoint;
  update push_subscriptions  set customer_id = p_target where customer_id = p_source;

  -- フォローの記録（customer_id は文字列）。同じ種類・同じ来院日の記録が両方にあるときは、統合先の分を残す
  delete from followup_logs s using followup_logs t
   where s.customer_id = p_source::text and t.customer_id = p_target::text
     and s.kind = t.kind and s.visit_date = t.visit_date;
  update followup_logs       set customer_id = p_target::text where customer_id = p_source::text;

  delete from customers where id = p_source;
  get diagnostics n = row_count;
  if n <> 1 then raise exception '統合元のお客様を削除できませんでした'; end if;

  -- ポイントは合計する。LINE連携は、統合先に無いときだけ引き継ぐ
  update customers
     set points = coalesce(points, 0) + coalesce(src.points, 0),
         line_user_id = coalesce(nullif(line_user_id, ''), src.line_user_id)
   where id = p_target;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.admin_delete_customer(p_customer uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  n int;
begin
  perform 1 from customers where id = p_customer for update;
  if not found then raise exception '削除するお客様が見つかりません'; end if;

  -- 会計（顧客の記録がなく、このお客様の予約だけに紐付く会計も含む）
  create temp table _del_payments on commit drop as
    select id from payments
     where customer_id = p_customer
        or (customer_id is null and booking_id in (select id from bookings where customer_id = p_customer));
  delete from payment_items   where payment_id in (select id from _del_payments);
  delete from payment_methods where payment_id in (select id from _del_payments);
  delete from payments        where id in (select id from _del_payments);

  delete from admin_notifications
   where customer_id = p_customer
      or (customer_id is null and booking_id in (select id from bookings where customer_id = p_customer));
  delete from gift_tickets       where customer_id = p_customer;
  delete from gift_ticket_logs   where customer_id = p_customer;
  delete from notifications      where customer_id = p_customer;
  delete from line_messages      where customer_id = p_customer;
  delete from push_subscriptions where customer_id = p_customer;
  delete from intake_forms       where customer_id = p_customer;
  delete from followup_logs      where customer_id = p_customer::text;
  delete from bookings           where customer_id = p_customer;
  delete from customers          where id = p_customer;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'お客様を削除できませんでした'; end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.admin_merge_customers(uuid, uuid) from public, anon, authenticated;
revoke all on function public.admin_delete_customer(uuid)       from public, anon, authenticated;
grant execute on function public.admin_merge_customers(uuid, uuid) to service_role;
grant execute on function public.admin_delete_customer(uuid)       to service_role;

-- 中継APIからすぐ呼べるようにする
notify pgrst, 'reload schema';
