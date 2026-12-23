-- 【閉じる】公開キー（anon / authenticated）から表を読み書きできないようにする
-- ・先に 2026-12-close-tables-0-setup.sql を1回実行しておくこと。
-- ・営業時間外に、1行ずつ選んで実行する。1行ごとに「確認」の画面が動くことを確かめてから次へ進む。
-- ・対になるファイル：2026-12-close-tables-2-reopen.sql（戻す）
-- ・始める前に：DBのバックアップを取り、両院の管理画面をすべて再読み込みしておくこと。

-- ■ 1日目の最初：使っていない空の表（画面にもサーバーにも使っている所はない）
--    確認：管理画面とお客様の予約画面が今までどおり開くこと
select ops_private.close_table('coupons');
select ops_private.close_table('coupon_tickets');
select ops_private.close_table('messages');
select ops_private.close_table('reminders');
select ops_private.close_table('tickets');

-- ■ 1日目：LINEのやり取り
--    確認：管理画面のトーク（受信・返信・既読）
select ops_private.close_table('line_messages');

-- ■ 2日目：お知らせ
--    確認：管理画面の通知の一覧と個別送信、お客様のマイページのお知らせ
select ops_private.close_table('notifications');
select ops_private.close_table('admin_notifications');
select ops_private.close_table('push_subscriptions');

-- ■ 3日目：会計・金券
--    確認：会計の確定と取り消し、日報・月報、金券の発行・使用・一覧
select ops_private.close_table('payments');
select ops_private.close_table('payment_items');
select ops_private.close_table('payment_methods');
select ops_private.close_table('gift_tickets');
select ops_private.close_table('gift_ticket_logs');
select ops_private.close_table('gift_ticket_templates');

-- ■ 4日目：お客様
--    確認：顧客の検索・登録・編集、QR受付、LINEログイン、マイページ
select ops_private.close_table('customers');

-- ■ 5日目：予約
--    確認：予約表、予約の登録・変更・取消（管理画面とお客様の両方）、リマインド
select ops_private.close_table('bookings');

-- ■ 6日目：設定・シフトなど
--    確認：予約画面の空き時間の表示、シフト・メニューの編集
select ops_private.close_table('staff_members');
select ops_private.close_table('course_menus');
select ops_private.close_table('sub_menus');
select ops_private.close_table('products');
select ops_private.close_table('shifts');
select ops_private.close_table('shift_plans');
select ops_private.close_table('blocks');
select ops_private.close_table('time_extensions');
select ops_private.close_table('store_settings');
select ops_private.close_table('followup_logs');

-- ■ 最後：ログイン失敗の記録（お客様の画面から追加だけできるようにして閉じる）と、DBの関数
--    確認：会計を確定すると、新しいお客様に顧客番号が付くこと
select ops_private.close_table('auth_error_logs', true);
select ops_private.close_functions();

-- ■ 閉じ終わったかの確認（読み取りだけ。public_read / public_write が true の表は、公開キーから読める／書けるまま）
select c.relname as table_name,
       has_table_privilege('anon', c.oid, 'select') as public_read,
       has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete') as public_write
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m') order by 2 desc, 3 desc, 1;
