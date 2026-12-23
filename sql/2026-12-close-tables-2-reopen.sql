-- 【戻す】閉じる直前の権限にそのまま戻す
-- ・先に 2026-12-close-tables-0-setup.sql を1回実行しておくこと。
-- ・営業時間外に、1行ずつ選んで実行する。困っている画面に関わる行だけを実行すればよい。閉じていない表に実行しても何も起きない。
-- ・対になるファイル：2026-12-close-tables-1-close.sql（閉じる）

-- ■ 1日目の最初：使っていない空の表（画面にもサーバーにも使っている所はない）
select ops_private.reopen_table('coupons');
select ops_private.reopen_table('coupon_tickets');
select ops_private.reopen_table('messages');
select ops_private.reopen_table('reminders');
select ops_private.reopen_table('tickets');

-- ■ 1日目：LINEのやり取り
select ops_private.reopen_table('line_messages');

-- ■ 2日目：お知らせ
select ops_private.reopen_table('notifications');
select ops_private.reopen_table('admin_notifications');
select ops_private.reopen_table('push_subscriptions');

-- ■ 3日目：会計・金券
select ops_private.reopen_table('payments');
select ops_private.reopen_table('payment_items');
select ops_private.reopen_table('payment_methods');
select ops_private.reopen_table('gift_tickets');
select ops_private.reopen_table('gift_ticket_logs');
select ops_private.reopen_table('gift_ticket_templates');

-- ■ 4日目：お客様
select ops_private.reopen_table('customers');

-- ■ 5日目：予約
select ops_private.reopen_table('bookings');

-- ■ 6日目：設定・シフトなど
select ops_private.reopen_table('staff_members');
select ops_private.reopen_table('course_menus');
select ops_private.reopen_table('sub_menus');
select ops_private.reopen_table('products');
select ops_private.reopen_table('shifts');
select ops_private.reopen_table('shift_plans');
select ops_private.reopen_table('blocks');
select ops_private.reopen_table('time_extensions');
select ops_private.reopen_table('store_settings');
select ops_private.reopen_table('followup_logs');

-- ■ ログイン失敗の記録と、DBの関数
select ops_private.reopen_table('auth_error_logs');
select ops_private.reopen_functions();

-- いま閉じているものの一覧
select name, closed_at from ops_private.closed_objects order by closed_at;
