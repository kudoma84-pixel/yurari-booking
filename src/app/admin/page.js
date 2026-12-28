// admin
"use client";
import React, { useState, useEffect, useRef } from "react";
import { canStaffHandleCourse } from "../_lib/staff-eligibility";
import { isWithinShift, hhmm } from "../_lib/shift-hours";
import { dbTimeIso, toJstDate } from "../_lib/db-time";
import { NewIntakeButton, IntakeCustomerSection, IntakeCardMark, intakeLabelFor } from "./IntakePanels";
import { DB_URL, dbFetch, setAdminDbHooks } from "./_lib/db";


const STORES = [
  { id: "minamiurawa", name: "南浦和本院" },
  { id: "toda", name: "戸田院" },
];

const ADMIN_USERS = [
  { id: "minamiurawa", name: "南浦和本院" },
  { id: "toda", name: "戸田院" },
];
// パスワードはここに書かない（配信ファイルに入るため）。照合は /api/admin/login でサーバー側が行う。

const PAYMENT_METHODS = [
  { id: "cash", name: "現金", icon: "💴" },
  { id: "card", name: "クレジットカード", icon: "💳" },
  { id: "ic", name: "交通系電子マネー", icon: "🚃" },
  { id: "id", name: "iD", icon: "📱" },
  { id: "quicpay", name: "QUICPay", icon: "📱" },
  { id: "paypay", name: "PayPay", icon: "📱" },
  { id: "aupay", name: "auペイ", icon: "📱" },
  { id: "dpay", name: "d払い", icon: "📱" },
  { id: "merpay", name: "メルペイ", icon: "📱" },
  { id: "rakutenpay", name: "楽天ペイ", icon: "📱" },
  { id: "transfer", name: "口座振替", icon: "🏦" },
  { id: "ticket", name: "ゆらり金券", icon: "🎫" },
];

const BASE_SLOTS = [
  "10:00","10:30","11:00","11:30","12:00","12:30","13:00",
  "13:30","14:00","14:30",
  "15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00","19:30"
];
const MORNING_EXT = ["09:00","09:30"];
const EVENING_EXT = ["20:00","20:30"];
const BREAK_SLOTS = ["13:30","14:00","14:30"];
const BREAK_RELEASED_SLOTS = ["13:30","14:00","14:30"];
const DAYS_JP = ["日","月","火","水","木","金","土"];
const DAYS_FULL = ["日曜","月曜","火曜","水曜","木曜","金曜","土曜"];
const NOMINEE_STAFFS = ["工藤昌彦", "久保田誠", "工藤浩哉", "工藤都"];

// ===== 院長料金（院長の施術は、指名料込みの金額を自動で当てる）=====
// 会計画面で、担当が院長の施術の行を次の金額にする。金額はメニュー管理で設定する。
//   新規のお客様（適用開始日以降に初めて来院。ownerPriceCheckOf）… course_menus.owner_price
//   それ以外のお客様 … course_menus.owner_price_existing
// どちらも、売上計上日が OWNER_AUTO_PRICE_START 以降の会計だけ。それより前の会計は当時の運用（指名料は手で足す）のまま、メニューの価格にする。
// 担当が院長でない・使う金額が空のときは、メニューの価格（従来どおり）のまま。
// 新規かどうかの判定に失敗したときは、指名料が抜けないよう既存のお客様の金額にする。
// ★新規のお客様の新料金をやめるときは、適用開始日を未来の日付（例 "2099-01-01"）に書き換えるだけでよい（全員が既存のお客様の金額になる）。
const OWNER_NEW_PRICE_START = "2026-12-28";
// 院長料金の自動適用を始めた日（売上計上日で見る）。過去の会計を開き直したときに金額が変わらないようにするためのもの。
// OWNER_NEW_PRICE_START とは役割が違うので共用しない（共用すると、新料金をやめたときに既存のお客様の指名料まで抜ける）。
// ★自動適用を新規・既存とも全部やめるときは、これを未来の日付に書き換える（全員がメニューの価格に戻り、指名料は手で足す運用になる）。
const OWNER_AUTO_PRICE_START = "2026-12-28";
const isBeforeOwnerAutoPrice = (salesDate) => /^\d{4}-\d{2}-\d{2}$/.test(salesDate || "") && salesDate < OWNER_AUTO_PRICE_START;
// 会計の「修正」で、保存された明細（payment_items）を会計画面の行に戻す。
// basePrice を持たせないので、院長料金の自動適用の対象にならず、当時の金額のまま残る。
// 販売した金券は取り消しで削除されるため、金券の行には「まだ発行し直していない」印（needsTicketReissue）を付ける。
const checkoutItemsFromPaymentItems = (paymentItems) =>
  [...paymentItems].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || ""))).map(i => ({
    type: i.item_type || "course", name: i.item_name || "", price: Number(i.price) || 0, quantity: i.quantity ?? 1,
    ...(i.item_type === "gift" || i.item_type === "ticket" ? { needsTicketReissue: true } : {}),
  }));
// 戻した金券の行のうち、このテンプレートの販売にあたる行（古い会計は「金券販売 」が付かない）
const isRestoredTicketItemOf = (item, templateName) =>
  !!item.needsTicketReissue && (item.name === `金券販売 ${templateName}` || item.name === templateName);
// 「修正」を押しても元の会計を取り消さず、確定したときに新しい会計へ差し替える。「戻る」を押せば何も変わらない。
// ★やめるときは false にする（「修正」を押した時点で会計を取り消し、金券も取り消してから作り直す、以前の動きに戻る）
const REVISE_WITHOUT_CANCEL = true;
// 通常の会計で、通信が途切れても同じ予約の会計を二重に残さない。
//   ・確定の前に、その予約の会計がすでに保存されていないかを確かめる
//   ・会計の id を画面側で決めて送り、保存に失敗したら作りかけを消してから知らせる
// ★やめるときは false にする（確かめずに保存し、失敗しても作りかけを消さない、以前の動きに戻る）
const GUARD_DUPLICATE_PAYMENT = true;
// 修正画面に出す明細。元の会計の明細を引き継ぐ。
// 金券の行には carriedTicket を付ける（金券は元の会計で発行済みで、そのまま残っているという印）。
// 自動適用を始めた日以降の会計は、予約の施術の行だけを予約から組み立て直し（courseItem）、院長料金の自動適用の対象にする。ほかの行はそのまま引き継ぐ。
const revisionItemsOf = (paymentItems, booking, salesDate, courseItem) => {
  const saved = checkoutItemsFromPaymentItems(paymentItems).map(({ needsTicketReissue, ...i }) => needsTicketReissue ? { ...i, carriedTicket: true } : i);
  if (saved.length === 0) return [courseItem || courseCheckoutItem(null, booking)];
  if (isBeforeOwnerAutoPrice(salesDate) || !courseItem) return saved;
  let idx = saved.findIndex(i => i.type === "course" && i.name === booking.course_name);
  if (idx < 0) idx = saved.findIndex(i => i.type === "course");
  return idx < 0 ? saved : saved.map((i, k) => k === idx ? { ...courseItem, quantity: i.quantity } : i);
};
// 修正画面に出す支払い方法。金券払いの行には carried を付け、金額も使った金券もそのままにする（枚数を選び直すまで動かさない）。
// 内訳が残っていない会計は payment_method の文字から作る。1種類だけなら、その方法で全額を払ったものとする
const revisionPaymentMethodsOf = (payment) => {
  const known = (raw) => PAYMENT_METHODS.find(m => m.id === raw || m.name === raw)?.id || raw || "cash";
  const saved = (payment.payment_methods || []).map(pm => ({ method: known(pm.method), amount: pm.amount || 0 }));
  const names = String(payment.payment_method || "cash").split(",").map(x => known(x.trim()));
  const rows = saved.length > 0 ? saved : names.map(method => ({ method, amount: names.length === 1 ? payment.total || 0 : 0 }));
  return rows.map(pm => pm.method === "ticket" ? { ...pm, carried: true } : pm);
};
// 担当者は「予約の staff_id がこの id のどれか」かつ「予約の staff_name がこの名前」のときだけ対象。
// 工藤昌彦は院ごとに id が別（s1：南浦和、s4：戸田）。院を増やしたら id を足す。
const OWNER_NEW_PRICE_STAFF = { name: "工藤昌彦", ids: ["s1", "s4"] };
// 院長料金の列の値。空・0・数値でないものは null（＝メニューの価格のまま）
const validOwnerPrice = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const ownerPriceOf = (course) => validOwnerPrice(course?.owner_price);                  // 新規のお客様
const ownerPriceExistingOf = (course) => validOwnerPrice(course?.owner_price_existing); // 既存のお客様
// メニュー編集の「院長料金」2つの欄の入力を保存する値にする。空欄は null。全角数字と「10,000」のような桁区切りは受け付ける。それ以外は ok: false（保存しない）
const OWNER_PRICE_INPUT_ERROR = "院長料金は数字だけで入力してください（対象外にするときは空欄）";
const parseOwnerPriceInput = (input) => {
  const s = String(input ?? "").normalize("NFKC").trim();
  if (s === "") return { ok: true, value: null };
  if (!/^(\d+|\d{1,3}(,\d{3})+)$/.test(s)) return { ok: false };
  const value = Number(s.replace(/,/g, ""));
  return value <= 2147483647 ? { ok: true, value: value || null } : { ok: false }; // 0 も対象外なので null にする。上限は DB の integer
};
// 院長料金には指名料が含まれるので、この名前のサブメニューを足すときは確認を出す（空白は全角・半角とも無視して比べる）
const OWNER_NOMINATION_FEE_NAME = "院長指名料";
const isOwnerNominationFee = (name) => String(name || "").replace(/[\s　]/g, "") === OWNER_NOMINATION_FEE_NAME;
// 会計の施術の行（メニューが course_menus に見つかったときだけ判定用の項目を持たせる。見つからなければ従来どおり）
const courseCheckoutItem = (course, booking, extra = {}) => {
  const price = course?.price || 0;
  const item = { type: "course", name: course?.name || booking?.course_name || "", price, quantity: 1, ...extra };
  if (!course?.id) return item;
  return { ...item, basePrice: price, ownerPrice: ownerPriceOf(course), ownerPriceExisting: ownerPriceExistingOf(course), priceStaffId: booking?.staff_id || null, priceStaffName: booking?.staff_name || "" };
};
// 「新規のお客様か」の判定。customer は customers の1行に、適用開始日より前の完了予約（bookings）と会計（payments）を埋め込んだもの。
// 次の3つのどれか1つでも当てはまれば既存のお客様（従来どおり）。データの形がおかしいときも既存扱いにする。
//   (1) 適用開始日より前の完了予約がある
//   (2) 適用開始日より前の会計がある（売上計上日。無ければ created_at の日本時間の日付）
//   (4) 顧客の登録日（created_at の日本時間の日付）が適用開始日より前
// 顧客番号では判定しない。番号は会計の確定時に付くので、新規のお客様も2回目から番号を持ち、従来料金に戻ってしまうため。
// （紙の時代からのお客様は (4) の登録日で従来料金になる。既存のお客様を新規登録し直さないことは運用で守る）
const ownerPriceCheckOf = (customer) => {
  if (!customer || !Array.isArray(customer.bookings) || !Array.isArray(customer.payments)) return { status: "error" };
  const registered = jstDateOf(customer.created_at);
  const reasons = [];
  if (customer.bookings.some(b => !b.booking_date || b.booking_date < OWNER_NEW_PRICE_START)) reasons.push("prior_booking");
  if (customer.payments.some(p => { const d = paymentSalesDate(p); return !d || d < OWNER_NEW_PRICE_START; })) reasons.push("prior_payment");
  if (!registered || registered < OWNER_NEW_PRICE_START) reasons.push("registered_before");
  return { status: "ok", isExistingCustomer: reasons.length > 0, reasons };
};
// 担当が院長の施術の行か（id と名前の両方が一致したときだけ。メニューが見つからなかった行は対象外）
const isOwnerCourseItem = (item) =>
  !!item && item.type === "course" && typeof item.basePrice === "number"
  && OWNER_NEW_PRICE_STAFF.ids.includes(item.priceStaffId) && item.priceStaffName === OWNER_NEW_PRICE_STAFF.name;
// 院長料金の判定。当てる金額と区分（"new"：新規のお客様、"existing"：それ以外）を返す。当てないときは null（＝メニューの価格のまま）。
// check は会計画面を開いたときに1回だけ取った「新規のお客様か」の判定（ownerPriceCheckOf の結果）。
// 取得中・失敗・お客様の情報なしのときは、新規と確かめられないので既存のお客様として扱う。
const ownerPriceFor = (item, check, salesDate) => {
  if (!isOwnerCourseItem(item)) return null;
  if (isBeforeOwnerAutoPrice(salesDate)) return null; // 自動適用を始める前の会計は、当時のままメニューの価格
  // 新規の金額は、この会計の売上計上日も適用開始日以降のときだけ（適用開始日より前の会計は既存の金額）
  const isNew = check?.status === "ok" && check.isExistingCustomer === false
    && /^\d{4}-\d{2}-\d{2}$/.test(salesDate || "") && salesDate >= OWNER_NEW_PRICE_START;
  const price = isNew ? item.ownerPrice : item.ownerPriceExisting;
  return price ? { price, kind: isNew ? "new" : "existing" } : null;
};

// 日本時間の「今日」をYYYY-MM-DDで返す。
// toISOString() はUTC基準のため 0:00〜8:59 に前日を返してしまう。日付判定は必ずこれを使う。
const jstToday = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

// タイムスタンプ（UTC）を日本時間の日付 YYYY-MM-DD にする
const jstDateOf = (ts) => {
  if (!ts) return null;
  const s = /[Z+]/.test(ts) ? ts : ts + "Z";
  return new Date(new Date(s).getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

// ── 売上計上日（payments.sales_date） ──────────────────────────────
// 売上の日付集計（日報・会計一覧・月報）はすべて sales_date 基準にそろえる。
// created_at は「入力した日時」なので集計には使わない。
// sales_date が NULL の会計は created_at の日本時間の日付で代用する（安全側）。
const paymentSalesDate = (p) => p?.sales_date || jstDateOf(p?.created_at);

// payments を売上計上日の期間（両端含む）で絞る PostgREST の条件
const salesDateRangeFilter = (startDate, endDate) => {
  const utcStart = new Date(`${startDate}T00:00:00+09:00`).toISOString().slice(0, 19);
  const utcEnd = new Date(`${endDate}T23:59:59+09:00`).toISOString().slice(0, 19);
  return `or=(and(sales_date.gte.${startDate},sales_date.lte.${endDate}),and(sales_date.is.null,created_at.gte.${utcStart},created_at.lte.${utcEnd}))`;
};

// ── 全件取得 ──────────────────────────────
// PostgREST は1回の取得を既定で1,000件までに打ち切る。件数が1,000件を超えうる取得はこれを使う。
// ・url の order には一意な列（id）を必ず含め、select にも id を含めること（分割の境目で重複・欠落させないため）
// ・Content-Range の総件数と照合し、揃わなければ null を返す。一部だけの配列は返さない
// ・例外は投げない（失敗も null）。呼び出し側は null のとき一覧を差し替えずにエラーを出すこと
const fetchAllRows = async (url, headers, label = "fetchAllRows") => {
  const STEP = 1000;
  let all = [];
  let offset = 0;
  let total = null;
  try {
    while (true) {
      const res = await dbFetch(`${url}&offset=${offset}&limit=${STEP}`, { headers: { ...headers, "Prefer": "count=exact" } });
      if (!res.ok) { console.error(`[${label}] 取得に失敗`, res.status); return null; }
      const data = await res.json();
      if (!Array.isArray(data)) { console.error(`[${label}] 応答が配列でない`, data); return null; }
      // Content-Range: "0-999/1345" の総件数を控えておき、最後に件数が揃ったか確かめる
      const m = (res.headers.get("Content-Range") || "").match(/\/(\d+)$/);
      if (m) total = Number(m[1]);
      all = all.concat(data);
      if (data.length === 0 || (total !== null ? all.length >= total : data.length < STEP)) break;
      offset += data.length;
      if (offset > 50000) { console.error(`[${label}] 件数が多すぎる`); return null; }  // 無限ループ防止
    }
  } catch (e) {
    console.error(`[${label}] 取得に失敗`, e);
    return null;
  }
  // 取得中に行が追加・削除されると境目で1件ずれて重複しうるので、id で重複を除いてから件数を照合する
  const seen = new Set();
  all = all.filter(r => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  if (total !== null && all.length !== total) {
    console.error(`[${label}] 件数が合わない`, { got: all.length, total });
    return null;
  }
  return all;
};

// 金券の会計は金額ではなく枚数で指定し、金額は引き落とす金券の face_value（1枚の額面）の合計で求める。
// face_value が分からない金券（未登録の紙の金券・額面の記録がない古いデータ）だけこの既定額面で数える。
const GIFT_TICKET_DEFAULT_FACE_VALUE = 1000;
// 値引きがあるのに理由が空のとき、会計の確定前に確認を出すか。★やめるときは false にする
const CONFIRM_EMPTY_DISCOUNT_REASON = true;
// 紙金券の振替で追加する金券の名前。「紙から振り替えた分」を数えるときに使うので、この名前で統一する
const PAPER_TRANSFER_TICKET_NAME = "紙金券からの振替";
// ポイント20P達成特典で発行するプレゼント金券の額面
const POINT_REWARD_TICKET_FACE_VALUE = 1000;
// ポイントが付く会計の条件：施術メニュー（item_type='course'、物販の0円枠を除く）の金額がこれを「超える」こと。
// 物販のみの会計・この金額以下の施術（アスリートメニュー1,000円など）ではポイントを加算しない。
// 指名料・月会費など（submenu）は金額に含めない。
const POINT_MIN_COURSE_PRICE = 5000;
// 会計の明細でポイント加算の対象か判定する。
// 明細は会計画面の { type, name, price } と payment_items の { item_type, item_name, price } のどちらでもよい。
const isPointEligibleItems = (items) => {
  const prices = (Array.isArray(items) ? items : [])
    .filter(i => (i.item_type ?? i.type) === "course" && (i.item_name ?? i.name) !== "物販")
    .map(i => Number(i.price) || 0);
  return prices.length > 0 && Math.max(...prices) > POINT_MIN_COURSE_PRICE;
};
// 特典金券の gift_tickets.checkout_action。その会計（booking_id）の特典を発行済みか見分けるための印
// （会計取り消しでは特典金券は削除しない。再会計で同じ会計の特典を再発行しない）
const POINT_REWARD_CHECKOUT_ACTION = "point_reward_at_checkout";
// 会計の中で発行する金券の checkout_action と、notes に書く見出し
const CHECKOUT_ISSUE_LABELS = {
  sold_at_checkout: "会計で販売",
  gifted_at_checkout: "会計でプレゼント",
  [POINT_REWARD_CHECKOUT_ACTION]: "ポイント20P達成特典",
};
// 会計の中で発行する金券の notes。発行した会計（予約）を記録する。
// 金券を使うと booking_id は使った会計のものに書き換わるため、会計取り消し時に
// 「その会計で発行した金券」と「その会計で使った金券」を見分けるのにこちらを使う。
const checkoutIssueNotes = (action, bookingId) => `${CHECKOUT_ISSUE_LABELS[action]}（発行会計 ${bookingId}）`;

// 金券テンプレートの「販売価格」「発行枚数」「1枚の額面」はそれぞれ別の数字。
//   例）1000円券セット：販売価格 sale_price=5000 / 発行枚数 ticket_count=10 / 1枚の額面 face_value=1000（合計10,000円分）
// gift_tickets.face_value には必ず faceValue（1枚の額面）を入れ、会計明細の金額には salePrice を使う。
// 片方の値をもう片方の代わりに使わないこと。設定が足りない・矛盾しているときは error を返し、発行させない。
const giftTicketTemplateSpec = (template, mode) => {
  const toInt = v => (v === null || v === undefined || v === "" ? NaN : Number(v));
  const faceValue = toInt(template?.face_value);
  const ticketCount = toInt(template?.ticket_count);
  const salePrice = toInt(template?.sale_price);
  const name = template?.name || "この金券";
  if (!Number.isInteger(faceValue) || faceValue <= 0) {
    return { error: `${name}の「1枚の額面」が設定されていません。設定 → 金券 で設定してください。` };
  }
  // セットの販売価格を1枚の額面に書いてしまう誤りを止める（例：5,000円のセットを「5,000円券×10枚」として発行）。
  // 額面が誤っていればプレゼントでも同じく誤った額面になるので、プレゼントでも止める。
  if (ticketCount > 1 && faceValue === salePrice) {
    return { error: `${name}の「1枚の額面」と「販売価格」が同じ ¥${faceValue.toLocaleString()} です。1枚の額面にはセットの販売価格ではなく、金券1枚あたりの金額を設定してください。` };
  }
  // プレゼントは1枚・無料なので、額面だけあればよい
  if (mode === "present") return { faceValue, ticketCount: 1, salePrice: 0 };
  if (!Number.isInteger(ticketCount) || ticketCount <= 0) {
    return { error: `${name}の「発行枚数」が設定されていません。設定 → 金券 で設定してください。` };
  }
  if (!Number.isInteger(salePrice) || salePrice < 0) {
    return { error: `${name}の「販売価格」が設定されていません。設定 → 金券 で設定してください。` };
  }
  return { faceValue, ticketCount, salePrice };
};

// 数値入力欄の共通設定：スマホでテンキーを出し、上下矢印キー・ホイールで値が変わらないようにする。
// （ブラウザ標準の上下矢印ボタン＝スピナーは、画面内の <style> で input[type=number] 全体に対して非表示にしている）
const numericInputProps = {
  inputMode: "numeric",
  onKeyDown: e => { if (e.key === "ArrowUp" || e.key === "ArrowDown") e.preventDefault(); },
  onWheel: e => e.currentTarget.blur(),
};

// 顧客番号（customers.customer_number は文字列。先頭0を保つため数値に変換しない）。
// 未設定は NULL と空文字 '' の2通りがあるため、trim して空なら未設定として扱う。
const customerNumberOf = (customer) => String(customer?.customer_number || "").trim();
// 所要時間の選択肢（「予約を変更する」「予約を入れる」「所要時間を変える」で共通）
const DURATION_OPTIONS = ["30分", "60分", "90分", "120分", "150分"];
// 所要時間の表記をそろえる。データには「60分」「90」「0分」や NULL が混在するので、新しく保存する値は「◯分」にする。
// 数字が無い・0 のときは「30分」
const toDurationLabel = (v) => {
  const n = parseInt(v, 10);
  return n > 0 ? `${n}分` : "30分";
};
// 選択肢に無い長さ（例：45分のメニュー）でも、選択中の値がそのまま見えるように足す
const durationOptionsFor = (value) => (!value || DURATION_OPTIONS.includes(value) ? DURATION_OPTIONS : [...DURATION_OPTIONS, value]);
// カレンダーの予約カードのツールチップ（title）。メイン院・サブ院の予約カードはすべてこれを使う。
// 内側の要素に別の title を付けると外側の title が出なくなるので、カードには title をこの1つだけ付けること。
const bookingCardTitle = (booking) => [
  booking.customer_id ? `顧客番号 ${customerNumberOf(booking.customers) || "未設定"}` : null,
  booking.customers?.name || "予約",
  booking.course_name,
  booking.booking_time,
].filter(Boolean).join("\n");

// 会計画面・顧客詳細：その顧客の保有金券（fetchCustomerTickets）を読み込めなかったときの赤い帯
// ── 一覧の取得（共通） ─────────────────────────────
// Supabase（PostgREST）から一覧を取得する。通信エラー・HTTPエラー・配列でない応答のときは null を返す（例外は投げない）。
// 呼び出し側は null のとき、空配列で上書きせず前の状態を保ち、エラーの印を立てて赤い帯（LoadErrorBand）を出すこと。
// （以前は失敗すると [] をセットしていたため、金券・顧客・シフトなどが「0件」に見えて誤った操作につながった）
async function fetchJsonArray(url, headers, label = "一覧の取得") {
  try {
    const res = await dbFetch(url, { headers, cache: "no-store" });
    const data = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data)) {
      console.error(`[管理画面] ${label}に失敗しました`, res.status, JSON.stringify(data)?.slice(0, 200));
      return null;
    }
    return data;
  } catch (e) {
    console.error(`[管理画面] ${label}に失敗しました`, e);
    return null;
  }
}

// 取得に失敗したときの赤い帯（共通）
function LoadErrorBand({ children }) {
  return (
    <div style={{ background: "#fdecea", border: "1px solid #e57373", color: "#b71c1c", borderRadius: 8, padding: "10px 12px", marginBottom: 8, fontSize: 13, fontWeight: 700, lineHeight: 1.6 }}>
      {children}
    </div>
  );
}

// 会計画面・顧客詳細：その顧客の保有金券（fetchCustomerTickets）を読み込めなかったときの赤い帯
function TicketLoadErrorBand() {
  return (
    <LoadErrorBand>
      金券の保有状況を読み込めませんでした。<br />
      このまま進めると、実際にお持ちの金券が減りません。<br />
      画面を開き直してください。
    </LoadErrorBand>
  );
}

export default function AdminPage() {
  const [loggedIn, setLoggedIn] = useState(false);
  const [currentStore, setCurrentStore] = useState(null);
  const [password, setPassword] = useState("");
  const [selectedStore, setSelectedStore] = useState("minamiurawa");
  const [error, setError] = useState("");
  const [tab, setTab] = useState("calendar");
  const [bookings, setBookings] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [blocks, setBlocks] = useState([]);
  const [showDeleted, setShowDeleted] = useState(false);
  const [customerListSearch, setCustomerListSearch] = useState("");
  const [customerSortKey, setCustomerSortKey] = useState("customer_number");
  const [customerSortOrder, setCustomerSortOrder] = useState("asc");
  // 顧客一覧を「未来院（顧客番号なし）」の方だけに絞る。顧客番号は受付（チェックイン）で付くため、
  // /first・/signup から登録して、まだ来院していない方は番号が空のまま
  const [showUnnumberedOnly, setShowUnnumberedOnly] = useState(false);
  const [duplicates, setDuplicates] = useState([]);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [mergeTarget, setMergeTarget] = useState(null);
  const [mergeSource, setMergeSource] = useState(null);
  const [importData, setImportData] = useState([]);
  const [completedBookings, setCompletedBookings] = useState([]);
  const [selectedCompletedPayment, setSelectedCompletedPayment] = useState(null);
  const [importProgress, setImportProgress] = useState(0);
  const [importResult, setImportResult] = useState(null);
  const [importLoading, setImportLoading] = useState(false);
  const [dailyReport, setDailyReport] = useState(null);
  // 日報の会計・予約のどちらかを読み込めなかったか。true の間は数字を一切出さない（0円が本物に見えるため）
  const [dailyReportError, setDailyReportError] = useState(false);
  const [reportDate, setReportDate] = useState(jstToday());
  const [blockModal, setBlockModal] = useState(null);
  const [changeBookingModal, setChangeBookingModal] = useState(null);
  const [changeBookingForm, setChangeBookingForm] = useState({});
  const [blockReason, setBlockReason] = useState("");
  const [blockDuration, setBlockDuration] = useState(1); // スロット数
  const [shifts, setShifts] = useState([]);
  const [extensions, setExtensions] = useState([]);
  const [selectedBooking, setSelectedBooking] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  // 受付の「LINE連携QR」（30分有効）。{ customerId, name, qr, url, expiresAt, already, error }
  const [lineLinkQr, setLineLinkQr] = useState(null);
  const [lineLinkPw, setLineLinkPw] = useState("");
  // 窓口での新規顧客登録（スマホで登録できないお客様の代わりにスタッフが登録する）
  const [newCustomerForm, setNewCustomerForm] = useState(null); // null のときはフォームを閉じている
  const [newCustomerError, setNewCustomerError] = useState("");
  const [newCustomerDupes, setNewCustomerDupes] = useState(null); // 同じ電話番号の既存顧客（確認待ち）
  const [isSavingNewCustomer, setIsSavingNewCustomer] = useState(false);
  // 登録直後の顧客（来院歴・備考を次の予約のメモへ引き継ぐ）
  const [justRegisteredCustomer, setJustRegisteredCustomer] = useState(null); // { id, note }
  // 続けて予約を入れる顧客。カレンダーで枠を選ぶと直接予約入力にこの顧客が入る
  const [bookingForCustomer, setBookingForCustomer] = useState(null); // { id, name, kana, tel, note }
  const [customerHistory, setCustomerHistory] = useState([]);
  const [shiftMonth, setShiftMonth] = useState(new Date());
  const [monthShifts, setMonthShifts] = useState([]);
  const [shiftPlans, setShiftPlans] = useState([]);
  const [popover, setPopover] = useState(null);
  const [shiftSubTab, setShiftSubTab] = useState("monthly");
  const [editingPlan, setEditingPlan] = useState(null);
  const [newPlanName, setNewPlanName] = useState("");
  const [applyPlanModal, setApplyPlanModal] = useState(null);
  const [isApplyingPlan, setIsApplyingPlan] = useState(false);
  const [isSavingShift, setIsSavingShift] = useState(false);
  const [applyWeekStart, setApplyWeekStart] = useState(jstToday());
  const [applyWeekEnd, setApplyWeekEnd] = useState(jstToday());
  const [products, setProducts] = useState([]);
  const [checkoutBooking, setCheckoutBooking] = useState(null);
  const [checkoutItems, setCheckoutItems] = useState([]);
  const [checkoutDiscount, setCheckoutDiscount] = useState(0);
  const [checkoutDiscountReason, setCheckoutDiscountReason] = useState("");
  const checkoutDiscountReasonRef = useRef(null);
  const [checkoutPaymentMethods, setCheckoutPaymentMethods] = useState([{ method: "cash", amount: 0 }]);
  const [checkoutNote, setCheckoutNote] = useState("");
  const [checkoutSalesDate, setCheckoutSalesDate] = useState(""); // 売上計上日（payments.sales_date）
  // 院長の新料金の判定に使う「新規のお客様か」の情報（会計画面を開くときに1回だけ取る）。
  // { bookingId, customerId, status: "loading" | "ok" | "error", isExistingCustomer, reasons }
  const [ownerPriceCheck, setOwnerPriceCheck] = useState(null);
  const ownerPriceReqRef = useRef(0);
  const [checkoutFreeProduct, setCheckoutFreeProduct] = useState({ name: "", price: "", quantity: 1 });
  const [checkoutComplete, setCheckoutComplete] = useState(false);
  // 通常の会計の保存に失敗したときの控え { id, leftover, reuse }。次に確定を押したとき、先にこの id の会計を消す。
  // leftover：作りかけが残っているかもしれない（消せたか確かめられなかった）。reuse：同じ id で作り直す
  const [checkoutRetry, setCheckoutRetry] = useState(null);
  const [checkoutRevision, setCheckoutRevision] = useState(null); // 修正中の会計（元の会計と、その会計の金券）。新しい会計なら null
  const [checkoutListDate, setCheckoutListDate] = useState(null); // 会計一覧で選んでいる日付（null は今日）
  const [checkoutResult, setCheckoutResult] = useState(null);
  const [todayBookings, setTodayBookings] = useState([]);
  const [staffMembers, setStaffMembers] = useState([]);
  const [staffLoadError, setStaffLoadError] = useState(null);
  const [subStaffMembers, setSubStaffMembers] = useState([]);
  const [subBookings, setSubBookings] = useState([]);
  // 予約の取得失敗（メイン院・サブ院）。失敗しても黙って空にせず、カレンダーに赤い帯を出すために使う
  const [bookingLoadError, setBookingLoadError] = useState(null);
  const [subBookingLoadError, setSubBookingLoadError] = useState(null);
  // いま画面に出している予約一覧が「どの院のどの日」のものか。失敗時に前の一覧を残してよいかの判定に使う
  const bookingsKeyRef = useRef("");
  const subBookingsKeyRef = useRef("");
  const [subShifts, setSubShifts] = useState([]);
  const [subBlocks, setSubBlocks] = useState([]);
  const [directBookingStore, setDirectBookingStore] = useState(null);
  const [crossStoreDropModal, setCrossStoreDropModal] = useState(null); // { booking, targetStore, targetTime, targetStaffList, selectedStaffId }
  const [courseMenus, setCourseMenus] = useState([]);
  const [subMenus, setSubMenus] = useState([]);
  const [editingSubMenu, setEditingSubMenu] = useState(null);
  const [settingsSubTab, setSettingsSubTab] = useState("staff");
  const [editingStaff, setEditingStaff] = useState(null);
  const [editingCourse, setEditingCourse] = useState(null);
  const [editingProduct, setEditingProduct] = useState(null);
  const [storeSettings, setStoreSettings] = useState(null);
  const [editingSettings, setEditingSettings] = useState(false);
  const [leadTime, setLeadTime] = useState(60);
  // お客様側のキャンセル・変更の受付締切（施術日の前日の時刻 "HH:MM"、空欄＝制限なし）と予約直後の猶予（分）
  const [cancelDeadlineTime, setCancelDeadlineTime] = useState("");
  const [cancelGraceMinutes, setCancelGraceMinutes] = useState("");
  const [giftTicketTemplates, setGiftTicketTemplates] = useState([]);
  const [customerTickets, setCustomerTickets] = useState([]);
  const [allCustomerTickets, setAllCustomerTickets] = useState({});
  const [editTicketModal, setEditTicketModal] = useState(null);
  // 紙金券の振替（回収した紙の金券の枚数だけ、アプリの金券を追加する。既存の金券には触らない）
  // { customer, type: "purchase"|"present"|"", count: string, issuedAt: "YYYY-MM-DD"|"", memo, saving }（有効期限は発行日から算出）
  const [paperTransferModal, setPaperTransferModal] = useState(null);
  const [shareGroupMembers, setShareGroupMembers] = useState([]);
  const [shareSearchQuery, setShareSearchQuery] = useState("");
  const [shareSearchResults, setShareSearchResults] = useState([]); // { customer, type: "purchase"|"present", count, date }
  const [editGiftGroupModal, setEditGiftGroupModal] = useState(null);
  const [editingTicketTemplate, setEditingTicketTemplate] = useState(null);
  const [lineMessages, setLineMessages] = useState([]);
  const [adminNotifications, setAdminNotifications] = useState([]);
  const [unreadAdminCount, setUnreadAdminCount] = useState(0);
  const [showAdminNotif, setShowAdminNotif] = useState(false);
  // カレンダーの予約カードに出す金券状況 { customerId: { purchaseActive, purchaseTotal, presentActive, presentTotal } }
  const [bookingTicketInfo, setBookingTicketInfo] = useState({});
  // 予約カードの「問診票：未記入／記入済」（初回の方だけに出す）。サーバーAPIから ID だけを受け取る
  const [intakeStatus, setIntakeStatus] = useState({ withIntake: {}, visited: {}, beforeStart: {}, loaded: {} });
  const passwordRef = useRef("");
  passwordRef.current = password; // 自動更新（20秒ごと）の古いクロージャからも最新のパスワードを使う
  const [isSavingPayment, setIsSavingPayment] = useState(false);
  const [lineReplyText, setLineReplyText] = useState("");
  const [selectedLineUser, setSelectedLineUser] = useState(null);
  const [unreadLineCount, setUnreadLineCount] = useState(0);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [checkoutSellTicketId, setCheckoutSellTicketId] = useState("");
  const [checkoutPresentTicketId, setCheckoutPresentTicketId] = useState("");
  const [directBookingModal, setDirectBookingModal] = useState(null);
  const [directBookingForm, setDirectBookingForm] = useState({});
  const [directBookingMode, setDirectBookingMode] = useState("normal");
  const [directBookingCategory, setDirectBookingCategory] = useState("");
  const [directBookingFirstOnly, setDirectBookingFirstOnly] = useState("");
  const [isSavingDirectBooking, setIsSavingDirectBooking] = useState(false);
  const [isSavingChangeBooking, setIsSavingChangeBooking] = useState(false);
  // 所要時間だけを変える（予約は作り直さず、お客様・管理画面への通知も出さない）。{ booking, value }
  const [durationEditModal, setDurationEditModal] = useState(null);
  const [isSavingDuration, setIsSavingDuration] = useState(false);
  const [directBookingProducts, setDirectBookingProducts] = useState([{ name: "", price: "", quantity: 1 }]);
  const [directBookingPayMethod, setDirectBookingPayMethod] = useState("cash");
  const [customerSearchResult, setCustomerSearchResult] = useState(null);
  const [customerSearchResults, setCustomerSearchResults] = useState([]);
  const [customerSearchQuery, setCustomerSearchQuery] = useState("");
  const [notifications, setNotifications] = useState([]);
  const [giftModal, setGiftModal] = useState(null); // { customer, mode: 'sell' or 'present' }
  const [isIssuingGiftTicket, setIsIssuingGiftTicket] = useState(false); // 会計画面の金券販売・プレゼントの二重押し防止
  const [draggedBooking, setDraggedBooking] = useState(null);
  const [dragOverCell, setDragOverCell] = useState(null);
  const [stagedBookings, setStagedBookings] = useState([]);
  const [dragOverStaging, setDragOverStaging] = useState(false);
  const [giftForm, setGiftForm] = useState({});
  const [giftCustomerSearch, setGiftCustomerSearch] = useState("");
  const [giftCustomerResult, setGiftCustomerResult] = useState(null);
  const [giftSelectedCustomer, setGiftSelectedCustomer] = useState(null);
  const [giftSaving, setGiftSaving] = useState(false);
  const [giftDone, setGiftDone] = useState(false);
  const [giftHistory, setGiftHistory] = useState([]);
  const [giftHistoryError, setGiftHistoryError] = useState(false);
  // 顧客一覧・保有金券数の取得に失敗したとき（一覧は前のまま残し、顧客一覧の先頭に帯を出す）
  const [customersError, setCustomersError] = useState(false);
  const [customerTicketsError, setCustomerTicketsError] = useState(false);
  // 会計画面・顧客詳細の「その顧客の使える金券」（fetchCustomerTickets）を読み込めなかったか。
  // customerTicketsError（顧客一覧の保有枚数の集計）とは別物。true の間は金券の枚数を増やせない。
  const [customerTicketsLoadError, setCustomerTicketsLoadError] = useState(false);
  // 一覧の取得に失敗したときの印（fetchJsonArray が null を返したとき true。次に取得できたら false）
  const [customerSearchError, setCustomerSearchError] = useState(false);   // 予約登録の顧客検索
  const [notifySearchError, setNotifySearchError] = useState(false);       // お知らせの顧客検索
  const [shareGroupLoadError, setShareGroupLoadError] = useState(false);   // 金券共有グループのメンバー
  const [shiftLoadError, setShiftLoadError] = useState(false);             // カレンダーのシフト（本院）
  const [blockLoadError, setBlockLoadError] = useState(false);             // カレンダーのブロック（本院）
  const [subStaffLoadError, setSubStaffLoadError] = useState(false);       // カレンダーのスタッフ（サブ院）
  const [subShiftLoadError, setSubShiftLoadError] = useState(false);       // カレンダーのシフト（サブ院）
  const [subBlockLoadError, setSubBlockLoadError] = useState(false);       // カレンダーのブロック（サブ院）
  const [bookingTicketInfoError, setBookingTicketInfoError] = useState(false); // 予約カードの金券マーク
  const [customerHistoryError, setCustomerHistoryError] = useState(false); // 顧客詳細の来院履歴
  const [expandedGiftCustomer, setExpandedGiftCustomer] = useState(null);
  const [notifyTarget, setNotifyTarget] = useState("all"); // all / individual
  const [notifyCustomerId, setNotifyCustomerId] = useState("");
  const [notifyTitle, setNotifyTitle] = useState("");
  const [notifyBody, setNotifyBody] = useState("");
  const [notifySending, setNotifySending] = useState(false);
  const [notifySent, setNotifySent] = useState(false);
  const [notifyCustomerSearch, setNotifyCustomerSearch] = useState("");
  const [notifyCustomerResult, setNotifyCustomerResult] = useState(null);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [connectedBooking, setConnectedBooking] = useState(null);
  const [includeConnectedBooking, setIncludeConnectedBooking] = useState(false);
  const [selectedVisit, setSelectedVisit] = useState(null);
const [visitPayment, setVisitPayment] = useState(null);
const [visitPaymentItems, setVisitPaymentItems] = useState([]);
  const [courseTabCategory, setCourseTabCategory] = useState("整体");
  const [qrInput, setQrInput] = useState("");
const [checkinResult, setCheckinResult] = useState(null);
const [todayReceived, setTodayReceived] = useState([]);
const [monthBookingDates, setMonthBookingDates] = useState(new Set());
const [monthShiftOffDates, setMonthShiftOffDates] = useState(new Set());
  const [monthlyReport, setMonthlyReport] = useState(null);
  const [monthlyReportMonth, setMonthlyReportMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [monthlyReportLoading, setMonthlyReportLoading] = useState(false);
  const [editingMonthlyTarget, setEditingMonthlyTarget] = useState(false);
  const [monthlyTargetInput, setMonthlyTargetInput] = useState("");
  useEffect(() => {
    const storeId = localStorage.getItem('yurari_admin_store');
    const expire = localStorage.getItem('yurari_admin_expire');
    if (storeId && expire && Date.now() < parseInt(expire)) {
      const user = ADMIN_USERS.find(u => u.id === storeId);
      if (user) {
        setLoggedIn(true); setCurrentStore(user);
        // サーバー側のログイン（Cookie）が無い・期限切れなら、LINE送信ができないのでログインし直してもらう。
        // 通信エラーのときは判断できないので、そのままにする
        fetch("/api/admin/login", { cache: "no-store" }).then(r => {
          if (r.status !== 401) return;
          if (passwordRef.current) return; // 確認中にログインし直した場合
          localStorage.removeItem('yurari_admin_store'); localStorage.removeItem('yurari_admin_expire');
          setLoggedIn(false); setCurrentStore(null); setSelectedStore(user.id);
          setError("安全のため、もう一度ログインしてください");
        }).catch(() => {});
      }
    }
  }, []);
  const popoverRef = useRef(null);
  // ドラッグ操作の安定化：ドラッグ中・移動先スタッフ選択中は自動更新による再レンダリングを止める
  const dragActiveRef = useRef(false);
  useEffect(() => { dragActiveRef.current = !!draggedBooking || !!crossStoreDropModal; }, [draggedBooking, crossStoreDropModal]);
  // 生年月日3分割入力用
  const yearRef = useRef(null);
  const monthRef = useRef(null);
  const dayRef = useRef(null);

  const headers = {
    "Content-Type": "application/json",
    "Prefer": "return=representation",
  };

  // サブ院（ログイン院でない方）のstore_id
  const subStoreId = currentStore ? (currentStore.id === "minamiurawa" ? "toda" : "minamiurawa") : null;
  const subStoreName = STORES.find(s => s.id === subStoreId)?.name || "";

 const loggingInRef = useRef(false);
 const handleLogin = async () => {
    const user = ADMIN_USERS.find(u => u.id === selectedStore);
    if (!user || !password) { setError("パスワードが違います"); return; }
    if (loggingInRef.current) return;
    loggingInRef.current = true;
    try {
      const r = await fetch("/api/admin/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ store: user.id, password }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.ok) {
        setLoggedIn(true); setCurrentStore(user); setError(""); setReloginOpen(false);
        localStorage.setItem('yurari_admin_store', user.id);
        localStorage.setItem('yurari_admin_expire', Date.now() + 12 * 60 * 60 * 1000);
      }
      else setError(r.status === 401 ? "パスワードが違います" : "ログインできませんでした。時間をおいてお試しください");
    } catch {
      setError("通信エラーでログインできませんでした");
    } finally {
      loggingInRef.current = false;
    }
  };

  // ── お客様への送信（/api/send-line・/api/send-email は管理画面にログインしているときだけ使える） ──
  // ログインの有効期限（12時間）が切れていたら、この画面でログインしたときのパスワードで1回だけ取り直す（画面を開いたままの場合）。
  const renewAdminSession = async () => {
    if (!passwordRef.current || !currentStore) return false;
    try {
      const r = await fetch("/api/admin/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ store: currentStore.id, password: passwordRef.current }),
      });
      return r.ok;
    } catch { return false; }
  };
  // DBの読み書き（中継API）でログイン切れになったときも、同じ方法で1回だけ取り直す。
  // 取り直せなければ、入力中の内容を消さないよう、いまの画面の上にログインの窓を出す
  const [reloginOpen, setReloginOpen] = useState(false);
  const [reloginPassword, setReloginPassword] = useState("");
  const [reloginError, setReloginError] = useState("");
  useEffect(() => { setAdminDbHooks({ renew: renewAdminSession, onExpired: () => setReloginOpen(true) }); });
  const handleRelogin = async () => {
    if (!reloginPassword || !currentStore) return;
    try {
      const r = await fetch("/api/admin/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ store: currentStore.id, password: reloginPassword }),
      });
      if (!r.ok) { setReloginError(r.status === 401 ? "パスワードが違います" : "ログインできませんでした。時間をおいてお試しください"); return; }
      localStorage.setItem('yurari_admin_store', currentStore.id);
      localStorage.setItem('yurari_admin_expire', Date.now() + 12 * 60 * 60 * 1000);
      setPassword(reloginPassword);
      setReloginPassword(""); setReloginError(""); setReloginOpen(false);
    } catch { setReloginError("通信エラーでログインできませんでした"); }
  };
  const ADMIN_EXPIRED_MESSAGE = "ログインの有効期限が切れているため、お客様への通知を送れませんでした。\nログアウトして、もう一度ログインしてください。";
  // 送れたら "ok"、ログイン切れなら "expired"（alert も出す。送れていないのに気づけない状態を防ぐ）、それ以外の失敗は "error"
  const postSend = async (url, payload) => {
    const send = () => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    let r = await send();
    if (r.status === 401 && await renewAdminSession()) r = await send();
    if (r.status === 401) { alert(ADMIN_EXPIRED_MESSAGE); return "expired"; }
    if (!r.ok) { console.error("送信エラー:", url, r.status); return "error"; }
    return "ok";
  };
  const postSendLine = (to, text) => postSend("/api/send-line", { to, messages: [{ type: "text", text }] });
  const postSendEmail = (to, subject, html) => postSend("/api/send-email", { to, subject, html });

  const formatDate = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  // PostgRESTのフィルタ式を壊す記号を除去してから encodeURIComponent する
  const sanitizeSearch = (s) => String(s ?? "").replace(/[(),.*"\\]/g, " ").trim();
  const fetchTodayReceived = async () => {
  const today = formatDate(new Date());
  const res = await dbFetch(
    `${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=eq.${today}&status=in.(received,treatment_done)&select=*,customers(name)&order=booking_time.asc`,
    { headers }
  );
  const data = await res.json();
  setTodayReceived(Array.isArray(data) ? data : []);
};

const handleAdminQrInput = async (value) => {
  setQrInput("");
  const match = value.match(/checkin=([^&\s]+)/);
  if (!match) {
    setCheckinResult({ status: "error", message: "QRコードが正しくありません" });
    setTimeout(() => setCheckinResult(null), 3000);
    return;
  }
  const identifier = match[1];
  let customer = null;
  const resId = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${identifier}&select=*`, { headers });
  const dataId = await resId.json();
  if (dataId && dataId.length > 0) {
    customer = dataId[0];
  } else {
    const resNum = await dbFetch(`${DB_URL}/rest/v1/customers?customer_number=eq.${identifier}&select=*`, { headers });
    const dataNum = await resNum.json();
    if (dataNum && dataNum.length > 0) customer = dataNum[0];
  }
  if (!customer) {
    setCheckinResult({ status: "error", message: "顧客が見つかりません" });
    setTimeout(() => setCheckinResult(null), 3000);
    return;
  }
  const today = formatDate(new Date());
  const resBooking = await dbFetch(
    `${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&customer_id=eq.${customer.id}&booking_date=eq.${today}&status=eq.confirmed&order=booking_time.asc&limit=1`,
    { headers }
  );
  const bookingData = await resBooking.json();
  if (!bookingData || bookingData.length === 0) {
    setCheckinResult({ status: "error", message: `${customer.name}様の本日の予約が見つかりません` });
    setTimeout(() => setCheckinResult(null), 4000);
    return;
  }
  const booking = bookingData[0];
  await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${booking.id}`, {
    method: "PATCH", headers,
    body: JSON.stringify({ status: "received" }),
  });
  setCheckinResult({ status: "ok", message: `${customer.name}様 受付完了！` });
  setTimeout(() => setCheckinResult(null), 4000);
  fetchTodayReceived();
};
  const formatPrice = (p) => `¥${p.toLocaleString()}`;

  const fetchBookings = async (date, silent = false) => {
    if (!date) return;
    if (!silent) setLoading(true);
    const d = formatDate(date);
    const key = `${currentStore.id}_${d}`;
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=eq.${d}&select=*,customers(name,tel,kana,email,line_user_id,customer_number)`, { headers, cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) throw new Error(`bookings ${res.status} ${JSON.stringify(data)?.slice(0, 200)}`);
      bookingsKeyRef.current = key;
      setBookings(data);
      setBookingLoadError(null);
      return data;
    } catch (e) {
      // 以前は失敗すると予約を [] で上書きし、「その日は空いている」ように見えていた。
      // 同じ院・同じ日の一覧なら前のものを残す。日付や院を切り替えた直後の失敗では、前日の予約を出さないよう空にする。
      console.error("[管理画面] 予約の取得に失敗しました", key, e);
      setBookingLoadError(e.message || String(e));
      // 前の一覧を残すときは null を返す（呼び出し側の金券マークの取り直しは行わず、前の表示のままにする）
      if (bookingsKeyRef.current === key) return null;
      bookingsKeyRef.current = key;
      setBookings([]);
      return [];
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const fetchCompletedBookings = async (dateStr) => {
    const d = dateStr || formatDate(new Date());
    // 会計済みは売上計上日（sales_date）で絞る。日報と同じ基準なので合計が一致する。
    const pRes = await dbFetch(`${DB_URL}/rest/v1/payments?store_id=eq.${currentStore.id}&${salesDateRangeFilter(d, d)}&select=*,payment_methods(method,amount)&order=created_at.asc`, { headers });
    const payments = await pRes.json();
    if (!Array.isArray(payments)) { setCompletedBookings([]); return; }
    const bookingIds = [...new Set(payments.map(p => p.booking_id).filter(Boolean))];
    const bookingMap = {};
    if (bookingIds.length > 0) {
      const bRes = await dbFetch(`${DB_URL}/rest/v1/bookings?id=in.(${bookingIds.join(",")})&select=*,customers(name,tel)`, { headers });
      const bData = await bRes.json();
      if (Array.isArray(bData)) bData.forEach(b => { bookingMap[b.id] = b; });
    }
    const rows = await Promise.all(payments.map(async payment => {
      // 明細を読めなかったときは null にする（空配列にすると、会計取り消しで「ポイント加算の対象外だった」と誤判定してポイントを戻さない）
      let piData = null;
      try {
        const piRes = await dbFetch(`${DB_URL}/rest/v1/payment_items?payment_id=eq.${payment.id}&select=*`, { headers });
        if (piRes.ok) piData = await piRes.json();
      } catch (e) {
        console.error("[会計一覧] 明細を読み込めませんでした", payment.id, e);
      }
      const b = bookingMap[payment.booking_id];
      // 予約に紐づかない会計も日報の合計に含まれるため一覧に出す（修正は予約単位のため不可）
      const base = b || { id: `payment_${payment.id}`, noBooking: true, customer_id: payment.customer_id, customers: null, booking_time: "", course_name: "予約なしの会計", staff_name: "" };
      return { ...base, payment, paymentItems: Array.isArray(piData) ? piData : null, salesDate: paymentSalesDate(payment) };
    }));
    rows.sort((a, b) => (a.booking_time || "").localeCompare(b.booking_time || ""));
    setCompletedBookings(rows);
  };

  // この会計（予約）で発行した金券（sold：販売、gifted：プレゼント）と、この会計で使った金券（used）を調べる。読むだけ。失敗したら null。
  // 発行元は notes で判定する。notes の記録がない古い金券は、booking_id がこの会計のまま未使用で残っているものを手がかりにし、
  // 同じ発行グループ（purchase_group_id）の残りも、同じ会計で発行したものとして数える。
  const loadBookingTickets = async (bookingId) => {
    const url = `${DB_URL}/rest/v1/gift_tickets`;
    const cols = "select=*,customers(name)";
    const marks = { sold: "sold_at_checkout", gifted: "gifted_at_checkout" };
    const notesOf = (action) => encodeURIComponent(`("${checkoutIssueNotes(action, bookingId)}")`);
    const [byBooking, soldByNotes, giftedByNotes] = await Promise.all([
      fetchJsonArray(`${url}?booking_id=eq.${bookingId}&${cols}&order=id.asc`, headers, "会計の金券：この会計で使った金券"),
      fetchJsonArray(`${url}?notes=in.${notesOf(marks.sold)}&${cols}`, headers, "会計の金券：販売した金券"),
      fetchJsonArray(`${url}?notes=in.${notesOf(marks.gifted)}&${cols}`, headers, "会計の金券：プレゼントした金券"),
    ]);
    if (!byBooking || !soldByNotes || !giftedByNotes) return null;
    const legacy = (action) => byBooking.filter(t => t.status === "active" && !t.notes && t.checkout_action === action);
    const uniq = (list) => [...new Map(list.map(t => [t.id, t])).values()];
    let sold = uniq([...soldByNotes, ...legacy(marks.sold)]);
    const groups = [...new Set(sold.map(t => t.purchase_group_id).filter(Boolean))];
    if (groups.length > 0) {
      const members = await fetchJsonArray(`${url}?purchase_group_id=in.(${groups.join(",")})&${cols}`, headers, "会計の金券：同じ発行グループの金券");
      if (members === null) return null;
      sold = uniq([...sold, ...members]);
    }
    return { sold, gifted: uniq([...giftedByNotes, ...legacy(marks.gifted)]), used: byBooking.filter(t => t.status === "used") };
  };

  // 「修正」：元の会計を残したまま、その内容を会計画面に開く。ここでは何も書き込まない。
  const openRevision = async (row) => {
    const stop = (why) => alert(`${why}\n会計は変わっていません。画面を開き直して、もう一度お試しください。`);
    // 一覧を開いたあとに変わっていることがあるので、必ず読み直す
    const [pays, items, tickets] = await Promise.all([
      fetchJsonArray(`${DB_URL}/rest/v1/payments?booking_id=eq.${row.id}&select=*,payment_methods(method,amount)`, headers, "会計の修正：元の会計"),
      fetchJsonArray(`${DB_URL}/rest/v1/payment_items?payment_id=eq.${row.payment.id}&select=*`, headers, "会計の修正：元の明細"),
      loadBookingTickets(row.id),
    ]);
    if (!pays || !items || !tickets) { stop("元の会計を読み込めませんでした。"); return; }
    const payment = pays.find(p => p.id === row.payment.id);
    if (!payment) { stop("この会計は、すでに取り消されているか、修正されています。"); return; }
    const salesDate = paymentSalesDate(payment);
    const { payment: _p, paymentItems: _i, salesDate: _s, ...booking } = row;
    // 同じ予約に会計が複数あるときは、どの会計の金券か決められないので、金券は自動では動かさない
    const ticketsKnown = pays.length === 1;
    setCheckoutRetry(null);
    setCheckoutRevision({
      payment, ticketsKnown,
      soldTickets: ticketsKnown ? tickets.sold : [], // 金券払いの記録がない会計は、予約に使用済みの金券がひもづいていても、この修正では動かさない
      usedTickets: ticketsKnown && revisionPaymentMethodsOf(payment).some(p => p.carried) ? tickets.used : [],
      items,
      hadSoldLine: items.some(i => i.item_type === "gift" || i.item_type === "ticket"),
      hadPoint: isPointEligibleItems(items),
    });
    setSelectedCompletedPayment(null);
    setCheckoutBooking(booking);
    setCheckoutSalesDate(salesDate);
    loadOwnerPriceCheck(booking);
    // メニューが見つからないとき（名前が変わった・削除された）は、保存された行をそのまま使う
    const course = courseMenus.find(c => c.id === booking.course_id) || courseMenus.find(c => c.name === booking.course_name);
    setCheckoutItems(revisionItemsOf(items, booking, salesDate, course ? courseCheckoutItem({ ...course, name: booking.course_name || course.name }, booking) : null));
    setCheckoutDiscount(payment.discount || 0);
    setCheckoutDiscountReason(payment.discount_reason || "");
    setCheckoutPaymentMethods(revisionPaymentMethodsOf(payment));
    setCheckoutNote(payment.notes || "");
    setCheckoutComplete(false);
    setCheckoutResult(null);
    setSelectedTicket(null);
    setCustomerTickets([]);
    setConnectedBooking(null);
    setIncludeConnectedBooking(false);
    if (booking.customer_id) fetchCustomerTickets(booking.customer_id);
  };

  // 会計を取り消して、会計前（施術済み）に戻す。
  // reopen：取り消したあと再会計の画面を開くか（REVISE_WITHOUT_CANCEL が false のときの「修正」）
  const revertPayment = async (booking, { reopen = false } = {}) => {
    // 院長料金の自動適用を始める前の会計は、保存された明細と値引きのまま開き直す（それ以降は従来どおり予約から組み立てる）
    const restoresSaved = !!booking.payment && isBeforeOwnerAutoPrice(booking.salesDate);
    // 取り消すと明細は消えるので、読めていないまま進めない
    if (reopen && restoresSaved && !Array.isArray(booking.paymentItems)) {
      alert("当時の明細を読み込めていないため、修正を中止しました（会計は取り消していません）。\n画面を開き直して、もう一度お試しください。");
      return;
    }
    const pastNote = !reopen && restoresSaved ? "\n\n※過去の会計です。取り消すと当時の明細と値引きは残らず、「会計する」から開き直すと当時と違う金額になります。金額や支払い方法を直すだけなら、取り消さずに「修正を確定する」を使ってください。" : "";
    if (!window.confirm(`この会計を取り消します。\n\nこの会計で行った金券の使用・販売・プレゼントもすべて取り消されます。\n再会計時に金券操作もやり直してください。${pastNote}\n\nよろしいですか？`)) return;
    // ポイント特典の金券は取り消しでは削除しない（残す）。再会計で再び20Pに達しても、
    // この会計（booking_id）の特典は発行済みとして再発行しないので、残しておけば1枚のままになる。
    const issueMarks = Object.keys(CHECKOUT_ISSUE_LABELS).filter(a => a !== POINT_REWARD_CHECKOUT_ACTION);
    const issuedHereFilter = `notes=in.${encodeURIComponent(`(${issueMarks.map(a => `"${checkoutIssueNotes(a, booking.id)}"`).join(",")})`)}`;
    // この会計で発行した金券のうち、別の会計ですでに使われたもの（③）を、何かを削除・変更する前に確認する。
    // 確認できなかったときは「他で使われた金券なし」とみなさず、取り消しそのものを中止する。
    // 発行元の記録がない古い金券も、同じ発行グループに未使用の分が残っていれば数えられる（loadBookingTickets）。
    const issuedTickets = await loadBookingTickets(booking.id);
    if (issuedTickets === null) {
      alert("金券の使用状況を確認できませんでした。取り消しを中止しました。\nもう一度お試しください");
      return;
    }
    const usedElsewhere = [...issuedTickets.sold, ...issuedTickets.gifted].filter(t => t.status === "used" && String(t.booking_id) !== String(booking.id));
    // ③があるときは、まだ何も削除・変更していないこの時点で、続けるかを確かめる。
    // 取り消し後のアラートだけだと、スタッフが取り消せたものと思って販売をやり直し、金券が二重に発行されるため。
    if (usedElsewhere.length > 0) {
      if (!window.confirm(`この会計で発行した金券のうち ${usedElsewhere.length}枚は、すでに別の会計で使われているため回収できません。\nこのまま取り消すと、再会計で金券を売り直したときに、その分だけ多く発行されます。\n\n取り消しを続けますか？`)) return;
    }
    // ── 取り消しの各処理 ──
    // 1つずつ成否を確認し、失敗したらそこで止めて「終わった処理／終わっていない処理」を表示する
    // （すべてを元に戻すのは難しいため、スタッフが手で直せるよう、どこまで進んだかを残す）。
    // 途中で止まったときは再会計の画面には進まない。
    // 金券の戻し処理（方針）:
    // 金券を使うと booking_id は「使った会計」のものに書き換わるため、booking_id だけでは
    // 「この会計で発行した金券」と「この会計で使った金券」を区別できない。
    // 発行元の会計は notes（checkoutIssueNotes）で判定する。判定できないものは削除せず残す側に倒す
    // （1枚多く残る方が、お客様が代金を払った金券が消えるより実害が小さい）。
    //   ①この会計で発行した未使用（active）の金券 → 削除
    //       ・notes で発行元がこの会計と分かるもの
    //       ・notes の記録がない古い金券（notes が空）で、販売/プレゼントのマークがあり booking_id がこの会計で active のもの
    //         （booking_id が書き換わるのは使用時だけなので、active のまま booking_id がこの会計なら発行元はこの会計）
    //   ②この会計で発行して、この会計の中でそのまま使った金券（notes がこの会計 かつ booking_id もこの会計）→ 削除
    //       販売そのものを取り消すため。④で active に戻らないよう、先に削除する。
    //   ③この会計で発行して、別の会計ですでに使った金券 → 削除しない。回収できない旨を表示する
    //       （削除すると、使った会計の支払いの参照先が失われる）
    //   ④この会計で使った金券（booking_id がこの会計で used）→ 削除せず active に戻し、used_at/booking_id をクリア
    //       notes の記録がない古い金券で「この会計で発行・使用」か「別の会計で発行・この会計で使用」か判別できないものもここに入り、残る。
    // （issueMarks・issuedHereFilter・usedElsewhere は冒頭の確認で用意したもの）
    // ポイントを1点戻す。ポイントが付かない会計（物販のみ・施術がしきい値以下）は加算していないので戻さない。
    // 明細が読めていない場合は従来どおり戻す。
    const pointWasAdded = Array.isArray(booking.paymentItems) ? isPointEligibleItems(booking.paymentItems) : true;
    const req = (url, init) => async () => (await dbFetch(url, init)).ok;
    // 金券の削除・戻しで、対象になった枚数を数える（取り消しのログ用）。
    // headers は Prefer: return=representation なので、応答に対象の行が返る。
    // 枚数を読めなくても取り消しそのものは止めない（その枚数は null で記録する）。
    const ticketCounts = {};
    // ログ用に、取り消し前の金券の状態を控える（読むだけ。読めなくても取り消しは続ける）
    const ticketStateBefore = booking.customer_id ? await captureGiftTicketState(booking.customer_id) : null;
    const reqCount = (key, url, init) => async () => {
      const res = await dbFetch(url, init);
      if (!res.ok) return false;
      try {
        const rows = await res.json();
        ticketCounts[key] = Array.isArray(rows) ? rows.length : null;
      } catch (e) {
        ticketCounts[key] = null;
      }
      return true;
    };
    const steps = [
      ...(booking.payment ? [
        { label: "会計の明細の削除", run: req(`${DB_URL}/rest/v1/payment_items?payment_id=eq.${booking.payment.id}`, { method: "DELETE", headers }) },
        { label: "会計の支払い方法の削除", run: req(`${DB_URL}/rest/v1/payment_methods?payment_id=eq.${booking.payment.id}`, { method: "DELETE", headers }) },
        { label: "会計そのものの削除", run: req(`${DB_URL}/rest/v1/payments?id=eq.${booking.payment.id}`, { method: "DELETE", headers }) },
      ] : []),
      // ①
      { label: "この会計で発行した未使用の金券の削除", run: reqCount("deleted_unused", `${DB_URL}/rest/v1/gift_tickets?${issuedHereFilter}&status=eq.active`, { method: "DELETE", headers }) },
      { label: "この会計で発行した未使用の金券（発行元の記録がない古い金券）の削除", run: reqCount("deleted_unused_legacy", `${DB_URL}/rest/v1/gift_tickets?booking_id=eq.${booking.id}&checkout_action=in.(${issueMarks.join(",")})&notes=is.null&status=eq.active`, { method: "DELETE", headers }) },
      // ②（④より先に行う）
      { label: "この会計で発行して、この会計で使った金券の削除", run: reqCount("deleted_used_here", `${DB_URL}/rest/v1/gift_tickets?${issuedHereFilter}&booking_id=eq.${booking.id}&status=eq.used`, { method: "DELETE", headers }) },
      // ④
      { label: "この会計で使った金券を未使用に戻す", run: reqCount("restored", `${DB_URL}/rest/v1/gift_tickets?booking_id=eq.${booking.id}&status=eq.used`, {
        method: "PATCH", headers,
        body: JSON.stringify({ status: "active", used_at: null, booking_id: null }),
      }) },
      { label: "予約を会計前（施術済み）に戻す", run: req(`${DB_URL}/rest/v1/bookings?id=eq.${booking.id}`, { method: "PATCH", headers, body: JSON.stringify({ status: "treatment_done", completed_at: null }) }) },
      ...(booking.customer_id && pointWasAdded ? [
        { label: "ポイントを1戻す", run: async () => {
          const ptRes = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${booking.customer_id}&select=points`, { headers });
          if (!ptRes.ok) return false;
          const ptData = await ptRes.json();
          if (!Array.isArray(ptData)) return false;
          if (ptData[0] && ptData[0].points > 0) {
            return (await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${booking.customer_id}`, { method: "PATCH", headers, body: JSON.stringify({ points: ptData[0].points - 1 }) })).ok;
          }
          return true;
        } },
      ] : []),
    ];
    const doneLabels = [];
    for (let i = 0; i < steps.length; i++) {
      let ok = false;
      try {
        ok = await steps[i].run();
      } catch (e) {
        console.error("[会計取り消し] 処理に失敗しました", steps[i].label, e);
      }
      if (!ok) {
        const notDone = steps.slice(i).map((st, k) => k === 0 ? `${st.label}（ここで失敗）` : st.label);
        console.error("[会計取り消し] 途中で止まりました", { booking_id: booking.id, payment_id: booking.payment?.id, done: doneLabels, not_done: notDone });
        const who = [booking.customers?.name && `${booking.customers.name}様`, booking.booking_date, booking.booking_time && String(booking.booking_time).slice(0, 5)].filter(Boolean).join(" ");
        alert(
          "会計の取り消しが途中で止まりました。\n" +
          (who ? `対象：${who}\n` : "") +
          `\n終わった処理：${doneLabels.length ? "\n・" + doneLabels.join("\n・") : "なし"}` +
          `\n\n終わっていない処理：\n・${notDone.join("\n・")}` +
          "\n\n画面を開き直して、状態を確認してください。"
        );
        setSelectedCompletedPayment(null);
        setCheckoutBooking(null);
        fetchCompletedBookings(checkoutListDate);
        fetchTodayBookings(checkoutListDate);
        return;
      }
      doneLabels.push(steps[i].label);
    }
    // 取り消しが最後まで終わったときだけ記録する。記録に失敗しても取り消しは終わっているので止めない
    // （logGiftTicketAction は失敗を console.error にとどめる）。
    if (booking.customer_id) {
      const ticketStateAfter = await captureGiftTicketState(booking.customer_id);
      await logGiftTicketAction("payment_revert", booking.customer_id, ticketStateBefore, {
        ...(ticketStateAfter || {}),
        payment_revert: {
          payment_id: booking.payment?.id || null,
          booking_id: booking.id,
          booking_date: booking.booking_date || null,
          total: booking.payment?.total ?? null,
          // ①この会計で発行した未使用の金券（notes で判定したもの／notes の記録がない古い金券）
          deleted_unused: ticketCounts.deleted_unused ?? null,
          deleted_unused_legacy: ticketCounts.deleted_unused_legacy ?? null,
          // ②この会計で発行して、この会計で使った金券
          deleted_used_here: ticketCounts.deleted_used_here ?? null,
          // ④この会計で使った金券を未使用に戻した枚数
          restored: ticketCounts.restored ?? null,
          // ③この会計で発行して、別の会計ですでに使われていたため回収できなかった金券
          not_recovered: usedElsewhere.length,
          not_recovered_ids: usedElsewhere.map(t => t.id),
        },
      });
    }
    if (Array.isArray(usedElsewhere) && usedElsewhere.length > 0) {
      alert(`この会計で発行した金券のうち${usedElsewhere.length}枚は、すでに別の会計で使用済みのため回収できません。\n（再会計で金券の販売・プレゼントをやり直すと、その分多く発行されます）\n\n※ 取り消し前にご確認いただいた分です`);
    }
    setSelectedCompletedPayment(null);
    fetchCompletedBookings(checkoutListDate);
    fetchTodayBookings(checkoutListDate);
    if (!reopen) { setCheckoutBooking(null); return; }
    // 再会計画面へ
    setCheckoutRetry(null);
    setCheckoutRevision(null);
    setCheckoutBooking({ ...booking, customers: booking.customers });
    // 修正時は元の会計の売上計上日を引き継ぐ（再会計の画面で変更も可能）
    setCheckoutSalesDate(booking.salesDate || booking.booking_date || jstToday());
    // 施術メニューをcheckoutItemsにセット
    const course = courseMenus.find(c => c.name === booking.course_name);
    // 再会計でも院長の新料金の判定をやり直す（初回来院日はここで1回だけ取る）
    loadOwnerPriceCheck(booking);
    const savedItems = restoresSaved ? checkoutItemsFromPaymentItems(booking.paymentItems) : [];
    // 明細が1行も残っていない会計は、予約のメニューから組み立てる
    const reopenedItems = savedItems.length > 0 ? savedItems : [courseCheckoutItem(course ? { ...course, name: booking.course_name } : null, booking)];
    const reopenedDiscount = restoresSaved ? booking.payment.discount || 0 : 0;
    setCheckoutItems(reopenedItems);
    setCheckoutDiscount(reopenedDiscount);
    setCheckoutDiscountReason(restoresSaved ? booking.payment.discount_reason || "" : "");
    if (restoresSaved) {
      const reopenedTotal = Math.max(0, reopenedItems.reduce((sum, i) => sum + i.price * i.quantity, 0) - reopenedDiscount);
      if (reopenedTotal !== booking.payment.total) {
        alert(`当時の明細がそろっていないため、合計が当時と違います。\n\n当時の合計：${formatPrice(booking.payment.total || 0)}\nいまの合計：${formatPrice(reopenedTotal)}\n\n会計を確定する前に、明細を確認してください。`);
      }
    }
    setCheckoutPaymentMethods([{ method: "cash", amount: 0 }]);
    fetchProducts();
    fetchCourseMenus();
    fetchSubMenus();
    fetchGiftTicketTemplates();
    fetchCustomerTickets(booking.customer_id);
  };

  const dropToStaging = () => {
    if (!draggedBooking || draggedBooking.isStaged) return;
    setStagedBookings(prev => prev.find(b => b.id === draggedBooking.id) ? prev : [...prev, draggedBooking]);
    setDraggedBooking(null);
    setDragOverCell(null);
    setDragOverStaging(false);
  };

  const dropBooking = async (targetStaffId, targetTime) => {
    if (!draggedBooking) return;
    const booking = draggedBooking;
    const targetStaff = staffList.find(s => s.id === targetStaffId);
    const targetDateStr = formatDate(selectedDate);
    const isStaged = booking.isStaged;
    const customerName = booking.customers?.name || "予約";
    const confirmMsg = isStaged
      ? `${customerName}さんの予約を${targetDateStr} ${targetTime}（担当：${targetStaff?.name}）に変更しますか？`
      : `${customerName}さんの予約を ${booking.booking_time} → ${targetTime}（担当：${targetStaff?.name}）に変更しますか？`;
    setDraggedBooking(null);
    setDragOverCell(null);
    setDragOverStaging(false);
    const confirmed = window.confirm(confirmMsg);
    if (!confirmed) return;
    const patch = isStaged
      ? { booking_date: targetDateStr, booking_time: targetTime, staff_id: targetStaffId, staff_name: targetStaff?.name }
      : { booking_time: targetTime, staff_id: targetStaffId, staff_name: targetStaff?.name };
    await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${booking.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify(patch),
    });
    if (isStaged) setStagedBookings(prev => prev.filter(b => b.id !== booking.id));
    fetchAllSilent(selectedDate);
  };

  // 院をまたいだ予約移動：ドロップ時のエントリポイント
  // 同名スタッフが「その日出勤していて同時刻に予約がない」場合のみ自動マッチ。
  // それ以外（同名不在・シフトなし・同時刻に予約あり）はスタッフ選択モーダルを表示する。
  const dropBookingCrossStore = (targetStoreId, targetTime) => {
    if (!draggedBooking) return;
    const booking = draggedBooking;
    setDraggedBooking(null);
    setDragOverCell(null);
    setDragOverStaging(false);
    const targetStaffList = (targetStoreId === subStoreId ? subStaffMembers : staffMembers).filter(s => s.is_active);
    const targetShifts = targetStoreId === subStoreId ? subShifts : shifts;
    const targetBookings = targetStoreId === subStoreId ? subBookings : bookings;
    const matched = targetStaffList.find(s => s.name === booking.staff_name);
    const matchedAvailable = matched
      && targetShifts.some(sh => sh.staff_id === matched.id && isWithinShift(sh, targetTime))
      && !targetBookings.some(b => b.id !== booking.id && b.staff_id === matched.id && b.booking_time === targetTime && b.status !== "cancelled");
    if (matchedAvailable) {
      executeCrossStoreMove(booking, targetStoreId, matched, targetTime);
    } else {
      setCrossStoreDropModal({ booking, targetStore: targetStoreId, targetTime, targetStaffList, selectedStaffId: "" });
    }
  };

  // 院をまたいだ予約移動：シフト確認 → ダブルブッキング確認 → 確認ダイアログ → 更新
  const executeCrossStoreMove = async (booking, targetStoreId, targetStaff, targetTime) => {
    const isTargetSub = targetStoreId === subStoreId;
    const targetShifts = isTargetSub ? subShifts : shifts;
    const targetBookings = isTargetSub ? subBookings : bookings;
    const targetStoreName = STORES.find(s => s.id === targetStoreId)?.name || "";
    const dateStr = formatDate(selectedDate);
    if (!targetShifts.some(sh => sh.staff_id === targetStaff.id && isWithinShift(sh, targetTime))) {
      alert(`${targetStaff.name}さんは${dateStr} ${targetTime}に${targetStoreName}のシフト（受付時間）に入っていないため移動できません`);
      return;
    }
    if (targetBookings.some(b => b.id !== booking.id && b.staff_id === targetStaff.id && b.booking_time === targetTime && b.status !== "cancelled")) {
      alert(`${targetStoreName}の${targetStaff.name}さんは${targetTime}に既に予約が入っているため移動できません`);
      return;
    }
    const customerName = booking.customers?.name || "予約";
    const dispDate = `${selectedDate.getFullYear()}/${selectedDate.getMonth() + 1}/${selectedDate.getDate()}`;
    if (!window.confirm(`${customerName}さんの予約を\n${targetStaff.name} ${dispDate} ${targetTime}（${targetStoreName}）に変更しますか？`)) return;
    const patch = { store_id: targetStoreId, staff_id: targetStaff.id, staff_name: targetStaff.name, booking_time: targetTime };
    if (booking.isStaged) patch.booking_date = dateStr;
    await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${booking.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify(patch),
    });
    if (booking.isStaged) setStagedBookings(prev => prev.filter(b => b.id !== booking.id));
    setCrossStoreDropModal(null);
    fetchAllSilent(selectedDate);
    fetchSubAll(selectedDate);
  };

  const fetchTodayBookings = async (dateStr) => {
    const d = dateStr || formatDate(new Date());
    const res = await dbFetch(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=eq.${d}&select=*,customers(name,tel)&order=booking_time.asc`, { headers });
    const data = await res.json();
    setTodayBookings(Array.isArray(data) ? data : []);
  };

  const printReceipt = () => {
    if (!checkoutResult) return;
    const win = window.open('', '_blank');
    const paymentMethodNames = (checkoutResult.paymentMethod || "").split(",").map(id => PAYMENT_METHODS.find(m => m.id === id)?.name || id).join(" / ");
    const itemsHtml = (checkoutResult.items || []).map(item =>
      `<tr><td>${item.name}</td><td style="text-align:right">¥${(item.price * item.quantity).toLocaleString()}</td></tr>`
    ).join("");
    const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    win.document.write(`
      <!DOCTYPE html><html><head><meta charset="utf-8">
      <style>
        @page { size: 80mm auto; margin: 0; }
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: monospace; font-size: 12px; width: 72mm; padding: 4mm; }
        h1 { font-size: 16px; text-align: center; margin-bottom: 4px; }
        .sub { text-align: center; font-size: 11px; margin-bottom: 2px; }
        .line { border-top: 1px dashed #000; margin: 6px 0; }
        table { width: 100%; border-collapse: collapse; }
        td { padding: 2px 0; vertical-align: top; }
        .total { font-size: 15px; font-weight: bold; }
        .right { text-align: right; }
        .center { text-align: center; }
        .footer { margin-top: 8px; font-size: 10px; text-align: center; }
      </style></head><body>
      <h1>整体院 癒楽里</h1>
      <p class="sub">${currentStore?.name || ""}</p>
      <p class="sub">${now}</p>
      <div class="line"></div>
      <p style="font-size:11px;margin-bottom:4px">${checkoutResult.customerName} 様</p>
      <table>
        ${itemsHtml}
      </table>
      <div class="line"></div>
      <table>
        <tr><td>小計</td><td class="right">¥${(checkoutResult.subtotal || 0).toLocaleString()}</td></tr>
        ${checkoutResult.discount > 0 ? `<tr><td>値引き${checkoutResult.discountReason ? "（" + checkoutResult.discountReason + "）" : ""}</td><td class="right">-¥${checkoutResult.discount.toLocaleString()}</td></tr>` : ""}
        <tr class="total"><td>合計</td><td class="right">¥${(checkoutResult.total || 0).toLocaleString()}</td></tr>
      </table>
      <div class="line"></div>
      <p style="font-size:11px">お支払い：${paymentMethodNames}</p>
      <div class="footer">
        <p>ありがとうございました</p>
        <p>またのご来院をお待ちしております</p>
      </div>
      <script>setTimeout(() => { window.print(); window.close(); }, 500);<\/script>
      </body></html>
    `);
    win.document.close();
  };

  const printMemberCard = (customer) => {
    const win = window.open('', '_blank');
    const sName = currentStore?.name || '南浦和本院';
    const cNum = customer.customer_number || '';
    const cName = customer.name || '';
    const qUrl = 'https://yurari-booking.vercel.app/admin?checkin=' + cNum;
    const html = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>会員カード</title>'
      + '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"><\/script>'
      + '<style>'
      + '* { margin: 0; padding: 0; box-sizing: border-box; }'
      + '@page { size: 85.6mm 54mm; margin: 0; }'
      + 'html, body { width: 85.6mm; height: 54mm; overflow: hidden; background: white; }'
      + 'body { font-family: sans-serif; }'
      + '.card { width: 85.6mm; height: 54mm; padding: 3mm; display: flex; flex-direction: column; justify-content: space-between; }'
      + '.top { display: flex; justify-content: space-between; align-items: center; }'
      + '.logo { height: 16mm; width: auto; }'
      + '#qr img, #qr canvas { width: 16mm !important; height: 16mm !important; }'
      + '.bottom { display: flex; justify-content: space-between; align-items: flex-end; padding-top: 2mm; border-top: 0.3pt solid #ddd; }'
      + '.name { font-size: 11pt; font-weight: bold; color: #1a1a1a; }'
      + '.number { font-size: 9pt; color: #2d6a4f; font-weight: bold; }'
      + '<\/style><\/head><body>'
      + '<div class="card">'
      + '<div class="top">'
      + '<img class="logo" src="https://seitai-yurari.com/wp-content/uploads/2025/11/logo.webp" \/>'
      + '<div id="qr"><\/div>'
      + '<\/div>'
      + '<div class="bottom">'
      + '<div class="name">' + cName + '<\/div>'
      + '<div class="number">' + cNum + '<\/div>'
      + '<\/div>'
      + '<\/div>'
      + '<script>new QRCode(document.getElementById("qr"),{text:"' + qUrl + '",width:61,height:61,correctLevel:QRCode.CorrectLevel.M});setTimeout(()=>window.print(),800);<\/script>'
      + '<\/body><\/html>';
    win.document.write(html);
    win.document.close();
  };

  const findDuplicates = async () => {
    // 全顧客を分割取得する（1,000人目以降の顧客どうしの重複も見つけるため）
    const data = await fetchAllRows(`${DB_URL}/rest/v1/customers?is_deleted=eq.false&select=id,name,tel,email,line_user_id,customer_number,points&order=id.asc`, headers, "findDuplicates");
    if (data === null) {
      alert("顧客の読み込みに失敗したため、重複検出を中止しました。ページを再読み込みしてからもう一度お試しください。");
      return;
    }
    const groups = {};
    const normalizeName = (name) => name
      .replace(/[\s　]+/g, "")
      .replace(/ヶ/g, "ケ")
      .replace(/ヵ/g, "カ");

    data.forEach(c => {
      if (c.name) {
        const key = `name:${normalizeName(c.name)}`;
        if (!groups[key]) groups[key] = [];
        groups[key].push(c);
      }
    });
    const seen = new Set();
    const uniqueDupes = Object.values(groups).filter(g => g.length > 1).filter(g => {
      const key = g.map(c => c.id).sort().join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    setDuplicates(uniqueDupes);
    setShowDuplicates(true);
  };

  // 顧客の統合・完全削除（DB側の処理）を呼ぶ。成功なら null、失敗なら画面に出す理由を返す。
  // 応答が { ok: true } のときだけ成功とみなす（失敗したのに「完了」と出さないため）
  const customerRpcRef = useRef(false);
  const runCustomerRpc = async (name, params) => {
    if (customerRpcRef.current) return "前の処理が終わるまでお待ちください。";
    customerRpcRef.current = true;
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(params) });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok === true) return null;
      console.error(`[${name}] 失敗`, res.status, data?.code, data?.message);
      return data?.code === "PGRST202" ? "データベース側の準備がまだ済んでいません。" : "時間をおいて、もう一度お試しください。";
    } catch (e) {
      console.error(`[${name}] 失敗`, e);
      return "通信エラーのため結果を確認できませんでした。画面を開き直して、お客様の一覧を確認してください。";
    } finally {
      customerRpcRef.current = false;
    }
  };

  const mergeCustomers = async (targetId, sourceId) => {
    if (!window.confirm("2つの顧客を統合します。統合元は削除されます。よいですか？")) return;
    // 予約・会計・金券・問診票などの付け替えと統合元の削除は、DB側の1つの処理でまとめて行う（全部成功か、全部取り消し）
    const failed = await runCustomerRpc("admin_merge_customers", { p_target: targetId, p_source: sourceId });
    if (failed) { alert("統合できませんでした。どちらのお客様の情報も変わっていません。\n" + failed); return; }
    setMergeTarget(null);
    setMergeSource(null);
    setShowDuplicates(false);
    fetchCustomers();
    alert("統合完了しました");
  };

  const deleteCustomer = async (customerId, permanent = false) => {
    if (permanent) {
      if (!window.confirm("完全に削除します。予約履歴等も全て削除されます。本当によいですか？")) return;
      // 予約・会計・金券・問診票なども含めて、DB側の1つの処理でまとめて削除する（全部成功か、全部取り消し）
      const failed = await runCustomerRpc("admin_delete_customer", { p_customer: customerId });
      if (failed) { alert("削除できませんでした。お客様の情報は何も消えていません。\n" + failed); return; }
    } else {
      if (!window.confirm("この顧客を非表示にします。よいですか？")) return;
      await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${customerId}`, {
        method: "PATCH", headers,
        body: JSON.stringify({ is_deleted: true }),
      });
    }
    setSelectedCustomer(null);
    fetchCustomers();
  };

  const fetchCustomerDetail = async (customerId) => {
    const res = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${customerId}&select=*`, { headers });
    const data = await res.json();
    if (data && data[0]) {
      setSelectedCustomer(data[0]);
      fetchShareGroupMembers(data[0]);
    }
  };

  const fetchDailyReport = async (dateStr) => {
    // 売上は売上計上日（sales_date）で集計する（会計一覧と同じ基準）
    // 会計・予約のどちらか1つでも読み込めなければ、日報全体を出さない（「売上だけ0」のような表示にしない）
    const [payments, bookings] = await Promise.all([
      fetchJsonArray(`${DB_URL}/rest/v1/payments?store_id=eq.${currentStore.id}&${salesDateRangeFilter(dateStr, dateStr)}&select=*,payment_methods(method,amount)`, headers, "日報：会計の取得"),
      fetchJsonArray(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=eq.${dateStr}&select=*,customers(name)`, headers, "日報：予約の取得"),
    ]);
    if (payments === null || bookings === null) {
      setDailyReportError(true);
      return;
    }
    setDailyReportError(false);

    const validPayments = payments;
    const validBookings = bookings;

    // 売上集計
    const totalSales = validPayments.reduce((s, p) => s + (p.total || 0), 0);
    const totalDiscount = validPayments.reduce((s, p) => s + (p.discount || 0), 0);

    // 金種別集計（method を常に ID に正規化 + 金種合計を p.total に揃える）
    const normalizeMethod = (raw) => {
      if (!raw) return "cash";
      if (PAYMENT_METHODS.find(m => m.id === raw)) return raw;
      const found = PAYMENT_METHODS.find(m => m.name === raw);
      if (found) return found.id;
      return raw;
    };
    const methodTotals = {};
    validPayments.forEach(p => {
      const paymentTotal = p.total || 0;
      if (p.payment_methods && p.payment_methods.length > 0) {
        const pmSum = p.payment_methods.reduce((s, pm) => s + (pm.amount || 0), 0);
        if (pmSum === 0) {
          // 金額未入力の場合は payment_method 文字列を使う
          const mid = normalizeMethod(p.payment_method);
          methodTotals[mid] = (methodTotals[mid] || 0) + paymentTotal;
        } else {
          // 金種別金額を p.total 比率で按分し、端数は最後の金種に集約
          let remaining = paymentTotal;
          p.payment_methods.forEach((pm, idx) => {
            const mid = normalizeMethod(pm.method);
            const amount = idx < p.payment_methods.length - 1
              ? Math.round(pm.amount * paymentTotal / pmSum)
              : remaining;
            methodTotals[mid] = (methodTotals[mid] || 0) + amount;
            remaining -= amount;
          });
        }
      } else {
        const mid = normalizeMethod(p.payment_method);
        methodTotals[mid] = (methodTotals[mid] || 0) + paymentTotal;
      }
    });

    // 予約集計
    const confirmed = validBookings.filter(b => b.status !== "cancelled");
    const cancelled = validBookings.filter(b => b.status === "cancelled");

    // スタッフ別
    const staffCount = {};
    confirmed.forEach(b => {
      staffCount[b.staff_name] = (staffCount[b.staff_name] || 0) + 1;
    });

    // コース別
    const courseCount = {};
    confirmed.forEach(b => {
      courseCount[b.course_name] = (courseCount[b.course_name] || 0) + 1;
    });

    setDailyReport({ totalSales, totalDiscount, methodTotals, customerCount: validPayments.length, cancelCount: cancelled.length, staffCount, courseCount, payments: validPayments, bookings: validBookings });
  };

  const fetchMonthlyReport = async (monthStr) => {
    if (!currentStore) return;
    setMonthlyReportLoading(true);
    setMonthlyReport(null);
    try {
      const [yearN, monthN] = monthStr.split('-').map(Number);
      const lastDayN = new Date(yearN, monthN, 0).getDate();
      const curStart = `${monthStr}-01`;
      const curEnd = `${monthStr}-${String(lastDayN).padStart(2,'0')}`;

      // 直近6ヶ月の月リスト（古い順）
      const histMonths = [];
      for (let i = 5; i >= 0; i--) {
        let y = yearN, m = monthN - i;
        while (m <= 0) { m += 12; y--; }
        histMonths.push(`${y}-${String(m).padStart(2,'0')}`);
      }
      const h6Start = histMonths[0] + '-01';
      const [h6y, h6m] = histMonths[5].split('-').map(Number);
      const h6End = `${histMonths[5]}-${String(new Date(h6y, h6m, 0).getDate()).padStart(2,'0')}`;

      // 前年同月
      const pyYear = yearN - 1;
      const pyMonthStr = `${pyYear}-${String(monthN).padStart(2,'0')}`;
      const pyLastDay = new Date(pyYear, monthN, 0).getDate();
      const pyStart = `${pyMonthStr}-01`;
      const pyEnd = `${pyMonthStr}-${String(pyLastDay).padStart(2,'0')}`;

      // 並列フェッチ（payments は売上計上日 sales_date 基準）
      // 予約・会計は6ヶ月分で1,000件を超えうるので全件を分割取得する。
      // 1つでも読み込めなければ、少なく出た数字を見せないよう月報を出さずに止める
      // ただし「担当者別の施術一覧」（treatmentsRaw）だけは売上の数字に関わらないので、
      // 読み込めなくても月報は出し、一覧の欄に読み込めなかったことを表示する
      const [bookingsRaw, paymentsRaw, pyPayRaw, pyBookRaw, shiftsRaw, treatmentsRaw] = await Promise.all([
        fetchAllRows(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=gte.${h6Start}&booking_date=lte.${h6End}&select=id,customer_id,staff_id,staff_name,booking_date,status&order=booking_date.asc,id.asc`, headers, "monthly:bookings"),
        fetchAllRows(`${DB_URL}/rest/v1/payments?store_id=eq.${currentStore.id}&${salesDateRangeFilter(h6Start, h6End)}&select=id,booking_id,total,created_at,sales_date&order=id.asc`, headers, "monthly:payments"),
        fetchAllRows(`${DB_URL}/rest/v1/payments?store_id=eq.${currentStore.id}&${salesDateRangeFilter(pyStart, pyEnd)}&select=id,total&order=id.asc`, headers, "monthly:pyPayments"),
        fetchAllRows(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=gte.${pyStart}&booking_date=lte.${pyEnd}&select=id,status,staff_name&order=id.asc`, headers, "monthly:pyBookings"),
        fetchAllRows(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&work_date=gte.${curStart}&work_date=lte.${curEnd}&select=id,staff_id,work_date&order=id.asc`, headers, "monthly:shifts"),
        fetchAllRows(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&status=eq.completed&booking_date=gte.${curStart}&booking_date=lte.${curEnd}&select=id,booking_date,booking_time,staff_name,store_id,customer_id&order=booking_date.asc,booking_time.asc,id.asc`, headers, "monthly:treatments"),
      ]);
      if ([bookingsRaw, paymentsRaw, pyPayRaw, pyBookRaw, shiftsRaw].some(r => r === null)) {
        throw new Error("予約・会計・シフトのいずれかを読み込めませんでした。ページを再読み込みしてください");
      }

      const allBookings = bookingsRaw;
      const allPayments = paymentsRaw;
      const pyPayments = pyPayRaw;
      const pyBookings = pyBookRaw;
      const shiftsData = shiftsRaw;

      const validBookings = allBookings.filter(b => b.status !== 'cancelled');

      // 当月のpayments（売上計上日の月で振り分ける）
      const payToJstMonth = (p) => paymentSalesDate(p)?.slice(0, 7) || null;
      const curPayments = allPayments.filter(p => payToJstMonth(p) === monthStr);

      // payment_items（当月のみ、100件ごとチャンク）
      let allItems = [];
      const payIds = curPayments.map(p => p.id);
      for (let i = 0; i < payIds.length; i += 100) {
        const chunk = payIds.slice(i, i+100);
        const raw = await dbFetch(`${DB_URL}/rest/v1/payment_items?payment_id=in.(${chunk.join(',')})&select=payment_id,item_type,item_name,price,quantity`, { headers }).then(r => r.json());
        if (!Array.isArray(raw)) throw new Error("会計の明細を読み込めませんでした。ページを再読み込みしてください");
        allItems = allItems.concat(raw);
      }

      // 顧客のfirst_visit（100件ごとチャンク）
      const custIds = [...new Set(validBookings.map(b => b.customer_id).filter(Boolean))];
      const custMap = {};
      for (let i = 0; i < custIds.length; i += 100) {
        const chunk = custIds.slice(i, i+100);
        const raw = await dbFetch(`${DB_URL}/rest/v1/customers?id=in.(${chunk.join(',')})&select=id,first_visit`, { headers }).then(r => r.json());
        if (!Array.isArray(raw)) throw new Error("顧客の初回来店日を読み込めませんでした。ページを再読み込みしてください");
        raw.forEach(c => { custMap[c.id] = c; });
      }

      // 初回来店月マップ（customers.first_visitを優先、なければ6ヶ月データの最古）
      const firstVisitM = {};
      custIds.forEach(id => {
        if (custMap[id]?.first_visit) firstVisitM[id] = custMap[id].first_visit.slice(0,7);
      });
      validBookings.forEach(b => {
        if (!b.customer_id || firstVisitM[b.customer_id]) return;
        const ms = b.booking_date.slice(0,7);
        if (!firstVisitM[b.customer_id] || ms < firstVisitM[b.customer_id]) firstVisitM[b.customer_id] = ms;
      });

      // 月別グループ
      const mData = {};
      histMonths.forEach(ms => { mData[ms] = { bookings: [], payments: [], visitC: new Set(), newC: new Set(), repC: new Set() }; });
      validBookings.forEach(b => {
        const ms = b.booking_date.slice(0,7);
        if (!mData[ms]) return;
        mData[ms].bookings.push(b);
        if (b.customer_id) {
          mData[ms].visitC.add(b.customer_id);
          if (firstVisitM[b.customer_id] === ms) mData[ms].newC.add(b.customer_id);
          else mData[ms].repC.add(b.customer_id);
        }
      });
      allPayments.forEach(p => {
        const ms = payToJstMonth(p);
        if (ms && mData[ms]) mData[ms].payments.push(p);
      });

      // スタッフ別出勤日数
      const staffWorkDays = {};
      shiftsData.filter(s => s.staff_id !== 'closed').forEach(s => {
        if (!staffWorkDays[s.staff_id]) staffWorkDays[s.staff_id] = new Set();
        staffWorkDays[s.staff_id].add(s.work_date);
      });

      // payment lookup
      const payByBookId = {};
      curPayments.forEach(p => { payByBookId[p.booking_id] = p; });
      const itemsByPayId = {};
      allItems.forEach(item => {
        if (!itemsByPayId[item.payment_id]) itemsByPayId[item.payment_id] = [];
        itemsByPayId[item.payment_id].push(item);
      });

      // スタッフ別実績（当月）
      const staffMap2 = {};
      (mData[monthStr]?.bookings || []).forEach(b => {
        if (!b.staff_name) return;
        if (!staffMap2[b.staff_name]) staffMap2[b.staff_name] = { name: b.staff_name, staffId: b.staff_id, count: 0, custIds: new Set(), newCount: 0, courseSales: 0, productSales: 0, nomineeSales: 0 };
        const s = staffMap2[b.staff_name];
        s.count++;
        if (b.customer_id) {
          s.custIds.add(b.customer_id);
          if (firstVisitM[b.customer_id] === monthStr) s.newCount++;
        }
        const pay = payByBookId[b.id];
        if (pay) {
          const items = itemsByPayId[pay.id] || [];
          if (items.length > 0) {
            items.forEach(item => {
              const amt = (item.price || 0) * (item.quantity || 1);
              if (item.item_type === 'course') s.courseSales += amt;
              else if (item.item_type === 'product') s.productSales += amt;
              else if (item.item_type === 'submenu' && (item.item_name || '').includes('指名')) s.nomineeSales += amt;
            });
          } else {
            s.courseSales += (pay.total || 0);
          }
        }
      });

      // 当月サマリー
      const curMd = mData[monthStr] || { bookings: [], payments: [], visitC: new Set(), newC: new Set(), repC: new Set() };
      const curSales = curMd.payments.reduce((s, p) => s + (p.total || 0), 0);
      const curNominee = curMd.bookings.filter(b => NOMINEE_STAFFS.includes(b.staff_name)).length;

      // 前月比
      const prevIdx = histMonths.indexOf(monthStr) - 1;
      const prevMs = prevIdx >= 0 ? histMonths[prevIdx] : null;
      const prevSales = prevMs && mData[prevMs] ? mData[prevMs].payments.reduce((s, p) => s + (p.total || 0), 0) : null;
      const prevMonthRatio = (prevSales !== null && prevSales > 0) ? Math.round(curSales / prevSales * 100) : null;

      // 前年比
      const pySales = pyPayments.reduce((s, p) => s + (p.total || 0), 0);
      const prevYearRatio = pySales > 0 ? Math.round(curSales / pySales * 100) : null;

      // 着地予測（当月のみ日割り、過去月はそのまま）
      const jstNow = new Date(Date.now() + 9 * 3600000);
      const nowJstMs = `${jstNow.getUTCFullYear()}-${String(jstNow.getUTCMonth()+1).padStart(2,'0')}`;
      const isCurrentMonth = monthStr === nowJstMs;
      const elapsed = isCurrentMonth ? jstNow.getUTCDate() : lastDayN;
      const projected = (elapsed > 0 && isCurrentMonth) ? Math.round(curSales / elapsed * lastDayN) : curSales;

      // 6ヶ月ヒストリー
      const history = histMonths.map((ms, idx) => {
        const md = mData[ms] || { bookings: [], payments: [], newC: new Set(), repC: new Set() };
        const sales = md.payments.reduce((s, p) => s + (p.total || 0), 0);
        const prevMd = idx > 0 ? mData[histMonths[idx-1]] : null;
        const prevS = prevMd ? prevMd.payments.reduce((s, p) => s + (p.total || 0), 0) : null;
        return {
          month: ms,
          totalVisits: md.bookings.length,
          newCount: md.newC?.size || 0,
          repeatCount: md.repC?.size || 0,
          totalSales: sales,
          nomineeCount: md.bookings.filter(b => NOMINEE_STAFFS.includes(b.staff_name)).length,
          prevMonthRatio: (prevS !== null && prevS > 0) ? Math.round(sales / prevS * 100) : null,
        };
      });

      // 担当者別の施術一覧（当月の施術完了分）。
      // 売上の数字とは別に組み立て、失敗しても月報全体は止めずに staffTreatments.error に理由を残す
      const staffTreatments = await (async () => {
        if (treatmentsRaw === null) return { error: "施術の記録を読み込めませんでした", groups: [] };
        try {
          // 顧客番号・氏名を引く（100件ごとチャンク）
          const tCustIds = [...new Set(treatmentsRaw.map(b => b.customer_id).filter(Boolean))];
          const tCustMap = {};
          for (let i = 0; i < tCustIds.length; i += 100) {
            const chunk = tCustIds.slice(i, i + 100);
            const res = await dbFetch(`${DB_URL}/rest/v1/customers?id=in.(${chunk.join(',')})&select=id,customer_number,name`, { headers });
            if (!res.ok) throw new Error(`顧客の取得に失敗（${res.status}）`);
            const raw = await res.json();
            if (!Array.isArray(raw)) throw new Error("顧客の応答が配列でない");
            raw.forEach(c => { tCustMap[c.id] = c; });
          }
          // 「担当者 × 顧客」で1行にまとめ、施術日を並べる（同じ日に2回なら同じ日付が2つ並ぶ）
          const byStaff = {};
          treatmentsRaw.forEach(b => {
            const staff = (b.staff_name || "").trim() || "担当なし";
            if (!byStaff[staff]) byStaff[staff] = { staff, total: 0, rowMap: {} };
            const g = byStaff[staff];
            g.total++;
            // customer_id のない予約は誰か分からないので、1件ずつ別の行にする
            const key = b.customer_id || `none:${b.id}`;
            if (!g.rowMap[key]) {
              const c = b.customer_id ? tCustMap[b.customer_id] : null;
              const num = String(c?.customer_number ?? "").trim();
              g.rowMap[key] = {
                key,
                customerNumber: c ? (num || "未採番") : "－",
                hasNumber: !!(c && num),
                customerName: c?.name || "（顧客情報なし）",
                visits: [],
              };
            }
            g.rowMap[key].visits.push({ date: b.booking_date, time: b.booking_time || "", id: b.id });
          });
          const byNumber = (a, b) => {
            // 番号のある行 → 未採番 → 顧客情報なし（－）の順。番号どうしは数の昇順（数字でない番号は文字列として比べる）
            const rank = (r) => (r.hasNumber ? 0 : r.customerNumber === "未採番" ? 1 : 2);
            if (rank(a) !== rank(b)) return rank(a) - rank(b);
            if (!a.hasNumber) return 0;
            const na = /^\d+$/.test(a.customerNumber) ? Number(a.customerNumber) : NaN;
            const nb = /^\d+$/.test(b.customerNumber) ? Number(b.customerNumber) : NaN;
            if (!isNaN(na) && !isNaN(nb)) return na - nb;
            return a.customerNumber.localeCompare(b.customerNumber, "ja", { numeric: true });
          };
          let maxVisits = 0;
          const groups = Object.values(byStaff).map(g => {
            const rows = Object.values(g.rowMap).map(r => {
              // 古い順（同じ日は時刻順）
              const visits = [...r.visits].sort((x, y) => (x.date || "").localeCompare(y.date || "") || x.time.localeCompare(y.time) || String(x.id).localeCompare(String(y.id)));
              maxVisits = Math.max(maxVisits, visits.length);
              return { key: r.key, customerNumber: r.customerNumber, hasNumber: r.hasNumber, customerName: r.customerName, count: visits.length, dates: visits.map(v => v.date) };
            });
            // 来院回数の多い順。同じ回数なら顧客番号の昇順、未採番は最後
            rows.sort((a, b) => b.count - a.count || byNumber(a, b) || a.customerName.localeCompare(b.customerName, "ja"));
            return { staff: g.staff, people: rows.length, total: g.total, rows };
          });
          // 延べ件数の多い担当者から。「担当なし」は最後
          groups.sort((a, b) =>
            (a.staff === "担当なし") - (b.staff === "担当なし") || b.total - a.total || a.staff.localeCompare(b.staff, "ja"));
          // 「◯回目」の列数は、その月・その店舗の最大来院回数（1行の最大回数）にそろえる
          return { error: null, groups, maxVisits };
        } catch (e) {
          console.error('[fetchMonthlyReport:treatments]', e);
          return { error: "顧客番号・氏名を読み込めませんでした", groups: [] };
        }
      })();

      setMonthlyReport({
        month: monthStr,
        totalVisits: curMd.bookings.length,
        newCount: curMd.newC?.size || 0,
        repeatCount: curMd.repC?.size || 0,
        nomineeCount: curNominee,
        totalSales: curSales,
        projected,
        isCurrentMonth,
        prevMonthRatio,
        prevYearRatio,
        history,
        staffBreakdown: Object.values(staffMap2).sort((a, b) => b.count - a.count),
        staffWorkDays,
        staffTreatments,
      });
    } catch (e) {
      console.error('[fetchMonthlyReport]', e);
      alert('月報の読み込みに失敗しました: ' + e.message);
    } finally {
      setMonthlyReportLoading(false);
    }
  };

  const saveMonthlyTarget = async () => {
    const val = parseInt(monthlyTargetInput) || 0;
    try {
      await dbFetch(`${DB_URL}/rest/v1/store_settings?store_id=eq.${currentStore.id}`, {
        method: "PATCH", headers, body: JSON.stringify({ monthly_target: val })
      });
      await fetchStoreSettings();
      setEditingMonthlyTarget(false);
    } catch (e) {
      alert('目標の保存に失敗しました: ' + e.message);
    }
  };

  // 顧客は1,000人を超えるので全件を分割取得する（以前は limit=1000 で古い顧客が一覧にも絞り込みにも出なかった）。
  // 失敗時は一覧を差し替えずに帯を出す（空や一部だけの一覧で「顧客がいない」と誤認させない）。
  const fetchCustomersList = async (isDeleted) => {
    return await fetchAllRows(`${DB_URL}/rest/v1/customers?is_deleted=eq.${isDeleted}&order=created_at.desc,id.desc`, headers, "customers");
  };
  const fetchCustomers = async () => {
    setLoading(true);
    const rows = await fetchCustomersList(false);
    if (rows === null) {
      setCustomersError(true);
    } else {
      setCustomersError(false);
      setCustomers(rows);
    }
    setLoading(false);
  };

 const fetchCustomerHistory = async (customerId) => {
    // 失敗したら前の状態を保ち、帯を出す（0件に見えると初回の方と誤認するため）
    const data = await fetchJsonArray(`${DB_URL}/rest/v1/bookings?customer_id=eq.${customerId}&order=booking_date.desc&select=*`, headers, "来院履歴の取得");
    if (data === null) { setCustomerHistoryError(true); return; }
    setCustomerHistory(data);
    setCustomerHistoryError(false);
  };

  const fetchVisitDetail = async (bookingId) => {
    const res = await dbFetch(`${DB_URL}/rest/v1/payments?booking_id=eq.${bookingId}&select=*`, { headers });
    const data = await res.json();
    if (data && data.length > 0) {
      setVisitPayment(data[0]);
      const itemRes = await dbFetch(`${DB_URL}/rest/v1/payment_items?payment_id=eq.${data[0].id}&select=*`, { headers });
      const itemData = await itemRes.json();
      setVisitPaymentItems(Array.isArray(itemData) ? itemData : []);
    } else {
      setVisitPayment(null);
      setVisitPaymentItems([]);
    }
  };
  const fetchBlocks = async (date) => {
    if (!date) return;
    const d = formatDate(date);
    // 失敗したら前の状態を保ち、カレンダーに帯を出す（ブロックが消えて見えると、予約不可の枠に予約を入れてしまう）
    const data = await fetchJsonArray(`${DB_URL}/rest/v1/blocks?store_id=eq.${currentStore.id}&block_date=eq.${d}`, headers, "ブロックの取得");
    if (data === null) { setBlockLoadError(true); return; }
    setBlocks(data);
    setBlockLoadError(false);
  };

  const toggleBlock = async (staffId, time) => {
    const existing = blocks.find(b => (b.staff_id === staffId || b.staff_id === "all") && (b.block_time === time || b.block_time === time + ":00"));
    if (existing) {
      await dbFetch(`${DB_URL}/rest/v1/blocks?id=eq.${existing.id}`, { method: "DELETE", headers });
      fetchBlocks(selectedDate);
    }
  };

  // 管理画面から予約を入れる・変更するときのシフト確認（予約変更の日時はカレンダー外で自由に選べるため）。
  // 担当のシフトが無い・受付時間外・休院日なら、理由を見せて確認する。指名なし（"any"）は対象外。登録してよければ true
  const confirmShiftForBooking = async (storeId, date, staffId, time) => {
    if (!staffId || staffId === "any" || !date || !time) return true;
    let rows;
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/shifts?store_id=eq.${storeId}&work_date=eq.${date}&staff_id=in.(${staffId},closed)`, { headers });
      if (!res.ok) throw new Error(`shifts ${res.status}`);
      rows = await res.json();
    } catch (e) {
      console.error("シフトの確認に失敗しました", e);
      return window.confirm("担当スタッフのシフトを確認できませんでした。\nこのまま登録しますか？");
    }
    const list = Array.isArray(rows) ? rows : [];
    const closed = list.some(r => r.staff_id === "closed");
    const shift = list.find(r => r.staff_id === staffId);
    if (!closed && isWithinShift(shift, time)) return true;
    const reason = closed ? "休院日です"
      : !shift ? "担当スタッフのシフトがありません"
      : `担当スタッフのシフト（${hhmm(shift.start_time)}〜${hhmm(shift.end_time)}）の受付時間外です`;
    return window.confirm(`⚠ ${date} ${time} は${reason}。\nこのままだと施術できない予約になります。\n\nシフトを確認のうえ、それでも登録する場合のみ OK を押してください。`);
  };

  const saveChangeBooking = async () => {
    if (isSavingChangeBooking) return;
    const f = changeBookingForm;
    if (!f.booking_date || !f.booking_time || !f.course_id) return;
    // 担当スタッフがメニューを担当できるか（専任スタッフ → 担当カテゴリ）
    if (f.staff_id) {
      const c = courseMenus.find(c => c.id === f.course_id);
      const s = staffMembers.find(s => s.id === f.staff_id);
      if (!canStaffHandleCourse(s, c)) { alert("選択した担当スタッフはこのメニューを担当できません。担当スタッフを選び直してください。"); return; }
    }
    if (!(await confirmShiftForBooking(currentStore.id, f.booking_date, f.staff_id, f.booking_time))) return;
    setIsSavingChangeBooking(true);
    try {
      const course = courseMenus.find(c => c.id === f.course_id);
      const staff = staffMembers.find(s => s.id === f.staff_id);
      const num = `YR-${Date.now().toString().slice(-8)}`;
      // 新規予約を作成
      await dbFetch(`${DB_URL}/rest/v1/bookings`, {
        method: "POST", headers,
        body: JSON.stringify({
          store_id: currentStore.id,
          customer_id: changeBookingModal.customer_id,
          staff_id: f.staff_id,
          course_id: f.course_id,
          booking_date: f.booking_date,
          booking_time: f.booking_time,
          course_name: course?.name || "",
          course_duration: f.course_duration || course?.duration || "30分",
          staff_name: staff?.name || "",
          status: "confirmed",
          notes: f.notes || "",
          booking_number: num,
          source: "direct",
        }),
      });
      // 元の予約をキャンセル
      await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${changeBookingModal.id}`, {
        method: "PATCH", headers,
        body: JSON.stringify({ status: "cancelled", cancelled_at: new Date().toISOString() }),
      });
      // マイページ通知
      if (changeBookingModal.customer_id) {
        await notifyCustomerOfBooking({
          customerId: changeBookingModal.customer_id,
          storeId: currentStore.id,
          title: "予約変更のお知らせ",
          body: "ご予約を " + f.booking_date + " " + f.booking_time + " " + (course?.name || "") + "（担当：" + (staff?.name || "") + "）に変更しました。",
        });
      }
      // 予約変更通知（モーダルをクリアする前に参照を保存）
      const bookingForNotif = changeBookingModal;
      await dbFetch(`${DB_URL}/rest/v1/admin_notifications`, {
        method: "POST", headers,
        body: JSON.stringify({
          store_id: currentStore.id,
          type: "booking_change",
          title: "予約変更",
          body: `${bookingForNotif.customers?.name || "顧客"} ${f.booking_date} ${f.booking_time} ${course?.name || ""}`,
          customer_id: bookingForNotif.customer_id,
          booking_id: bookingForNotif.id,
          is_read: false,
        }),
      });
      fetchAdminNotifications();
      setChangeBookingModal(null);
      setChangeBookingForm({});
      setSelectedBooking(null);
      fetchAll(selectedDate);
    } finally {
      setIsSavingChangeBooking(false);
    }
  };

  // 所要時間だけを変える。saveChangeBooking と違い、予約を作り直さない（予約番号はそのまま）・
  // 元の予約をキャンセルにしない・お客様への通知（notifyCustomerOfBooking）も管理画面の通知（admin_notifications）も出さない。
  // bookings の course_duration を PATCH するだけ。
  const saveBookingDuration = async () => {
    if (isSavingDuration || !durationEditModal) return;
    const { booking, value } = durationEditModal;
    const newDuration = toDurationLabel(value);
    if (newDuration === booking.course_duration) { setDurationEditModal(null); return; }
    setIsSavingDuration(true);
    try {
      // 延ばした先に同じ担当の別の予約があれば、気づけるように確認する（重なっていても保存はできる）
      if (booking.staff_id && booking.booking_date && booking.booking_time) {
        const toMin = (t) => { const [h, m] = String(t || "").split(":").map(Number); return h * 60 + (m || 0); };
        const start = toMin(booking.booking_time);
        const end = start + parseInt(newDuration, 10);
        let others = null;
        try {
          const res = await dbFetch(`${DB_URL}/rest/v1/bookings?store_id=eq.${booking.store_id}&staff_id=eq.${booking.staff_id}&booking_date=eq.${booking.booking_date}&status=neq.cancelled&id=neq.${booking.id}&select=id,booking_time,course_duration,course_name,customers(name)`, { headers, cache: "no-store" });
          const data = await res.json().catch(() => null);
          if (res.ok && Array.isArray(data)) others = data;
        } catch (e) {
          console.error("[所要時間の変更] 重なりの確認に失敗しました", e);
        }
        if (others === null) {
          if (!window.confirm("後ろの予約との重なりを確認できませんでした。\nこのまま所要時間を変更しますか？")) return;
        } else {
          // 相手の予約の長さはカレンダーと同じ数え方（bookingSpan）で見る
          const overlaps = others
            .filter(o => { const s = toMin(o.booking_time); return s < end && s + bookingSpan(o) * 30 > start; })
            .sort((a, b) => toMin(a.booking_time) - toMin(b.booking_time));
          if (overlaps.length > 0) {
            const who = overlaps.map(o => { const m = toMin(o.booking_time); return `${o.customers?.name || "（お名前なし）"}様（${Math.floor(m / 60)}時${String(m % 60).padStart(2, "0")}分〜）`; }).join("、");
            if (!window.confirm(`この時間に ${who}のご予約が入っています。\nそれでも所要時間を変更しますか？`)) return;
          }
        }
      }
      const res = await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${booking.id}`, {
        method: "PATCH", headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({ course_duration: newDuration }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data) || data.length === 0) {
        alert("所要時間を変更できませんでした。\n" + (data ? JSON.stringify(data) : `ステータス：${res.status}`));
        return;
      }
      setDurationEditModal(null);
      setSelectedBooking(prev => (prev && prev.id === booking.id ? { ...prev, course_duration: newDuration } : prev));
      fetchAll(selectedDate);
      fetchSubAll(selectedDate);
    } catch (e) {
      console.error("[所要時間の変更] 保存に失敗しました", e);
      alert("所要時間を変更できませんでした。通信状態を確認してください。");
    } finally {
      setIsSavingDuration(false);
    }
  };
  const addBlock = async () => {
    if (!blockModal) return;
    const d = formatDate(selectedDate);
    const { staffId, time } = blockModal;
    const TIME_SLOTS_ALL = ["09:00","09:30","10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00","19:30","20:00","20:30"];
    const startIdx = TIME_SLOTS_ALL.indexOf(time);
    for (let i = 0; i < blockDuration; i++) {
      const t = TIME_SLOTS_ALL[startIdx + i];
      if (!t) break;
      await dbFetch(`${DB_URL}/rest/v1/blocks`, {
        method: "POST", headers,
        body: JSON.stringify({ store_id: currentStore.id, staff_id: staffId, block_date: d, block_time: t + ":00", block_type: "manual", reason: blockReason }),
      });
    }
    setBlockModal(null);
    setBlockReason("");
    setBlockDuration(1);
    fetchBlocks(selectedDate);
  };

  const fetchShifts = async (date) => {
    if (!date) return;
    const d = formatDate(date);
    // 失敗したら前の状態を保ち、カレンダーに帯を出す（シフトが空に見えると、空き枠の判断を誤る）
    const data = await fetchJsonArray(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&work_date=eq.${d}`, headers, "シフトの取得");
    if (data === null) { setShiftLoadError(true); return; }
    setShifts(data);
    setShiftLoadError(false);
  };

  // 予約登録の画面を閉じたら、顧客検索の失敗の印を下ろす
  useEffect(() => {
    if (!directBookingModal) setCustomerSearchError(false);
  }, [directBookingModal]);

  const fetchExtensions = async (date) => {
    if (!date) return;
    const d = formatDate(date);
    const res = await dbFetch(`${DB_URL}/rest/v1/time_extensions?store_id=eq.${currentStore.id}&extension_date=eq.${d}&order=created_at.desc&limit=1`, { headers });
    const data = await res.json();
    setExtensions(Array.isArray(data) ? data : []);
  };

  const fetchMonthShifts = async () => {
    const year = shiftMonth.getFullYear();
    const month = String(shiftMonth.getMonth()+1).padStart(2,"0");
    const from = `${year}-${month}-01`;
    const lastDay = new Date(year, shiftMonth.getMonth()+1, 0).getDate();
    const to = `${year}-${month}-${lastDay}`;
    const res = await dbFetch(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&work_date=gte.${from}&work_date=lte.${to}`, { headers });
    const data = await res.json();
    setMonthShifts(Array.isArray(data) ? data : []);
  };

  const fetchShiftPlans = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/shift_plans?store_id=eq.${currentStore.id}&order=created_at.asc`, { headers });
    const data = await res.json();
    setShiftPlans(Array.isArray(data) ? data : []);
  };

  const fetchProducts = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/products?store_id=eq.${currentStore.id}&order=sort_order.asc`, { headers });
    const data = await res.json();
    setProducts(Array.isArray(data) ? data : []);
  };

  // 以前はタブを開いたときの1回しか取得せず、その1回が失敗（通信エラー・Supabaseのエラー応答）すると
  // スタッフが空のまま戻らず、カレンダーのメイン院の行が黙って0件になっていた。
  // 失敗時は前の一覧を残してエラーを記録し、カレンダーの自動更新（20秒ごと）でも取り直す。
  const fetchStaffMembers = async () => {
    const storeId = currentStore?.id;
    if (!storeId) return;
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/staff_members?store_id=eq.${storeId}&order=sort_order.asc`, { headers, cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) throw new Error(`staff_members ${res.status} ${JSON.stringify(data)?.slice(0, 200)}`);
      setStaffMembers(data);
      setStaffLoadError(null);
    } catch (e) {
      console.error("[管理画面] スタッフの取得に失敗しました", storeId, e);
      setStaffLoadError(e.message || String(e));
    }
  };

  const fetchCourseMenus = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/course_menus?order=sort_order.asc`, { headers });
    const data = await res.json();
    setCourseMenus(Array.isArray(data) ? data : []);
  };

  const fetchSubMenus = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/sub_menus?store_id=eq.${currentStore.id}&order=sort_order.asc`, { headers });
    if (!res.ok) {
      console.warn("[fetchSubMenus] エラー:", res.status, await res.text());
      setSubMenus([]);
      return;
    }
    const data = await res.json();
    setSubMenus(Array.isArray(data) ? data : []);
  };

  const fetchStoreSettings = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/store_settings?store_id=eq.${currentStore.id}`, { headers });
    const data = await res.json();
    if (data[0]) {
      setStoreSettings(data[0]);
      setLeadTime(data[0].same_day_lead_time);
      setCancelDeadlineTime(data[0].cancel_deadline_time ? String(data[0].cancel_deadline_time).slice(0, 5) : "");
      setCancelGraceMinutes(data[0].cancel_grace_minutes != null ? String(data[0].cancel_grace_minutes) : "");
    }
  };

  const fetchGiftTicketTemplates = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/gift_ticket_templates?store_id=eq.${currentStore.id}&order=sort_order.asc`, { headers });
    const data = await res.json();
    setGiftTicketTemplates(Array.isArray(data) ? data : []);
  };

  const fetchShareGroupMembers = async (customer) => {
    if (!customer?.share_group_id) { setShareGroupMembers([]); setShareGroupLoadError(false); return; }
    // 失敗したら前の状態を保ち、帯を出す（メンバーが0人に見えると、ご家族の金券が無いように見える）
    const data = await fetchJsonArray(`${DB_URL}/rest/v1/customers?share_group_id=eq.${customer.share_group_id}&select=id,name,customer_number`, headers, "共有グループの取得");
    if (data === null) { setShareGroupLoadError(true); return; }
    setShareGroupMembers(data);
    setShareGroupLoadError(false);
  };

  const searchShareCustomer = async (query) => {
    if (!query) { setShareSearchResults([]); return; }
    const isNum = query.split("").every(c => c >= "0" && c <= "9");
    const url = isNum
      ? `${DB_URL}/rest/v1/customers?customer_number=eq.${query}&select=id,name,customer_number,share_group_id`
      : `${DB_URL}/rest/v1/customers?name=ilike.*${query}*&select=id,name,customer_number,share_group_id&limit=10`;
    const res = await dbFetch(url, { headers });
    const data = await res.json();
    setShareSearchResults(Array.isArray(data) ? data : []);
  };

  const addToShareGroup = async (targetCustomer) => {
    if (!selectedCustomer) return;
    // 既存のグループIDを使うか新規作成
    let groupId = selectedCustomer.share_group_id || targetCustomer.share_group_id;
    if (!groupId) groupId = crypto.randomUUID();
    // 両者にグループIDを設定
    await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${selectedCustomer.id}`, { method: "PATCH", headers, body: JSON.stringify({ share_group_id: groupId }) });
    await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${targetCustomer.id}`, { method: "PATCH", headers, body: JSON.stringify({ share_group_id: groupId }) });
    setSelectedCustomer({ ...selectedCustomer, share_group_id: groupId });
    setShareSearchQuery("");
    setShareSearchResults([]);
    await fetchShareGroupMembers({ ...selectedCustomer, share_group_id: groupId });
  };

  const removeFromShareGroup = async (memberId) => {
    if (!window.confirm("共有グループから外しますか？")) return;
    await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${memberId}`, { method: "PATCH", headers, body: JSON.stringify({ share_group_id: null }) });
    await fetchShareGroupMembers(selectedCustomer);
    if (memberId === selectedCustomer.id) setSelectedCustomer({ ...selectedCustomer, share_group_id: null });
  };

  // ── 金券操作ログ ──────────────────────────────
  // gift_ticket_logs への記録は監査用の補助機能。
  // ここで失敗しても金券操作そのものは絶対に止めない（console.error のみ）。
  const captureGiftTicketState = async (customerId) => {
    if (!customerId) return null;
    try {
      // 共有グループの金券も「その顧客の保有分」として扱う（fetchCustomerTickets と同じ範囲）
      const custRes = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${customerId}&select=share_group_id`, { headers });
      const custData = await custRes.json();
      const shareGroupId = custData?.[0]?.share_group_id;
      let idList = [customerId];
      if (shareGroupId) {
        const groupRes = await dbFetch(`${DB_URL}/rest/v1/customers?share_group_id=eq.${shareGroupId}&select=id`, { headers });
        const groupData = await groupRes.json();
        if (Array.isArray(groupData) && groupData.length > 0) idList = groupData.map(c => c.id);
      }
      const idFilter = idList.length > 1 ? `customer_id=in.(${idList.join(",")})` : `customer_id=eq.${customerId}`;
      const res = await dbFetch(`${DB_URL}/rest/v1/gift_tickets?${idFilter}&select=id,ticket_type,status,issued_at,used_at&order=issued_at.asc`, { headers });
      const data = await res.json();
      const tickets = Array.isArray(data) ? data : [];
      const counts = { purchase: { active: 0, used: 0 }, present: { active: 0, used: 0 } };
      const list = [];
      tickets.forEach(t => {
        const bucket = t.ticket_type === "purchase" ? counts.purchase : t.ticket_type === "present" ? counts.present : null;
        if (bucket) {
          if (t.status === "active") bucket.active++;
          else if (t.status === "used") bucket.used++;
        }
        list.push({ id: t.id, ticket_type: t.ticket_type, status: t.status, issued_at: t.issued_at, used_at: t.used_at });
      });
      return { purchase: counts.purchase, present: counts.present, tickets: list };
    } catch (e) {
      console.error("[gift_ticket_logs] 金券状態の取得に失敗:", e);
      return null;
    }
  };

  // 金券の発行（全部発行できたか、1枚も発行しなかったかのどちらか）。
  // rows は同じ purchase_group_id を持つ発行行の配列。1回の POST でまとめて作るので
  // PostgREST では1トランザクションになり、「10枚のうち一部だけ発行」は起きない。
  // 作れた行数が要求と合わない・通信エラーで結果が分からないときは、purchase_group_id で
  // 作りかけの分を削除してから失敗を返す。削除できたか確認できなければ cleanupFailed を立てる。
  // 戻り値: { ok: true, tickets } または { ok: false, cleanupFailed }
  const issueGiftTicketsAllOrNothing = async (rows) => {
    const groupId = rows[0]?.purchase_group_id;
    if (!groupId || rows.some(r => r.purchase_group_id !== groupId)) throw new Error("issueGiftTicketsAllOrNothing: rows must share one purchase_group_id");
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/gift_tickets`, { method: "POST", headers, body: JSON.stringify(rows) });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length === rows.length) return { ok: true, tickets: data };
        console.error("[gift_tickets] 発行枚数が一致しません:", rows.length, Array.isArray(data) ? data.length : data);
      } else {
        console.error("[gift_tickets] 発行に失敗:", res.status, await res.text());
      }
    } catch (e) {
      console.error("[gift_tickets] 発行に失敗:", e);
    }
    let cleanupFailed = true;
    try {
      await dbFetch(`${DB_URL}/rest/v1/gift_tickets?purchase_group_id=eq.${groupId}`, { method: "DELETE", headers });
      const checkRes = await dbFetch(`${DB_URL}/rest/v1/gift_tickets?purchase_group_id=eq.${groupId}&select=id`, { headers });
      const left = checkRes.ok ? await checkRes.json() : null;
      cleanupFailed = !Array.isArray(left) || left.length > 0;
    } catch (e) {
      console.error("[gift_tickets] 作りかけの金券の削除に失敗:", e);
    }
    return { ok: false, cleanupFailed };
  };
  const giftIssueCleanupNote = (customerName) =>
    `\n\n※作りかけの金券が残っている可能性があります。金券の履歴で${customerName || "このお客様"}様の金券を確認してください。`;

  const logGiftTicketAction = async (action, customerId, beforeState, afterState) => {
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/gift_ticket_logs`, {
        method: "POST", headers,
        body: JSON.stringify({
          customer_id: customerId || null,
          store_id: currentStore?.id || null,
          action,
          before_state: beforeState,
          after_state: afterState,
        }),
      });
      if (!res.ok) console.error("[gift_ticket_logs] 記録に失敗:", action, res.status, await res.text());
    } catch (e) {
      console.error("[gift_ticket_logs] 記録に失敗:", action, e);
    }
  };

  // その顧客の使える金券（共有グループ分を含む・期限の近い順）を読み込む。
  // 会計画面は「保有を超えた枚数は未登録の紙の金券」とみなすため、取得に失敗して0枚に見えると実在する金券が減らない。
  // そのため失敗したら customerTickets を書き換えず（前の状態を保つ）、customerTicketsLoadError を立てて赤い帯を出す。
  // 共有グループ（本人の share_group_id・グループのメンバー）の取得失敗も同じ扱い（ご家族の金券が見えなくなるため）。
  // 複数箇所から try/catch なしで呼ばれるので、例外は投げない。
  const fetchCustomerTickets = async (customerId) => {
    if (!customerId) return;
    const today = formatDate(new Date());
    const getJsonArray = async (url) => {
      const d = await fetchJsonArray(url, headers, "保有金券の取得");
      if (d === null) throw new Error("取得に失敗しました");
      return d;
    };
    try {
      // 共有グループを確認
      const custData = await getJsonArray(`${DB_URL}/rest/v1/customers?id=eq.${customerId}&select=share_group_id`);
      const shareGroupId = custData[0]?.share_group_id;
      let idList = [customerId];
      if (shareGroupId) {
        // 同じグループの全メンバーを取得
        const groupData = await getJsonArray(`${DB_URL}/rest/v1/customers?share_group_id=eq.${shareGroupId}&select=id`);
        if (groupData.length > 0) idList = groupData.map(c => c.id);
      }
      const idFilter = idList.length > 1 ? `customer_id=in.(${idList.join(",")})` : `customer_id=eq.${customerId}`;
      const data = await getJsonArray(`${DB_URL}/rest/v1/gift_tickets?${idFilter}&status=eq.active&expires_at=gte.${today}&select=*,customers(name)&order=expires_at.asc`);
      setCustomerTickets(data);
      setCustomerTicketsLoadError(false);
    } catch (e) {
      console.error("[金券] 保有金券を読み込めませんでした", customerId, e);
      setCustomerTicketsLoadError(true);
    }
  };

  const fetchAllCustomerTickets = async () => {
    if (!currentStore?.id) return;
    const today = formatDate(new Date());
    // 有効な金券は増え続けるので全件を分割取得する。失敗時は前の集計を残して帯を出す
    const data = await fetchAllRows(`${DB_URL}/rest/v1/gift_tickets?status=eq.active&expires_at=gte.${today}&select=id,customer_id,ticket_type&order=id.asc`, headers, "allCustomerTickets");
    // 共有グループに属する顧客の一覧。グループ全員の金券を合算するために使う（人数の制限なし）
    const groupRows = await fetchAllRows(`${DB_URL}/rest/v1/customers?share_group_id=not.is.null&select=id,share_group_id&order=id.asc`, headers, "allCustomerTickets:shareGroups");
    if (data === null || groupRows === null) { setCustomerTicketsError(true); return; }
    setCustomerTicketsError(false);
    // まず顧客本人の名義の枚数を数える（own）
    const own = {};
    data.forEach(t => {
      if (!own[t.customer_id]) own[t.customer_id] = { purchase: 0, present: 0 };
      if (t.ticket_type === "purchase") own[t.customer_id].purchase++;
      else if (t.ticket_type === "present") own[t.customer_id].present++;
    });
    // 共有グループごとに全員の枚数を合計する（fetchCustomerTickets と同じ範囲：グループの全メンバーの有効な金券）
    const groupOf = {};
    const groupTotal = {};
    groupRows.forEach(c => {
      groupOf[c.id] = c.share_group_id;
      if (!groupTotal[c.share_group_id]) groupTotal[c.share_group_id] = { purchase: 0, present: 0 };
      const o = own[c.id];
      if (o) { groupTotal[c.share_group_id].purchase += o.purchase; groupTotal[c.share_group_id].present += o.present; }
    });
    // 一覧に出す枚数：共有グループの顧客はグループ全体、それ以外は本人のぶん。
    // ownPurchase / ownPresent は本人名義の枚数（枚数編集の初期値と確認に使う）
    const map = {};
    const ids = new Set([...Object.keys(own), ...Object.keys(groupOf)]);
    ids.forEach(id => {
      const o = own[id] || { purchase: 0, present: 0 };
      const g = groupOf[id] ? groupTotal[groupOf[id]] : null;
      map[id] = g
        ? { purchase: g.purchase, present: g.present, ownPurchase: o.purchase, ownPresent: o.present, shared: true }
        : { purchase: o.purchase, present: o.present, ownPurchase: o.purchase, ownPresent: o.present, shared: false };
    });
    setAllCustomerTickets(map);
  };

  const saveTicketEdit = async () => {
    if (!editTicketModal) return;
    const { customer, type, count, date } = editTicketModal;
    const today = formatDate(new Date());
    // 共有グループに属する顧客のときだけ、保存前にグループ全体の枚数を示して確認する。
    // この保存は「本人名義の同タイプの有効金券を消して、入力枚数を本人に作り直す」だけで、共有相手の金券には触らない。
    // 一覧の数字は古いことがあるので、ここで最新の状態を取り直して計算する（fetchCustomerTickets と同じ条件）。
    const custData = await fetchJsonArray(`${DB_URL}/rest/v1/customers?id=eq.${customer.id}&select=share_group_id`, headers, "金券の枚数編集：共有グループの確認");
    if (custData === null) { alert("共有グループの確認に失敗しました。保存していません。もう一度お試しください。"); return; }
    const shareGroupId = custData[0]?.share_group_id;
    if (shareGroupId) {
      const groupData = await fetchJsonArray(`${DB_URL}/rest/v1/customers?share_group_id=eq.${shareGroupId}&select=id`, headers, "金券の枚数編集：共有グループの取得");
      const idList = groupData && groupData.length > 0 ? groupData.map(c => c.id) : null;
      const groupTickets = idList
        ? await fetchJsonArray(`${DB_URL}/rest/v1/gift_tickets?customer_id=in.(${idList.join(",")})&ticket_type=eq.${type}&status=eq.active&expires_at=gte.${today}&select=id,customer_id,store_id`, headers, "金券の枚数編集：グループの金券の取得")
        : null;
      if (groupTickets === null) { alert("共有グループの金券の確認に失敗しました。保存していません。もう一度お試しください。"); return; }
      const typeLabel = type === "purchase" ? "A. 購入金券" : "B. プレゼント金券";
      const groupNow = groupTickets.length;
      // 下の DELETE で消える本人名義の分（同じ店舗・同タイプ・有効）
      const ownReplaced = groupTickets.filter(t => t.customer_id === customer.id && t.store_id === currentStore.id).length;
      const groupAfter = groupNow - ownReplaced + count;
      const msg = `このお客様はご家族と金券を共有しています。\n` +
        `グループ全体でいま${groupNow}枚です（${typeLabel}）。\n` +
        `この操作は共有相手の金券をそのままにして、このお客様に新しく${count}枚を作ります。\n` +
        (ownReplaced > 0 ? `（このお客様の名義の${ownReplaced}枚は作り直します）\n` : "") +
        `グループ全体では${groupAfter}枚になります。よろしいですか？`;
      if (!window.confirm(msg)) return;
    }
    // 既存の同タイプの有効チケットを削除
    await dbFetch(`${DB_URL}/rest/v1/gift_tickets?customer_id=eq.${customer.id}&store_id=eq.${currentStore.id}&ticket_type=eq.${type}&status=eq.active`, {
      method: "DELETE", headers,
    });
    // 新しいチケットをINSERT
    const issuedDate = date || today;
    const expiresDate = (() => {
      const d = new Date(issuedDate);
      d.setFullYear(d.getFullYear() + 1);
      return formatDate(d);
    })();
    for (let i = 0; i < count; i++) {
      await dbFetch(`${DB_URL}/rest/v1/gift_tickets`, {
        method: "POST", headers,
        body: JSON.stringify({
          customer_id: customer.id,
          store_id: currentStore.id,
          ticket_type: type,
          ticket_name: type === "purchase" ? "購入金券" : "プレゼント金券",
          face_value: GIFT_TICKET_DEFAULT_FACE_VALUE,
          issued_at: issuedDate,
          expires_at: expiresDate,
          status: "active",
        }),
      });
    }
    setEditTicketModal(null);
    await fetchAllCustomerTickets();
  };

  // 紙金券の振替：回収した紙の金券の枚数ぶん gift_tickets を追加するだけ。既存の金券は削除も更新もしない
  // （「金券の枚数編集」は作り直しになり、有効期限が振替日起算にリセットされるため使わない）。
  // ticket_name は集計用に必ず PAPER_TRANSFER_TICKET_NAME。notes は checkoutIssueNotes の形と一致しないので、
  // 会計の取り消し・ポイント特典の判定（notes の完全一致）には影響しない。
  // 紙の金券の有効期限：券面には発行日だけが印字されている。期限はアプリ内の金券と同じく「発行日から1年」
  // （既存の発行処理と同じ setFullYear(+1)）。issuedYmd は YYYY-MM-DD。
  const paperTransferExpiry = (issuedYmd) => {
    const d = new Date(issuedYmd + "T00:00:00");
    d.setFullYear(d.getFullYear() + 1);
    return formatDate(d);
  };
  // 発行日の入力が実在する YYYY-MM-DD か（2025-02-30 のような値は弾く）
  const isValidYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && formatDate(new Date(s + "T00:00:00")) === s;

  const savePaperTransfer = async () => {
    if (!paperTransferModal || paperTransferModal.saving) return;
    const { customer, type } = paperTransferModal;
    const memo = (paperTransferModal.memo || "").trim();
    const today = formatDate(new Date());
    const countText = String(paperTransferModal.count ?? "").trim();
    const count = /^-?\d+$/.test(countText) ? parseInt(countText, 10) : NaN;
    if (type !== "purchase" && type !== "present") { alert("種別（購入金券／プレゼント金券）を選んでください。"); return; }
    if (!Number.isInteger(count)) { alert("枚数を整数で入力してください。"); return; }
    if (count <= 0) { alert(`枚数が${count}枚になっています。1枚以上を入力してください。`); return; }
    if (count > 20 && !window.confirm(`枚数が${count}枚になっています（20枚を超えています）。\n入力に間違いはありませんか？`)) return;
    // 発行日（必須）：券面に印字されている発行日。有効期限は券面に無いので、発行日から1年で算出する。
    const issuedAt = String(paperTransferModal.issuedAt ?? "").trim();
    if (!issuedAt) { alert("発行日を入力してください。券面に発行日の記載が無い、または読み取れない場合は、\nこの画面では振り替えずにオーナーにご確認ください。"); return; }
    if (!isValidYmd(issuedAt)) { alert("発行日は YYYY-MM-DD の形で入力してください。"); return; }
    if (issuedAt > today) { alert("発行日が未来の日付になっています。入力をご確認ください"); return; }
    const tenYearsAgo = new Date(); tenYearsAgo.setFullYear(tenYearsAgo.getFullYear() - 10);
    if (issuedAt <= formatDate(tenYearsAgo) && !window.confirm(`発行日が${issuedAt}（10年以上前）になっています。\n入力に間違いはありませんか？`)) return;
    const expiresAt = paperTransferExpiry(issuedAt);
    if (expiresAt < today) { alert(`この紙の金券は、発行日（${issuedAt}）から1年が過ぎているため期限切れです（期限 ${expiresAt}）。\n扱いを店舗でご判断ください`); return; }

    setPaperTransferModal(m => m && { ...m, saving: true });
    try {
      // 追加後の有効枚数は、一覧の数字ではなく保存の直前の最新の状態から計算する（fetchCustomerTickets と同じ範囲：共有グループ分を含む・期限内）
      const custData = await fetchJsonArray(`${DB_URL}/rest/v1/customers?id=eq.${customer.id}&select=share_group_id`, headers, "紙金券の振替：共有グループの確認");
      if (custData === null) { alert("お客様の金券の確認に失敗しました。保存していません。もう一度お試しください。"); return; }
      const shareGroupId = custData[0]?.share_group_id;
      let idList = [customer.id];
      if (shareGroupId) {
        const groupData = await fetchJsonArray(`${DB_URL}/rest/v1/customers?share_group_id=eq.${shareGroupId}&select=id`, headers, "紙金券の振替：共有グループの取得");
        if (groupData === null) { alert("共有グループの確認に失敗しました。保存していません。もう一度お試しください。"); return; }
        if (groupData.length > 0) idList = groupData.map(c => c.id);
      }
      const idFilter = idList.length > 1 ? `customer_id=in.(${idList.join(",")})` : `customer_id=eq.${customer.id}`;
      const activeNow = await fetchJsonArray(`${DB_URL}/rest/v1/gift_tickets?${idFilter}&status=eq.active&expires_at=gte.${today}&select=id`, headers, "紙金券の振替：有効な金券の取得");
      if (activeNow === null) { alert("お客様の金券の確認に失敗しました。保存していません。もう一度お試しください。"); return; }

      const typeLabel = type === "purchase" ? "購入金券" : "プレゼント金券";
      const msg = `紙の金券を${count}枚回収し、アプリに${count}枚追加します。\n` +
        `種別：${typeLabel}\n` +
        `発行日：${issuedAt}\n` +
        `有効期限：${expiresAt}（発行日から1年）\n` +
        `追加後のこのお客様の有効枚数：${activeNow.length + count}枚` +
        (idList.length > 1 ? "（ご家族と共有している分を含む）" : "") + "\n\n" +
        "回収した紙の金券は破棄してください。よろしいですか？";
      if (!window.confirm(msg)) return;

      const beforeState = await captureGiftTicketState(customer.id);
      const row = {
        customer_id: customer.id,
        store_id: currentStore.id,
        ticket_type: type,
        purchase_group_id: crypto.randomUUID(), // 1回の振替をひとまとめにする（途中で失敗したら、この分だけ消して1枚も残さない）
        ticket_name: PAPER_TRANSFER_TICKET_NAME,
        face_value: GIFT_TICKET_DEFAULT_FACE_VALUE,
        issued_at: issuedAt,
        expires_at: expiresAt,
        status: "active",
        // notes は checkoutIssueNotes の形と一致させない（会計の取り消し・ポイント特典の判定が notes の完全一致のため）
        notes: `紙の金券を回収してアプリに振替（${today} 受付／券面の発行日 ${issuedAt}／有効期限 ${expiresAt}（発行日から1年で算出））` + (memo ? `／メモ：${memo}` : ""),
      };
      const result = await issueGiftTicketsAllOrNothing(Array.from({ length: count }, () => ({ ...row })));
      if (!result.ok) {
        alert(`⚠️ 紙金券の振替に失敗しました。\n\nアプリの金券は1枚も追加されていません。回収した紙の金券は破棄せず、もう一度お試しください。${result.cleanupFailed ? giftIssueCleanupNote(customer.name) : ""}`);
        return;
      }
      const afterState = await captureGiftTicketState(customer.id);
      await logGiftTicketAction("paper_transfer", customer.id, beforeState,
        { ...(afterState || {}), paper_transfer: { ticket_type: type, count, issued_at: issuedAt, expires_at: expiresAt, expires_auto: true, memo } });
      setPaperTransferModal(null);
      await fetchCustomerTickets(customer.id);
      await fetchAllCustomerTickets();
      alert(`紙の金券${count}枚をアプリに振り替えました（${typeLabel}・有効期限 ${expiresAt}）。\n回収した紙の金券は破棄してください。`);
    } catch (e) {
      console.error("[紙金券の振替] 失敗:", e);
      alert("紙金券の振替でエラーが発生しました。金券の履歴でこのお客様の金券を確認してから、もう一度お試しください。");
    } finally {
      setPaperTransferModal(m => m && { ...m, saving: false });
    }
  };

  const saveGiftGroupEdit = async () => {
    if (!editGiftGroupModal) return;
    if (!window.confirm("金券を変更します。よいですか？")) return;
    const { allTickets, customerId, purchaseGroupId, activeCount, newCount, newIssuedAt, newExpiresAt, newTicketType, ticketEdits, initial } = editGiftGroupModal;
    const beforeState = await captureGiftTicketState(customerId);
    // 変更された項目だけを全チケットに反映する。
    // プレゼント金券は顧客単位のグループで支給日がチケットごとに異なるため、
    // 触っていない日付まで一律に上書きすると個別の支給日が失われる。
    const groupPatch = {};
    if (!initial || (newIssuedAt || "") !== initial.issuedAt) groupPatch.issued_at = newIssuedAt || null;
    if (!initial || (newExpiresAt || "") !== initial.expiresAt) groupPatch.expires_at = newExpiresAt || null;
    if (!initial || newTicketType !== initial.ticketType) groupPatch.ticket_type = newTicketType;
    if (Object.keys(groupPatch).length > 0) {
      for (const t of allTickets) {
        await dbFetch(`${DB_URL}/rest/v1/gift_tickets?id=eq.${t.id}`, {
          method: "PATCH", headers,
          body: JSON.stringify(groupPatch),
        });
      }
    }
    const { sortedTickets, ticketDates } = editGiftGroupModal;
    if (ticketDates && sortedTickets) {
      for (let i = 0; i < sortedTickets.length; i++) {
        const t = sortedTickets[i];
        const edited = ticketDates[i] ?? "";
        const original = t.used_at ? t.used_at.slice(0,10) : "";
        if (edited !== original) {
          await dbFetch(`${DB_URL}/rest/v1/gift_tickets?id=eq.${t.id}`, {
            method: "PATCH", headers,
            body: JSON.stringify({
              used_at: edited || null,
              status: edited ? "used" : (t.status === "cancelled" ? "cancelled" : "active"),
            }),
          });
        }
      }
    }
    const diff = newCount - activeCount;
    if (diff > 0) {
      // 追加分は同じグループの既存の金券と同じ額面にする
      const groupFaceValue = allTickets.find(t => t.face_value > 0)?.face_value || GIFT_TICKET_DEFAULT_FACE_VALUE;
      for (let i = 0; i < diff; i++) {
        await dbFetch(`${DB_URL}/rest/v1/gift_tickets`, {
          method: "POST", headers,
          body: JSON.stringify({
            customer_id: customerId,
            store_id: currentStore.id,
            ticket_type: newTicketType,
            ticket_name: newTicketType === "purchase" ? "購入金券" : "プレゼント金券",
            face_value: groupFaceValue,
            issued_at: newIssuedAt || null,
            expires_at: newExpiresAt || null,
            status: "active",
            purchase_group_id: purchaseGroupId || null,
          }),
        });
      }
    } else if (diff < 0) {
      const activeTickets = allTickets.filter(t => t.status === "active");
      const toCancel = activeTickets.slice(0, Math.abs(diff));
      for (const t of toCancel) {
        await dbFetch(`${DB_URL}/rest/v1/gift_tickets?id=eq.${t.id}`, {
          method: "PATCH", headers,
          body: JSON.stringify({ status: "cancelled" }),
        });
      }
    }
    await logGiftTicketAction("edit", customerId, beforeState, await captureGiftTicketState(customerId));
    setEditGiftGroupModal(null);
    await fetchGiftHistory();
  };

  const deleteGiftTickets = async (ticketIds, customerName, customerId) => {
    if (!window.confirm(`${customerName || "この顧客"}の金券グループ（${ticketIds.length}件）を削除しますか？`)) return;
    const ids = ticketIds.join(",");
    const beforeState = await captureGiftTicketState(customerId);
    await dbFetch(`${DB_URL}/rest/v1/gift_tickets?id=in.(${ids})`, { method: "DELETE", headers });
    await logGiftTicketAction("delete", customerId, beforeState, await captureGiftTicketState(customerId));
    await fetchGiftHistory();
  };

  const useGiftTicket = async (ticket, useAmount) => {
    const use = Math.min(useAmount, ticket.remaining_value, total);
    if (use <= 0) return;
    const newRemaining = ticket.remaining_value - use;
    await dbFetch(`${DB_URL}/rest/v1/gift_tickets?id=eq.${ticket.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ remaining_value: newRemaining, status: newRemaining <= 0 ? "used" : "active" }),
    });
    setSelectedTicket({ ...ticket, use_amount: use });
    setCustomerTickets(prev => prev.map(t => t.id === ticket.id ? { ...t, remaining_value: newRemaining } : t));
  };

  const saveGiftTicketTemplate = async () => {
    if (!editingTicketTemplate?.name) return;
    // 販売価格・発行枚数・1枚の額面は別々の値として保存する
    const values = {
      name: editingTicketTemplate.name,
      face_value: parseInt(editingTicketTemplate.face_value),
      ticket_count: parseInt(editingTicketTemplate.ticket_count),
      sale_price: parseInt(editingTicketTemplate.sale_price),
    };
    const spec = giftTicketTemplateSpec(values, "sell");
    if (spec.error) { alert(spec.error); return; }
    const valid_days = parseInt(editingTicketTemplate.valid_days) || 365;
    const res = editingTicketTemplate.id
      ? await dbFetch(`${DB_URL}/rest/v1/gift_ticket_templates?id=eq.${editingTicketTemplate.id}`, {
          method: "PATCH", headers,
          body: JSON.stringify({ ...values, valid_days, is_active: editingTicketTemplate.is_active }),
        })
      : await dbFetch(`${DB_URL}/rest/v1/gift_ticket_templates`, {
          method: "POST", headers,
          body: JSON.stringify({ store_id: currentStore.id, ...values, valid_days, is_active: true, sort_order: giftTicketTemplates.length + 1 }),
        });
    if (!res.ok) { alert("金券の保存に失敗しました"); return; }
    await fetchGiftTicketTemplates();
    setEditingTicketTemplate(null);
  };

  const saveStoreSettings = async () => {
    await dbFetch(`${DB_URL}/rest/v1/store_settings?store_id=eq.${currentStore.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ same_day_lead_time: leadTime, updated_at: new Date().toISOString() }),
    });
    await fetchStoreSettings();
    setEditingSettings(false);
    alert("保存しました");
  };

  // キャンセル・変更の受付締切は両院共通の運用のため、両店舗のレコードへ同じ値を書く。
  // （列は店舗ごとにあるので、将来分けるときは入力欄を2組にして店舗ごとに保存すればよい）
  const saveCancelDeadline = async () => {
    const time = cancelDeadlineTime.trim();
    if (time && !/^\d{2}:\d{2}$/.test(time)) { alert("受付締切の時刻を正しく入力してください"); return; }
    const graceText = String(cancelGraceMinutes).trim();
    if (graceText && !/^\d+$/.test(graceText)) { alert("予約直後の猶予は0以上の整数（分）で入力してください"); return; }
    // 受付締切の時刻は、予約フォームの同意文（src/app/_lib/terms.js の7番）と両院のHP /flow/ の7番にも文字で書いてある。
    // 時刻を変えるときは、それらも直す必要があることを保存前に確認する（猶予だけを変えるときは聞かない）。
    // 保存済みの値が読めていないときは、変わるかどうか分からないので聞く。キャンセルされたら保存しない。
    const savedTime = storeSettings?.cancel_deadline_time ? String(storeSettings.cancel_deadline_time).slice(0, 5) : (storeSettings ? "" : null);
    if (time !== savedTime && !window.confirm("受付締切を変更します。同意文（7番）とHPの /flow/ も直す必要があります。よろしいですか？")) return;
    const res = await dbFetch(`${DB_URL}/rest/v1/store_settings?store_id=in.(${STORES.map(s => s.id).join(",")})`, {
      method: "PATCH", headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({
        cancel_deadline_time: time ? time + ":00" : null,
        cancel_grace_minutes: graceText ? parseInt(graceText, 10) : null,
        updated_at: new Date().toISOString(),
      }),
    });
    const rows = await res.json().catch(() => null);
    if (!res.ok) { alert("保存に失敗しました"); return; }
    await fetchStoreSettings();
    if (!Array.isArray(rows) || rows.length !== STORES.length) {
      alert(`保存しましたが、${STORES.length}院のうち${Array.isArray(rows) ? rows.length : 0}院分しか更新できませんでした。店舗設定のレコードを確認してください。`);
      return;
    }
    alert("両院に保存しました");
  };

  const searchCustomerByNumber = async (query) => {
    if (!query) { setCustomerSearchResult(null); return; }
    const isNumber = query.split("").every(c => c >= "0" && c <= "9");
    const kw = encodeURIComponent(sanitizeSearch(query));
    const url = isNumber
      ? `${DB_URL}/rest/v1/customers?customer_number=eq.${encodeURIComponent(query)}`
      : `${DB_URL}/rest/v1/customers?name=ilike.*${kw}*&limit=50`;
    // 失敗したら「該当なし」と出さない（新規顧客として登録されて二重登録になる）。帯を出し、新規登録を止める
    const data = await fetchJsonArray(url, headers, "顧客の検索");
    if (data === null) {
      setCustomerSearchError(true);
      setCustomerSearchResults([]);
      setCustomerSearchResult(null);
      return;
    }
    setCustomerSearchError(false);
    if (data.length > 0) {
      setCustomerSearchResults(data);
      setCustomerSearchResult(data[0]);
      if (data.length === 1) {
        setDirectBookingForm(f => ({ ...f, customer_id: data[0].id, customer_name: data[0].name, customer_kana: data[0].kana || "", tel: data[0].tel || "" }));
      }
    } else {
      setCustomerSearchResults([]);
      setCustomerSearchResult(null);
      setDirectBookingForm(f => ({ ...f, customer_id: null, customer_name: "", customer_kana: "", tel: "" }));
    }
  };

  // ===== 窓口での新規顧客登録 =====
  // 項目はお客様用フォーム（src/app/src/page.js の profile）と同じ。
  // 必須は 氏名・フリガナ・電話番号 のみ（ご年配の方はメールや住所が分からないことがあるため）。
  // 顧客番号は入れない（会計の確定時に assign_customer_number で採番される）。
  const openNewCustomerForm = () => {
    setNewCustomerForm({ name: "", kana: "", zipcode: "", address: "", tel: "", birthYear: "", birthMonth: "", birthDay: "", email: "", firstVisit: "初めて", notes: "" });
    setNewCustomerError("");
    setNewCustomerDupes(null);
  };

  const closeNewCustomerForm = () => {
    if (isSavingNewCustomer) return;
    setNewCustomerForm(null);
    setNewCustomerError("");
    setNewCustomerDupes(null);
  };

  const telDigits = (s) => String(s ?? "").replace(/[^0-9]/g, "");

  // 郵便番号から住所を入れる（お客様用フォームと同じ zipcloud）
  const lookupNewCustomerZip = async (zip) => {
    try {
      const res = await fetch("https://zipcloud.ibsnet.co.jp/api/search?zipcode=" + zip);
      const data = await res.json();
      if (data.results) {
        const r = data.results[0];
        // 問い合わせ中に郵便番号が書き換えられていたら反映しない
        setNewCustomerForm(p => (p && p.zipcode === zip) ? { ...p, address: r.address1 + r.address2 + r.address3 } : p);
      }
    } catch (e) {
      console.error("[新規顧客登録] 郵便番号から住所を取得できませんでした", e);
    }
  };

  // skipDupCheck: 同じ電話番号の顧客がいる警告を見たうえで「このまま登録する」を押したとき
  const submitNewCustomer = async (skipDupCheck = false) => {
    if (isSavingNewCustomer || !newCustomerForm) return;
    const f = newCustomerForm;
    const name = f.name.trim();
    const kana = f.kana.trim();
    const tel = f.tel.trim();
    const email = f.email.trim();
    const zipcode = f.zipcode.trim();
    const address = f.address.trim();
    if (!name || !kana || !tel) { setNewCustomerError("氏名・フリガナ・電話番号を入力してください"); return; }
    if (telDigits(tel).length === 0) { setNewCustomerError("電話番号を入力してください"); return; }
    if (zipcode && !/^\d{7}$/.test(zipcode)) { setNewCustomerError("郵便番号はハイフンなしの7桁で入力してください"); return; }
    const birthParts = [f.birthYear, f.birthMonth, f.birthDay];
    if (birthParts.some(Boolean) && !birthParts.every(Boolean)) {
      setNewCustomerError("生年月日は年・月・日をすべて選んでください（分からない場合はすべて空欄にしてください）");
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setNewCustomerError("メールアドレスの形式が正しくありません"); return; }
    const birthday = birthParts.every(Boolean)
      ? `${f.birthYear}-${String(f.birthMonth).padStart(2, "0")}-${String(f.birthDay).padStart(2, "0")}`
      : null;

    setNewCustomerError("");
    setIsSavingNewCustomer(true);
    try {
      // 登録前に、同じ電話番号の既存顧客を探す（ハイフンの有無などの書き方の違いも同じ番号として扱う）
      if (!skipDupCheck) {
        const d = telDigits(tel);
        const pattern = d.split("").join("*"); // 数字の間に区切り文字があっても一致させる
        const dupRes = await dbFetch(`${DB_URL}/rest/v1/customers?or=(tel.ilike.${pattern},tel2.ilike.${pattern})&select=id,customer_number,name,tel,tel2,is_deleted&limit=20`, { headers });
        const dupRows = await dupRes.json().catch(() => null);
        if (!dupRes.ok || !Array.isArray(dupRows)) {
          console.error("[新規顧客登録] 重複確認に失敗", dupRes.status, dupRows);
          setNewCustomerError("同じ電話番号の顧客がいるか確認できませんでした。入力内容はそのまま残っています。通信状態を確認して、もう一度「登録する」を押してください。");
          return;
        }
        const hits = dupRows.filter(c => telDigits(c.tel) === d || telDigits(c.tel2) === d);
        if (hits.length > 0) {
          setNewCustomerDupes(hits);
          return;
        }
      }

      const res = await dbFetch(`${DB_URL}/rest/v1/customers`, {
        method: "POST", headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({
          name, kana, tel, email, zipcode, address, birthday,
          // LINE未連携の方を 'line' にすると、リマインドが届かないまま「送信済み」になってしまう。
          // LINE連携はお客様ご自身が後から行い、そのときに 'line' へ切り替わる。
          notification_method: email ? "email" : "none",
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data) || !data[0]?.id) {
        console.error("[新規顧客登録] 登録に失敗", res.status, data);
        setNewCustomerError("登録できませんでした。入力内容はそのまま残っています。通信状態を確認して、もう一度「登録する」を押してください。"
          + (data?.message ? `（${data.message}）` : ""));
        return;
      }
      const created = data[0];
      const note = `【${f.firstVisit}】` + (f.notes.trim() ? " " + f.notes.trim() : "");
      setNewCustomerForm(null);
      setNewCustomerDupes(null);
      setJustRegisteredCustomer({ id: created.id, note });
      // 登録したお客様の詳細を開く（ここから続けて予約を入れられる）
      setCustomerTickets([]);
      setSelectedCustomer(created);
      fetchCustomerDetail(created.id);
      fetchCustomerHistory(created.id);
      fetchCustomerTickets(created.id);
      fetchCustomers();
    } catch (e) {
      console.error("[新規顧客登録] 通信エラー", e);
      setNewCustomerError("登録できませんでした。入力内容はそのまま残っています。通信状態を確認して、もう一度「登録する」を押してください。");
    } finally {
      setIsSavingNewCustomer(false);
    }
  };

  // 顧客詳細から「この方の予約を入れる」：カレンダーへ移り、空き枠を選ぶと直接予約入力にこの方が入る
  // 受付でお客様に読み取ってもらう「LINE連携QR」を発行する。読み取ると友だち追加とLINE連携が一度に済む。
  const openLineLinkQr = async (cust, pw) => {
    const usePw = pw ?? password;
    setLineLinkQr({ customerId: cust.id, name: cust.name, loading: true });
    if (!usePw) { setLineLinkQr({ customerId: cust.id, name: cust.name, needPassword: true }); return; }
    try {
      const r = await fetch("/api/admin/line-link-token", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customer_id: cust.id, store: currentStore?.id, password: usePw }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) { setLineLinkQr({ customerId: cust.id, name: cust.name, needPassword: true, error: data.error }); return; }
      if (!r.ok) { setLineLinkQr({ customerId: cust.id, name: cust.name, error: data.error || "QRコードを作れませんでした" }); return; }
      if (pw) setPassword(pw);
      const QRCode = (await import("qrcode")).default;
      const qr = await QRCode.toDataURL(data.url, { width: 320, margin: 1 });
      setLineLinkQr({ customerId: cust.id, name: cust.name, qr, url: data.url, expiresAt: data.expires_at, already: data.already_linked });
    } catch (e) {
      setLineLinkQr({ customerId: cust.id, name: cust.name, error: "QRコードを作れませんでした：" + e.message });
    }
  };

  const startBookingForCustomer = (c) => {
    const note = justRegisteredCustomer?.id === c.id ? justRegisteredCustomer.note : "";
    setBookingForCustomer({ id: c.id, name: c.name || "", kana: c.kana || "", tel: c.tel || "", note });
    setSelectedCustomer(null);
    setEditingCustomer(null);
    setTab("calendar");
  };

  const saveDirectBooking = async () => {
    if (isSavingDirectBooking) return;
    const f = directBookingForm;
    if (directBookingMode === "normal" && (!f.customer_name || !f.course_id || !f.staff_id)) return;
    if (directBookingMode === "product" && (!f.customer_name || !directBookingProducts.some(p => p.name && p.price))) return;
    // 顧客検索に失敗したまま顧客を選ばずに登録すると、既存の方が新規顧客として二重登録される
    if (customerSearchError && !f.customer_id) {
      alert("顧客を検索できませんでした。もう一度お試しください");
      return;
    }
    // 既存の顧客を選ばずに新規顧客として作る場合だけ確かめる（既存の顧客を選んだ予約はここを通らない）。
    // 顧客の照合は電話番号だけで行うため、電話番号なしで作ると、後から正しく登録されたときに必ず重複する。
    // 検証と重複確認は「顧客新規登録」画面（submitNewCustomer）と同じ作り。
    if (!f.customer_id) {
      const tel = (f.tel || "").trim();
      if (!f.customer_name.trim() || !(f.customer_kana || "").trim() || !tel || telDigits(tel).length === 0) {
        alert("氏名・フリガナ・電話番号を入力してください");
        return;
      }
      const d = telDigits(tel);
      const pattern = d.split("").join("*"); // 数字の間に区切り文字があっても一致させる
      let dupRows = null;
      try {
        const dupRes = await dbFetch(`${DB_URL}/rest/v1/customers?or=(tel.ilike.${pattern},tel2.ilike.${pattern})&select=id,customer_number,name,kana,tel,tel2,is_deleted&limit=20`, { headers });
        const rows = await dupRes.json().catch(() => null);
        if (dupRes.ok && Array.isArray(rows)) dupRows = rows;
        else console.error("[予約登録] 重複確認に失敗", dupRes.status, rows);
      } catch (e) {
        console.error("[予約登録] 重複確認で通信エラー", e);
      }
      if (!dupRows) {
        alert("同じ電話番号のお客様がいるか確認できませんでした。入力内容はそのまま残っています。通信状態を確認して、もう一度お試しください");
        return;
      }
      const hits = dupRows.filter(c => telDigits(c.tel) === d || telDigits(c.tel2) === d);
      if (hits.length > 0) {
        const list = hits.map(c => `・${c.customer_number || "（番号未採番）"} ${c.name} 様${c.is_deleted ? "（非表示）" : ""}`).join("\n");
        const active = hits.filter(c => !c.is_deleted);
        if (active.length === 0) {
          alert("この電話番号のお客様は既に登録されています\n" + list + "\n\n非表示になっているため、顧客管理で復元してから予約してください。");
          return;
        }
        // 顧客検索で見つかったときと同じ状態にする（1人なら選択済み、複数なら一覧から選ぶ）
        setCustomerSearchResults(active);
        setCustomerSearchResult(active[0]);
        if (active.length === 1) {
          const c = active[0];
          setDirectBookingForm(p => ({ ...p, customer_id: c.id, customer_name: c.name, customer_kana: c.kana || "", tel: c.tel || "" }));
        }
        alert("この電話番号のお客様は既に登録されています\n" + list + "\n\n"
          + (active.length === 1
            ? "このお客様で予約を進めます。内容を確認して、もう一度登録ボタンを押してください。"
            : "一覧からお客様を選んで、もう一度登録ボタンを押してください。"));
        return;
      }
    }
    const targetStoreId = directBookingStore || currentStore.id;
    // その院（本院・サブ院）のシフト・ブロックを読み込めていない間は、空き枠の判断を誤るので施術の予約は入れない
    if (directBookingMode === "normal" && scheduleLoadErrorFor(targetStoreId)) {
      alert("シフトを読み込めませんでした。表示されている空き枠は正しくない可能性があります。再読み込みしてください");
      return;
    }
    const targetStaffPool = targetStoreId === subStoreId ? subStaffMembers : staffMembers;
    // 担当スタッフがメニューを担当できるか（専任スタッフ → 担当カテゴリ）。物販のみはメニューが無いので対象外
    if (directBookingMode === "normal") {
      const c = courseMenus.find(c => c.id === f.course_id);
      const s = targetStaffPool.find(s => s.id === f.staff_id);
      if (!canStaffHandleCourse(s, c)) { alert("選択した担当スタッフはこのメニューを担当できません。担当スタッフを選び直してください。"); return; }
      if (!(await confirmShiftForBooking(targetStoreId, formatDate(directBookingModal.date), f.staff_id, directBookingModal.time))) return;
    }
    setIsSavingDirectBooking(true);
    let customerId = f.customer_id;
    if (!customerId && f.customer_name) {
      const res = await dbFetch(`${DB_URL}/rest/v1/customers`, {
        method: "POST", headers: { ...headers, Prefer: "return=representation" },
        // メールが無い方は 'none'（'line' のままだとLINE未連携でリマインドが届かないまま「送信済み」になる）
        body: JSON.stringify({ name: f.customer_name, kana: f.customer_kana || "", tel: f.tel || "", email: f.email || "", notification_method: f.email ? "email" : "none" }),
      });
      const data = await res.json();
      if (!Array.isArray(data) || !data[0]?.id) {
        alert("顧客の登録に失敗しました。\n" + JSON.stringify(data));
        setIsSavingDirectBooking(false);
        return;
      }
      customerId = data[0].id;
    }
    const staff = targetStaffPool.find(s => s.id === f.staff_id);
    const bookingDate = formatDate(directBookingModal.date);
    const num = `YR-${Date.now().toString().slice(-8)}`;
    const savedDate = directBookingModal.date;

    if (directBookingMode === "product") {
      const validProducts = directBookingProducts.filter(p => p.name && p.price);
      const total = validProducts.reduce((sum, p) => sum + Number(p.price) * Number(p.quantity || 1), 0);
      const bookingRes = await dbFetch(`${DB_URL}/rest/v1/bookings`, {
        method: "POST", headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({
          store_id: targetStoreId,
          customer_id: customerId || null,
          staff_id: f.staff_id || null,
          booking_date: bookingDate,
          booking_time: directBookingModal.time,
          course_name: "物販",
          course_duration: "0分",
          staff_name: staff?.name || "",
          status: "confirmed",
          notes: f.notes || "",
          booking_number: num,
          course_id: null,
          source: "direct",
        }),
      });
      const bookingData = await bookingRes.json();
      if (!Array.isArray(bookingData) || !bookingData[0]?.id) {
        alert("予約の登録に失敗しました。\n" + JSON.stringify(bookingData));
        setIsSavingDirectBooking(false);
        return;
      }
      const bookingId = bookingData[0].id;
      const payRes = await dbFetch(`${DB_URL}/rest/v1/payments`, {
        method: "POST", headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({
          store_id: targetStoreId,
          booking_id: bookingId,
          customer_id: customerId || null,
          sales_date: bookingDate, // 物販のみは登録した予約日を売上計上日にする
          subtotal: total,
          discount: 0,
          total: total,
          payment_method: directBookingPayMethod,
          payment_status: "paid",
          notes: "",
        }),
      });
      const payData = await payRes.json();
      if (!Array.isArray(payData) || !payData[0]?.id) {
        // paymentsのINSERT失敗 → bookingをロールバック
        await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${bookingId}`, { method: "DELETE", headers });
        alert("売上の登録に失敗しました。予約も取り消しました。\n" + JSON.stringify(payData));
        setIsSavingDirectBooking(false);
        return;
      }
      const paymentId = payData[0].id;
      const itemsRes = await dbFetch(`${DB_URL}/rest/v1/payment_items`, {
        method: "POST", headers,
        body: JSON.stringify(validProducts.map(p => ({
          payment_id: paymentId,
          item_name: p.name,
          item_type: "product",
          price: Number(p.price),
          quantity: Number(p.quantity || 1),
        }))),
      });
      if (!itemsRes.ok) {
        // 明細INSERT失敗 → payment・bookingをロールバック
        await dbFetch(`${DB_URL}/rest/v1/payments?id=eq.${paymentId}`, { method: "DELETE", headers });
        await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${bookingId}`, { method: "DELETE", headers });
        alert("商品明細の登録に失敗しました。登録を取り消しました。ステータス：" + itemsRes.status);
        setIsSavingDirectBooking(false);
        return;
      }
      // 日報の金種別売上は payment_methods を参照するため、会計画面と同様に明細を登録
      const methodsRes = await dbFetch(`${DB_URL}/rest/v1/payment_methods`, {
        method: "POST", headers,
        body: JSON.stringify({ payment_id: paymentId, method: directBookingPayMethod, amount: total }),
      });
      if (!methodsRes.ok) {
        // 支払方法INSERT失敗 → payment_items・payment・bookingをロールバック
        await dbFetch(`${DB_URL}/rest/v1/payment_items?payment_id=eq.${paymentId}`, { method: "DELETE", headers });
        await dbFetch(`${DB_URL}/rest/v1/payments?id=eq.${paymentId}`, { method: "DELETE", headers });
        await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${bookingId}`, { method: "DELETE", headers });
        alert("支払方法の登録に失敗しました。登録を取り消しました。ステータス：" + methodsRes.status);
        setIsSavingDirectBooking(false);
        return;
      }
      // 物販のみは会計が完了しているので即 completed にして二重会計を防止
      await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${bookingId}`, {
        method: "PATCH", headers,
        body: JSON.stringify({ status: "completed", completed_at: new Date().toISOString() }),
      });
    } else {
      const course = courseMenus.find(c => c.id === f.course_id);
      const bookingRes = await dbFetch(`${DB_URL}/rest/v1/bookings`, {
        method: "POST", headers,
        body: JSON.stringify({
          store_id: targetStoreId,
          customer_id: customerId || null,
          staff_id: f.staff_id,
          course_id: f.course_id,
          booking_date: bookingDate,
          booking_time: directBookingModal.time,
          course_name: course?.name || "",
          course_duration: f.course_duration || toDurationLabel(course?.duration),
          staff_name: staff?.name || "",
          status: "confirmed",
          notes: f.notes || "",
          booking_number: num,
          source: "direct",
        }),
      });
      if (!bookingRes.ok) {
        const err = await bookingRes.json();
        alert("予約の登録に失敗しました。\n" + JSON.stringify(err));
        setIsSavingDirectBooking(false);
        return;
      }
      if (customerId) {
        await notifyCustomerOfBooking({
          customerId,
          storeId: targetStoreId,
          title: "ご予約確定のお知らせ",
          body: "ご予約を承りました。\n" + bookingDate + " " + directBookingModal.time + " " + (course?.name || "") + "（担当：" + (staff?.name || "") + "）",
        });
      }
    }
    setIsSavingDirectBooking(false);
    // 「この方の予約を入れる」から来た予約が入ったら、次の枠選択では引き継がない
    if (bookingForCustomer && customerId === bookingForCustomer.id) setBookingForCustomer(null);
    setDirectBookingModal(null);
    setDirectBookingForm({});
    setDirectBookingMode("normal");
    setDirectBookingProducts([{ name: "", price: "", quantity: 1 }]);
    setDirectBookingPayMethod("cash");
    setCustomerSearchResult(null);
    setCustomerSearchQuery("");
    const savedDateStr = formatDate(savedDate);
    fetchAll(savedDate);
    fetchSubAll(savedDate);
    fetchTodayBookings(savedDateStr);
    fetchCompletedBookings(savedDateStr);
  };

  const searchGiftCustomer = async (query) => {
    if (!query) { setGiftCustomerResult(null); return; }
    const kw = encodeURIComponent(sanitizeSearch(query));
    const data = await fetchJsonArray(`${DB_URL}/rest/v1/customers?or=(name.ilike.*${kw}*,tel.ilike.*${kw}*)&select=id,name,tel,email,notification_method,line_user_id&limit=5`, headers, "顧客の検索");
    if (data === null) return; // 失敗したら前の状態を保つ（「該当なし」にしない）
    setGiftCustomerResult(data);
  };

  const issueGiftTickets = async () => {
    if (!giftSelectedCustomer || !giftForm.templateId) return;
    setGiftSaving(true);
    try {
      const template = giftTicketTemplates.find(t => t.id === giftForm.templateId);
      if (!template) return;
      const spec = giftTicketTemplateSpec(template, giftModal.mode === 'sell' ? 'sell' : 'present');
      if (spec.error) { alert(spec.error); return; }
      const count = spec.ticketCount;
      const today = new Date();
      const expires = new Date(today);
      expires.setFullYear(expires.getFullYear() + 1);
      const groupId = crypto.randomUUID();
      const row = {
        store_id: currentStore.id,
        customer_id: giftSelectedCustomer.id,
        ticket_type: giftModal.mode === 'sell' ? 'purchase' : 'present',
        purchase_group_id: groupId,
        ticket_name: template.name,
        face_value: spec.faceValue,
        issued_at: formatDate(today),
        expires_at: formatDate(expires),
        status: 'active',
      };
      const result = await issueGiftTicketsAllOrNothing(Array.from({ length: count }, () => ({ ...row })));
      if (!result.ok) {
        alert(`⚠️ 金券の発行に失敗しました。\n\n${template.name}は1枚も発行されていません。もう一度お試しください。${result.cleanupFailed ? giftIssueCleanupNote(giftSelectedCustomer.name) : ""}`);
        return;
      }
      setGiftDone(true);
      setTimeout(() => { setGiftModal(null); setGiftDone(false); setGiftSelectedCustomer(null); setGiftForm({}); setGiftCustomerSearch(""); setGiftCustomerResult(null); }, 2000);
    } catch(e) {
      alert("発行エラーが発生しました");
    } finally {
      setGiftSaving(false);
    }
  };

  const useGiftTicketByCount = async (customerId) => {
    const today = formatDate(new Date());
    const res = await dbFetch(
      `${DB_URL}/rest/v1/gift_tickets?customer_id=eq.${customerId}&status=eq.active&expires_at=gte.${today}&order=expires_at.asc&limit=1`,
      { headers }
    );
    const data = await res.json();
    if (data && data.length > 0) {
      await dbFetch(`${DB_URL}/rest/v1/gift_tickets?id=eq.${data[0].id}`, {
        method: "PATCH", headers,
        body: JSON.stringify({ status: "used", used_at: new Date().toISOString() }),
      });
      return data[0];
    }
    return null;
  };

  const fetchAdminNotifications = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/admin_notifications?store_id=eq.${currentStore.id}&order=created_at.desc&limit=50`, { headers });
    const data = await res.json();
    if (Array.isArray(data)) {
      setAdminNotifications(data);
      setUnreadAdminCount(data.filter(n => !n.is_read).length);
    }
  };

  const markAdminNotifRead = async () => {
    await dbFetch(`${DB_URL}/rest/v1/admin_notifications?store_id=eq.${currentStore.id}&is_read=eq.false`, {
      method: "PATCH", headers, body: JSON.stringify({ is_read: true }),
    });
    setUnreadAdminCount(0);
    setAdminNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
  };

  const fetchLineMessages = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/line_messages?order=created_at.desc&select=*,customers(name,customer_number)&limit=200`, { headers });
    const data = await res.json();
    if (Array.isArray(data)) {
      setLineMessages(data);
      const unread = data.filter(m => m.direction === "inbound" && !m.is_read).length;
      setUnreadLineCount(unread);
    }
  };

  const sendLineReply = async () => {
    if (!selectedLineUser || !lineReplyText) return;
    // 送れなかったときは「送信済み」として記録せず、入力した文章も残す
    try {
      const result = await postSendLine(selectedLineUser.line_user_id, lineReplyText);
      if (result === "error") alert("メッセージを送れませんでした。");
      if (result !== "ok") return;
    } catch {
      alert("通信エラーでメッセージを送れませんでした。");
      return;
    }
    await dbFetch(`${DB_URL}/rest/v1/line_messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        line_user_id: selectedLineUser.line_user_id,
        customer_id: selectedLineUser.customer_id,
        direction: "outbound",
        message: lineReplyText,
        is_read: true,
      }),
    });
    setLineReplyText("");
    fetchLineMessages();
  };

  const markLineRead = async (lineUserId) => {
    await dbFetch(`${DB_URL}/rest/v1/line_messages?line_user_id=eq.${lineUserId}&direction=eq.inbound&is_read=eq.false`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ is_read: true }),
    });
    fetchLineMessages();
  };

  // 金券は全件を分割取得する（PostgRESTの既定上限1,000件で古い金券が落ちていたため）。
  // 呼び出し元に try/catch が無いので、ここからは例外を投げない。
  // 失敗時は一覧を差し替えずにエラー帯を出す（空や一部だけの一覧で「残高が無い」と誤認させない）。
  const fetchGiftHistory = async () => {
    // id を第2キーにして並びを固定し、分割の境目で重複・欠落が起きないようにする
    const rows = await fetchAllRows(`${DB_URL}/rest/v1/gift_tickets?order=issued_at.desc,id.desc&select=*,customers(name,kana,customer_number)`, headers, "gifts");
    if (rows === null) { setGiftHistoryError(true); return; }
    setGiftHistoryError(false);
    setGiftHistory(rows);
  };
  const fetchNotifications = async () => {
    const res = await dbFetch(`${DB_URL}/rest/v1/notifications?store_id=eq.${currentStore.id}&order=created_at.desc&limit=50`, { headers });
    const data = await res.json();
    setNotifications(Array.isArray(data) ? data : []);
  };

  // お客様への通知：マイページの「お知らせ」に残し、連絡方法（LINE／メール）に合わせて送る
  const notifyCustomerOfBooking = async ({ customerId, storeId, title, body }) => {
    if (!customerId) return;
    try {
      const cRes = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${customerId}&select=id,name,email,notification_method,line_user_id`, { headers });
      const rows = await cRes.json();
      const c = Array.isArray(rows) ? rows[0] : null;
      // LINE未連携の方はメールアドレスがあればメールで届ける（/api/_lib/server.js の contactChannel と同じ考え方）
      const method = !c || c.notification_method === "none" ? "none"
        : (c.notification_method === "line" && c.line_user_id) ? "line"
        : c.email ? "email" : "none";
      await dbFetch(`${DB_URL}/rest/v1/notifications`, {
        method: "POST", headers,
        body: JSON.stringify({ customer_id: customerId, store_id: storeId, title, body, is_read: false, sent_via: method === "none" ? "system" : method }),
      });
      if (!c) return;
      const storeName = storeId === "toda" ? "戸田院" : "南浦和院";
      const tel = storeId === "toda" ? "048-287-3318" : "048-762-8333";
      const text = `【${title}】\n\n${c.name || ""} 様\n${body}\n\nご不明な点は${storeName}（${tel}）までご連絡ください。\n整体院 癒楽里 ${storeName}`;
      if (method === "line") {
        await postSendLine(c.line_user_id, text);
      } else if (method === "email") {
        const esc = (v) => String(v).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
        await postSendEmail(c.email, `${title}｜整体院 癒楽里`,
          `<div style='font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;'><h2 style='color:#3a5a3a;'>${esc(title)}</h2><p>${esc(c.name || "")} 様</p><p>${esc(body)}</p><p>ご不明な点は${storeName}（${tel}）までご連絡ください。</p><p style='color:#aaa;font-size:12px;'>整体院 癒楽里 ${storeName}</p></div>`);
      }
    } catch (e) {
      console.error("お客様への通知に失敗しました:", e);
    }
  };

  const sendNotification = async () => {
    if (!notifyTitle || !notifyBody) return;
    setNotifySending(true);
    try {
      // ログインが切れていたら、1通も送らずに止める（途中で止まると、誰に送れたか分からなくなるため）
      const session = await fetch("/api/admin/login", { cache: "no-store" });
      if (session.status === 401 && !(await renewAdminSession())) { alert(ADMIN_EXPIRED_MESSAGE); return; }
      // 対象顧客を取得
      let targetCustomers = [];
      if (notifyTarget === "all") {
        // 全顧客を分割取得する（以前は1,000人目以降に届いていなかった）。
        // 読み込めないときは一部の人だけに送らないよう、1通も送らずに止める
        const rows = await fetchAllRows(`${DB_URL}/rest/v1/customers?select=id,name,email,notification_method,line_user_id&order=id.asc`, headers, "notifyAll");
        if (rows === null) {
          alert("顧客の読み込みに失敗したため、送信を中止しました（1通も送っていません）。ページを再読み込みしてからもう一度お試しください。");
          return;
        }
        targetCustomers = rows;
      } else if (notifyTarget === "individual" && notifyCustomerId) {
        const res = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${notifyCustomerId}&select=id,name,email,notification_method,line_user_id`, { headers });
        targetCustomers = await res.json();
      }

      for (const customer of targetCustomers) {
        // notificationsテーブルに保存
        await dbFetch(`${DB_URL}/rest/v1/notifications`, {
          method: "POST", headers,
          body: JSON.stringify({
            store_id: currentStore.id,
            customer_id: customer.id,
            title: notifyTitle,
            body: notifyBody,
            is_read: false,
            sent_via: customer.notification_method || "email",
          }),
        });
        // LINE送信
        console.log("customer:", customer.notification_method, customer.line_user_id);
        const viaLine = customer.notification_method === "line" && customer.line_user_id;
        const viaEmail = !viaLine && customer.notification_method !== "none" && customer.email;
        if (viaLine) {
          const lineUserId = customer.line_user_id;
          console.log("lineUserId:", lineUserId);
          if (lineUserId) await postSendLine(lineUserId, `【${notifyTitle}】\n\n${notifyBody}`);
        }
        // メール送信
        if (viaEmail) {
          await postSendEmail(customer.email, notifyTitle,
            `<div style='font-family:sans-serif;padding:20px;'><h2>${notifyTitle}</h2><p>${notifyBody.replace(/\n/g, '<br>')}</p></div>`);
        }

      }
      setNotifySent(true);
      setNotifyTitle("");
      setNotifyBody("");
      setNotifyCustomerId("");
      setNotifyCustomerResult(null);
      setNotifyCustomerSearch("");
      await fetchNotifications();
      setTimeout(() => setNotifySent(false), 3000);
    } catch(e) {
      alert("送信エラーが発生しました");
    } finally {
      setNotifySending(false);
    }
  };

  const searchNotifyCustomer = async (query) => {
    if (!query) { setNotifyCustomerResult(null); return; }
    const kw = encodeURIComponent(sanitizeSearch(query));
    const url = `${DB_URL}/rest/v1/customers?or=(name.ilike.*${kw}*,kana.ilike.*${kw}*,tel.ilike.*${kw}*,customer_number.ilike.*${kw}*)&is_deleted=eq.false&select=id,customer_number,name,tel,email,line_user_id,notification_method&order=customer_number.asc&limit=30`;
    const data = await fetchJsonArray(url, headers, "顧客の検索");
    if (data === null) { setNotifySearchError(true); setNotifyCustomerResult(null); return; }
    setNotifySearchError(false);
    setNotifyCustomerResult(data);
  };

  const fetchMonthCalendarData = async (month) => {
    const year = month.getFullYear();
    const m = String(month.getMonth()+1).padStart(2,"0");
    const from = `${year}-${m}-01`;
    const lastDay = new Date(year, month.getMonth()+1, 0).getDate();
    const to = `${year}-${m}-${String(lastDay).padStart(2,"0")}`;
    // 予約がある日を取得
    const bRes = await dbFetch(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=gte.${from}&booking_date=lte.${to}&status=in.(confirmed,received,treatment_done)&select=booking_date`, { headers });
    const bData = await bRes.json();
    setMonthBookingDates(new Set(Array.isArray(bData) ? bData.map(b => b.booking_date) : []));
    // シフトがある日を取得
    const sRes = await dbFetch(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&work_date=gte.${from}&work_date=lte.${to}&select=work_date`, { headers });
    const sData = await sRes.json();
    const shiftDates = new Set(Array.isArray(sData) ? sData.map(s => s.work_date) : []);
    // シフトがない日をグレーアウト対象に
    const offDates = new Set();
    for (let i = 1; i <= lastDay; i++) {
      const dateStr = `${year}-${m}-${String(i).padStart(2,"0")}`;
      if (!shiftDates.has(dateStr)) offDates.add(dateStr);
    }
    setMonthShiftOffDates(offDates);
  };
  // その日の予約の顧客について、金券の保有状況をまとめて取得する。
  // 予約1件ずつ問い合わせると負荷になるため、共有グループ解決も含めて最大3クエリで済ませる。
  const fetchBookingTicketInfo = async (customerIds) => {
    const ids = [...new Set((customerIds || []).filter(Boolean))];
    if (ids.length === 0) return;
    const today = formatDate(new Date());
    // どれか1つでも取得に失敗したら、前の表示を保ってカレンダーに帯を出す（金券マークが消えて「金券なし」に見えるため）
    // 1) 対象顧客の共有グループを1回で取得
    const customers = await fetchJsonArray(`${DB_URL}/rest/v1/customers?id=in.(${ids.join(",")})&select=id,share_group_id`, headers, "予約カードの金券：顧客の取得");
    if (customers === null) { setBookingTicketInfoError(true); return; }
    const groupIds = [...new Set(customers.map(c => c.share_group_id).filter(Boolean))];
    // 2) 共有グループがあれば、そのメンバー全員を1回で取得
    const membersByGroup = {};
    if (groupIds.length > 0) {
      const groupData = await fetchJsonArray(`${DB_URL}/rest/v1/customers?share_group_id=in.(${groupIds.join(",")})&select=id,share_group_id`, headers, "予約カードの金券：共有グループの取得");
      if (groupData === null) { setBookingTicketInfoError(true); return; }
      {
        groupData.forEach(m => {
          if (!membersByGroup[m.share_group_id]) membersByGroup[m.share_group_id] = [];
          membersByGroup[m.share_group_id].push(m.id);
        });
      }
    }
    // 3) 金券を1回で取得（statusは絞らず、集計はクライアント側で行う）
    const ticketIds = new Set(ids);
    Object.values(membersByGroup).forEach(list => list.forEach(id => ticketIds.add(id)));
    const tickets = await fetchJsonArray(`${DB_URL}/rest/v1/gift_tickets?customer_id=in.(${[...ticketIds].join(",")})&select=customer_id,ticket_type,status,expires_at`, headers, "予約カードの金券：金券の取得");
    if (tickets === null) { setBookingTicketInfoError(true); return; }
    // 顧客ごとに集計（cancelledは歴にも残枚数にも含めない／期限切れは残枚数に含めない）
    const perCustomer = {};
    tickets.forEach(t => {
      if (t.status === "cancelled") return;
      if (t.ticket_type !== "purchase" && t.ticket_type !== "present") return;
      if (!perCustomer[t.customer_id]) perCustomer[t.customer_id] = { purchaseActive: 0, purchaseTotal: 0, presentActive: 0, presentTotal: 0 };
      const entry = perCustomer[t.customer_id];
      // 会計画面（fetchCustomerTickets）と同じ条件で「使える金券」を判定する
      const isActive = t.status === "active" && !!t.expires_at && t.expires_at >= today;
      if (t.ticket_type === "purchase") { entry.purchaseTotal++; if (isActive) entry.purchaseActive++; }
      else { entry.presentTotal++; if (isActive) entry.presentActive++; }
    });
    // 予約の顧客ごとに、共有グループ全体の合計へまとめ直す
    const map = {};
    ids.forEach(cid => {
      const cust = customers.find(c => c.id === cid);
      const memberIds = cust?.share_group_id && membersByGroup[cust.share_group_id]?.length ? membersByGroup[cust.share_group_id] : [cid];
      const agg = { purchaseActive: 0, purchaseTotal: 0, presentActive: 0, presentTotal: 0 };
      memberIds.forEach(mid => {
        const entry = perCustomer[mid];
        if (!entry) return;
        agg.purchaseActive += entry.purchaseActive;
        agg.purchaseTotal += entry.purchaseTotal;
        agg.presentActive += entry.presentActive;
        agg.presentTotal += entry.presentTotal;
      });
      map[cid] = agg;
    });
    // 本院・サブ院それぞれから呼ばれるため、置き換えずにマージする
    setBookingTicketInfo(prev => ({ ...prev, ...map }));
    setBookingTicketInfoError(false);
  };

  // 表示中の日の予約の顧客について、問診票の有無・来院実績の有無をまとめて問い合わせる。
  // 問診票は公開キーでは読めないため、管理画面のパスワード付きでサーバーAPIを呼ぶ（パスワード未入力なら何もしない）。
  const fetchIntakeStatus = async (ids) => {
    const list = [...new Set((ids || []).filter(Boolean).map(String))];
    const pw = passwordRef.current;
    if (!pw || !currentStore || list.length === 0) return;
    try {
      const r = await fetch("/api/admin/intake/status", { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ customer_ids: list, store: currentStore.id, password: pw }) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || !Array.isArray(d.with_intake) || !Array.isArray(d.visited) || !Array.isArray(d.before_start)) { console.error("[管理画面] 問診票の記入状況を取得できませんでした", r.status); return; }
      const withI = new Set(d.with_intake.map(String)), vis = new Set(d.visited.map(String)), before = new Set(d.before_start.map(String));
      setIntakeStatus(prev => {
        const n = { withIntake: { ...prev.withIntake }, visited: { ...prev.visited }, beforeStart: { ...prev.beforeStart }, loaded: { ...prev.loaded } };
        list.forEach(id => { n.loaded[id] = true; n.withIntake[id] = withI.has(id); n.visited[id] = vis.has(id); n.beforeStart[id] = before.has(id); });
        return n;
      });
    } catch (e) {
      console.error("[管理画面] 問診票の記入状況を取得できませんでした", e);
    }
  };

  const fetchAll = async (date) => {
    const [bookData] = await Promise.all([fetchBookings(date), fetchBlocks(date), fetchShifts(date), fetchExtensions(date)]);
    fetchIntakeStatus((bookData || []).map(b => b.customer_id));
    await fetchBookingTicketInfo((bookData || []).map(b => b.customer_id));
  };
  const fetchAllSilent = async (date) => {
    const [bookData] = await Promise.all([fetchBookings(date, true), fetchBlocks(date), fetchShifts(date), fetchExtensions(date)]);
    fetchBookingTicketInfo((bookData || []).map(b => b.customer_id));
    fetchIntakeStatus((bookData || []).map(b => b.customer_id));
    fetchSubAll(date);
  };

  // サブ院のスタッフ・予約・シフト・ブロックをまとめて取得
  const fetchSubAll = async (date) => {
    if (!date || !subStoreId) return;
    const d = formatDate(date);
    const key = `${subStoreId}_${d}`;
    // 1つの通信エラーで全部が止まらないよう、それぞれ失敗を null として受ける
    const get = (url) => dbFetch(url, { headers, cache: "no-store" })
      .then(async res => ({ ok: res.ok, status: res.status, data: await res.json().catch(() => null) }))
      .catch(e => ({ ok: false, status: 0, data: null, error: e }));
    const [staffR, bookR, shiftR, blockR] = await Promise.all([
      get(`${DB_URL}/rest/v1/staff_members?store_id=eq.${subStoreId}&order=sort_order.asc`),
      get(`${DB_URL}/rest/v1/bookings?store_id=eq.${subStoreId}&booking_date=eq.${d}&select=*,customers(name,tel,kana,email,line_user_id,customer_number)`),
      get(`${DB_URL}/rest/v1/shifts?store_id=eq.${subStoreId}&work_date=eq.${d}`),
      get(`${DB_URL}/rest/v1/blocks?store_id=eq.${subStoreId}&block_date=eq.${d}`),
    ]);
    // スタッフ・シフト・ブロックは、取得に失敗したら（通信エラー・HTTPエラー・配列でない応答）前の値を保ち、カレンダーに帯を出す。
    // 以前は HTTPエラーのとき空配列で上書きしており、スタッフ行が消える・シフトが空に見える事故につながった（本院と同じ扱い）。
    const okArray = (r) => r.ok && Array.isArray(r.data);
    if (okArray(staffR)) { setSubStaffMembers(staffR.data); setSubStaffLoadError(false); }
    else { console.error("[管理画面] サブ院のスタッフの取得に失敗しました", key, staffR.status, staffR.error || JSON.stringify(staffR.data)?.slice(0, 200)); setSubStaffLoadError(true); }
    if (okArray(shiftR)) { setSubShifts(shiftR.data); setSubShiftLoadError(false); }
    else { console.error("[管理画面] サブ院のシフトの取得に失敗しました", key, shiftR.status, shiftR.error || JSON.stringify(shiftR.data)?.slice(0, 200)); setSubShiftLoadError(true); }
    if (okArray(blockR)) { setSubBlocks(blockR.data); setSubBlockLoadError(false); }
    else { console.error("[管理画面] サブ院のブロックの取得に失敗しました", key, blockR.status, blockR.error || JSON.stringify(blockR.data)?.slice(0, 200)); setSubBlockLoadError(true); }
    // 予約は失敗しても黙って空にしない（メイン院の fetchBookings と同じ扱い）
    if (bookR.ok && Array.isArray(bookR.data)) {
      subBookingsKeyRef.current = key;
      setSubBookings(bookR.data);
      setSubBookingLoadError(null);
      fetchBookingTicketInfo(bookR.data.map(b => b.customer_id));
      fetchIntakeStatus(bookR.data.map(b => b.customer_id));
    } else {
      const msg = bookR.error ? (bookR.error.message || String(bookR.error)) : `bookings ${bookR.status} ${JSON.stringify(bookR.data)?.slice(0, 200)}`;
      console.error("[管理画面] サブ院の予約の取得に失敗しました", key, msg);
      setSubBookingLoadError(msg);
      if (subBookingsKeyRef.current !== key) {
        subBookingsKeyRef.current = key;
        setSubBookings([]);
      }
    }
  };

  // シフト・ブロック・予約カードの金券マークの取得に失敗したときの赤い帯（本院のカレンダーの上に出す）
  const renderScheduleLoadError = () => {
    const subErr = !!subStoreId && (subStaffLoadError || subShiftLoadError || subBlockLoadError);
    if (!shiftLoadError && !blockLoadError && !bookingTicketInfoError && !subErr) return null;
    // シフト・ブロック・金券マーク（本院）と、サブ院のスタッフ・シフト・ブロックをまとめて取り直す
    const reload = () => { const d = selectedDate || new Date(); fetchAll(d); fetchSubAll(d); };
    const subName = subStoreName || "サブ院";
    return (
      <div style={{ background: "#fdecea", border: "2px solid #d32f2f", borderRadius: 12, padding: "12px 16px", marginBottom: 12, fontSize: 13, fontWeight: 700, color: "#d32f2f", lineHeight: 1.6 }}>
        {shiftLoadError && <div>⚠ シフトを読み込めませんでした。表示されている空き枠は正しくない可能性があります。再読み込みしてください</div>}
        {blockLoadError && <div>⚠ 予約不可の枠（ブロック）を読み込めませんでした。表示されている空き枠は正しくない可能性があります。再読み込みしてください</div>}
        {bookingTicketInfoError && <div>⚠ 予約カードの金券の保有状況を読み込めませんでした。金券マークが表示されていない可能性があります。</div>}
        {subStoreId && subStaffLoadError && <div>⚠ {subName}のスタッフを読み込めませんでした。スタッフの行が表示されていない可能性があります。再読み込みしてください</div>}
        {subStoreId && subShiftLoadError && <div>⚠ {subName}のシフトを読み込めませんでした。表示されている空き枠は正しくない可能性があります。再読み込みしてください</div>}
        {subStoreId && subBlockLoadError && <div>⚠ {subName}の予約不可の枠（ブロック）を読み込めませんでした。表示されている空き枠は正しくない可能性があります。再読み込みしてください</div>}
        <button onClick={reload} style={{ marginTop: 6, padding: "4px 12px", borderRadius: 8, border: "2px solid #d32f2f", background: "white", color: "#d32f2f", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>再読み込み</button>
        {(shiftLoadError || blockLoadError || subErr) && <div style={{ fontSize: 11, fontWeight: 400, color: "#a33", marginTop: 4 }}>読み込めるまで、{[(shiftLoadError || blockLoadError) && currentStore?.name, subErr && subName].filter(Boolean).join("・")}の予約登録（施術）はできません。20秒ごとに自動で取り直します。</div>}
      </div>
    );
  };

  // その院のスタッフ・シフト・ブロックを読み込めていないか（読み込めていない間は施術の予約を入れない）
  const scheduleLoadErrorFor = (storeId) => storeId && storeId === subStoreId
    ? (subStaffLoadError || subShiftLoadError || subBlockLoadError)
    : (shiftLoadError || blockLoadError);

  // 予約登録のボタンを押せなくする条件：顧客検索に失敗したまま顧客を選んでいない／本院のシフト・ブロックを読み込めていない（施術の予約）
  const directBookingBlockedByLoadError = (customerSearchError && !directBookingForm.customer_id)
    || scheduleLoadErrorFor(directBookingStore || currentStore?.id);

  // 予約の取得に失敗したときの赤い帯（カレンダー・予約一覧の上に出す）。includeSub=false なら本院分だけ見る
  const renderBookingLoadError = (includeSub = true) => {
    const errors = [
      bookingLoadError && { store: currentStore?.name, msg: bookingLoadError },
      includeSub && subStoreId && subBookingLoadError && { store: subStoreName, msg: subBookingLoadError },
    ].filter(Boolean);
    if (errors.length === 0) return null;
    return (
      <div style={{ background: "#fdecea", border: "2px solid #d32f2f", borderRadius: 12, padding: "12px 16px", marginBottom: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: "#d32f2f" }}>
          ⚠ {errors.map(e => e.store).join("・")}の予約を読み込めませんでした。表示中の予約が最新でない、または予約が見えていない可能性があります。
          <button onClick={() => { const d = selectedDate || new Date(); if (includeSub) { fetchAll(d); fetchSubAll(d); } else { fetchBookings(d); } }} style={{ marginLeft: 12, padding: "4px 12px", borderRadius: 8, border: "2px solid #d32f2f", background: "white", color: "#d32f2f", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>再読み込み</button>
        </div>
        <div style={{ fontSize: 11, color: "#a33", marginTop: 4 }}>20秒ごとに自動で取り直します。直らない場合は通信状態を確認し、ログアウトしてログインし直してください。（エラー：{errors.map(e => e.msg.slice(0, 120)).join(" / ")}）</div>
      </div>
    );
  };

  // 予約カード内に出す金券マーク。購入歴・支給歴がまったくない顧客には何も出さない。
  const renderTicketMarks = (customerId) => {
    const t = customerId ? bookingTicketInfo[customerId] : null;
    if (!t || (t.purchaseTotal === 0 && t.presentTotal === 0)) return null;
    const chip = (color, active) => ({ background: "white", color, borderRadius: 4, padding: "0 3px", fontSize: 10, fontWeight: 700, lineHeight: 1.3, opacity: active > 0 ? 1 : 0.45 });
    return (
      <div style={{ display: "flex", gap: 3, marginTop: 2, lineHeight: 1 }}>
        {t.purchaseTotal > 0 && <span style={chip("#5a9e7a", t.purchaseActive)}>🎫{t.purchaseActive > 0 ? t.purchaseActive : ""}</span>}
        {t.presentTotal > 0 && <span style={chip("#e07b39", t.presentActive)}>🎫{t.presentActive > 0 ? t.presentActive : ""}</span>}
      </div>
    );
  };

  useEffect(() => {
    if (loggedIn && tab === "customers") { fetchCustomers(); fetchAllCustomerTickets(); }
  }, [loggedIn, tab]);

  // パスワードが入力されたら（LINE連携QR・問診票で確認したときも）、表示中の予約の問診票の記入状況を取り直す
  useEffect(() => {
    if (password && loggedIn) fetchIntakeStatus([...bookings, ...subBookings].map(b => b.customer_id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [password, loggedIn]);

  // 「この方の予約を入れる」中にカレンダーの枠を開いたら、直接予約入力にその顧客を入れておく
  // （枠を開く処理はフォームと検索結果を空にするので、その後に上書きする）
  useEffect(() => {
    if (!directBookingModal || !bookingForCustomer) return;
    const c = bookingForCustomer;
    setDirectBookingForm(f => ({ ...f, customer_id: c.id, customer_name: c.name, customer_kana: c.kana, tel: c.tel, notes: f.notes || c.note || "" }));
    setCustomerSearchQuery(c.name);
    setCustomerSearchResults([c]);
    setCustomerSearchResult(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directBookingModal]);

  useEffect(() => {
    if (loggedIn && tab === "shifts") { fetchMonthShifts(); fetchShiftPlans(); fetchStaffMembers(); }
    if (loggedIn && tab === "checkout") { setCheckoutListDate(null); fetchTodayBookings(); fetchCompletedBookings(); fetchProducts(); fetchCourseMenus(); fetchSubMenus(); fetchGiftTicketTemplates(); }
    if (loggedIn && tab === "settings") { fetchStaffMembers(); fetchCourseMenus(); fetchProducts(); fetchSubMenus(); fetchStoreSettings(); fetchGiftTicketTemplates(); }
    if (loggedIn && tab === "calendar") { fetchStaffMembers(); if (selectedDate) { fetchAll(selectedDate); fetchSubAll(selectedDate); } }
    if (loggedIn && tab === "checkin") { fetchTodayReceived(); }
    if (loggedIn && tab === "bookings") { fetchBookings(selectedDate || new Date()); }
    if (loggedIn && tab === "notifications") { fetchNotifications(); fetchCustomers(); }
    if (loggedIn && tab === "gifts") { fetchGiftTicketTemplates(); fetchGiftHistory(); }
  if (loggedIn && tab === "messages") { fetchLineMessages(); }
  if (loggedIn && tab === "report") { fetchDailyReport(reportDate); }
  if (loggedIn && tab === "monthlyreport") { fetchStoreSettings(); fetchMonthlyReport(monthlyReportMonth); }
  if (loggedIn) { fetchAdminNotifications(); }
  }, [loggedIn, tab]);

  useEffect(() => {
    if (loggedIn && selectedDate) { fetchAll(selectedDate); fetchSubAll(selectedDate); }
  }, [selectedDate]);

  useEffect(() => {
        if (loggedIn && currentStore && tab === "calendar") fetchMonthCalendarData(currentMonth);
  }, [currentMonth, loggedIn, currentStore, tab]);

  useEffect(() => {
    if (!loggedIn || !currentStore) return;
    // 現在のタブに応じた再取得（ポーリングと画面復帰の両方から呼ぶ）
    const refreshCurrentTab = () => {
      if (tab === "calendar" && selectedDate && !dragActiveRef.current) { fetchStaffMembers(); fetchAll(selectedDate); fetchSubAll(selectedDate); }
      if (tab === "checkin") fetchTodayReceived();
      if (tab === "bookings") fetchBookings(selectedDate || new Date());
      fetchAdminNotifications();
    };
    const interval = setInterval(() => {
      // 画面が非表示の間はSupabaseへの負荷を抑えるためポーリングしない
      if (document.hidden) return;
      refreshCurrentTab();
    }, 20000);
    // 画面が再表示されたら20秒待たずに即座に最新化する
    const handleVisibilityChange = () => {
      if (!document.hidden) refreshCurrentTab();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [loggedIn, currentStore, tab, selectedDate]);
  useEffect(() => {
    if (loggedIn && tab === "shifts") fetchMonthShifts();
  }, [shiftMonth]);

  useEffect(() => {
    const handleClick = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) setPopover(null);
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const saveStaff = async () => {
    if (!editingStaff?.name) return;
    if (editingStaff.id) {
      await dbFetch(`${DB_URL}/rest/v1/staff_members?id=eq.${editingStaff.id}`, { method: "PATCH", headers, body: JSON.stringify({ name: editingStaff.name, title: editingStaff.title, specialty: editingStaff.specialty, is_active: editingStaff.is_active }) });
    } else {
      await dbFetch(`${DB_URL}/rest/v1/staff_members`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, name: editingStaff.name, title: editingStaff.title, specialty: editingStaff.specialty, is_active: true, sort_order: staffMembers.length + 1 }) });
    }
    await fetchStaffMembers();
    setEditingStaff(null);
  };

  const deleteStaff = async (id) => {
    await dbFetch(`${DB_URL}/rest/v1/staff_members?id=eq.${id}`, { method: "DELETE", headers });
    await fetchStaffMembers();
  };

  const saveCourse = async () => {
    if (!editingCourse?.name) return;
    const ownerPrice = parseOwnerPriceInput(editingCourse.owner_price);
    const ownerPriceExisting = parseOwnerPriceInput(editingCourse.owner_price_existing);
    if (!ownerPrice.ok || !ownerPriceExisting.ok) { alert(OWNER_PRICE_INPUT_ERROR); return; }
    let res;
    if (editingCourse.id) {
      res = await dbFetch(`${DB_URL}/rest/v1/course_menus?id=eq.${editingCourse.id}`, { method: "PATCH", headers, body: JSON.stringify({ name: editingCourse.name, duration: editingCourse.duration, price: parseInt(editingCourse.price), owner_price: ownerPrice.value, owner_price_existing: ownerPriceExisting.value, description: editingCourse.description, is_active: editingCourse.is_active, is_first_only: editingCourse.is_first_only, category: editingCourse.category || "整体" }) });
    } else {
      res = await dbFetch(`${DB_URL}/rest/v1/course_menus`, { method: "POST", headers, body: JSON.stringify({ name: editingCourse.name, duration: editingCourse.duration, price: parseInt(editingCourse.price), owner_price: ownerPrice.value, owner_price_existing: ownerPriceExisting.value, description: editingCourse.description, is_active: true, is_first_only: editingCourse.is_first_only || false, sort_order: courseMenus.length + 1, category: editingCourse.category || "整体" }) });
    }
    // 院長料金が入らないまま「保存できた」ように見えないよう、失敗したら画面を閉じずに知らせる
    if (!res.ok) { alert(`メニューを保存できませんでした (${res.status})\n${await res.text()}`); return; }
    await fetchCourseMenus();
    setEditingCourse(null);
  };

  const deleteCourse = async (id) => {
    await dbFetch(`${DB_URL}/rest/v1/course_menus?id=eq.${id}`, { method: "DELETE", headers });
    await fetchCourseMenus();
  };

  const saveProduct = async () => {
    if (!editingProduct?.name) return;
    if (editingProduct.id) {
      await dbFetch(`${DB_URL}/rest/v1/products?id=eq.${editingProduct.id}`, { method: "PATCH", headers, body: JSON.stringify({ name: editingProduct.name, price: parseInt(editingProduct.price), category: editingProduct.category, is_active: editingProduct.is_active }) });
    } else {
      await dbFetch(`${DB_URL}/rest/v1/products`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, name: editingProduct.name, price: parseInt(editingProduct.price), category: editingProduct.category, is_active: true, sort_order: products.length + 1 }) });
    }
    await fetchProducts();
    setEditingProduct(null);
  };

  const deleteProduct = async (id) => {
    await dbFetch(`${DB_URL}/rest/v1/products?id=eq.${id}`, { method: "DELETE", headers });
    await fetchProducts();
  };

  const saveSubMenu = async () => {
    if (!editingSubMenu?.name) {
      alert("サブメニュー名を入力してください");
      return;
    }
    try {
      let res;
      if (editingSubMenu.id) {
        res = await dbFetch(`${DB_URL}/rest/v1/sub_menus?id=eq.${editingSubMenu.id}`, { method: "PATCH", headers, body: JSON.stringify({ name: editingSubMenu.name, price: parseInt(editingSubMenu.price) || 0, is_active: editingSubMenu.is_active !== false }) });
      } else {
        const body = { store_id: String(currentStore.id), name: editingSubMenu.name, price: parseInt(editingSubMenu.price) || 0, is_active: true, sort_order: subMenus.length + 1 };
        console.log("[saveSubMenu] POST body:", body);
        res = await dbFetch(`${DB_URL}/rest/v1/sub_menus`, { method: "POST", headers, body: JSON.stringify(body) });
      }
      if (!res.ok) {
        const errText = await res.text();
        console.error("[saveSubMenu] エラー:", res.status, errText);
        alert(`保存失敗 (${res.status})\n${errText}\n\n※sub_menusテーブルが存在しない場合はSupabaseで作成してください`);
        return;
      }
      await fetchSubMenus();
      setEditingSubMenu(null);
    } catch (e) {
      console.error("[saveSubMenu] 例外:", e);
      alert(`保存中にエラーが発生しました\n${e.message}`);
    }
  };

  const deleteSubMenu = async (id) => {
    const res = await dbFetch(`${DB_URL}/rest/v1/sub_menus?id=eq.${id}`, { method: "DELETE", headers });
    if (!res.ok) {
      const errText = await res.text();
      alert(`削除失敗 (${res.status})\n${errText}`);
      return;
    }
    await fetchSubMenus();
  };

  // 院長の新料金：「新規のお客様か」の判定に要る情報を、会計画面を開くときに1回のリクエストでまとめて取る。
  // 登録日は画面が持っている顧客情報に入っていないので、ここで顧客の行から取る。
  // 失敗したら status "error" にし、既存のお客様の金額にする（ownerPriceFor）。
  const loadOwnerPriceCheck = async (booking) => {
    const req = ++ownerPriceReqRef.current;
    if (!booking?.customer_id) { setOwnerPriceCheck(null); return; }
    const base = { bookingId: booking.id, customerId: booking.customer_id };
    setOwnerPriceCheck({ ...base, status: "loading" });
    let result;
    try {
      const S = OWNER_NEW_PRICE_START;
      // 適用開始日より前の完了予約は1件あれば足りる。会計は売上計上日が前のもの・売上計上日の無いもの（created_at で見る）を取る
      const q = [
        "select=id,created_at,bookings(booking_date),payments(sales_date,created_at)",
        `id=eq.${booking.customer_id}`,
        "bookings.status=eq.completed", `bookings.booking_date=lt.${S}`, "bookings.limit=1",
        `payments.or=(sales_date.lt.${S},sales_date.is.null)`, "payments.order=sales_date.asc.nullslast", "payments.limit=20",
      ].join("&");
      const res = await dbFetch(`${DB_URL}/rest/v1/customers?${q}`, { headers, cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) throw new Error(`customers ${res.status} ${JSON.stringify(data)?.slice(0, 200)}`);
      if (data.length !== 1) throw new Error(`顧客が見つかりません（${data.length}件）`);
      result = ownerPriceCheckOf(data[0]);
      if (result.status !== "ok") throw new Error("顧客の情報の形が想定と違います");
    } catch (e) {
      console.error("[会計] 院長の新料金の判定に必要な情報を取得できませんでした（既存のお客様の金額にします）", e);
      result = { status: "error" };
    }
    if (req !== ownerPriceReqRef.current) return; // 別の会計を開き直した
    setOwnerPriceCheck({ ...base, ...result });
  };

  // 院長料金の判定に使う売上計上日。日付の欄が空のときは、savePayment が保存する日付と同じにする
  const ownerPriceSalesDate = checkoutSalesDate || checkoutBooking?.booking_date || jstToday();

  // 施術の行の金額を、院長料金の判定に合わせる（初回来院日が取れたとき・売上計上日を変えたとき・行が増えたとき）。
  // 当たらない行はメニューの価格（basePrice）に戻す。金額が変わらなければ何もしない
  useEffect(() => {
    const check = ownerPriceCheck && checkoutBooking && ownerPriceCheck.bookingId === checkoutBooking.id && ownerPriceCheck.customerId === checkoutBooking.customer_id ? ownerPriceCheck : null;
    setCheckoutItems(prev => {
      let changed = false;
      const next = prev.map(item => {
        if (item.type !== "course" || typeof item.basePrice !== "number") return item;
        const applied = ownerPriceFor(item, check, ownerPriceSalesDate);
        const price = applied ? applied.price : item.basePrice;
        const kind = applied ? applied.kind : null;
        if (item.price === price && (item.ownerPriceKind || null) === kind) return item;
        changed = true;
        return { ...item, price, ownerPriceKind: kind };
      });
      return changed ? next : prev;
    });
  }, [ownerPriceCheck, ownerPriceSalesDate, checkoutItems, checkoutBooking]);

  const startCheckout = (booking) => {
    const course = courseMenus.find(c => c.id === booking.course_id) || { name: booking.course_name, price: 0 };
    setCheckoutRetry(null);
    setCheckoutRevision(null);
    setCheckoutBooking(booking);
    loadOwnerPriceCheck(booking);
    // 売上計上日の既定値は予約日。予約日がなければ本日
    setCheckoutSalesDate(booking.booking_date || jstToday());
    setCheckoutDiscount(0);
    // 前のお客様の値引き理由を次の会計に持ち越さない
    setCheckoutDiscountReason("");
    setCheckoutPaymentMethods([{ method: "cash", amount: 0 }]);
    setCheckoutNote("");
    setCheckoutComplete(false);
    setCheckoutResult(null);
    setSelectedTicket(null);
    setCustomerTickets([]);
    setConnectedBooking(null);
    setIncludeConnectedBooking(false);
    if (booking.customer_id) fetchCustomerTickets(booking.customer_id);
    // 物販のみ予約は既存の payment_items を読み込んで商品名を復元する
    if (!booking.course_id && booking.course_name === "物販") {
      dbFetch(`${DB_URL}/rest/v1/payments?booking_id=eq.${booking.id}&order=created_at.desc&limit=1`, {
        headers
      }).then(r => r.json()).then(payData => {
        if (payData && payData[0]) {
          dbFetch(`${DB_URL}/rest/v1/payment_items?payment_id=eq.${payData[0].id}`, {
            headers
          }).then(r => r.json()).then(items => {
            setCheckoutItems(Array.isArray(items) && items.length > 0
              ? items.map(i => ({ type: i.item_type || "product", name: i.item_name, price: i.price, quantity: i.quantity }))
              : []
            );
          });
        } else {
          setCheckoutItems([]);
        }
      });
    } else {
      // 金額は一旦メニューの価格。担当が院長なら上の useEffect で院長料金に切り替える
      setCheckoutItems([courseCheckoutItem(course, booking)]);
    }
    if (booking.connected_booking_id && booking.status !== "completed") {
      dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${booking.connected_booking_id}&select=*,customers(name)`, {
        headers
      }).then(r => r.json()).then(data => {
        if (data && data[0] && data[0].status !== "completed") {
          setConnectedBooking(data[0]);
        }
      });
    }
  };

  const addProduct = (product) => {
    const existing = checkoutItems.find(i => i.id === product.id);
    if (existing) {
      setCheckoutItems(checkoutItems.map(i => i.id === product.id ? { ...i, quantity: i.quantity + 1 } : i));
    } else {
      setCheckoutItems([...checkoutItems, { id: product.id, type: "product", name: product.name, price: product.price, quantity: 1 }]);
    }
  };

  const addSubMenu = (subMenu) => {
    // 院長料金の行には指名料が含まれている（新規・既存とも）。自動では消さず、足そうとしたときに気づけるようにする
    if (isOwnerNominationFee(subMenu.name) && checkoutItems.some(i => i.ownerPriceKind)) {
      if (!window.confirm("院長の施術の金額に、指名料は含まれています。\nそれでも追加しますか？")) return;
    }
    const itemId = "sub_" + subMenu.id;
    const existing = checkoutItems.find(i => i.id === itemId);
    if (existing) {
      setCheckoutItems(checkoutItems.map(i => i.id === itemId ? { ...i, quantity: i.quantity + 1 } : i));
    } else {
      setCheckoutItems([...checkoutItems, { id: itemId, type: "submenu", name: subMenu.name, price: subMenu.price, quantity: 1 }]);
    }
  };

  const removeItem = (index) => setCheckoutItems(checkoutItems.filter((_, i) => i !== index));

  const updateQuantity = (index, qty) => {
    if (qty <= 0) { removeItem(index); return; }
    if (checkoutItems[index]?.carriedTicket && qty > checkoutItems[index].quantity) {
      alert("金券を追加で販売するときは、「販売して発行」を押してください。");
      return;
    }
    setCheckoutItems(checkoutItems.map((item, i) => i === index ? { ...item, quantity: qty } : item));
  };

  const subtotal = checkoutItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const total = Math.max(0, subtotal - checkoutDiscount);

  // ── 金券払い（枚数指定） ──────────────────────────────
  // customerTickets は fetchCustomerTickets で取得した「使える金券」（共有グループ分を含む・期限の近い順）
  // 会計の修正中：元の会計の金券払いを引き継いでいる間（carried）は、使った金券に触れない。
  // 金券払いを選び直すときは、元の会計で使った金券も「使える金券」の先頭に入れる（同じ枚数を選べば同じ金券のまま）。
  // 金券販売の行を消したときは、この会計で売った金券は取り消すので、使える金券から外す。
  const revisionKeepsTicketPay = !!checkoutRevision && checkoutPaymentMethods.some(p => p.carried);
  const revisionCancelsSale = !!checkoutRevision?.hadSoldLine && !checkoutItems.some(i => i.carriedTicket);
  const revisionNewGroups = checkoutItems.map(i => i.ticketGroupId).filter(Boolean);
  const revisionSoldTickets = (checkoutRevision?.soldTickets || []).filter(t => !revisionNewGroups.includes(t.purchase_group_id));
  const usableTickets = (() => {
    if (!checkoutRevision) return customerTickets;
    const own = revisionKeepsTicketPay ? [] : checkoutRevision.usedTickets;
    const ownIds = new Set(own.map(t => t.id));
    const soldIds = new Set(revisionCancelsSale ? revisionSoldTickets.map(t => t.id) : []);
    return [...own, ...customerTickets.filter(t => !ownIds.has(t.id))].filter(t => !soldIds.has(t.id));
  })();
  const heldPurchaseTickets = usableTickets.filter(t => t.ticket_type === "purchase");
  const heldPresentTickets = usableTickets.filter(t => t.ticket_type === "present");
  const ticketPayCounts = checkoutPaymentMethods
    .filter(p => p.method === "ticket")
    .reduce((s, p) => ({ purchase: s.purchase + (p.purchaseCount || 0), present: s.present + (p.presentCount || 0) }), { purchase: 0, present: 0 });
  // システム上の保有を超えた枚数 = 未登録の紙の金券とみなす分（ブロックはしない）
  const ticketOverCounts = {
    purchase: Math.max(0, ticketPayCounts.purchase - heldPurchaseTickets.length),
    present: Math.max(0, ticketPayCounts.present - heldPresentTickets.length),
  };

  // 金券払いの金額 = 実際に引き落とす金券の face_value（1枚の額面）の合計。
  // 引き落とし（savePayment）と同じく、支払い行の順に保有金券を期限の近い順から割り当てる。
  // 保有を超えた分（未登録の紙の金券）は額面が分からないため既定額面で数える。
  const sumTicketFaceValues = (held, from, n) => {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += held[from + k]?.face_value || GIFT_TICKET_DEFAULT_FACE_VALUE;
    return sum;
  };
  const resolvedPaymentMethods = (() => {
    const used = { purchase: 0, present: 0 };
    return checkoutPaymentMethods.map(p => {
      if (p.method !== "ticket" || p.carried) return p;
      const purchase = p.purchaseCount || 0;
      const present = p.presentCount || 0;
      const amount = sumTicketFaceValues(heldPurchaseTickets, used.purchase, purchase) + sumTicketFaceValues(heldPresentTickets, used.present, present);
      used.purchase += purchase;
      used.present += present;
      return { ...p, amount };
    });
  })();

  // 引き継いだ金券払いをやめて選び直す。元の会計で使った金券の枚数から始める
  const reselectCarriedTickets = () => {
    const used = checkoutRevision?.usedTickets || [];
    const face = used.reduce((sum, t) => sum + (t.face_value || GIFT_TICKET_DEFAULT_FACE_VALUE), 0);
    const paid = checkoutPaymentMethods.filter(p => p.carried).reduce((sum, p) => sum + p.amount, 0);
    if (!checkoutRevision?.ticketsKnown || face !== paid) {
      const why = !checkoutRevision?.ticketsKnown ? "同じ予約に会計が複数あるため、この会計で使った金券を特定できません。" : `元の金券払い${formatPrice(paid)}のうち、使った記録がある金券は${used.length}枚（${formatPrice(face)}）です。残りは紙の金券などです。`;
      if (!window.confirm(`${why}\n\n選び直して枚数を増やすと、お客様がいまお持ちの金券から引き落とします。\n\n金券払いを選び直しますか？`)) return;
    }
    const row = { method: "ticket", amount: 0, purchaseCount: used.filter(t => t.ticket_type === "purchase").length, presentCount: used.filter(t => t.ticket_type === "present").length };
    setCheckoutPaymentMethods(prev => {
      const first = prev.findIndex(p => p.carried);
      return prev.map((p, i) => i === first ? row : p).filter((p, i) => i === first || !p.carried);
    });
  };
  // 引き継いだ金券払いの行を消す（使った金券は、確定したときにお客様へ戻す）
  const removeCarriedTickets = () => {
    if (!window.confirm("金券払いをやめると、修正を確定したときに、この会計で使った金券はお客様の保有に戻ります。\n\nよろしいですか？")) return;
    setCheckoutPaymentMethods(prev => { const rest = prev.filter(p => !p.carried); return rest.length > 0 ? rest : [{ method: "cash", amount: 0 }]; });
  };

  const changePaymentMethodAt = (idx, method) => setCheckoutPaymentMethods(prev => prev.map((p, i) => {
    if (i !== idx) return p;
    // 金券は金額を直接入力させず、枚数から額面の合計を自動計算する（resolvedPaymentMethods）
    if (method === "ticket") return { method, amount: 0, purchaseCount: 0, presentCount: 0 };
    return { method, amount: p.method === "ticket" ? 0 : p.amount };
  }));

  const changeTicketCountAt = (idx, key, delta) => setCheckoutPaymentMethods(prev => prev.map((p, i) => {
    if (i !== idx) return p;
    return { ...p, [key]: Math.min(99, Math.max(0, (p[key] || 0) + delta)) };
  }));

  // 会計が成功したあとに、顧客番号がまだ無いお客様へ番号を付ける（受付時には付けない）。
  // storeId には会計（payments）の store_id を渡す。どの系列の番号になるかは DB の assign_customer_number が決める。
  // 会計はすでに確定しているので、何が起きても例外は外に出さず console.error にとどめる。
  const assignCustomerNumberAfterPayment = async (customerId, storeId, paymentId) => {
    const readCustomer = async () => {
      const res = await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${customerId}&select=id,customer_number`, { headers, cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data) || !data[0]) throw new Error(`顧客番号を確認できませんでした（${res.status}）`);
      return data[0];
    };
    try {
      // 画面が持っている番号は古いことがあるため、必ず読み直して判定する。
      // すでに番号がある・確認できないときは採番を呼ばない（番号が変わるのを防ぐ）。
      let customer = await readCustomer();
      if (!customerNumberOf(customer)) {
        const res = await dbFetch(`${DB_URL}/rest/v1/rpc/assign_customer_number`, {
          method: "POST", headers,
          body: JSON.stringify({ p_customer_id: customerId, p_store_id: storeId }),
        });
        if (!res.ok) throw new Error(`assign_customer_number ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
        customer = await readCustomer();
        if (!customerNumberOf(customer)) throw new Error("採番を呼びましたが、顧客番号が空のままです");
      }
      // 画面に出ている顧客情報へ反映する
      const customer_number = customer.customer_number;
      setCheckoutResult(prev => prev?.paymentId === paymentId ? { ...prev, customerNumber: customerNumberOf(customer) } : prev);
      setSelectedCustomer(prev => prev?.id === customerId ? { ...prev, customer_number } : prev);
      setCustomers(prev => prev.map(c => c.id === customerId ? { ...c, customer_number } : c));
      setBookings(prev => prev.map(b => b.customer_id === customerId && b.customers ? { ...b, customers: { ...b.customers, customer_number } } : b));
    } catch (e) {
      console.error("[顧客番号] 会計後の採番に失敗しました（会計は確定済みです）", { customer_id: customerId, store_id: storeId, payment_id: paymentId }, e);
    }
  };

  // 新しい会計は保存済みで、元の会計を消すところだけが残っているときは、画面を変えられないようにする（変えても保存されないため）
  const revisionLock = checkoutRevision?.newPaymentId ? { inert: "" } : {};

  // 修正を確定する前の確認。続けてよければ true
  const confirmRevision = () => {
    if (revisionCancelsSale) {
      // 売った金券で払った分を引き継いだまま、その販売だけを取り消すことはできない
      const soldIds = new Set(revisionSoldTickets.map(t => t.id));
      if (revisionKeepsTicketPay && checkoutRevision.usedTickets.some(t => soldIds.has(t.id))) {
        alert("この会計で売った金券を、同じ会計の支払いに使っています。\n\n金券の販売をやめるときは、金券払いの「選び直す」も押して、枚数を直してください。\n会計は変わっていません。");
        return false;
      }
      const elsewhere = revisionSoldTickets.filter(t => t.status === "used" && String(t.booking_id) !== String(checkoutBooking.id)).length;
      const cancels = revisionSoldTickets.filter(t => t.status !== "cancelled").length - elsewhere;
      const msg = revisionSoldTickets.length === 0
        ? "この会計で売った金券を特定できません。明細から販売の行だけを消し、金券はそのまま残します。金券管理の画面で枚数を確認してください。"
        : `この会計で売った金券のうち、${cancels}枚を取り消します。${elsewhere > 0 ? `\n${elsewhere}枚は、すでに別の会計で使われているため残ります。` : ""}`;
      if (!window.confirm(`金券の販売の行が消えています。\n\n${msg}\n\nこのまま確定しますか？`)) return false;
    }
    const paid = resolvedPaymentMethods.reduce((sum, p) => sum + (p.amount || 0), 0);
    if (paid !== total && !window.confirm(`支払いの内訳と合計が合っていません。\n\n合計：${formatPrice(total)}\n支払いの内訳：${formatPrice(paid)}\n\nこのまま確定しますか？`)) return false;
    return true;
  };

  // 会計の書き込み（通常の会計と修正で共通）。成功したら応答の行、失敗・通信エラーなら null を返す（例外は投げない）
  const paymentWrite = async (path, init) => {
    try {
      const res = await dbFetch(`${DB_URL}/rest/v1/${path}`, { headers, ...init });
      if (!res.ok) { console.error("[会計の保存]", init.method, path, res.status, await res.text().catch(() => "")); return null; }
      return await res.json().catch(() => []);
    } catch (e) { console.error("[会計の保存]", init.method, path, e); return null; }
  };
  // 会計1件を明細・支払い方法ごと消す。消し終えたら true（もともと無いときも true）
  const removePaymentRows = async (id) =>
    !!(await paymentWrite(`payment_items?payment_id=eq.${id}`, { method: "DELETE" }))
    && !!(await paymentWrite(`payment_methods?payment_id=eq.${id}`, { method: "DELETE" }))
    && !!(await paymentWrite(`payments?id=eq.${id}`, { method: "DELETE" }));
  // 何度送っても結果が同じ更新（PATCH）だけに使う。失敗したら少し待って、あと2回まで送り直す
  const paymentPatch = async (path, body) => {
    for (let i = 0; ; i++) {
      const rows = await paymentWrite(path, { method: "PATCH", body: JSON.stringify(body) });
      if (rows || i >= 2) return rows;
      await new Promise(done => setTimeout(done, 700 * (i + 1)));
    }
  };

  // 通常の会計の保存（会計・明細・支払い方法）。全部書けたら会計の id を返す。
  // 書けなかったときは作りかけを消し、知らせてから null を返す（金券・予約・ポイントにはまだ触れていない）。
  const createCheckoutPayment = async (discountReason) => {
    const booking = checkoutBooking;
    // 前回の失敗の片づけ。前回は消せていても、途切れた保存があとからDBに届いていることがあるので、必ずもう一度消す
    if (checkoutRetry && !(await removePaymentRows(checkoutRetry.id))) {
      alert(checkoutRetry.leftover
        ? "前回の保存で作りかけになった会計を、まだ消せていません。会計は確定していません。\n\nこの画面を閉じずに、通信状態を確認して、もう一度「会計を確定する」を押してください。"
        : "通信できないため、会計を保存できませんでした。会計は確定していません。\n\n通信状態を確認して、もう一度「会計を確定する」を押してください。");
      return null;
    }
    // この予約の会計がすでにあれば、新しく作らない（保存のあとで画面を閉じた・別の端末で会計した、など）
    const existing = await fetchJsonArray(`${DB_URL}/rest/v1/payments?booking_id=eq.${booking.id}&select=id,store_id,total,sales_date,created_at,payment_method&order=created_at.asc`, headers, "会計：保存済みの会計の確認");
    if (existing === null) {
      alert("この予約の会計がすでに保存されていないかを、確認できませんでした。会計は確定していません。\n\n通信状態を確認して、もう一度「会計を確定する」を押してください。");
      return null;
    }
    if (existing.length > 0) {
      const lines = existing.map(p => `・${formatPrice(p.total || 0)}（${String(p.payment_method || "").split(",").map(id => PAYMENT_METHODS.find(m => m.id === id)?.name || id).join("・")}）／売上計上日 ${paymentSalesDate(p) || "不明"}`);
      if (!window.confirm(`この予約の会計は、すでに保存されています。\n\n${lines.join("\n")}\n\n二重になるため、新しい会計は作りません。いま入力した内容も保存しません。\n\n「OK」を押すと、この予約を会計済みにします。そのあと、売上計上日の「会計済み」の一覧で「修正」を開き、明細・支払い方法・金券を確認してください（ポイントは動きません）。`)) return null;
      if (!(await paymentPatch(`bookings?id=eq.${booking.id}&status=neq.completed`, { status: "completed", completed_at: new Date().toISOString() }))) {
        alert("予約を会計済みにできませんでした。会計は保存済みのままで、二重にはなっていません。\n\n通信状態を確認して、もう一度お試しください。");
        return null;
      }
      setCheckoutRetry(null);
      setCheckoutBooking(null);
      fetchTodayBookings(checkoutListDate);
      fetchCompletedBookings(checkoutListDate);
      // 会計を保存したときに番号を付けられていないことがあるので、ここでも付ける（すでに番号がある方は変わらない）。店舗は保存済みの会計のもの
      if (booking.customer_id) assignCustomerNumberAfterPayment(booking.customer_id, existing[0].store_id || currentStore.id, existing[0].id);
      return null;
    }
    // id はこちらで決めて送る。保存はできたのに応答だけが途切れたときも、この id で片づけられるようにするため
    const id = checkoutRetry?.reuse ? checkoutRetry.id : crypto.randomUUID();
    const created = await paymentWrite("payments", { method: "POST", body: JSON.stringify({
      id, store_id: currentStore.id, customer_id: booking.customer_id || null, booking_id: booking.id,
      sales_date: checkoutSalesDate || booking.booking_date || jstToday(), subtotal, discount: checkoutDiscount, discount_reason: discountReason, total,
      payment_method: checkoutPaymentMethods.map(p => p.method).join(","), payment_status: "paid", notes: checkoutNote,
    }) });
    const saved = created?.[0]?.id === id;
    const methods = resolvedPaymentMethods.filter(pm => pm.amount > 0).map(pm => ({ payment_id: id, method: pm.method, amount: pm.amount }));
    const written = saved
      && !!(await paymentWrite("payment_items", { method: "POST", body: JSON.stringify(checkoutItems.map(i => ({ payment_id: id, item_type: i.type, item_name: i.name, price: i.price, quantity: i.quantity }))) }))
      && (methods.length === 0 || !!(await paymentWrite("payment_methods", { method: "POST", body: JSON.stringify(methods) })));
    if (written) { setCheckoutRetry(null); return id; }
    const cleaned = await removePaymentRows(id);
    // 会計の保存の応答が無かったときは、次も同じ id を使う。遅れて届いた分と新しい分が、両方残ることはない（id が重なるとDBが断る）。
    // 会計は保存できて明細で失敗したときは id を変える。遅れて届いた明細が、新しい会計に混ざらないようにするため
    setCheckoutRetry({ id, leftover: !cleaned, reuse: !saved });
    alert(cleaned
      ? "会計を保存できませんでした。会計は確定していません。\n\n通信状態を確認して、もう一度「会計を確定する」を押してください。"
      : "会計を保存できませんでした。\n\n⚠️ 作りかけの会計が残っている可能性があります。\nこの画面を閉じずに、通信状態を確認して、もう一度「会計を確定する」を押してください（作りかけを消してから保存し直します）。");
    return null;
  };

  // 修正の確定。新しい会計をすべて書き終えてから、元の会計を消す。
  // 途中で失敗したら、新しい方を消して元の会計を残す（会計が無くなる状態を作らない）。
  // 予約は会計済みのままなので、予約の状態・顧客番号・ポイント特典には触れない。
  const saveRevision = async (discountReason) => {
    const rev = checkoutRevision, old = rev.payment, booking = checkoutBooking;
    const url = `${DB_URL}/rest/v1`;
    const ok = paymentWrite, removePayment = removePaymentRows;

    let paymentId = rev.newPaymentId || null; // 前回、元の会計を消すところで止まったときは、続きから行う
    if (!paymentId) {
      const still = await fetchJsonArray(`${url}/payments?id=eq.${old.id}&select=id`, headers, "会計の修正：元の会計の確認");
      if (!still || still.length !== 1) {
        alert(still ? "元の会計が見つかりません。別の端末で取り消されたか、修正された可能性があります。\n何も変更していません。一覧を開き直してください。" : "元の会計を確認できませんでした。何も変更していません。\n通信状態を確認して、もう一度お試しください。");
        return;
      }
      // 前回の作りかけを消せていなければ、先に片づける。片づけられないうちは新しく作らない
      if (rev.leftoverPaymentId && !(await removePayment(rev.leftoverPaymentId))) {
        alert("前回の保存で作りかけになった会計を、まだ消せていません。元の会計はそのまま残っています。\n\nこの画面を閉じずに、通信状態を確認して、もう一度「修正を確定する」を押してください。");
        return;
      }
      // id はこちらで決めて送る。保存はできたのに応答だけが途切れたときも、この id で片づけられるようにするため
      const newId = crypto.randomUUID();
      const created = await ok("payments", { method: "POST", body: JSON.stringify({
        id: newId, store_id: old.store_id, customer_id: old.customer_id, booking_id: old.booking_id,
        sales_date: checkoutSalesDate || booking.booking_date || jstToday(), subtotal, discount: checkoutDiscount, discount_reason: discountReason, total,
        payment_method: checkoutPaymentMethods.map(p => p.method).join(","), payment_status: old.payment_status || "paid", notes: checkoutNote,
      }) });
      paymentId = newId;
      const methods = resolvedPaymentMethods.filter(pm => pm.amount > 0).map(pm => ({ payment_id: paymentId, method: pm.method, amount: pm.amount }));
      const written = created?.[0]?.id === newId
        && !!(await ok("payment_items", { method: "POST", body: JSON.stringify(checkoutItems.map(i => ({ payment_id: paymentId, item_type: i.type, item_name: i.name, price: i.price, quantity: i.quantity }))) }))
        && (methods.length === 0 || !!(await ok("payment_methods", { method: "POST", body: JSON.stringify(methods) })));
      if (!written) {
        const cleaned = await removePayment(newId);
        setCheckoutRevision({ ...rev, leftoverPaymentId: cleaned ? null : newId });
        alert(cleaned
          ? "修正を保存できませんでした。元の会計はそのまま残っています。\n\n通信状態を確認して、もう一度お試しください。"
          : "修正を保存できませんでした。元の会計はそのまま残っています。\n\n⚠️ 作りかけの会計が残り、二重に計上されている可能性があります。\nこの画面を閉じずに、通信状態を確認して、もう一度「修正を確定する」を押してください（作りかけを消してから保存し直します）。");
        return;
      }
    }
    if (!(await removePayment(old.id))) {
      setCheckoutRevision({ ...rev, newPaymentId: paymentId });
      alert("新しい会計は保存しましたが、元の会計を消せませんでした。いまは二重に計上されています。\n\nこの画面を閉じずに、通信状態を確認して、もう一度「修正を確定する」を押してください（続きから行います）。");
      return;
    }

    // ── 金券：変わった分だけ動かす ──
    const problems = [];
    const usedIds = new Set(rev.usedTickets.map(t => t.id));
    const targets = [...heldPurchaseTickets.slice(0, ticketPayCounts.purchase), ...heldPresentTickets.slice(0, ticketPayCounts.present)];
    const targetIds = new Set(targets.map(t => t.id));
    const release = revisionKeepsTicketPay ? [] : rev.usedTickets.filter(t => !targetIds.has(t.id)); // お客様へ戻す
    const use = targets.filter(t => !usedIds.has(t.id));                                              // 新しく引き落とす
    const releaseIds = new Set(release.map(t => t.id));
    const cancel = revisionCancelsSale ? revisionSoldTickets.filter(t => t.status === "active" || releaseIds.has(t.id)) : []; // 販売を取り消す
    const cancelIds = new Set(cancel.map(t => t.id));
    const inIds = (list) => `gift_tickets?id=in.(${list.map(t => t.id).join(",")})`;
    if (release.length + use.length + cancel.length > 0 || ticketOverCounts.purchase + ticketOverCounts.present > 0) {
      const before = await captureGiftTicketState(booking.customer_id);
      const back = release.filter(t => !cancelIds.has(t.id));
      if (back.length > 0 && !(await ok(inIds(back), { method: "PATCH", body: JSON.stringify({ status: "active", used_at: null, booking_id: null }) }))) problems.push(`使った金券${back.length}枚をお客様へ戻す`);
      // 開いたあとに別の会計で使われた金券まで消さない・引き落とさないよう、いまの状態も条件に入れる
      if (cancel.length > 0) {
        const gone = await ok(`${inIds(cancel)}&or=(status.eq.active,booking_id.eq.${booking.id})`, { method: "DELETE" });
        if (gone?.length !== cancel.length) problems.push(`売った金券${cancel.length}枚の取り消し（${gone?.length ?? 0}枚だけ完了）`);
      }
      if (use.length > 0) {
        const taken = await ok(`${inIds(use)}&status=eq.active`, { method: "PATCH", body: JSON.stringify({ status: "used", used_at: new Date().toISOString(), booking_id: booking.id }) });
        if (taken?.length !== use.length) problems.push(`金券${use.length}枚の引き落とし（${taken?.length ?? 0}枚だけ完了）`);
      }
      const after = await captureGiftTicketState(booking.customer_id);
      await logGiftTicketAction("payment_revise", booking.customer_id, before, {
        ...(after || {}),
        payment_revise: {
          old_payment_id: old.id, payment_id: paymentId, booking_id: booking.id, old_total: old.total, total,
          returned: back.length, cancelled: cancel.length, used: use.length,
          unregistered: { purchase: ticketOverCounts.purchase, present: ticketOverCounts.present }, problems,
        },
      });
      if (booking.customer_id) await fetchCustomerTickets(booking.customer_id);
    }
    // ── ポイント：対象かどうかが変わったときだけ動かす ──
    const hasPoint = isPointEligibleItems(checkoutItems);
    if (booking.customer_id && hasPoint !== rev.hadPoint) {
      const cust = await fetchJsonArray(`${url}/customers?id=eq.${booking.customer_id}&select=points`, headers, "会計の修正：ポイント");
      const points = cust?.[0] ? Math.max(0, (cust[0].points || 0) + (hasPoint ? 1 : -1)) : null;
      if (points === null || !(await ok(`customers?id=eq.${booking.customer_id}`, { method: "PATCH", body: JSON.stringify({ points }) }))) problems.push(hasPoint ? "ポイントを1つ足す" : "ポイントを1つ戻す");
      else if (hasPoint && points % 20 === 0) alert(`${points}Pになりました。修正では特典の金券を自動で発行しません。\n金券の履歴を確認し、未発行であれば手動で1枚プレゼントしてください。`);
    }
    if (problems.length > 0) alert(`⚠️ 会計の修正は保存しましたが、次の処理が終わっていません。\n\n・${problems.join("\n・")}\n\n金券管理・顧客の画面で確認して、手で直してください。`);
    setCheckoutResult({ paymentId, total, subtotal, discount: checkoutDiscount, discountReason, paymentMethod: checkoutPaymentMethods.map(p => p.method).join(","), customerName: booking.customers?.name || "お客様", items: checkoutItems });
    setCheckoutRevision(null);
    setCheckoutComplete(true);
    fetchTodayBookings(checkoutListDate);
    fetchCompletedBookings(checkoutListDate);
  };

  const savePayment = async () => {
    if (isSavingPayment) return;
    // 明細（payment_items）が0件の会計は確定させない（合計0円そのものは割引で起こり得るので止めない）
    if (checkoutItems.length === 0) {
      alert("施術やメニューが1つも選択されていません");
      return;
    }
    // 保有金券を読み込めていないときに金券払いで確定すると、実在する金券を「未登録の紙の金券」として扱ってしまうので止める
    if (customerTicketsLoadError && ticketPayCounts.purchase + ticketPayCounts.present > 0) {
      alert("金券の保有状況を読み込めませんでした。\nこのまま進めると、実際にお持ちの金券が減りません。\n画面を開き直してください。\n\n会計は確定していません。");
      return;
    }
    // 保有枚数を超える金券払いは、未登録の紙の金券の可能性があるため確認のうえ続行できるようにする
    if (ticketOverCounts.purchase + ticketOverCounts.present > 0) {
      const lines = [];
      if (ticketOverCounts.purchase > 0) lines.push(`購入金券：${ticketPayCounts.purchase}枚を指定／システム上の保有は${heldPurchaseTickets.length}枚です。`);
      if (ticketOverCounts.present > 0) lines.push(`プレゼント金券：${ticketPayCounts.present}枚を指定／システム上の保有は${heldPresentTickets.length}枚です。`);
      if (!window.confirm(`${lines.join("\n")}\n\n紙の金券ですか？\n\n続行すると、システム上の保有分のみ引き落とし、超過分は未登録の金券として記録します。`)) return;
    }
    // 修正で戻した金券の行は、取り消しで金券が削除されている。発行し直さずに確定すると、代金だけ残って金券が無くなる
    const unissued = checkoutItems.filter(i => i.needsTicketReissue);
    if (unissued.length > 0) {
      if (!window.confirm(`次の金券は、まだ発行し直していません。\n\n${unissued.map(i => `・${i.name}`).join("\n")}\n\n修正のときに金券は取り消されています。発行し直すときは「キャンセル」を押し、「販売して発行」を押してください（明細は増えません）。\n\nお客様の金券が残っている場合だけ、このまま確定してください。確定しますか？`)) return;
    }
    if (checkoutRevision && !confirmRevision()) return;
    // 値引きがないときは、理由の欄が画面から隠れているので、残っている文字を保存しない
    const discountReason = checkoutDiscount > 0 ? checkoutDiscountReason.trim() : "";
    // 理由のない値引きは、あとから何の値引きか分からなくなるため確認する（必須にはしない）
    if (CONFIRM_EMPTY_DISCOUNT_REASON && checkoutDiscount > 0 && !discountReason) {
      if (!window.confirm(`値引き${formatPrice(checkoutDiscount)}の理由が入力されていません。\n\n理由を入力する場合は「キャンセル」を押してください。\n（友人割引・スタンプ割引・ポイント利用 など）\n\n「OK」を押すと、理由なしのまま会計を確定します。`)) {
        checkoutDiscountReasonRef.current?.focus();
        return;
      }
    }
    setIsSavingPayment(true);
    try {
    // 金券販売の明細があるのに金券がそろっていない会計は確定させない（明細だけ残って金券が無い状態を作らない）。
    // 確認できなかった（通信エラー等）ときも確定させない。
    for (const item of checkoutItems.filter(i => i.ticketGroupId)) {
      let found = null;
      try {
        const res = await dbFetch(`${DB_URL}/rest/v1/gift_tickets?purchase_group_id=eq.${item.ticketGroupId}&select=id`, { headers });
        const data = res.ok ? await res.json() : null;
        if (Array.isArray(data)) found = data.length;
      } catch (e) {
        console.error("[gift_tickets] 販売した金券の確認に失敗:", e);
      }
      if (found !== item.ticketCount) {
        alert(found === null
          ? `⚠️ ${item.name}の金券を確認できませんでした。会計は確定していません。\n\n通信状態を確認して、もう一度「会計を確定する」を押してください。`
          : `⚠️ ${item.name}の金券が${item.ticketCount}枚中${found}枚しか見つかりません。会計は確定していません。\n\n金券の履歴でこのお客様の金券を確認・整理し、この明細を削除してから金券の販売をやり直してください。`);
        return;
      }
    }
    if (checkoutRevision) { await saveRevision(discountReason); return; }
    let paymentId = null;
    if (GUARD_DUPLICATE_PAYMENT && checkoutBooking) {
      paymentId = await createCheckoutPayment(discountReason);
      if (!paymentId) return;
    } else {
      const paymentRes = await dbFetch(`${DB_URL}/rest/v1/payments`, {
        method: "POST", headers,
        body: JSON.stringify({ store_id: currentStore.id, customer_id: checkoutBooking?.customer_id || null, booking_id: checkoutBooking?.id || null, sales_date: checkoutSalesDate || checkoutBooking?.booking_date || jstToday(), subtotal, discount: checkoutDiscount, discount_reason: discountReason, total, payment_method: checkoutPaymentMethods.map(p => p.method).join(","), payment_status: "paid", notes: checkoutNote }),
      });
      const paymentData = await paymentRes.json();
      paymentId = paymentData[0]?.id;
      if (paymentId) {
        for (const item of checkoutItems) {
          await dbFetch(`${DB_URL}/rest/v1/payment_items`, { method: "POST", headers, body: JSON.stringify({ payment_id: paymentId, item_type: item.type, item_name: item.name, price: item.price, quantity: item.quantity }) });
        }
        for (const pm of resolvedPaymentMethods) {
          if (pm.amount > 0) {
            await dbFetch(`${DB_URL}/rest/v1/payment_methods`, { method: "POST", headers, body: JSON.stringify({ payment_id: paymentId, method: pm.method, amount: pm.amount }) });
          }
        }
      }
    }
    // ここから先は会計が保存済み。途中で失敗しても止めず（止めて押し直すと会計が二重になる）、終わっていない処理を最後にまとめて知らせる
    const problems = [];
    // 金券払い：システム上の保有分のみ引き落とす（存在しない分は引けない）。
    // 引き落とした金券には booking_id を付けるので、会計取り消し時は従来どおり active に戻る。
    if (ticketPayCounts.purchase + ticketPayCounts.present > 0) {
      const ticketCustomerId = checkoutBooking?.customer_id || null;
      const targets = [
        ...heldPurchaseTickets.slice(0, ticketPayCounts.purchase),
        ...heldPresentTickets.slice(0, ticketPayCounts.present),
      ];
      let stateNow = ticketCustomerId ? await captureGiftTicketState(ticketCustomerId) : null;
      if (targets.length > 0) {
        const usedAt = new Date().toISOString();
        const beforeState = stateNow;
        let failed = 0;
        for (const t of targets) {
          if (!(await paymentPatch(`gift_tickets?id=eq.${t.id}`, { status: "used", used_at: usedAt, booking_id: checkoutBooking?.id || null }))) failed++;
        }
        if (failed > 0) problems.push(`金券${targets.length}枚の引き落とし（${failed}枚が終わっていない可能性）`);
        stateNow = await captureGiftTicketState(ticketCustomerId);
        await logGiftTicketAction("use", ticketCustomerId, beforeState, stateNow);
      }
      // 保有を超えた分（未登録の紙の金券）は引き落とさず、ログにだけ残す
      if (ticketOverCounts.purchase + ticketOverCounts.present > 0) {
        await logGiftTicketAction("use_unregistered", ticketCustomerId, stateNow, {
          ...(stateNow || {}),
          unregistered: {
            purchase: ticketOverCounts.purchase,
            present: ticketOverCounts.present,
            total: ticketOverCounts.purchase + ticketOverCounts.present,
          },
          requested: { purchase: ticketPayCounts.purchase, present: ticketPayCounts.present },
          booking_id: checkoutBooking?.id || null,
          payment_id: paymentId || null,
        });
      }
      if (ticketCustomerId) await fetchCustomerTickets(ticketCustomerId);
    }
    if (checkoutBooking) {
      const completed = { status: "completed", completed_at: new Date().toISOString() };
      if (!(await paymentPatch(`bookings?id=eq.${checkoutBooking.id}`, completed))) problems.push("予約を会計済みにする（一覧に「会計する」が残っていたら、もう一度押して確定してください。二重にはなりません）");
      if (includeConnectedBooking && connectedBooking) {
        if (!(await paymentPatch(`bookings?id=eq.${connectedBooking.id}`, completed))) problems.push(`合算した予約（${connectedBooking.course_name}）を会計済みにする`);
      }
      // ポイント加算（施術メニューが POINT_MIN_COURSE_PRICE 円を超える会計だけ。物販のみ・それ以下の施術では加算しない）
      if (checkoutBooking.customer_id && isPointEligibleItems(checkoutItems)) {
        const ptData = await fetchJsonArray(`${DB_URL}/rest/v1/customers?id=eq.${checkoutBooking.customer_id}&select=points`, headers, "会計：ポイント");
        // 読めなかったときは足さない（0から数え直してしまうため）。newPoints が null のときは特典の判定もしない
        let newPoints = ptData?.[0] ? (ptData[0].points || 0) + 1 : null;
        if (newPoints !== null && !(await paymentPatch(`customers?id=eq.${checkoutBooking.customer_id}`, { points: newPoints }))) newPoints = null;
        if (newPoints === null) problems.push("ポイントを1つ足す（20P達成の特典の金券も、必要なら手動で1枚プレゼントしてください）");
        // 20P到達ごとに特典の金券を1枚発行する（ポイントは累積のまま減らさない。20・40・60…で1枚ずつ）。
        // ポイント加算と特典発行はこの会計確定時だけで行う（受付ページでは加算しない）。
        // 特典の金券はこの会計（booking_id）に紐付ける。会計取り消しではポイントは1戻すが、特典の金券は残す。
        // 取り消しで20→19、再会計で再び20になっても、この会計（booking_id）の特典を一度でも発行していれば再発行しない。
        // 金券の状態（使用済み・取り消し）に関係なく、スタッフが削除した場合も発行ログで判定する。
        let rewardAlreadyIssued = null; // true / false / null（確認できなかった）
        if (newPoints && newPoints % 20 === 0) {
          try {
            const notesMark = encodeURIComponent(checkoutIssueNotes(POINT_REWARD_CHECKOUT_ACTION, checkoutBooking.id));
            const [byNotes, byBooking, byLog] = await Promise.all([
              dbFetch(`${DB_URL}/rest/v1/gift_tickets?notes=eq.${notesMark}&select=id&limit=1`, { headers }),
              dbFetch(`${DB_URL}/rest/v1/gift_tickets?booking_id=eq.${checkoutBooking.id}&checkout_action=eq.${POINT_REWARD_CHECKOUT_ACTION}&select=id&limit=1`, { headers }),
              dbFetch(`${DB_URL}/rest/v1/gift_ticket_logs?action=eq.point_reward&customer_id=eq.${checkoutBooking.customer_id}&after_state->>reward_booking_id=eq.${checkoutBooking.id}&select=id&limit=1`, { headers }),
            ]);
            if (!byNotes.ok || !byBooking.ok || !byLog.ok) throw new Error(`${byNotes.status}/${byBooking.status}/${byLog.status}`);
            const found = await Promise.all([byNotes.json(), byBooking.json(), byLog.json()]);
            rewardAlreadyIssued = found.some(rows => Array.isArray(rows) && rows.length > 0);
          } catch (e) {
            console.error("[ポイント特典] 発行済みか確認できませんでした", e);
          }
          if (rewardAlreadyIssued === null) {
            alert(`⚠️ ${newPoints}P達成の特典金券を、この会計ですでに発行済みか確認できませんでした（会計は確定済みです）。\n\n二重発行を防ぐため自動では発行していません。金券の履歴を確認し、未発行であれば金券を手動で1枚プレゼントしてください。`);
          }
        }
        if (newPoints && newPoints % 20 === 0 && rewardAlreadyIssued === false) {
          const ptToday = formatDate(new Date());
          const ptExpire = new Date();
          ptExpire.setFullYear(ptExpire.getFullYear() + 1);
          const beforeState = await captureGiftTicketState(checkoutBooking.customer_id);
          // 会計そのものはこの時点で確定済みなので、特典の発行に失敗しても会計は止めず、手動発行を促す
          const reward = await issueGiftTicketsAllOrNothing([{
            customer_id: checkoutBooking.customer_id,
            store_id: currentStore.id,
            ticket_type: "present",
            purchase_group_id: crypto.randomUUID(),
            ticket_name: `${POINT_REWARD_TICKET_FACE_VALUE}円券（ポイント20P達成特典）`,
            face_value: POINT_REWARD_TICKET_FACE_VALUE,
            issued_at: ptToday,
            expires_at: formatDate(ptExpire),
            status: "active",
            booking_id: checkoutBooking.id,
            checkout_action: POINT_REWARD_CHECKOUT_ACTION,
            notes: checkoutIssueNotes(POINT_REWARD_CHECKOUT_ACTION, checkoutBooking.id),
          }]);
          if (reward.ok) {
            // reward_booking_id：再会計で同じ会計の特典を再発行しないための印（金券を削除しても残る）
            const afterState = await captureGiftTicketState(checkoutBooking.customer_id);
            await logGiftTicketAction("point_reward", checkoutBooking.customer_id, beforeState, { ...(afterState || {}), reward_booking_id: checkoutBooking.id, points: newPoints });
          } else {
            alert(`⚠️ ${newPoints}P達成の特典金券を発行できませんでした（会計は確定済みです）。\n\nお手数ですが、金券を手動で1枚プレゼントしてください。${reward.cleanupFailed ? giftIssueCleanupNote(checkoutBooking.customers?.name) : ""}`);
          }
        }
      }
    }
    if (problems.length > 0) alert(`⚠️ 会計は保存しましたが、次の処理が終わっていません。\n\n・${problems.join("\n・")}\n\n金券管理・顧客の画面で確認して、手で直してください。会計をやり直す必要はありません。`);
    setCheckoutResult({ paymentId, total, subtotal, discount: checkoutDiscount, discountReason, paymentMethod: checkoutPaymentMethods.map(p => p.method).join(","), customerName: checkoutBooking?.customers?.name || "お客様", items: checkoutItems });
    setCheckoutComplete(true);
    fetchTodayBookings(checkoutListDate);
    fetchCompletedBookings(checkoutListDate);
    // 会計が登録できたときだけ顧客番号を付ける。店舗は上で登録した会計の store_id と同じもの。
    // 採番が遅い・失敗するときも会計の完了を待たせないよう、await しない（例外は関数の中で処理する）。
    if (paymentId && checkoutBooking?.customer_id) {
      assignCustomerNumberAfterPayment(checkoutBooking.customer_id, currentStore.id, paymentId);
    }
    } finally {
      setIsSavingPayment(false);
    }
  };

  // シフトの変更でシフト外になる予約を洗い出す（施術前の予約のみ）。
  // newShiftOf(date, staffId) は変更後のシフト（休みなら null）を返す。予約データ自体は変更しない。
  const findBookingsOutsideNewShifts = async (from, to, newShiftOf) => {
    const res = await dbFetch(`${DB_URL}/rest/v1/bookings?store_id=eq.${currentStore.id}&booking_date=gte.${from}&booking_date=lte.${to}&status=in.(confirmed,received,treatment_done)&select=id,booking_date,booking_time,staff_id,staff_name,course_name,customers(name)&order=booking_date.asc,booking_time.asc`, { headers });
    if (!res.ok) throw new Error(`予約の取得に失敗しました（${res.status}）`);
    const data = await res.json();
    return (Array.isArray(data) ? data : []).filter(b => {
      if (!b.staff_id || b.staff_id === "any") return false; // 指名なしはシフト判定の対象外
      const next = newShiftOf(b.booking_date, b.staff_id);
      return next !== undefined && !isWithinShift(next, b.booking_time);
    });
  };
  // シフト外になる予約があれば一覧を見せて確認する。保存してよければ true
  const confirmBookingsOutsideShift = (affected) => {
    if (affected.length === 0) return true;
    const lines = affected.slice(0, 20).map(b => `・${b.booking_date} ${b.booking_time} ${b.customers?.name || "予約"}様（担当：${b.staff_name || b.staff_id}）${b.course_name || ""}`);
    if (affected.length > 20) lines.push(`ほか${affected.length - 20}件`);
    return window.confirm(`この変更で${affected.length}件の予約がシフト外になります。\n\n${lines.join("\n")}\n\n予約はそのまま残ります（自動でキャンセル・移動はされません）。\nこのまま保存しますか？`);
  };

  const saveShift = async (staffId, date, startTime, endTime, type) => {
    if (isSavingShift) return;
    setIsSavingShift(true);
    try {
      const existing = monthShifts.find(s => s.staff_id === staffId && s.work_date === date);
      const existingClosed = monthShifts.find(s => s.staff_id === "closed" && s.work_date === date);
      // 短縮・休み・休院でシフト外になる予約があれば、保存前に確認する（undefined はその予約に影響しない変更）
      if ((type === "休み" && existing) || (type === "休院" && !existingClosed) || type === "出勤") {
        let affected;
        try {
          affected = await findBookingsOutsideNewShifts(date, date, (d, sid) =>
            type === "休院" ? null
            : sid !== staffId ? undefined
            : type === "休み" ? null
            : { start_time: startTime, end_time: endTime });
        } catch (e) {
          // 確認できないまま保存すると気づけないため、保存しない
          console.error("シフト外になる予約の確認に失敗しました", e);
          alert("予約の確認に失敗したため、シフトを保存しませんでした。通信状態をご確認のうえ、もう一度お試しください。");
          return;
        }
        if (!confirmBookingsOutsideShift(affected)) return;
      }
      if (type === "休み") {
        await dbFetch(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&staff_id=eq.${staffId}&work_date=eq.${date}`, { method: "DELETE", headers });
      } else if (type === "休院") {
        if (!existingClosed) {
          const res = await dbFetch(`${DB_URL}/rest/v1/shifts`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, staff_id: "closed", work_date: date, start_time: "00:00", end_time: "00:00" }) });
          // UNIQUE制約で競合した場合などは画面を壊さずログのみ
          if (!res.ok) console.error("シフト登録に失敗しました", res.status, await res.text().catch(() => ""));
        }
      } else if (type === "休院解除") {
        if (existingClosed) await dbFetch(`${DB_URL}/rest/v1/shifts?id=eq.${existingClosed.id}`, { method: "DELETE", headers });
      } else {
        await dbFetch(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&staff_id=eq.${staffId}&work_date=eq.${date}`, { method: "DELETE", headers });
        const res = await dbFetch(`${DB_URL}/rest/v1/shifts`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, staff_id: staffId, work_date: date, start_time: startTime, end_time: endTime }) });
        // UNIQUE制約で競合した場合などは画面を壊さずログのみ
        if (!res.ok) console.error("シフト登録に失敗しました", res.status, await res.text().catch(() => ""));
      }
      await fetchMonthShifts();
    } finally {
      setIsSavingShift(false);
    }
  };

  const savePlan = async () => {
    if (!newPlanName.trim()) return;
    const planData = editingPlan?.plan_data || {};
    if (editingPlan?.id) {
      await dbFetch(`${DB_URL}/rest/v1/shift_plans?id=eq.${editingPlan.id}`, { method: "PATCH", headers, body: JSON.stringify({ plan_name: newPlanName, plan_data: planData }) });
    } else {
      await dbFetch(`${DB_URL}/rest/v1/shift_plans`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, plan_name: newPlanName, plan_data: planData }) });
    }
    await fetchShiftPlans();
    setEditingPlan(null);
    setNewPlanName("");
  };

  const deletePlan = async (id) => {
    await dbFetch(`${DB_URL}/rest/v1/shift_plans?id=eq.${id}`, { method: "DELETE", headers });
    await fetchShiftPlans();
  };

  const applyPlan = async (plan, startDate, endDate) => {
    if (isApplyingPlan) return;
    setIsApplyingPlan(true);
    try {
      const start = new Date(startDate + "T00:00:00");
      const end = new Date(endDate + "T00:00:00");
      const planData = plan.plan_data || {};
      // 上書きでシフト外になる予約があれば、適用前に確認する（プランで出勤にしていない曜日は変更しない）
      let affected;
      try {
        affected = await findBookingsOutsideNewShifts(startDate, endDate, (date, sid) => {
          const dayData = planData[sid]?.[new Date(date + "T00:00:00").getDay()];
          return dayData?.enabled ? { start_time: dayData.start || "10:00", end_time: dayData.end || "19:30" } : undefined;
        });
      } catch (e) {
        console.error("シフト外になる予約の確認に失敗しました", e);
        alert("予約の確認に失敗したため、プランを適用しませんでした。通信状態をご確認のうえ、もう一度お試しください。");
        return;
      }
      if (!confirmBookingsOutsideShift(affected)) return;
      const d = new Date(start);
      while (d <= end) {
        const dayOfWeek = d.getDay();
        const dateStr = formatDate(d);
        for (const staffId of Object.keys(planData)) {
          const dayData = planData[staffId]?.[dayOfWeek];
          if (!dayData?.enabled) continue;
          // 万一二重実行されても重複が残らないよう、既存レコードを削除してからINSERT（saveShiftと同じ方式）
          await dbFetch(`${DB_URL}/rest/v1/shifts?store_id=eq.${currentStore.id}&staff_id=eq.${staffId}&work_date=eq.${dateStr}`, { method: "DELETE", headers });
          await dbFetch(`${DB_URL}/rest/v1/shifts`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, staff_id: staffId, work_date: dateStr, start_time: dayData.start || "10:00", end_time: dayData.end || "19:30" }) });
        }
        d.setDate(d.getDate() + 1);
      }
      setApplyPlanModal(null);
      await fetchMonthShifts();
    } finally {
      setIsApplyingPlan(false);
    }
  };

  const updatePlanData = (staffId, dayOfWeek, field, value) => {
    const current = editingPlan?.plan_data || {};
    const staffData = current[staffId] || {};
    const dayData = staffData[dayOfWeek] || {};
    setEditingPlan({ ...editingPlan, plan_data: { ...current, [staffId]: { ...staffData, [dayOfWeek]: { ...dayData, [field]: value } } } });
  };

  const getShiftForCell = (staffId, date) => monthShifts.find(s => s.staff_id === staffId && s.work_date === date);
  const isClosedDay = (date) => monthShifts.some(s => s.staff_id === "closed" && s.work_date === date);

  const getDaysInMonth = (month) => {
    const year = month.getFullYear();
    const m = month.getMonth();
    const firstDay = new Date(year, m, 1).getDay();
    const daysInMonth = new Date(year, m + 1, 0).getDate();
    const days = [];
    for (let i = 0; i < firstDay; i++) days.push(null);
    for (let i = 1; i <= daysInMonth; i++) days.push(new Date(year, m, i));
    return days;
  };

  const toggleExtension = async (type) => {
    const d = formatDate(selectedDate);
    const ext = extensions[0];
    if (ext) {
      await dbFetch(`${DB_URL}/rest/v1/time_extensions?id=eq.${ext.id}`, { method: "PATCH", headers, body: JSON.stringify({ [type]: !ext[type] }) });
    } else {
      await dbFetch(`${DB_URL}/rest/v1/time_extensions`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, extension_date: d, [type]: true }) });
    }
    fetchExtensions(selectedDate);
  };

  const updateBookingStatus = async (id, status) => {
    const now = new Date().toISOString();
    const timestampField = {
      confirmed: "confirmed_at",
      received: "received_at",
      treatment_done: "treatment_done_at",
      cancelled: "cancelled_at",
      completed: "completed_at",
    }[status];
    const updateData = { status };
    if (timestampField) updateData[timestampField] = now;
    await dbFetch(`${DB_URL}/rest/v1/bookings?id=eq.${id}`, { method: "PATCH", headers, body: JSON.stringify(updateData) });
    fetchMonthCalendarData(currentMonth);

    // 顧客番号は受付では付けない（会計の確定時に付ける。assignCustomerNumberAfterPayment）
    // キャンセル時にマイページ通知
    if (status === "cancelled") {
      const booking = bookings.find(b => b.id === id);
      if (booking?.customer_id) {
        await notifyCustomerOfBooking({
          customerId: booking.customer_id,
          storeId: currentStore.id,
          title: "予約キャンセルのお知らせ",
          body: booking.booking_date + " " + booking.booking_time + " " + (booking.course_name || "") + "のご予約をキャンセルしました。",
        });
      }
    }
    fetchBookings(selectedDate);
    if (selectedBooking?.id === id) setSelectedBooking({ ...selectedBooking, status });
  };

  const statusLabel = (s) => ({ confirmed: "確認済", received: "受付", treatment_done: "施術終了", cancelled: "キャンセル", completed: "会計済", pending: "未確認" }[s] || s);
  const statusColor = (s) => ({ confirmed: "#5a9e7a", received: "#7090e0", treatment_done: "#e0a040", cancelled: "#e07070", completed: "#aaa", pending: "#ccc" }[s] || "#aaa");

  const getTimeSlots = () => {
    const ext = extensions[0] || {};
    const slots = [];
    if (ext.morning_0900) slots.push("09:00");
    if (ext.morning_0930) slots.push("09:30");
    slots.push(...BASE_SLOTS);
    if (ext.evening_2000) slots.push("20:00");
    if (ext.evening_2030) slots.push("20:30");
    return slots;
  };

  const isSlotExtended = (time) => {
    const ext = extensions[0] || {};
    if (time === "09:00") return ext.morning_0900 || false;
    if (time === "09:30") return ext.morning_0930 || false;
    if (time === "20:00") return ext.evening_2000 || false;
    if (time === "20:30") return ext.evening_2030 || false;
    return false;
  };

  const toggleSlot = async (time) => {
    const d = formatDate(selectedDate);
    const ext = extensions[0];
    const fieldMap = { "09:00": "morning_0900", "09:30": "morning_0930", "20:00": "evening_2000", "20:30": "evening_2030" };
    const field = fieldMap[time];
    const currentVal = ext?.[field] || false;
    if (ext) {
      await dbFetch(`${DB_URL}/rest/v1/time_extensions?id=eq.${ext.id}`, { method: "PATCH", headers, body: JSON.stringify({ [field]: !currentVal }) });
    } else {
      await dbFetch(`${DB_URL}/rest/v1/time_extensions`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, extension_date: d, [field]: true }) });
    }
    fetchExtensions(selectedDate);
  };

  const isSlotBreakReleased = (time) => {
    const ext = extensions[0] || {};
    if (time === "13:30") return ext.break_released_1330 || false;
    if (time === "14:00") return ext.break_released_1400 || false;
    if (time === "14:30") return ext.break_released_1430 || false;
    return false;
  };

  const toggleBreakSlot = async (time) => {
    const d = formatDate(selectedDate);
    const ext = extensions[0];
    const field = time === "13:30" ? "break_released_1330" : time === "14:00" ? "break_released_1400" : "break_released_1430";
    const currentVal = ext?.[field] || false;
    // 閉じようとしている場合、予約があればブロック
    if (currentVal) {
      const hasBooking = bookings.some(b => b.booking_time === time && b.status !== "cancelled");
      if (hasBooking) {
        alert(`${time}に予約が入っているため、閉じることができません。`);
        return;
      }
    }
    if (ext) {
      await dbFetch(`${DB_URL}/rest/v1/time_extensions?id=eq.${ext.id}`, { method: "PATCH", headers, body: JSON.stringify({ [field]: !currentVal }) });
    } else {
      await dbFetch(`${DB_URL}/rest/v1/time_extensions`, { method: "POST", headers, body: JSON.stringify({ store_id: currentStore.id, extension_date: d, [field]: true }) });
    }
    fetchExtensions(selectedDate);
  };

  const getBookingForCell = (staffId, time) => bookings.find(b => b.staff_id === staffId && b.booking_time === time && b.status !== "cancelled");
  const isBlocked = (staffId, time) => blocks.some(b => (b.staff_id === staffId || b.staff_id === "all") && (b.block_time === time || b.block_time === time + ":00"));
  const getBlock = (staffId, time) => blocks.find(b => (b.staff_id === staffId || b.staff_id === "all") && (b.block_time === time || b.block_time === time + ":00"));
  const isOnShift = (staffId) => { if (shifts.length === 0) return false; return shifts.some(s => s.staff_id === staffId); };
  // その時刻がシフトの受付時間内か（start_time〜end_time。end_time は最終受付時刻）。空き枠「＋」・ドロップ先・シフト外の警告に使う。
  // 拡張枠（9:00・9:30・20:00・20:30 の「追加」）はその日だけ開ける枠なので、出勤しているスタッフなら時間外でも受付時間内とみなす
  const isExtOpen = (time) => ["09:00","09:30","20:00","20:30"].includes(time) && isSlotExtended(time);
  const isOnShiftAt = (staffId, time) => shifts.some(s => s.staff_id === staffId && (isWithinShift(s, time) || isExtOpen(time)));
  const shiftLabel = (list, staffId) => { const sh = list.find(s => s.staff_id === staffId); return sh && (sh.start_time || sh.end_time) ? `${hhmm(sh.start_time)}〜${hhmm(sh.end_time)}` : ""; };
  const staffList = staffMembers.filter(s => s.is_active);

  // サブ院用のセル判定
  const getSubBookingForCell = (staffId, time) => subBookings.find(b => b.staff_id === staffId && b.booking_time === time && b.status !== "cancelled");
  const isSubBlocked = (staffId, time) => subBlocks.some(b => (b.staff_id === staffId || b.staff_id === "all") && (b.block_time === time || b.block_time === time + ":00"));
  const getSubBlock = (staffId, time) => subBlocks.find(b => (b.staff_id === staffId || b.staff_id === "all") && (b.block_time === time || b.block_time === time + ":00"));
  const isSubOnShift = (staffId) => { if (subShifts.length === 0) return false; return subShifts.some(s => s.staff_id === staffId); };
  const isSubOnShiftAt = (staffId, time) => subShifts.some(s => s.staff_id === staffId && (isWithinShift(s, time) || isExtOpen(time)));
  const subStaffList = subStaffMembers.filter(s => s.is_active);

  // 予約の所要時間（30分単位の列数）。カレンダーの colSpan と、表示できていない予約の洗い出しで共通
  const bookingSpan = (booking) => Math.max(1, Math.round((parseInt((booking.course_duration || booking.course_name?.match(/(\d+)分/)?.[1] || "30")) || 30) / 30));
  // カレンダーの枠に載らない予約（スタッフが非在籍・時刻の列がない・前の予約の枠と重なっている等）。
  // シフトの有無に関係なく予約は必ず見えるようにするため、枠に出せないものは一覧で別に出す。
  const unplacedBookings = (list, staffs) => {
    const shown = new Set();
    for (const s of staffs) {
      let skipUntil = -1;
      timeSlots.forEach((time, idx) => {
        if (idx < skipUntil) return;
        const b = list.find(x => x.staff_id === s.id && x.booking_time === time && x.status !== "cancelled");
        if (b) { shown.add(b.id); skipUntil = idx + bookingSpan(b); }
      });
    }
    // 物販のみ（担当なし・登録時に会計済み）は予約ではないので除く
    return list.filter(b => b.status !== "cancelled" && !shown.has(b.id) && !(!b.staff_id && b.course_name === "物販"));
  };
  // シフト外の予約を目立たせる枠線（シフト削除・短縮の前に入った予約に気づけるように）
  const OUTSIDE_SHIFT_STYLE = { outline: "3px solid #d32f2f", outlineOffset: -3 };
  const OutsideShiftTag = () => <div style={{ background: "#d32f2f", color: "white", borderRadius: 4, padding: "0 4px", fontSize: 9, fontWeight: 700, marginTop: 2 }}>⚠シフト外</div>;

  const ShiftPopover = ({ staffId, staffName, date, shift, closed }) => {
    const [startTime, setStartTime] = useState(shift?.start_time?.slice(0,5) || "10:00");
    const [endTime, setEndTime] = useState(shift?.end_time?.slice(0,5) || "19:30");
    const [showTime, setShowTime] = useState(!!shift);
    return (
      <div ref={popoverRef} style={{ position: "absolute", zIndex: 100, background: "white", borderRadius: 14, boxShadow: "0 8px 32px rgba(0,0,0,0.15)", padding: 16, minWidth: 220, position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 200 }} onClick={e => e.stopPropagation()}>
        <div style={{ fontSize: 12, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>{staffName} / {date}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <button onClick={() => setShowTime(true)} style={{ padding: "8px 12px", borderRadius: 8, border: `2px solid ${showTime ? "#5a9e7a" : "#e8ddd0"}`, background: showTime ? "#eaf5ec" : "white", color: showTime ? "#3a5a3a" : "#888", fontSize: 13, fontWeight: 600, cursor: "pointer", textAlign: "left" }}>〇 出勤</button>
          {showTime && (
            <>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} style={{ flex: 1, padding: "6px 8px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 12 }} />
                <span style={{ color: "#aaa", fontSize: 12 }}>〜</span>
                <input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} style={{ flex: 1, padding: "6px 8px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 12 }} />
              </div>
              <button disabled={isSavingShift} onClick={async () => { await saveShift(staffId, date, startTime, endTime, "出勤"); setPopover(null); }} style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: isSavingShift ? "not-allowed" : "pointer", opacity: isSavingShift ? 0.5 : 1 }}>保存</button>
            </>
          )}
          <button disabled={isSavingShift} onClick={async () => { await saveShift(staffId, date, "", "", "休み"); setPopover(null); }} style={{ padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 13, fontWeight: 600, cursor: isSavingShift ? "not-allowed" : "pointer", opacity: isSavingShift ? 0.5 : 1, textAlign: "left" }}>　 休み</button>
        </div>
      </div>
    );
  };

  const ClosedPopover = ({ date, closed }) => (
    <div ref={popoverRef} style={{ position: "absolute", zIndex: 100, background: "white", borderRadius: 14, boxShadow: "0 8px 32px rgba(0,0,0,0.15)", padding: 16, minWidth: 180, top: "100%", left: 0 }} onClick={e => e.stopPropagation()}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>休院日設定 / {date}</div>
      {closed ? (
        <button disabled={isSavingShift} onClick={async () => { await saveShift("closed", date, "", "", "休院解除"); setPopover(null); }} style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "2px solid #e07070", background: "white", color: "#e07070", fontSize: 13, fontWeight: 600, cursor: isSavingShift ? "not-allowed" : "pointer", opacity: isSavingShift ? 0.5 : 1 }}>休院を解除する</button>
      ) : (
        <button disabled={isSavingShift} onClick={async () => { await saveShift("closed", date, "", "", "休院"); setPopover(null); }} style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "2px solid #e0a040", background: "#fdf5f0", color: "#e0a040", fontSize: 13, fontWeight: 600, cursor: isSavingShift ? "not-allowed" : "pointer", opacity: isSavingShift ? 0.5 : 1 }}>ー 休院日に設定する</button>
      )}
    </div>
  );

  if (!loggedIn) {
    return (
      <div style={{ minHeight: "100vh", background: "linear-gradient(135deg, #fdf9f4 0%, #f5ede0 50%, #edf5f0 100%)", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'Noto Sans JP', sans-serif" }}>
        <div style={{ background: "white", borderRadius: 20, padding: 40, width: 360, boxShadow: "0 8px 40px rgba(0,0,0,0.1)" }}>
          <div style={{ textAlign: "center", marginBottom: 32 }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>🌿</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: "#3a5a3a" }}>管理画面</div>
            <div style={{ fontSize: 12, color: "#aaa", marginTop: 4 }}>整体院 癒楽里</div>
          </div>
          <div style={{ marginBottom: 16 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>店舗</label>
            <select value={selectedStore} onChange={e => setSelectedStore(e.target.value)} style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: "#3a5a3a", background: "white", boxSizing: "border-box" }}>
              {STORES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 24 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>パスワード</label>
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} onKeyDown={e => e.key === "Enter" && handleLogin()} placeholder="パスワードを入力" style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: "#3a5a3a", background: "white", boxSizing: "border-box", outline: "none" }} />
          </div>
          {error && <div style={{ color: "#e07070", fontSize: 13, marginBottom: 16, textAlign: "center" }}>{error}</div>}
          <button onClick={handleLogin} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>ログイン</button>
        </div>
      </div>
    );
  }

  const timeSlots = getTimeSlots();
  const ext = extensions[0] || {};

  return (
    <div style={{ minHeight: "100vh", background: "#f5f5f5", fontFamily: "'Noto Sans JP', sans-serif" }}>

      {reloginOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 380 }}>
            <div style={{ fontSize: 17, fontWeight: 700, color: "#3a5a3a", marginBottom: 8 }}>もう一度ログインしてください</div>
            <div style={{ fontSize: 13, color: "#666", marginBottom: 16, lineHeight: 1.6 }}>ログインの有効期限（12時間）が切れました。直前の操作は保存されていないことがあります。ログイン後に確認してください。</div>
            <input type="password" autoFocus value={reloginPassword} onChange={e => setReloginPassword(e.target.value)} onKeyDown={e => e.key === "Enter" && handleRelogin()} placeholder={`${currentStore?.name || ""}のパスワード`} style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", marginBottom: 12 }} />
            {reloginError && <div style={{ color: "#e07070", fontSize: 13, marginBottom: 12, textAlign: "center" }}>{reloginError}</div>}
            <button onClick={handleRelogin} style={{ width: "100%", padding: 14, borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>ログイン</button>
          </div>
        </div>
      )}

      {directBookingModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => { setDirectBookingModal(null); setDirectBookingMode("normal"); setDirectBookingProducts([{ name: "", price: "", quantity: 1 }]); setDirectBookingPayMethod("cash"); }}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 480, maxHeight: "90vh", overflow: "auto", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>📝 直接予約入力</div>
              <button onClick={() => { setDirectBookingModal(null); setDirectBookingMode("normal"); setDirectBookingProducts([{ name: "", price: "", quantity: 1 }]); setDirectBookingPayMethod("cash"); }} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            {/* タブ切替 */}
            <div style={{ display: "flex", background: "#f0ebe4", borderRadius: 12, padding: 4, marginBottom: 20, gap: 4 }}>
              {[{ key: "normal", label: "通常予約" }, { key: "product", label: "物販のみ" }].map(tab => (
                <button key={tab.key} onClick={() => setDirectBookingMode(tab.key)} style={{ flex: 1, padding: "10px", borderRadius: 10, border: "none", background: directBookingMode === tab.key ? "white" : "transparent", color: directBookingMode === tab.key ? "#3a5a3a" : "#999", fontSize: 14, fontWeight: 700, cursor: "pointer", boxShadow: directBookingMode === tab.key ? "0 2px 8px rgba(0,0,0,0.1)" : "none" }}>{tab.label}</button>
              ))}
            </div>
            <div style={{ background: "#f9f6f2", borderRadius: 12, padding: "10px 16px", marginBottom: 12, fontSize: 13, color: "#7a9a7a" }}>
              📅 {directBookingModal.date.getMonth()+1}月{directBookingModal.date.getDate()}日　⏰ {directBookingModal.time}　👤 {(staffMembers.find(s => s.id === directBookingModal.staffId) || subStaffMembers.find(s => s.id === directBookingModal.staffId))?.name}
            </div>
            {/* 予約を入れる院の選択 */}
            <div style={{ marginBottom: 20 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>予約を入れる院</label>
              <div style={{ display: "flex", gap: 8 }}>
                {STORES.map(st => (
                  <button key={st.id} onClick={() => { setDirectBookingStore(st.id); setDirectBookingForm(f => ({ ...f, staff_id: st.id === directBookingModal.storeId ? directBookingModal.staffId : "" })); }}
                    style={{ flex: 1, padding: "10px", borderRadius: 10, border: `2px solid ${directBookingStore === st.id ? "#5a9e7a" : "#e8ddd0"}`, background: directBookingStore === st.id ? "#eaf5ec" : "white", color: directBookingStore === st.id ? "#3a5a3a" : "#888", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                    {st.name}に入れる{st.id === currentStore.id ? "" : "（サブ院）"}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {/* 共通：顧客検索 */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>顧客番号または氏名で検索</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input type="text" value={customerSearchQuery} onChange={e => setCustomerSearchQuery(e.target.value)} onKeyDown={e => e.key === "Enter" && searchCustomerByNumber(customerSearchQuery)} placeholder="例：1001 または 田中" style={{ flex: 1, padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                  <button onClick={() => searchCustomerByNumber(customerSearchQuery)} style={{ padding: "10px 16px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>検索</button>
                </div>
                {customerSearchResults.length > 1 && (
                  <div style={{ marginTop: 8, background: "white", borderRadius: 10, border: "2px solid #e8ddd0", overflow: "hidden" }}>
                    {customerSearchResults.map(c => (
                      <div key={c.id} onClick={() => { setCustomerSearchResult(c); setDirectBookingForm(f => ({ ...f, customer_id: c.id, customer_name: c.name, customer_kana: c.kana || "", tel: c.tel || "" })); setCustomerSearchResults([]); }}
                        style={{ padding: "10px 14px", borderBottom: "1px solid #f0e8d8", fontSize: 13, color: "#3a5a3a", cursor: "pointer" }}>
                        {c.name}（{c.kana}）{c.tel}
                      </div>
                    ))}
                  </div>
                )}
                {customerSearchResults.length === 1 && customerSearchResult && <div style={{ marginTop: 8, padding: "10px 14px", background: "#eaf5ec", borderRadius: 10, fontSize: 13, color: "#3a5a3a" }}>✓ {customerSearchResult.name}（{customerSearchResult.kana}）{customerSearchResult.tel}</div>}
                {customerSearchError && <div style={{ marginTop: 8 }}><LoadErrorBand>顧客を検索できませんでした。もう一度お試しください</LoadErrorBand></div>}
                {customerSearchQuery && !customerSearchResult && !customerSearchError && <div style={{ marginTop: 8, fontSize: 12, color: "#e0a040" }}>該当なし → 下に手入力すると新規顧客として登録されます</div>}
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>お名前 <span style={{ color: "#e07070" }}>*</span></label>
                <input value={directBookingForm.customer_name || ""} onChange={e => setDirectBookingForm(f => ({ ...f, customer_name: e.target.value }))} placeholder="山田 花子" style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>フリガナ <span style={{ color: "#e07070", fontWeight: 400 }}>（新規の方は必須）</span></label>
                <input value={directBookingForm.customer_kana || ""} onChange={e => setDirectBookingForm(f => ({ ...f, customer_kana: e.target.value }))} placeholder="ヤマダ ハナコ" style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>電話番号 <span style={{ color: "#e07070", fontWeight: 400 }}>（新規の方は必須）</span></label>
                <input value={directBookingForm.tel || ""} onChange={e => setDirectBookingForm(f => ({ ...f, tel: e.target.value.replace(/[^0-9-]/g, "") }))} placeholder="090-1234-5678" inputMode="tel" style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
              </div>
              {/* 通常予約のみ: 担当スタッフ選択（院切替に対応） */}
              {directBookingMode === "normal" && (
                <div>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>担当スタッフ <span style={{ color: "#e07070" }}>*</span></label>
                  <select value={directBookingForm.staff_id || ""} onChange={e => setDirectBookingForm(f => ({ ...f, staff_id: e.target.value }))} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white" }}>
                    <option value="">選択してください</option>
                    {/* コース選択後は、そのメニューを担当できるスタッフだけ（専任スタッフ → 担当カテゴリ） */}
                    {(directBookingStore === subStoreId ? subStaffMembers : staffMembers).filter(s => s.is_active && (!directBookingForm.course_id || canStaffHandleCourse(s, courseMenus.find(c => c.id === directBookingForm.course_id)))).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  {directBookingForm.course_id && !directBookingForm.staff_id && (
                    <div style={{ fontSize: 11, color: "#e07070", marginTop: 4 }}>選択中のメニューを担当できるスタッフから選んでください</div>
                  )}
                </div>
              )}
              {/* 通常予約のみ: コース選択 */}
              {directBookingMode === "normal" && (
                <div>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>コース <span style={{ color: "#e07070" }}>*</span></label>
                  <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                    {["整体", "エステ"].map(cat => (
                      <button key={cat} onClick={() => { setDirectBookingCategory(cat); setDirectBookingFirstOnly(""); setDirectBookingForm(f => ({ ...f, course_id: "" })); }}
                        style={{ flex: 1, padding: "8px", borderRadius: 10, border: `2px solid ${directBookingCategory === cat ? "#5a9e7a" : "#e8ddd0"}`, background: directBookingCategory === cat ? "#eaf5ec" : "white", color: directBookingCategory === cat ? "#3a5a3a" : "#888", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                        {cat}
                      </button>
                    ))}
                  </div>
                  {directBookingCategory && (
                    <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                      {["初回", "2回目以降"].map(type => (
                        <button key={type} onClick={() => { setDirectBookingFirstOnly(type); setDirectBookingForm(f => ({ ...f, course_id: "" })); }}
                          style={{ flex: 1, padding: "8px", borderRadius: 10, border: `2px solid ${directBookingFirstOnly === type ? "#5a9e7a" : "#e8ddd0"}`, background: directBookingFirstOnly === type ? "#eaf5ec" : "white", color: directBookingFirstOnly === type ? "#3a5a3a" : "#888", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                          {type}
                        </button>
                      ))}
                    </div>
                  )}
                  {directBookingCategory && directBookingFirstOnly && (
                    <select value={directBookingForm.course_id || ""} onChange={e => {
                      const courseId = e.target.value;
                      const pool = directBookingStore === subStoreId ? subStaffMembers : staffMembers;
                      const c = courseMenus.find(c => c.id === courseId);
                      // カレンダーの列から入った担当がこのメニューを担当できなければ選択を外す
                      // 所要時間はメニューを選ぶたびにそのメニューの長さへ戻す（長さが無いメニューは30分）
                      setDirectBookingForm(f => ({ ...f, course_id: courseId, course_duration: c ? toDurationLabel(c.duration) : "", staff_id: c && f.staff_id && !canStaffHandleCourse(pool.find(s => s.id === f.staff_id), c) ? "" : f.staff_id }));
                    }} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white" }}>
                      <option value="">選択してください</option>
                      {courseMenus.filter(c => c.is_active && c.category === directBookingCategory && (directBookingFirstOnly === "初回" ? c.is_first_only : !c.is_first_only)).sort((a, b) => a.sort_order - b.sort_order).map(c => <option key={c.id} value={c.id}>{c.name}（{c.duration} / ¥{c.price?.toLocaleString()}）</option>)}
                    </select>
                  )}
                </div>
              )}
              {/* 通常予約のみ: 所要時間（既定はメニューの長さ。カレンダーで占める枠の数になる） */}
              {directBookingMode === "normal" && directBookingForm.course_id && (() => {
                const value = directBookingForm.course_duration || toDurationLabel(courseMenus.find(c => c.id === directBookingForm.course_id)?.duration);
                return (
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>所要時間</label>
                    <select value={value} onChange={e => setDirectBookingForm(f => ({ ...f, course_duration: e.target.value }))} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white" }}>
                      {durationOptionsFor(value).map(d => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </div>
                );
              })()}
              {/* 物販のみ: 担当スタッフ + 商品入力 */}
              {directBookingMode === "product" && (
                <>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>担当スタッフ</label>
                    <select value={directBookingForm.staff_id || ""} onChange={e => setDirectBookingForm(f => ({ ...f, staff_id: e.target.value }))} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white" }}>
                      <option value="">選択してください</option>
                      {(directBookingStore === subStoreId ? subStaffMembers : staffMembers).filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>商品</label>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {directBookingProducts.map((p, i) => (
                        <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          <input value={p.name} onChange={e => setDirectBookingProducts(ps => ps.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} placeholder="品名" style={{ flex: 3, padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }} />
                          <input value={p.price} onChange={e => setDirectBookingProducts(ps => ps.map((x, j) => j === i ? { ...x, price: e.target.value.replace(/[^0-9]/g, "") } : x))} placeholder="単価" inputMode="numeric" style={{ flex: 2, padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }} />
                          <input value={p.quantity} onChange={e => setDirectBookingProducts(ps => ps.map((x, j) => j === i ? { ...x, quantity: e.target.value.replace(/[^0-9]/g, "") || 1 } : x))} placeholder="数量" inputMode="numeric" style={{ flex: 1, padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }} />
                          {directBookingProducts.length > 1 && (
                            <button onClick={() => setDirectBookingProducts(ps => ps.filter((_, j) => j !== i))} style={{ border: "none", background: "#f5e8e8", color: "#e07070", borderRadius: 8, padding: "8px 10px", cursor: "pointer", fontSize: 14, fontWeight: 700 }}>×</button>
                          )}
                        </div>
                      ))}
                      <button onClick={() => setDirectBookingProducts(ps => [...ps, { name: "", price: "", quantity: 1 }])} style={{ padding: "8px", borderRadius: 8, border: "2px dashed #e8ddd0", background: "white", color: "#aaa", fontSize: 13, cursor: "pointer" }}>＋ 商品を追加</button>
                    </div>
                    {directBookingProducts.some(p => p.name && p.price) && (
                      <div style={{ marginTop: 10, textAlign: "right", fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>
                        合計：¥{directBookingProducts.filter(p => p.name && p.price).reduce((sum, p) => sum + Number(p.price) * Number(p.quantity || 1), 0).toLocaleString()}
                      </div>
                    )}
                  </div>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>支払い方法</label>
                    <select value={directBookingPayMethod} onChange={e => setDirectBookingPayMethod(e.target.value)} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white" }}>
                      {PAYMENT_METHODS.map(m => <option key={m.id} value={m.id}>{m.icon} {m.name}</option>)}
                    </select>
                  </div>
                </>
              )}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>メモ</label>
                <input value={directBookingForm.notes || ""} onChange={e => setDirectBookingForm(f => ({ ...f, notes: e.target.value }))} placeholder="施術メモ・来院理由など" style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 24 }}>
              <button onClick={() => { setDirectBookingModal(null); setDirectBookingMode("normal"); setDirectBookingProducts([{ name: "", price: "", quantity: 1 }]); setDirectBookingPayMethod("cash"); }} style={{ flex: 1, padding: "14px", borderRadius: 14, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
              {directBookingMode === "normal" ? (
                <button onClick={saveDirectBooking} disabled={isSavingDirectBooking || !directBookingForm.customer_name || !directBookingForm.course_id || !directBookingForm.staff_id || directBookingBlockedByLoadError} style={{ flex: 2, padding: "14px", borderRadius: 14, border: "none", background: !isSavingDirectBooking && directBookingForm.customer_name && directBookingForm.course_id && directBookingForm.staff_id ? "linear-gradient(135deg, #5a9e7a, #3a7a5a)" : "#e8ddd0", color: !isSavingDirectBooking && directBookingForm.customer_name && directBookingForm.course_id && directBookingForm.staff_id ? "white" : "#bbb", fontSize: 15, fontWeight: 700, cursor: !isSavingDirectBooking && directBookingForm.customer_name && directBookingForm.course_id && directBookingForm.staff_id ? "pointer" : "not-allowed" }}>{isSavingDirectBooking ? "登録中..." : "予約を登録する"}</button>
              ) : (
                <button onClick={saveDirectBooking} disabled={isSavingDirectBooking || !directBookingForm.customer_name || !directBookingProducts.some(p => p.name && p.price) || (customerSearchError && !directBookingForm.customer_id)} style={{ flex: 2, padding: "14px", borderRadius: 14, border: "none", background: !isSavingDirectBooking && directBookingForm.customer_name && directBookingProducts.some(p => p.name && p.price) ? "linear-gradient(135deg, #e07b39, #c05a20)" : "#e8ddd0", color: !isSavingDirectBooking && directBookingForm.customer_name && directBookingProducts.some(p => p.name && p.price) ? "white" : "#bbb", fontSize: 15, fontWeight: 700, cursor: !isSavingDirectBooking && directBookingForm.customer_name && directBookingProducts.some(p => p.name && p.price) ? "pointer" : "not-allowed" }}>{isSavingDirectBooking ? "登録中..." : "物販を登録する"}</button>
              )}
            </div>
          </div>
        </div>
      )}

      {crossStoreDropModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setCrossStoreDropModal(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 28, width: "100%", maxWidth: 380, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>🔁 移動先スタッフの選択</div>
              <button onClick={() => setCrossStoreDropModal(null)} style={{ border: "none", background: "none", fontSize: 22, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ fontSize: 13, color: "#888", marginBottom: 16, lineHeight: 1.6 }}>
              {STORES.find(st => st.id === crossStoreDropModal.targetStore)?.name}で「{crossStoreDropModal.booking.staff_name || "担当なし"}」さんを自動で割り当てられませんでした（同名スタッフの未登録・シフトなし・同時刻の予約のいずれか）。移動先の担当スタッフを選択してください。
            </div>
            <div style={{ background: "#f9f6f2", borderRadius: 10, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#3a5a3a" }}>
              👤 {crossStoreDropModal.booking.customers?.name || "予約"}様　📅 {selectedDate ? `${selectedDate.getMonth()+1}月${selectedDate.getDate()}日` : ""}　⏰ {crossStoreDropModal.targetTime}
            </div>
            <select value={crossStoreDropModal.selectedStaffId || ""} onChange={e => setCrossStoreDropModal({ ...crossStoreDropModal, selectedStaffId: e.target.value })} style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white", marginBottom: 20 }}>
              <option value="">選択してください</option>
              {crossStoreDropModal.targetStaffList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setCrossStoreDropModal(null)} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
              <button onClick={() => { const st = crossStoreDropModal.targetStaffList.find(s => s.id === crossStoreDropModal.selectedStaffId); if (st) executeCrossStoreMove(crossStoreDropModal.booking, crossStoreDropModal.targetStore, st, crossStoreDropModal.targetTime); }} disabled={!crossStoreDropModal.selectedStaffId} style={{ flex: 2, padding: "12px", borderRadius: 12, border: "none", background: crossStoreDropModal.selectedStaffId ? "linear-gradient(135deg, #5a9e7a, #3a7a5a)" : "#e8ddd0", color: crossStoreDropModal.selectedStaffId ? "white" : "#bbb", fontSize: 14, fontWeight: 700, cursor: crossStoreDropModal.selectedStaffId ? "pointer" : "not-allowed" }}>この担当で移動する</button>
            </div>
          </div>
        </div>
      )}

      {selectedBooking && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setSelectedBooking(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 480, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>予約詳細</div>
              <button onClick={() => setSelectedBooking(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 24 }}>
              {[
                { label: "予約番号", value: selectedBooking.booking_number + "　" + new Date(dbTimeIso(selectedBooking.created_at)).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) + " 予約" },
                { label: "日時", value: `${selectedBooking.booking_date} ${selectedBooking.booking_time}` },
                { label: "コース", value: selectedBooking.course_name },
                { label: "担当", value: selectedBooking.staff_name },
                { label: "お名前", value: selectedBooking.customers?.name || "未登録", isName: true },
                { label: "電話番号", value: selectedBooking.customers?.tel || "-" },
                { label: "メール", value: selectedBooking.customers?.email || "-" },
                { label: "LINE", value: selectedBooking.customers?.line_user_id ? "連携済" : "未連携" },
                { label: "メモ", value: selectedBooking.notes || "-" },
                // 初回の方（来院実績なし）だけ、問診票の記入状況を出す
                ...(selectedBooking.customer_id ? (() => {
                  const l = intakeLabelFor(intakeStatus, selectedBooking.customer_id);
                  if (l) return [{ label: "カウンセリングシート", value: l === "未記入" ? "未記入（初回の方）" : "記入済（初回の方）" }];
                  if (!intakeStatus.loaded[selectedBooking.customer_id]) return [{ label: "カウンセリングシート", value: password ? "確認中…" : "確認できません（顧客詳細のカウンセリングシート欄でパスワードを入力すると表示されます）" }];
                  return [];
                })() : []),
              ].map((row, i) => (
                <div key={i} style={{ display: "flex", borderBottom: "1px solid #f0ebe4", paddingBottom: 8 }}>
                  <div style={{ fontSize: 12, color: "#7a9a7a", fontWeight: 700, minWidth: 80, paddingRight: 12, boxSizing: "border-box", whiteSpace: "nowrap", flexShrink: 0 }}>{row.label}</div>
                  {row.isName && selectedBooking.customer_id ? (
                    <div>
                    {/* 顧客番号は氏名の上に小さく出す。未設定（NULL・空文字）でも行は消さず「未設定」を薄く出す */}
                    <div style={{ fontSize: 11, color: "#888", marginBottom: 2 }}>顧客番号 {customerNumberOf(selectedBooking.customers) || <span style={{ color: "#bbb" }}>未設定</span>}</div>
                    <div onClick={() => { const cid = selectedBooking.customer_id; setSelectedBooking(null); setCustomerTickets([]); fetchCustomerHistory(cid); fetchCustomerTickets(cid); dbFetch(DB_URL + "/rest/v1/customers?id=eq." + cid + "&select=*", { headers }).then(r => r.json()).then(d => { if (d && d[0]) { setSelectedCustomer(d[0]); fetchShareGroupMembers(d[0]); } }); }} style={{ fontSize: 13, color: "#5a9e7a", fontWeight: 700, cursor: "pointer", textDecoration: "underline" }}>{row.value} →</div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 13, color: "#3a5a3a" }}>{row.value}</div>
                  )}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 4, marginTop: 16, marginBottom: 4, flexWrap: "wrap" }}>
              {[
                { key: "confirmed", label: "確認済", field: "confirmed_at" },
                { key: "received", label: "受付", field: "received_at" },
                { key: "treatment_done", label: "施術終了", field: "treatment_done_at" },
                { key: "cancelled", label: "キャンセル", field: "cancelled_at" },
              ].map(s => selectedBooking[s.field] ? (
                <div key={s.key} style={{ fontSize: 10, color: "#aaa", padding: "2px 8px", background: "#f5f5f5", borderRadius: 6 }}>
                  {s.label}：{new Date(selectedBooking[s.field]).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                </div>
              ) : null)}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              {["confirmed", "received", "treatment_done", "cancelled"].map(s => (
               <button key={s} onClick={async () => { await updateBookingStatus(selectedBooking.id, s); if (s === "received" && selectedBooking.customer_id) { const r = await dbFetch(DB_URL + "/rest/v1/customers?id=eq." + selectedBooking.customer_id, { headers }); const d = await r.json(); if (d[0]?.customer_number) alert("受付完了！顧客番号：" + d[0].customer_number); } if (s === "cancelled") setSelectedBooking(null); }} disabled={selectedBooking.status === "received" && s === "received"} style={{ flex: 1, padding: "10px", borderRadius: 10, border: "2px solid " + statusColor(s), background: selectedBooking.status === s ? statusColor(s) : "white", color: selectedBooking.status === s ? "white" : statusColor(s), fontSize: 11, fontWeight: 600, cursor: selectedBooking.status === "received" && s === "received" ? "not-allowed" : "pointer", opacity: selectedBooking.status === "received" && s === "received" ? 0.5 : 1 }}>{statusLabel(s)}</button>
              ))}
            </div>
            <button onClick={() => { setChangeBookingModal(selectedBooking); setChangeBookingForm({ staff_id: selectedBooking.staff_id, course_id: selectedBooking.course_id, booking_date: selectedBooking.booking_date, booking_time: selectedBooking.booking_time, course_duration: selectedBooking.course_duration || "30分" }); fetchStaffMembers(); fetchCourseMenus(); }} style={{ width: "100%", padding: "10px", borderRadius: 10, border: "2px solid #5a9e7a", background: "white", color: "#5a9e7a", fontSize: 13, fontWeight: 700, cursor: "pointer", marginBottom: 6 }}>📝 予約を変更する</button>
            {/* 所要時間だけを変える（予約番号はそのまま・お客様への通知なし）。物販のみの予約は長さを持たないので出さない */}
            {selectedBooking.course_name !== "物販" && (
              <button onClick={() => setDurationEditModal({ booking: selectedBooking, value: toDurationLabel(selectedBooking.course_duration) })} style={{ width: "100%", padding: "10px", borderRadius: 10, border: "2px solid #5a9e7a", background: "white", color: "#5a9e7a", fontSize: 13, fontWeight: 700, cursor: "pointer", marginBottom: 6 }}>⏱ 所要時間を変える</button>
            )}
            <button onClick={() => { setSelectedBooking(null); setTab("checkout"); }} style={{ width: "100%", padding: "10px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>💴 会計へ</button>          </div>
        </div>
      )}

    {paperTransferModal && (() => {
      const m = paperTransferModal;
      const set = (patch) => setPaperTransferModal(prev => prev && { ...prev, ...patch });
      const label = { fontSize: 12, fontWeight: 700, color: "#8a6a3a", display: "block", marginBottom: 6 };
      const input = { width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", fontFamily: "inherit" };
      return (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => { if (!m.saving) setPaperTransferModal(null); }}>
          <div style={{ background: "white", borderRadius: 20, padding: 28, width: "100%", maxWidth: 380, maxHeight: "90vh", overflow: "auto", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>📄 紙金券の振替</div>
              <button onClick={() => setPaperTransferModal(null)} disabled={m.saving} style={{ border: "none", background: "none", fontSize: 22, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ fontSize: 12, color: "#888", marginBottom: 12 }}>{m.customer.name} 様</div>
            <div style={{ fontSize: 12, color: "#8a6a3a", background: "#fdf8ef", borderRadius: 10, padding: "10px 12px", marginBottom: 16, lineHeight: 1.6 }}>
              回収した紙の金券の枚数だけ、アプリに金券（1枚1,000円）を追加します。いまアプリにある金券はそのまま残ります。
            </div>
            <div style={{ marginBottom: 14 }}>
              <label style={label}>種別（必須）</label>
              <div style={{ display: "flex", gap: 8 }}>
                {[["purchase", "購入金券", "#5a9e7a", "#eaf5ec"], ["present", "プレゼント金券", "#e07b39", "#fff5ee"]].map(([v, text, color, bg]) => (
                  <button key={v} onClick={() => set({ type: v })}
                    style={{ flex: 1, padding: "10px", borderRadius: 10, border: `2px solid ${m.type === v ? color : "#e8ddd0"}`, background: m.type === v ? bg : "white", color: m.type === v ? color : "#888", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                    {text}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ marginBottom: 14 }}>
              <label style={label}>枚数（必須・回収した紙の金券の枚数）</label>
              <input type="number" min={1} step={1} inputMode="numeric" value={m.count} onChange={e => set({ count: e.target.value })} style={{ ...input, fontSize: 18, fontWeight: 700 }} />
            </div>
            <div style={{ marginBottom: 14 }}>
              <label style={label}>発行日（必須・紙に印字されている発行日）</label>
              <input type="date" value={m.issuedAt || ""} onChange={e => set({ issuedAt: e.target.value })} style={input} />
              <div style={{ fontSize: 11, color: "#999", marginTop: 4, lineHeight: 1.5 }}>券面に印字されている発行日を入れてください。有効期限は発行日から1年で自動で決まります。</div>
              {(() => {
                // 有効期限は入力させず、発行日から1年で算出して表示だけする（保存時も同じ paperTransferExpiry で算出）
                const todayYmd = formatDate(new Date());
                const issuedIn = String(m.issuedAt || "").trim();
                const box = { marginTop: 8, padding: "8px 12px", borderRadius: 8, fontSize: 13, fontWeight: 700 };
                if (!issuedIn) {
                  return <div style={{ ...box, background: "#f5f5f5", color: "#999" }}>有効期限：発行日を入れると表示されます</div>;
                }
                if (!(isValidYmd(issuedIn) && issuedIn >= "1900-01-01")) {
                  return <div style={{ ...box, background: "#f5f5f5", color: "#999" }}>有効期限：発行日を確認してください</div>;
                }
                const exp = paperTransferExpiry(issuedIn);
                const expired = exp < todayYmd;
                return (
                  <div style={{ ...box, background: expired ? "#fdecec" : "#f5f1ea", color: expired ? "#c0392b" : "#5a4a3a" }}>
                    有効期限：{exp.replace(/-/g, "/")}（発行日から1年）
                    {expired && <div style={{ marginTop: 2 }}>⚠ 期限切れです</div>}
                  </div>
                );
              })()}
            </div>
            <div style={{ marginBottom: 18 }}>
              <label style={label}>メモ（任意・券面の記載など）</label>
              <input value={m.memo} onChange={e => set({ memo: e.target.value })} style={input} />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setPaperTransferModal(null)} disabled={m.saving} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>キャンセル</button>
              <button onClick={savePaperTransfer} disabled={m.saving} style={{ flex: 2, padding: "12px", borderRadius: 12, border: "none", background: m.saving ? "#ccc" : "linear-gradient(135deg, #c9a46a, #a07a3a)", color: "white", fontSize: 14, fontWeight: 700, cursor: m.saving ? "default" : "pointer" }}>
                {m.saving ? "保存中…" : "振り替える"}
              </button>
            </div>
          </div>
        </div>
      );
    })()}

    {editTicketModal && (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditTicketModal(null)}>
        <div style={{ background: "white", borderRadius: 20, padding: 28, width: "100%", maxWidth: 360, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>
              {editTicketModal.type === "purchase" ? "A. 購入金券" : "B. プレゼント金券"}を編集
            </div>
            <button onClick={() => setEditTicketModal(null)} style={{ border: "none", background: "none", fontSize: 22, cursor: "pointer", color: "#aaa" }}>×</button>
          </div>
          <div style={{ fontSize: 12, color: "#888", marginBottom: editTicketModal.shared ? 8 : 16 }}>{editTicketModal.customer.name} 様</div>
          {editTicketModal.shared && (
            <div style={{ fontSize: 12, color: "#3a5a3a", background: "#eaf5ec", borderRadius: 8, padding: "8px 12px", marginBottom: 16 }}>
              ご家族と金券を共有しています。グループ全体で{editTicketModal.groupCount}枚です。<br />下の枚数はこのお客様の名義の分だけです（共有相手の金券は変わりません）。
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: editTicketModal.type === "purchase" ? "#5a9e7a" : "#e07b39", display: "block", marginBottom: 6 }}>
                枚数
              </label>
              <input
                type="number" {...numericInputProps} min="0" max="99"
                value={editTicketModal.count}
                onChange={e => setEditTicketModal({ ...editTicketModal, count: Math.max(0, parseInt(e.target.value) || 0) })}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: `2px solid ${editTicketModal.type === "purchase" ? "#b0d8b8" : "#f0c8a0"}`, fontSize: 18, fontWeight: 700, boxSizing: "border-box", textAlign: "center" }}
              />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: editTicketModal.type === "purchase" ? "#5a9e7a" : "#e07b39", display: "block", marginBottom: 6 }}>
                {editTicketModal.type === "purchase" ? "購入日" : "プレゼント日"}
              </label>
              <input
                type="date"
                value={editTicketModal.date}
                onChange={e => setEditTicketModal({ ...editTicketModal, date: e.target.value })}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: `2px solid ${editTicketModal.type === "purchase" ? "#b0d8b8" : "#f0c8a0"}`, fontSize: 14, boxSizing: "border-box" }}
              />
            </div>
            <div style={{ fontSize: 11, color: "#aaa", background: "#f9f6f2", borderRadius: 8, padding: "8px 12px" }}>
              ※ 保存すると同タイプの既存有効金券を削除し、入力枚数で再発行します（有効期限: {editTicketModal.type === "purchase" ? "購入日" : "プレゼント日"}から1年）
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
              <button onClick={() => setEditTicketModal(null)} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
              <button onClick={saveTicketEdit} style={{ flex: 2, padding: "12px", borderRadius: 12, border: "none", background: editTicketModal.type === "purchase" ? "linear-gradient(135deg, #5a9e7a, #3a7a5a)" : "linear-gradient(135deg, #e07b39, #c05020)", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>保存</button>
            </div>
          </div>
        </div>
      </div>
    )}

    {editGiftGroupModal && (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditGiftGroupModal(null)}>
        <div style={{ background: "white", borderRadius: 20, padding: 28, width: "100%", maxWidth: 380, maxHeight: "90vh", overflowY: "auto", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>金券グループ編集</div>
            <button onClick={() => setEditGiftGroupModal(null)} style={{ border: "none", background: "none", fontSize: 22, cursor: "pointer", color: "#aaa" }}>×</button>
          </div>
          <div style={{ fontSize: 12, color: "#888", marginBottom: 20 }}>{editGiftGroupModal.customer?.name || "-"} 様</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>種別</label>
              <select
                value={editGiftGroupModal.newTicketType}
                onChange={e => setEditGiftGroupModal({ ...editGiftGroupModal, newTicketType: e.target.value })}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #b0d8b8", fontSize: 14, boxSizing: "border-box" }}
              >
                <option value="purchase">購入金券</option>
                <option value="present">プレゼント金券</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>{editGiftGroupModal.newTicketType === "present" ? "支給日" : "購入日"}（issued_at）</label>
              <input
                type="date"
                value={editGiftGroupModal.newIssuedAt ?? ""}
                onChange={e => setEditGiftGroupModal({ ...editGiftGroupModal, newIssuedAt: e.target.value })}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #b0d8b8", fontSize: 14, boxSizing: "border-box" }}
              />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>有効期限（expires_at）</label>
              <input
                type="date"
                value={editGiftGroupModal.newExpiresAt ?? ""}
                onChange={e => setEditGiftGroupModal({ ...editGiftGroupModal, newExpiresAt: e.target.value })}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #b0d8b8", fontSize: 14, boxSizing: "border-box" }}
              />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>
                枚数（現在: {editGiftGroupModal.activeCount}枚）
              </label>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button
                  onClick={() => setEditGiftGroupModal({ ...editGiftGroupModal, newCount: Math.max(0, editGiftGroupModal.newCount - 1) })}
                  style={{ width: 36, height: 36, borderRadius: 8, border: "2px solid #b0d8b8", background: "white", fontSize: 18, fontWeight: 700, cursor: "pointer", color: "#5a9e7a" }}
                >−</button>
                <input
                  type="number" {...numericInputProps} min="0" max="99"
                  value={editGiftGroupModal.newCount}
                  onChange={e => setEditGiftGroupModal({ ...editGiftGroupModal, newCount: Math.max(0, parseInt(e.target.value) || 0) })}
                  style={{ flex: 1, padding: "8px", borderRadius: 10, border: "2px solid #b0d8b8", fontSize: 20, fontWeight: 700, textAlign: "center", boxSizing: "border-box" }}
                />
                <button
                  onClick={() => setEditGiftGroupModal({ ...editGiftGroupModal, newCount: editGiftGroupModal.newCount + 1 })}
                  style={{ width: 36, height: 36, borderRadius: 8, border: "2px solid #b0d8b8", background: "white", fontSize: 18, fontWeight: 700, cursor: "pointer", color: "#5a9e7a" }}
                >＋</button>
              </div>
              {editGiftGroupModal.newCount !== editGiftGroupModal.activeCount && (
                <div style={{ fontSize: 11, color: editGiftGroupModal.newCount > editGiftGroupModal.activeCount ? "#3a7a5a" : "#e07070", marginTop: 6 }}>
                  {editGiftGroupModal.newCount > editGiftGroupModal.activeCount
                    ? `→ ${editGiftGroupModal.newCount - editGiftGroupModal.activeCount}枚 INSERT します`
                    : `→ ${editGiftGroupModal.activeCount - editGiftGroupModal.newCount}枚 cancelled にします`}
                </div>
              )}
            </div>
            {/* 現在の状態 */}
            <div style={{ background: "#f9f6f2", borderRadius: 10, padding: "12px 16px", marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#888", marginBottom: 8 }}>現在の状態</div>
              <div style={{ fontSize: 13, color: "#555" }}>
                使用済み：{editGiftGroupModal.allTickets.filter(t => t.status === "used").length}枚　
                残：{editGiftGroupModal.allTickets.filter(t => t.status === "active").length}枚
              </div>
              <div style={{ fontSize: 12, color: "#aaa", marginTop: 4 }}>
                {editGiftGroupModal.allTickets.filter(t => t.status === "used").sort((a,b) => (a.used_at||"").localeCompare(b.used_at||"")).map(t => t.used_at?.slice(5).replace("-","/")).join("　")}
              </div>
            </div>

            {editGiftGroupModal.ticketEdits && (() => {
              const sortedTickets = editGiftGroupModal.sortedTickets || [];
              if (sortedTickets.length === 0) return null;
              return (
                <div>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 8 }}>使用日（used_at）</label>
                  <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 10px", alignItems: "center" }}>
                    {sortedTickets.map((t, idx) => (
                      <React.Fragment key={t.id}>
                        <span style={{ fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>使用{idx + 1}</span>
                        <input
                          type="date"
                          value={(editGiftGroupModal.ticketDates || [])[idx] ?? ""}
                          onChange={e => {
                            const val = e.target.value;
                            setEditGiftGroupModal(prev => {
                              const newDates = [...(prev.ticketDates || [])];
                              newDates[idx] = val;
                              return { ...prev, ticketDates: newDates };
                            });
                          }}
                          style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #c0d8c0", fontSize: 13, boxSizing: "border-box", width: "100%" }}
                        />
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              );
            })()}
            <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
              <button onClick={() => setEditGiftGroupModal(null)} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
              <button onClick={saveGiftGroupEdit} style={{ flex: 2, padding: "12px", borderRadius: 12, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>保存</button>
            </div>
          </div>
        </div>
      </div>
    )}

    {newCustomerForm && (() => {
      const f = newCustomerForm;
      const set = (patch) => setNewCustomerForm(p => ({ ...p, ...patch }));
      const labelStyle = { fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 4 };
      const inputStyle = { width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" };
      const req = <span style={{ color: "#e07070" }}>*</span>;
      const opt = <span style={{ fontSize: 11, fontWeight: 400, color: "#aaa" }}>（任意）</span>;
      const thisYear = new Date().getFullYear();
      const years = Array.from({ length: thisYear - 1920 + 1 }, (_, i) => String(thisYear - i));
      const daysInMonth = (f.birthYear && f.birthMonth) ? new Date(Number(f.birthYear), Number(f.birthMonth), 0).getDate() : 31;
      // 年・月を変えて日が存在しなくなったら（2月30日など）日を空に戻す
      const setBirth = (patch) => {
        const n = { ...f, ...patch };
        const max = (n.birthYear && n.birthMonth) ? new Date(Number(n.birthYear), Number(n.birthMonth), 0).getDate() : 31;
        if (n.birthDay && Number(n.birthDay) > max) patch.birthDay = "";
        set(patch);
      };
      return (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>{/* 背景クリックでは閉じない（入力途中の内容が消えないように） */}
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 560, maxHeight: "90vh", overflow: "auto", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>＋ 新規顧客を登録</div>
              <button onClick={closeNewCustomerForm} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ fontSize: 12, color: "#888", marginBottom: 20 }}>{req} は必須です。顧客番号は受付時に自動で付きます。</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <label style={labelStyle}>氏名 {req}</label>
                <input type="text" value={f.name} onChange={e => set({ name: e.target.value })} placeholder="山田 花子" style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>フリガナ {req}</label>
                <input type="text" value={f.kana} onChange={e => set({ kana: e.target.value })} placeholder="ヤマダ ハナコ" style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>郵便番号 {opt}</label>
                <input type="text" inputMode="numeric" value={f.zipcode} maxLength={7} placeholder="1234567（ハイフンなし）"
                  onChange={e => {
                    const zip = e.target.value.replace(/[^0-9]/g, "").slice(0, 7);
                    set({ zipcode: zip });
                    if (zip.length === 7) lookupNewCustomerZip(zip);
                  }}
                  style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>住所 {opt}</label>
                <input type="text" value={f.address} onChange={e => set({ address: e.target.value })} placeholder="郵便番号から自動入力されます（番地・部屋番号を追加してください）" style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>電話番号 {req}</label>
                <input type="tel" inputMode="tel" value={f.tel} onChange={e => { set({ tel: e.target.value.replace(/[^0-9-]/g, "") }); setNewCustomerDupes(null); }} placeholder="090-1234-5678" style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>生年月日 {opt}</label>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <select value={f.birthYear} onChange={e => setBirth({ birthYear: e.target.value })} style={{ ...inputStyle, flex: 2, padding: "10px 8px" }}>
                    <option value="">----</option>
                    {years.map(y => <option key={y} value={y}>{y}</option>)}
                  </select>
                  <span style={{ fontSize: 12, color: "#aaa", flexShrink: 0 }}>年</span>
                  <select value={f.birthMonth} onChange={e => setBirth({ birthMonth: e.target.value })} style={{ ...inputStyle, flex: 1, padding: "10px 8px" }}>
                    <option value="">--</option>
                    {Array.from({ length: 12 }, (_, i) => String(i + 1)).map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <span style={{ fontSize: 12, color: "#aaa", flexShrink: 0 }}>月</span>
                  <select value={f.birthDay} onChange={e => setBirth({ birthDay: e.target.value })} style={{ ...inputStyle, flex: 1, padding: "10px 8px" }}>
                    <option value="">--</option>
                    {Array.from({ length: daysInMonth }, (_, i) => String(i + 1)).map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <span style={{ fontSize: 12, color: "#aaa", flexShrink: 0 }}>日</span>
                </div>
              </div>
              <div>
                <label style={labelStyle}>メールアドレス {opt}</label>
                <input type="email" value={f.email} onChange={e => set({ email: e.target.value })} placeholder="example@email.com" style={inputStyle} />
                <div style={{ fontSize: 11, color: "#aaa", marginTop: 4 }}>
                  {f.email.trim() ? "通知方法は「メール」で登録されます" : "メールが無い場合、通知方法は「なし」で登録されます（LINE連携はお客様ご自身で後から行えます）"}
                </div>
              </div>
              <div>
                <label style={labelStyle}>ご来院歴</label>
                <div style={{ display: "flex", gap: 8 }}>
                  {["初めて", "2回目以降"].map(v => (
                    <button key={v} type="button" onClick={() => set({ firstVisit: v })}
                      style={{ flex: 1, padding: "10px", borderRadius: 10, border: `2px solid ${f.firstVisit === v ? "#5a9e7a" : "#e8ddd0"}`, background: f.firstVisit === v ? "#eaf5ec" : "white", color: f.firstVisit === v ? "#3a5a3a" : "#aaa", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>{v}</button>
                  ))}
                </div>
              </div>
              <div>
                <label style={labelStyle}>備考 {opt}</label>
                <textarea value={f.notes} onChange={e => set({ notes: e.target.value })} rows={3} placeholder="お悩み・ご要望など" style={{ ...inputStyle, resize: "none", fontFamily: "inherit" }} />
                <div style={{ fontSize: 11, color: "#aaa", marginTop: 4 }}>ご来院歴と備考は、続けて入れる予約のメモに入ります</div>
              </div>
            </div>

            {newCustomerError && (
              <div style={{ marginTop: 16, background: "#fdecea", border: "1px solid #e57373", color: "#b71c1c", borderRadius: 10, padding: "12px 16px", fontSize: 13, fontWeight: 600, lineHeight: 1.6 }}>{newCustomerError}</div>
            )}

            {newCustomerDupes ? (
              <div style={{ marginTop: 16, background: "#fff8e6", border: "2px solid #e0a040", borderRadius: 12, padding: 16 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#a06010", marginBottom: 8 }}>⚠️ 同じ電話番号の顧客が登録されています：</div>
                {newCustomerDupes.map(c => (
                  <div key={c.id} style={{ fontSize: 14, color: "#3a5a3a", padding: "4px 0 4px 12px" }}>
                    {c.customer_number || "（番号未採番）"} {c.name} 様{c.is_deleted ? "（非表示）" : ""}
                  </div>
                ))}
                <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", margin: "10px 0 12px" }}>このまま登録しますか？</div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button onClick={() => setNewCustomerDupes(null)} disabled={isSavingNewCustomer} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>戻って確認する</button>
                  <button onClick={() => submitNewCustomer(true)} disabled={isSavingNewCustomer} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "none", background: "#e0a040", color: "white", fontSize: 14, fontWeight: 700, cursor: isSavingNewCustomer ? "default" : "pointer", opacity: isSavingNewCustomer ? 0.6 : 1 }}>
                    {isSavingNewCustomer ? "登録中..." : "このまま登録する"}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 12, marginTop: 20 }}>
                <button onClick={closeNewCustomerForm} disabled={isSavingNewCustomer} style={{ flex: 1, padding: "14px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
                <button onClick={() => submitNewCustomer(false)} disabled={isSavingNewCustomer} style={{ flex: 2, padding: "14px", borderRadius: 12, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 14, fontWeight: 700, cursor: isSavingNewCustomer ? "default" : "pointer", opacity: isSavingNewCustomer ? 0.6 : 1 }}>
                  {isSavingNewCustomer ? "登録中..." : "登録する"}
                </button>
              </div>
            )}
          </div>
        </div>
      );
    })()}

    {selectedCustomer && (
  <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => { setSelectedCustomer(null); setEditingCustomer(null); }}>
    <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 560, maxHeight: "90vh", overflow: "auto", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{selectedCustomer.name} 様</div>
        <div style={{ display: "flex", gap: 8 }}>
          {!editingCustomer && (
            <>
              <button onClick={() => printMemberCard(selectedCustomer)} style={{ padding: "6px 16px", borderRadius: 8, border: "2px solid #e07b39", background: "white", color: "#e07b39", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>🖨 カード印刷</button>
              <button onClick={() => setEditingCustomer({ ...selectedCustomer })} style={{ padding: "6px 16px", borderRadius: 8, border: "2px solid #5a9e7a", background: "white", color: "#5a9e7a", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>編集</button>
              {selectedCustomer.is_deleted ? (
                <button onClick={async () => { await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${selectedCustomer.id}`, { method: "PATCH", headers, body: JSON.stringify({ is_deleted: false }) }); setSelectedCustomer(null); fetchCustomers(); }} style={{ padding: "6px 16px", borderRadius: 8, border: "2px solid #5a9e7a", background: "#5a9e7a", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>復元</button>
              ) : (
                <>
                  <button onClick={() => deleteCustomer(selectedCustomer.id, false)} style={{ padding: "6px 16px", borderRadius: 8, border: "2px solid #e07070", background: "white", color: "#e07070", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>非表示</button>
                  <button onClick={() => deleteCustomer(selectedCustomer.id, true)} style={{ padding: "6px 16px", borderRadius: 8, border: "2px solid #cc0000", background: "#cc0000", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>完全削除</button>
                </>
              )}            </>
          )}
          <button onClick={() => { setSelectedCustomer(null); setEditingCustomer(null); }} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
        </div>
      </div>
      {editingCustomer ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 24 }}>
          {[
            { label: "顧客番号", key: "customer_number" },
            { label: "氏名", key: "name" },
            { label: "フリガナ", key: "kana" },
          ].map(f => (
            <div key={f.key}>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 4 }}>{f.label}</label>
              <input
                type="text"
                value={editingCustomer[f.key] || ""}
                onChange={e => setEditingCustomer({ ...editingCustomer, [f.key]: e.target.value })}
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }}
              />
            </div>
          ))}
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 4 }}>生年月日</label>
            {(() => {
              // 編集中の年月日（未編集時はbirthday（YYYY-MM-DD）から導出）
              const [dy, dm, dd] = (editingCustomer.birthday || "").split("-");
              const year = editingCustomer.birthYear !== undefined ? editingCustomer.birthYear : (dy || "");
              const month = editingCustomer.birthMonth !== undefined ? editingCustomer.birthMonth : (dm || "");
              const day = editingCustomer.birthDay !== undefined ? editingCustomer.birthDay : (dd || "");
              const combine = (y, m, d) => (y && y.length === 4 && m && d) ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : "";
              const inputStyle = { padding: "8px 4px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box", textAlign: "center", width: "100%" };
              return (
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input ref={yearRef} inputMode="numeric" maxLength={4} placeholder="1965" value={year}
                    onChange={e => {
                      const y = e.target.value.replace(/\D/g, "").slice(0, 4);
                      setEditingCustomer({ ...editingCustomer, birthYear: y, birthMonth: month, birthDay: day, birthday: combine(y, month, day) });
                      if (y.length === 4) monthRef.current?.focus();
                    }}
                    style={{ ...inputStyle, flex: 2 }} />
                  <span style={{ fontSize: 12, color: "#aaa", flexShrink: 0 }}>年</span>
                  <input ref={monthRef} inputMode="numeric" maxLength={2} placeholder="04" value={month}
                    onChange={e => {
                      const m = e.target.value.replace(/\D/g, "").slice(0, 2);
                      setEditingCustomer({ ...editingCustomer, birthYear: year, birthMonth: m, birthDay: day, birthday: combine(year, m, day) });
                      if (m.length === 2) dayRef.current?.focus();
                    }}
                    style={{ ...inputStyle, flex: 1 }} />
                  <span style={{ fontSize: 12, color: "#aaa", flexShrink: 0 }}>月</span>
                  <input ref={dayRef} inputMode="numeric" maxLength={2} placeholder="01" value={day}
                    onChange={e => {
                      const d = e.target.value.replace(/\D/g, "").slice(0, 2);
                      setEditingCustomer({ ...editingCustomer, birthYear: year, birthMonth: month, birthDay: d, birthday: combine(year, month, d) });
                    }}
                    style={{ ...inputStyle, flex: 1 }} />
                  <span style={{ fontSize: 12, color: "#aaa", flexShrink: 0 }}>日</span>
                </div>
              );
            })()}
          </div>
          {[
            { label: "郵便番号", key: "zipcode" },
            { label: "住所", key: "address" },
            { label: "電話番号1", key: "tel" },
            { label: "電話番号2", key: "tel2" },
            { label: "メールアドレス", key: "email" },
            { label: "LINE ユーザーID", key: "line_user_id" },
          ].map(f => (
            <div key={f.key}>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 4 }}>{f.label}</label>
              <input
                type="text"
                value={editingCustomer[f.key] || ""}
                onChange={e => setEditingCustomer({ ...editingCustomer, [f.key]: e.target.value })}
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }}
              />
            </div>
          ))}
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 4 }}>通知方法</label>
            <div style={{ display: "flex", gap: 8 }}>
              {["line", "email"].map(m => (
                <button key={m} onClick={() => setEditingCustomer({ ...editingCustomer, notification_method: m })}
                  style={{ flex: 1, padding: "8px", borderRadius: 8, border: `2px solid ${editingCustomer.notification_method === m ? "#5a9e7a" : "#e8ddd0"}`, background: editingCustomer.notification_method === m ? "#eaf5ec" : "white", color: editingCustomer.notification_method === m ? "#3a5a3a" : "#aaa", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
                  {m === "line" ? "LINE" : "メール"}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 4 }}>LINE連携</label>
            <div style={{ padding: "8px 12px", borderRadius: 8, background: "#f9f6f2", fontSize: 13, color: "#3a5a3a" }}>
              {selectedCustomer.line_user_id ? "✓ 連携済" : "未連携"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 8 }}>
            <button onClick={() => setEditingCustomer(null)} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
            <button onClick={async () => {
              await dbFetch(`${DB_URL}/rest/v1/customers?id=eq.${editingCustomer.id}`, {
                method: "PATCH", headers,
                body: JSON.stringify({
                  customer_number: editingCustomer.customer_number,
                  name: editingCustomer.name,
                  kana: editingCustomer.kana,
                  birthday: editingCustomer.birthday || null,
                  zipcode: editingCustomer.zipcode,
                  address: editingCustomer.address,
                  tel: editingCustomer.tel,
                  tel2: editingCustomer.tel2,
                  email: editingCustomer.email,
                  line_user_id: editingCustomer.line_user_id || null,
                  notification_method: editingCustomer.notification_method,
                }),
              });
              setSelectedCustomer({ ...selectedCustomer, ...editingCustomer });
              setEditingCustomer(null);
              fetchCustomers();
            }} style={{ flex: 2, padding: "12px", borderRadius: 12, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      ) : (
        <>
        {justRegisteredCustomer?.id === selectedCustomer.id && (
          <div style={{ background: "#eaf5ec", border: "1px solid #5a9e7a", borderRadius: 12, padding: "12px 16px", marginBottom: 12, fontSize: 13, color: "#3a5a3a", lineHeight: 1.6 }}>
            ✓ 登録しました。顧客番号は受付時に自動で付きます。
          </div>
        )}
        {!selectedCustomer.is_deleted && (
          <button onClick={() => startBookingForCustomer(selectedCustomer)} style={{ width: "100%", padding: "12px", marginBottom: 12, borderRadius: 12, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
            📅 この方の予約を入れる
          </button>
        )}
        {!selectedCustomer.is_deleted && (
          <button onClick={() => openLineLinkQr(selectedCustomer)} style={{ width: "100%", padding: "12px", marginBottom: 12, borderRadius: 12, border: "2px solid #06C755", background: "white", color: "#06C755", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
            {selectedCustomer.line_user_id ? "LINE連携済み（QRを再表示）" : "📱 LINE連携QRを表示"}
          </button>
        )}
        {lineLinkQr && lineLinkQr.customerId === selectedCustomer.id && (
          <div onClick={() => setLineLinkQr(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: "white", borderRadius: 16, padding: "24px 20px", width: "100%", maxWidth: 400, textAlign: "center" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 4 }}>LINE連携QR</div>
              <div style={{ fontSize: 14, color: "#333", marginBottom: 12 }}>{lineLinkQr.name} 様</div>
              {lineLinkQr.loading && <div style={{ fontSize: 13, color: "#888", padding: 40 }}>作成中…</div>}
              {lineLinkQr.needPassword && (
                <div style={{ textAlign: "left" }}>
                  <div style={{ fontSize: 12, color: "#666", marginBottom: 6 }}>確認のため、管理画面のパスワードを入力してください。</div>
                  <input type="password" value={lineLinkPw} onChange={e => setLineLinkPw(e.target.value)} onKeyDown={e => e.key === "Enter" && openLineLinkQr(selectedCustomer, lineLinkPw)} style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                  <button onClick={() => openLineLinkQr(selectedCustomer, lineLinkPw)} style={{ width: "100%", marginTop: 10, padding: "12px", borderRadius: 12, border: "none", background: "#3a5a3a", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>QRを表示</button>
                </div>
              )}
              {lineLinkQr.error && <div style={{ fontSize: 13, color: "#c0392b", marginTop: 10, lineHeight: 1.6 }}>{lineLinkQr.error}</div>}
              {lineLinkQr.qr && (
                <>
                  <img src={lineLinkQr.qr} alt="LINE連携QR" style={{ width: 260, height: 260, display: "block", margin: "0 auto" }} />
                  <div style={{ fontSize: 13, color: "#555", lineHeight: 1.8, marginTop: 12, textAlign: "left" }}>
                    ① お客様のスマホのカメラで読み取ってもらう<br />
                    ② LINEが開いたら、そのまま「許可する」「友だち追加」へ進んでもらう<br />
                    ③ お名前を確認して「連携する」を押してもらう
                  </div>
                  {lineLinkQr.already && <div style={{ fontSize: 12, color: "#06C755", marginTop: 8 }}>この方はすでにLINE連携済みです（読み取るとマイページにログインできます）</div>}
                  <div style={{ fontSize: 11, color: "#999", marginTop: 8 }}>このQRは {new Date(lineLinkQr.expiresAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} まで有効です。この方専用なので、他の方には見せないでください。</div>
                </>
              )}
              <button onClick={() => { setLineLinkQr(null); fetchCustomers(); }} style={{ width: "100%", marginTop: 16, padding: "12px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>閉じる</button>
            </div>
          </div>
        )}
        <IntakeCustomerSection customer={selectedCustomer} storeId={currentStore?.id} password={password} setPassword={setPassword} />
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 24, background: "#f9f6f2", borderRadius: 12, padding: 16 }}>
          {[
            { label: "顧客番号", value: selectedCustomer.customer_number },
            { label: "氏名", value: selectedCustomer.name },
            { label: "フリガナ", value: selectedCustomer.kana },
            { label: "生年月日", value: selectedCustomer.birthday },
            { label: "郵便番号", value: selectedCustomer.zipcode },
            { label: "住所", value: selectedCustomer.address },
            { label: "電話番号1", value: selectedCustomer.tel },
            { label: "電話番号2", value: selectedCustomer.tel2 },
            { label: "メール", value: selectedCustomer.email },
            { label: "通知方法", value: selectedCustomer.notification_method === "none" ? "none（通知なし）" : selectedCustomer.notification_method },
            { label: "LINE", value: selectedCustomer.line_user_id ? "✓ 連携済" : "未連携" },
            { label: "ポイント", value: (selectedCustomer.points || 0) + "P" },
          ].map((row, i) => (
            <div key={i} style={{ display: "flex", borderBottom: "1px solid #f0ebe4", paddingBottom: 6 }}>
              <div style={{ fontSize: 12, color: "#7a9a7a", fontWeight: 700, width: 90, flexShrink: 0 }}>{row.label}</div>
              <div style={{ fontSize: 13, color: "#3a5a3a" }}>{row.value || "-"}</div>
            </div>
          ))}
        </div>
        </>
      )}

      {/* 保有金券 */}
      <div style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>保有金券</div>
          {/* 「金券の枚数編集」（顧客一覧の A/B ボタン）とは別の操作。既存の金券には触らず、回収した枚数だけ追加する */}
          <button onClick={() => setPaperTransferModal({ customer: selectedCustomer, type: "", count: "", issuedAt: "", memo: "", saving: false })}
            style={{ padding: "6px 12px", borderRadius: 8, border: "1px solid #c9b89a", background: "#fdf8ef", color: "#8a6a3a", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
            📄 紙金券の振替
          </button>
        </div>
        {customerTicketsLoadError && <TicketLoadErrorBand />}
        <div style={{ display: "flex", gap: 10 }}>
          <div style={{ flex: 1, background: "#f0f8f4", borderRadius: 12, padding: "12px 16px", textAlign: "center" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#5a9e7a", marginBottom: 4 }}>A. 購入金券</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: "#3a5a3a" }}>{customerTickets.filter(t => t.ticket_type === "purchase").length}<span style={{ fontSize: 13, fontWeight: 400, marginLeft: 2 }}>枚</span></div>
          </div>
          <div style={{ flex: 1, background: "#fff5ee", borderRadius: 12, padding: "12px 16px", textAlign: "center" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#e07b39", marginBottom: 4 }}>B. プレゼント金券</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: "#3a5a3a" }}>{customerTickets.filter(t => t.ticket_type === "present").length}<span style={{ fontSize: 13, fontWeight: 400, marginLeft: 2 }}>枚</span></div>
          </div>
          <div style={{ flex: 1, background: "#f5f5f5", borderRadius: 12, padding: "12px 16px", textAlign: "center" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#888", marginBottom: 4 }}>合計</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: "#3a5a3a" }}>{customerTickets.length}<span style={{ fontSize: 13, fontWeight: 400, marginLeft: 2 }}>枚</span></div>
          </div>
        </div>
      </div>

      {/* 金券共有グループ */}
      <div style={{ marginBottom: 20, padding: "14px 18px", background: "#f9f6f2", borderRadius: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 10 }}>👨‍👩‍👧 金券共有グループ</div>
        {shareGroupLoadError ? (
          <LoadErrorBand>共有グループのメンバーを読み込めませんでした。ご家族の金券が表示されていない可能性があります。画面を開き直してください。</LoadErrorBand>
        ) : shareGroupMembers.length > 0 ? (
          <div style={{ marginBottom: 10 }}>
            {shareGroupMembers.map(m => (
              <div key={m.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 10px", background: "white", borderRadius: 8, marginBottom: 4 }}>
                <span style={{ fontSize: 13, color: "#3a5a3a" }}>{m.name}（No.{m.customer_number}）{m.id === selectedCustomer.id && "★本人"}</span>
                <button onClick={() => removeFromShareGroup(m.id)} style={{ padding: "2px 8px", borderRadius: 6, border: "1px solid #e07070", background: "white", color: "#e07070", fontSize: 11, cursor: "pointer" }}>外す</button>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: "#aaa", marginBottom: 10 }}>共有グループ未設定（金券は本人のみ使用可）</div>
        )}
        <div style={{ display: "flex", gap: 6 }}>
          <input type="text" value={shareSearchQuery} onChange={e => { setShareSearchQuery(e.target.value); searchShareCustomer(e.target.value); }} placeholder="顧客番号または氏名で追加" style={{ flex: 1, padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13 }} />
        </div>
        {shareSearchResults.length > 0 && (
          <div style={{ marginTop: 6, background: "white", borderRadius: 8, border: "1px solid #e8ddd0", overflow: "hidden" }}>
            {shareSearchResults.filter(r => r.id !== selectedCustomer.id).map(r => (
              <div key={r.id} onClick={() => addToShareGroup(r)} style={{ padding: "8px 12px", borderBottom: "1px solid #f0e8d8", fontSize: 13, color: "#3a5a3a", cursor: "pointer" }}>
                {r.name}（No.{r.customer_number}）を追加
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>予約履歴（{customerHistoryError ? "—" : customerHistory.length}件）</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {customerHistoryError && <LoadErrorBand>来院履歴を読み込めませんでした。初回の方とは限りません。画面を開き直してください。</LoadErrorBand>}
        {!customerHistoryError && customerHistory.length === 0 && <div style={{ color: "#aaa", fontSize: 13 }}>来院履歴がありません</div>}
        {!customerHistoryError && customerHistory.map((b, i) => (
          <div key={i}>
            <div onClick={() => { if (b.status === "completed") { setSelectedVisit(selectedVisit?.id === b.id ? null : b); fetchVisitDetail(b.id); } }} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 16px", background: "#f5f5f5", borderRadius: 10, cursor: b.status === "completed" ? "pointer" : "default" }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#3a5a3a" }}>{b.booking_date} {b.booking_time}</div>
                <div style={{ fontSize: 12, color: "#888" }}>{b.course_name} / {b.staff_name}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ fontSize: 11, background: statusColor(b.status), color: "white", borderRadius: 20, padding: "3px 10px" }}>{statusLabel(b.status)}</div>
                {b.status === "completed" && <div style={{ fontSize: 11, color: "#5a9e7a" }}>{selectedVisit?.id === b.id ? "▲" : "▼"}</div>}
              </div>
            </div>
            {selectedVisit?.id === b.id && visitPayment && (
              <div style={{ background: "white", border: "1px solid #e8ddd0", borderRadius: 10, padding: "12px 16px", marginTop: 4 }}>
                {[
                  { label: "来院日時", value: b.booking_date + " " + b.booking_time },
                  { label: "担当者", value: b.staff_name },
                  { label: "施術メニュー", value: visitPaymentItems.filter(i => i.item_type === "course").map(i => i.item_name).join(", ") || "-" },
                  { label: "購入物品", value: visitPaymentItems.filter(i => i.item_type === "product").map(i => i.item_name + "×" + i.quantity).join(", ") || "-" },
                  { label: "小計", value: "¥" + visitPayment.subtotal?.toLocaleString() },
                  { label: "割引", value: visitPayment.discount > 0 ? "-¥" + visitPayment.discount?.toLocaleString() : "-" },
                  { label: "合計金額", value: "¥" + visitPayment.total?.toLocaleString() },
                  { label: "支払い方法", value: (visitPayment.payment_method || "").split(",").map(id => PAYMENT_METHODS.find(m => m.id === id)?.name || id).join(" / ") },
                  { label: "通知方法", value: { line: "LINE", email: "メール" }[selectedCustomer?.notification_method] || "-" },
                ].map((row, j) => (
                  <div key={j} style={{ display: "flex", padding: "6px 0", borderBottom: j < 8 ? "1px solid #f0ebe4" : "none" }}>
                    <div style={{ fontSize: 11, color: "#7a9a7a", fontWeight: 700, width: 90, flexShrink: 0 }}>{row.label}</div>
                    <div style={{ fontSize: 12, color: "#3a5a3a" }}>{row.value}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  </div>
)}
      {editingPlan !== null && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditingPlan(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 700, maxHeight: "85vh", overflow: "auto", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{editingPlan?.id ? "テンプレート編集" : "新しいテンプレート"}</div>
              <button onClick={() => setEditingPlan(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ marginBottom: 20 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>テンプレート名</label>
              <input value={newPlanName} onChange={e => setNewPlanName(e.target.value)} placeholder="例：通常週パターン" style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>スタッフ別・曜日別設定</div>
            {staffList.map(s => (
              <div key={s.id} style={{ marginBottom: 20, background: "#f9f6f2", borderRadius: 12, padding: 16 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 10 }}>{s.name}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {[1,2,3,4,5,6,0].map(dayOfWeek => {
                    const dayData = editingPlan?.plan_data?.[s.id]?.[dayOfWeek] || {};
                    return (
                      <div key={dayOfWeek} style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ width: 40, fontSize: 12, color: dayOfWeek === 0 ? "#e07070" : dayOfWeek === 6 ? "#7090e0" : "#3a5a3a", fontWeight: 600 }}>{DAYS_FULL[dayOfWeek]}</div>
                        <button onClick={() => updatePlanData(s.id, dayOfWeek, "enabled", !dayData.enabled)} style={{ padding: "4px 12px", borderRadius: 8, border: `2px solid ${dayData.enabled ? "#5a9e7a" : "#e8ddd0"}`, background: dayData.enabled ? "#eaf5ec" : "white", color: dayData.enabled ? "#3a5a3a" : "#aaa", fontSize: 13, fontWeight: 600, cursor: "pointer", minWidth: 50 }}>
                          {dayData.enabled ? "〇" : "休み"}
                        </button>
                        {dayData.enabled && (
                          <>
                            <input type="time" value={dayData.start || "10:00"} onChange={e => updatePlanData(s.id, dayOfWeek, "start", e.target.value)} style={{ padding: "4px 8px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 12, width: 90 }} />
                            <span style={{ color: "#aaa", fontSize: 12 }}>〜</span>
                            <input type="time" value={dayData.end || "19:30"} onChange={e => updatePlanData(s.id, dayOfWeek, "end", e.target.value)} style={{ padding: "4px 8px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 12, width: 90 }} />
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            <button onClick={savePlan} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      )}

      {applyPlanModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => { if (!isApplyingPlan) setApplyPlanModal(null); }}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 400, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>「{applyPlanModal.plan_name}」を適用</div>
              <button disabled={isApplyingPlan} onClick={() => setApplyPlanModal(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: isApplyingPlan ? "not-allowed" : "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>開始日</label>
              <input type="date" value={applyWeekStart} onChange={e => { setApplyWeekStart(e.target.value); setApplyWeekEnd(e.target.value); }} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <div style={{ marginBottom: 24 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>終了日</label>
              <input type="date" value={applyWeekEnd} onChange={e => setApplyWeekEnd(e.target.value)} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <div style={{ fontSize: 12, color: "#aaa", marginBottom: 20 }}>指定した期間にテンプレートを適用します。</div>
            <button disabled={isApplyingPlan || !applyWeekStart || !applyWeekEnd} onClick={() => applyWeekStart && applyWeekEnd && applyPlan(applyPlanModal, applyWeekStart, applyWeekEnd)} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: isApplyingPlan ? "#ccc" : applyWeekStart && applyWeekEnd ? "linear-gradient(135deg, #5a9e7a, #3a7a5a)" : "#e8ddd0", color: isApplyingPlan ? "white" : applyWeekStart && applyWeekEnd ? "white" : "#bbb", fontSize: 15, fontWeight: 700, cursor: isApplyingPlan || !applyWeekStart || !applyWeekEnd ? "not-allowed" : "pointer" }}>{isApplyingPlan ? "適用中..." : "適用する"}</button>
          </div>
        </div>
      )}

      {editingStaff !== null && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditingStaff(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 400, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{editingStaff.id ? "スタッフ編集" : "スタッフ追加"}</div>
              <button onClick={() => setEditingStaff(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginBottom: 24 }}>
              {[
                { label: "氏名", key: "name", placeholder: "田中 恵子", required: true },
                { label: "役職", key: "title", placeholder: "院長・施術師など" },
                { label: "専門", key: "specialty", placeholder: "得意分野" },
              ].map(f => (
                <div key={f.key}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>{f.label}{f.required && <span style={{ color: "#e07070" }}> *</span>}</label>
                  <input value={editingStaff[f.key] || ""} onChange={e => setEditingStaff({ ...editingStaff, [f.key]: e.target.value })} placeholder={f.placeholder} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                </div>
              ))}
              {editingStaff.id && (
                <div style={{ display: "flex", gap: 10 }}>
                  {["active", "inactive"].map(v => (
                    <div key={v} onClick={() => setEditingStaff({ ...editingStaff, is_active: v === "active" })} style={{ flex: 1, padding: "10px", borderRadius: 10, border: `2px solid ${(editingStaff.is_active ? "active" : "inactive") === v ? "#5a9e7a" : "#e8ddd0"}`, background: (editingStaff.is_active ? "active" : "inactive") === v ? "#eaf5ec" : "white", textAlign: "center", cursor: "pointer", fontSize: 13, fontWeight: 600, color: (editingStaff.is_active ? "active" : "inactive") === v ? "#3a5a3a" : "#aaa" }}>
                      {v === "active" ? "在籍中" : "退職"}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button onClick={saveStaff} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      )}

      {editingCourse !== null && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditingCourse(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 400, maxHeight: "calc(100vh - 32px)", overflowY: "auto", boxSizing: "border-box", boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{editingCourse.id ? "コース編集" : "コース追加"}</div>
              <button onClick={() => setEditingCourse(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginBottom: 24 }}>
              {[
                { label: "コース名", key: "name", placeholder: "全身調整コース", required: true },
                { label: "時間", key: "duration", placeholder: "60分" },
                { label: "料金（円）", key: "price", placeholder: "6600", type: "number" },
                // type="number" だと数字以外を入れたときに空欄と見分けられず、NULL で保存されてしまうので文字の欄にする
                { label: "院長料金（円）", key: "owner_price", placeholder: "空欄なら対象外", inputMode: "numeric", help: "2027年1月以降に初めて来院された方を院長が施術する場合の金額。空欄なら従来どおりの価格になります", error: parseOwnerPriceInput(editingCourse.owner_price).ok ? "" : OWNER_PRICE_INPUT_ERROR },
                { label: "院長料金・既存のお客様（円）", key: "owner_price_existing", placeholder: "空欄なら対象外", inputMode: "numeric", help: "院長が施術する場合の金額（指名料込み）。空欄なら従来どおりの価格になります", error: parseOwnerPriceInput(editingCourse.owner_price_existing).ok ? "" : OWNER_PRICE_INPUT_ERROR },
                { label: "説明", key: "description", placeholder: "コースの説明" },
              ].map(f => (
                <div key={f.key}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>{f.label}{f.required && <span style={{ color: "#e07070" }}> *</span>}</label>
                  <input type={f.type || "text"} inputMode={f.inputMode} value={editingCourse[f.key] || ""} onChange={e => setEditingCourse({ ...editingCourse, [f.key]: e.target.value })} placeholder={f.placeholder} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: `2px solid ${f.error ? "#e07070" : "#e8ddd0"}`, fontSize: 14, boxSizing: "border-box" }} />
                  {f.error && <div style={{ fontSize: 12, color: "#e07070", marginTop: 4 }}>{f.error}</div>}
                  {f.help && <div style={{ fontSize: 11, color: "#888", marginTop: 4, lineHeight: 1.6 }}>{f.help}</div>}
                </div>
              ))}
                <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>カテゴリー</label>
                <select value={editingCourse.category || "整体"} onChange={e => setEditingCourse({ ...editingCourse, category: e.target.value })} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", background: "white" }}>
                  <option value="整体">整体</option>
                  <option value="エステ">エステ</option>
                </select>
              </div>
              <div onClick={() => setEditingCourse({ ...editingCourse, is_first_only: !editingCourse.is_first_only })} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <div style={{ width: 20, height: 20, borderRadius: 4, border: `2px solid ${editingCourse.is_first_only ? "#5a9e7a" : "#e8ddd0"}`, background: editingCourse.is_first_only ? "#5a9e7a" : "white", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  {editingCourse.is_first_only && <span style={{ color: "white", fontSize: 12 }}>✓</span>}
                </div>
                <span style={{ fontSize: 13, color: "#3a5a3a" }}>初回限定コース</span>
              </div>
            </div>
            <button onClick={saveCourse} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      )}

      {editingSubMenu !== null && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditingSubMenu(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 400, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{editingSubMenu.id ? "サブメニュー編集" : "サブメニュー追加"}</div>
              <button onClick={() => setEditingSubMenu(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginBottom: 24 }}>
              {[
                { label: "サブメニュー名", key: "name", placeholder: "ヘッドマッサージ追加", required: true },
                { label: "料金（円）", key: "price", placeholder: "1100", type: "number" },
              ].map(f => (
                <div key={f.key}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>{f.label}{f.required && <span style={{ color: "#e07070" }}> *</span>}</label>
                  <input type={f.type || "text"} value={editingSubMenu[f.key] || ""} onChange={e => setEditingSubMenu({ ...editingSubMenu, [f.key]: e.target.value })} placeholder={f.placeholder} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                </div>
              ))}
              {editingSubMenu.id && (
                <div onClick={() => setEditingSubMenu({ ...editingSubMenu, is_active: editingSubMenu.is_active === false ? true : false })} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                  <div style={{ width: 20, height: 20, borderRadius: 4, border: `2px solid ${editingSubMenu.is_active !== false ? "#5a9e7a" : "#e8ddd0"}`, background: editingSubMenu.is_active !== false ? "#5a9e7a" : "white", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {editingSubMenu.is_active !== false && <span style={{ color: "white", fontSize: 12 }}>✓</span>}
                  </div>
                  <span style={{ fontSize: 13, color: "#3a5a3a" }}>公開する</span>
                </div>
              )}
            </div>
            <button onClick={saveSubMenu} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      )}

      {editingProduct !== null && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditingProduct(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 400, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{editingProduct.id ? "商品編集" : "商品追加"}</div>
              <button onClick={() => setEditingProduct(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginBottom: 24 }}>
              {[
                { label: "商品名", key: "name", placeholder: "ストレッチポール", required: true },
                { label: "カテゴリ", key: "category", placeholder: "健康グッズ・サプリなど" },
                { label: "価格（円）", key: "price", placeholder: "3300", type: "number" },
              ].map(f => (
                <div key={f.key}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>{f.label}{f.required && <span style={{ color: "#e07070" }}> *</span>}</label>
                  <input type={f.type || "text"} value={editingProduct[f.key] || ""} onChange={e => setEditingProduct({ ...editingProduct, [f.key]: e.target.value })} placeholder={f.placeholder} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                </div>
              ))}
            </div>
            <button onClick={saveProduct} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      )}

      {editingTicketTemplate !== null && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditingTicketTemplate(null)}>
          <div style={{ background: "white", borderRadius: 20, padding: 32, width: "100%", maxWidth: 400, boxShadow: "0 8px 40px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{editingTicketTemplate.id ? "金券編集" : "金券追加"}</div>
              <button onClick={() => setEditingTicketTemplate(null)} style={{ border: "none", background: "none", fontSize: 24, cursor: "pointer", color: "#aaa" }}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginBottom: 24 }}>
              {[
                { label: "金券名", key: "name", placeholder: "1万円券・3万円券など", required: true },
                { label: "1枚の額面（円）", key: "face_value", placeholder: "1000", type: "number", required: true, hint: "金券1枚で使える金額。セットの販売価格ではありません" },
                { label: "発行枚数（枚）", key: "ticket_count", placeholder: "10", type: "number", required: true, hint: "販売1回で発行する枚数。プレゼントは常に1枚です" },
                { label: "販売価格（円）", key: "sale_price", placeholder: "5000", type: "number", required: true, hint: "お客様から受け取るセットの金額" },
                { label: "有効期限（日間）", key: "valid_days", placeholder: "365", type: "number" },
              ].map(f => (
                <div key={f.key}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>{f.label}{f.required && <span style={{ color: "#e07070" }}> *</span>}</label>
                  <input type={f.type || "text"} value={editingTicketTemplate[f.key] ?? ""} onChange={e => setEditingTicketTemplate({ ...editingTicketTemplate, [f.key]: e.target.value })} placeholder={f.placeholder} style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                  {f.hint && <div style={{ fontSize: 11, color: "#888", marginTop: 4 }}>{f.hint}</div>}
                </div>
              ))}
              {parseInt(editingTicketTemplate.face_value) > 0 && parseInt(editingTicketTemplate.ticket_count) > 0 && (
                <div style={{ fontSize: 12, color: "#3a5a3a", background: "#f5f2ee", borderRadius: 10, padding: "8px 12px" }}>
                  ¥{parseInt(editingTicketTemplate.face_value).toLocaleString()}券 × {parseInt(editingTicketTemplate.ticket_count)}枚 = 合計 ¥{(parseInt(editingTicketTemplate.face_value) * parseInt(editingTicketTemplate.ticket_count)).toLocaleString()}分
                  {parseInt(editingTicketTemplate.sale_price) >= 0 && <>／販売価格 ¥{parseInt(editingTicketTemplate.sale_price).toLocaleString()}</>}
                </div>
              )}
            </div>
            <button onClick={saveGiftTicketTemplate} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存</button>
          </div>
        </div>
      )}

      <style>{`@keyframes adminNotifBlink { 0% { opacity: 1; } 50% { opacity: 0.55; } 100% { opacity: 1; } }
input[type=number]::-webkit-outer-spin-button, input[type=number]::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
input[type=number] { -moz-appearance: textfield; appearance: textfield; }`}</style>

      <div style={{ background: "white", borderBottom: "1px solid #e8ddd0", padding: "12px 24px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ fontSize: 24 }}>🌿</div>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>癒楽里 {currentStore.name}</div>
            <div style={{ fontSize: 11, color: "#aaa" }}>管理画面</div>
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0, display: "flex", justifyContent: "center", alignItems: "center", padding: "0 12px" }}>
          {unreadAdminCount > 0 && (
            <div onClick={() => setShowAdminNotif(true)} style={{ background: "#e07070", color: "white", borderRadius: 10, padding: "8px 20px", fontSize: 14, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", animation: "adminNotifBlink 1.2s ease-in-out infinite" }}>🔔 新着通知 {unreadAdminCount}件</div>
          )}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => { window.location.reload(); }} style={{ padding: "8px 16px", borderRadius: 10, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 13, cursor: "pointer" }}>🔄 更新</button>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <div style={{ position: "relative" }}>
              <button onClick={() => { setShowAdminNotif(!showAdminNotif); }}
                style={{ padding: "8px 14px", borderRadius: 10, border: "2px solid #e8ddd0", background: "white", color: "#3a5a3a", fontSize: 18, cursor: "pointer", position: "relative" }}>
                🔔
                {unreadAdminCount > 0 && <span style={{ position: "absolute", top: -6, right: -6, background: "#e07070", color: "white", borderRadius: "50%", width: 18, height: 18, fontSize: 11, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{unreadAdminCount}</span>}
              </button>
              {showAdminNotif && (
                <div style={{ position: "absolute", right: 0, top: 44, width: 320, background: "white", borderRadius: 16, boxShadow: "0 8px 32px rgba(0,0,0,0.15)", zIndex: 1000, maxHeight: 400, overflowY: "auto" }}>
                  <div style={{ padding: "12px 16px", borderBottom: "1px solid #f0e8d8", fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>通知</div>
                  {adminNotifications.length === 0 && <div style={{ padding: 20, color: "#aaa", fontSize: 13, textAlign: "center" }}>通知なし</div>}
                  {adminNotifications.map(n => (
                    <div key={n.id} onClick={async () => { if (!n.is_read) { await dbFetch(`${DB_URL}/rest/v1/admin_notifications?id=eq.${n.id}`, { method: "PATCH", headers, body: JSON.stringify({ is_read: true }) }); fetchAdminNotifications(); } }} style={{ padding: "12px 16px", borderBottom: "1px solid #f9f6f2", background: n.is_read ? "white" : "#f0f8f4", cursor: "pointer" }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 2 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: n.type === "cancel" ? "#e07070" : n.type === "booking_change" ? "#e0a040" : "#5a9e7a" }}>{n.type === "cancel" ? "❌ キャンセル" : n.type === "booking_change" ? "🔄 予約変更" : "✅ 新規予約"}</span>
                        <span style={{ fontSize: 11, color: "#aaa" }}>{new Date(dbTimeIso(n.created_at)).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                        {!n.is_read && <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#3b82f6", display: "inline-block", marginLeft: "auto", flexShrink: 0 }} />}
                      </div>
                      <div onClick={n.customer_id ? () => { setCustomerTickets([]); setTab("customers"); fetchCustomerDetail(n.customer_id); fetchCustomerTickets(n.customer_id); fetchCustomerHistory(n.customer_id); } : undefined} style={{ fontSize: 12, color: n.customer_id ? "#5a9e7a" : "#555", cursor: n.customer_id ? "pointer" : "default", textDecoration: n.customer_id ? "underline" : "none" }}>{n.body}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button onClick={() => { fetch("/api/admin/login", { method: "DELETE" }).catch(() => {}); localStorage.removeItem('yurari_admin_store'); localStorage.removeItem('yurari_admin_expire'); setLoggedIn(false); setCurrentStore(null); setPassword(""); }} style={{ padding: "8px 16px", borderRadius: 10, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 13, cursor: "pointer" }}>ログアウト</button>
          </div>        </div>
      </div>

      <div style={{ display: "flex", borderBottom: "1px solid #e8ddd0", background: "white", padding: "0 24px", overflowX: "auto" }}>
        {[
          { id: "calendar", label: "📅 カレンダー" },
{ id: "bookings", label: "📋 予約一覧" },
{ id: "checkin", label: "🔲 受付" },
{ id: "checkout", label: "💴 会計" },
          { id: "shifts", label: "👤 シフト管理" },
          { id: "customers", label: "👥 顧客管理" },
          { id: "notifications", label: "🔔 通知" },
          { id: "gifts", label: "🎫 金券管理" },
          { id: "messages", label: `💬 メッセージ${unreadLineCount > 0 ? `(${unreadLineCount})` : ""}` },
          { id: "report", label: "📊 日報" },
          { id: "monthlyreport", label: "📈 月報" },
          { id: "settings", label: "⚙️ 設定" },
        ].map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} style={{ padding: "14px 20px", border: "none", background: "none", fontSize: 14, fontWeight: tab === t.id ? 700 : 400, color: tab === t.id ? "#3a5a3a" : "#aaa", borderBottom: tab === t.id ? "3px solid #5a9e7a" : "3px solid transparent", cursor: "pointer", whiteSpace: "nowrap" }}>{t.label}</button>
        ))}
      </div>

      <div style={{ padding: 24, margin: "0 auto" }}>
        {tab === "messages" && (() => {
          const userMap = {};
          lineMessages.forEach(m => {
            const key = m.line_user_id;
            if (!userMap[key]) userMap[key] = { line_user_id: key, customer_id: m.customer_id, name: m.customers?.name || m.line_user_id.slice(-8), customer_number: m.customers?.customer_number, messages: [], hasUnread: false };
            userMap[key].messages.push(m);
            if (m.direction === "inbound" && !m.is_read) userMap[key].hasUnread = true;
          });
          const users = Object.values(userMap);
          return (
            <div style={{ display: "flex", gap: 16, height: 600 }}>
              <div style={{ width: 220, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
                {users.length === 0 && <div style={{ color: "#aaa", fontSize: 13, padding: 16 }}>メッセージなし</div>}
                {users.map(u => (
                  <div key={u.line_user_id} onClick={() => { setSelectedLineUser(u); markLineRead(u.line_user_id); }}
                    style={{ padding: "12px 14px", borderRadius: 12, background: selectedLineUser?.line_user_id === u.line_user_id ? "#eaf5ec" : "white", border: `2px solid ${u.hasUnread ? "#5a9e7a" : "#e8ddd0"}`, cursor: "pointer" }}>
                    <div style={{ fontWeight: 700, fontSize: 13, color: "#3a5a3a" }}>{u.name} {u.hasUnread && <span style={{ background: "#e07070", color: "white", borderRadius: 10, padding: "1px 6px", fontSize: 11 }}>新着</span>}</div>
                    {u.customer_number && <div style={{ fontSize: 11, color: "#aaa" }}>No.{u.customer_number}</div>}
                  </div>
                ))}
              </div>
              <div style={{ flex: 1, display: "flex", flexDirection: "column", background: "white", borderRadius: 16, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", overflow: "hidden" }}>
                {!selectedLineUser ? (
                  <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "#aaa", fontSize: 14 }}>顧客を選択してください</div>
                ) : (
                  <>
                    <div style={{ padding: "12px 16px", borderBottom: "1px solid #f0e8d8", fontWeight: 700, fontSize: 14, color: "#3a5a3a" }}>{selectedLineUser.name}</div>
                    <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
                      {[...selectedLineUser.messages].reverse().map(m => (
                        <div key={m.id} style={{ display: "flex", justifyContent: m.direction === "outbound" ? "flex-end" : "flex-start" }}>
                          <div style={{ maxWidth: "70%", padding: "10px 14px", borderRadius: m.direction === "outbound" ? "16px 16px 4px 16px" : "16px 16px 16px 4px", background: m.direction === "outbound" ? "#5a9e7a" : "#f0e8d8", color: m.direction === "outbound" ? "white" : "#3a5a3a", fontSize: 13 }}>
                            {m.message}
                            <div style={{ fontSize: 10, opacity: 0.7, marginTop: 4, textAlign: "right" }}>{new Date(dbTimeIso(m.created_at)).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div style={{ padding: 12, borderTop: "1px solid #f0e8d8", display: "flex", gap: 8 }}>
                      <textarea value={lineReplyText} onChange={e => setLineReplyText(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendLineReply(); } }} placeholder="返信メッセージを入力...（Shift+Enterで改行）" rows={3} style={{ flex: 1, padding: "10px 14px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13, resize: "vertical" }} />
                      <button onClick={sendLineReply} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "#5a9e7a", color: "white", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>送信</button>
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        })()}

        {tab === "report" && (
          <div>
            <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 20 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", margin: 0 }}>📊 日報</h2>
              <input type="date" value={reportDate} onChange={e => { setReportDate(e.target.value); fetchDailyReport(e.target.value); }}
                style={{ padding: "8px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14 }} />
            </div>
            {dailyReportError ? (
              <div style={{ background: "#fdecea", border: "2px solid #d32f2f", borderRadius: 12, padding: "16px 20px", fontSize: 14, fontWeight: 700, color: "#d32f2f", lineHeight: 1.7 }}>
                ⚠ 日報を読み込めませんでした。数字は表示していません。<br />
                再読み込みしてください。
                <div><button onClick={() => fetchDailyReport(reportDate)} style={{ marginTop: 8, padding: "6px 16px", borderRadius: 8, border: "2px solid #d32f2f", background: "white", color: "#d32f2f", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>再読み込み</button></div>
              </div>
            ) : !dailyReport ? (
              <div style={{ textAlign: "center", padding: 40, color: "#aaa" }}>読み込み中...</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {/* サマリー */}
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                  {[
                    { label: "来院顧客数", value: dailyReport.customerCount + "名", color: "#5a9e7a" },
                    { label: "総売上", value: "¥" + (dailyReport.totalSales || 0).toLocaleString(), color: "#3a5a3a" },
                    { label: "値引き合計", value: "¥" + (dailyReport.totalDiscount || 0).toLocaleString(), color: "#e07070" },
                    { label: "キャンセル数", value: dailyReport.cancelCount + "件", color: "#e0a040" },
                  ].map(item => (
                    <div key={item.label} style={{ flex: 1, minWidth: 140, background: "white", borderRadius: 16, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", textAlign: "center" }}>
                      <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>{item.label}</div>
                      <div style={{ fontSize: 24, fontWeight: 700, color: item.color }}>{item.value}</div>
                    </div>
                  ))}
                </div>

                {/* 金種別 */}
                <div style={{ background: "white", borderRadius: 16, padding: "20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>💴 金種別売上</div>
                  {Object.keys(dailyReport.methodTotals).length === 0 ? (
                    <div style={{ color: "#aaa", fontSize: 13 }}>データなし</div>
                  ) : (
                    Object.entries(dailyReport.methodTotals).map(([method, amount]) => (
                      <div key={method} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #f0e8d8" }}>
                        <span style={{ fontSize: 13 }}>{PAYMENT_METHODS.find(m => m.id === method)?.name || method}</span>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>¥{amount.toLocaleString()}</span>
                      </div>
                    ))
                  )}
                </div>

                {/* スタッフ別 */}
                <div style={{ background: "white", borderRadius: 16, padding: "20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>👤 スタッフ別施術数</div>
                  {Object.keys(dailyReport.staffCount).length === 0 ? (
                    <div style={{ color: "#aaa", fontSize: 13 }}>データなし</div>
                  ) : (
                    Object.entries(dailyReport.staffCount).map(([name, count]) => (
                      <div key={name} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #f0e8d8" }}>
                        <span style={{ fontSize: 13 }}>{name}</span>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>{count}件</span>
                      </div>
                    ))
                  )}
                </div>

                {/* コース別 */}
                <div style={{ background: "white", borderRadius: 16, padding: "20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>📋 コース別件数</div>
                  {Object.keys(dailyReport.courseCount).length === 0 ? (
                    <div style={{ color: "#aaa", fontSize: 13 }}>データなし</div>
                  ) : (
                    Object.entries(dailyReport.courseCount).map(([name, count]) => (
                      <div key={name} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #f0e8d8" }}>
                        <span style={{ fontSize: 13 }}>{name}</span>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>{count}件</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "monthlyreport" && (
          <div>
            {/* ヘッダー・月選択 */}
            <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 20, flexWrap: "wrap" }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", margin: 0 }}>📈 月報</h2>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button onClick={() => {
                  const [y, m] = monthlyReportMonth.split('-').map(Number);
                  let pm = m - 1, py = y; if (pm <= 0) { pm += 12; py--; }
                  const ns = `${py}-${String(pm).padStart(2,'0')}`;
                  setMonthlyReportMonth(ns); fetchMonthlyReport(ns);
                }} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", fontSize: 16, cursor: "pointer", color: "#5a9e7a" }}>◀</button>
                <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", minWidth: 100, textAlign: "center" }}>
                  {monthlyReportMonth.slice(0,4) + '年' + parseInt(monthlyReportMonth.slice(5,7)) + '月'}
                </div>
                <button onClick={() => {
                  const [y, m] = monthlyReportMonth.split('-').map(Number);
                  let nm = m + 1, ny = y; if (nm > 12) { nm -= 12; ny++; }
                  const ns = `${ny}-${String(nm).padStart(2,'0')}`;
                  setMonthlyReportMonth(ns); fetchMonthlyReport(ns);
                }} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", fontSize: 16, cursor: "pointer", color: "#5a9e7a" }}>▶</button>
              </div>
              <button onClick={() => fetchMonthlyReport(monthlyReportMonth)} style={{ padding: "8px 16px", borderRadius: 10, border: "2px solid #5a9e7a", background: "white", color: "#5a9e7a", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>更新</button>
            </div>

            {monthlyReportLoading ? (
              <div style={{ textAlign: "center", padding: 60, color: "#aaa", fontSize: 14 }}>読み込み中...</div>
            ) : !monthlyReport ? (
              <div style={{ textAlign: "center", padding: 60, color: "#aaa", fontSize: 14 }}>データなし</div>
            ) : (() => {
              const target = storeSettings?.monthly_target || 0;
              const progress = target > 0 ? Math.round(monthlyReport.projected / target * 100) : null;
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>

                  {/* 来店サマリー */}
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    {[
                      { label: "総来店数", value: monthlyReport.totalVisits + "件", color: "#3a5a3a" },
                      { label: "新規客数", value: monthlyReport.newCount + "名", color: "#5a9e7a" },
                      { label: "リピータ数", value: monthlyReport.repeatCount + "名", color: "#4a8a6a" },
                      { label: "指名客数", value: monthlyReport.nomineeCount + "件", color: "#e07070" },
                      { label: "総売上", value: "¥" + monthlyReport.totalSales.toLocaleString(), color: "#3a5a3a", big: true },
                    ].map(c => (
                      <div key={c.label} style={{ flex: "1 1 130px", background: "white", borderRadius: 16, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", textAlign: "center" }}>
                        <div style={{ fontSize: 11, color: "#888", marginBottom: 4 }}>{c.label}</div>
                        <div style={{ fontSize: c.big ? 22 : 20, fontWeight: 700, color: c.color }}>{c.value}</div>
                      </div>
                    ))}
                  </div>

                  {/* 目標・予測・進捗 */}
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 160px", background: "white", borderRadius: 16, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", textAlign: "center" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginBottom: 4 }}>
                        <span style={{ fontSize: 11, color: "#888" }}>月間目標</span>
                        {!editingMonthlyTarget && (
                          <button onClick={() => { setEditingMonthlyTarget(true); setMonthlyTargetInput(String(target)); }}
                            style={{ fontSize: 10, padding: "2px 8px", borderRadius: 6, border: "1px solid #e8ddd0", background: "white", color: "#888", cursor: "pointer" }}>編集</button>
                        )}
                      </div>
                      {editingMonthlyTarget ? (
                        <div style={{ display: "flex", gap: 6, justifyContent: "center", alignItems: "center" }}>
                          <input type="number" {...numericInputProps} value={monthlyTargetInput} onChange={e => setMonthlyTargetInput(e.target.value)}
                            style={{ width: 100, padding: "4px 8px", borderRadius: 8, border: "2px solid #5a9e7a", fontSize: 14, textAlign: "right" }} />
                          <button onClick={saveMonthlyTarget} style={{ padding: "4px 12px", borderRadius: 8, border: "none", background: "#5a9e7a", color: "white", fontSize: 12, cursor: "pointer" }}>保存</button>
                          <button onClick={() => setEditingMonthlyTarget(false)} style={{ padding: "4px 8px", borderRadius: 8, border: "1px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>✕</button>
                        </div>
                      ) : (
                        <div style={{ fontSize: 20, fontWeight: 700, color: "#e0a040" }}>{target > 0 ? "¥" + target.toLocaleString() : "未設定"}</div>
                      )}
                    </div>
                    {[
                      { label: monthlyReport.isCurrentMonth ? "着地予測" : "確定売上", value: "¥" + monthlyReport.projected.toLocaleString(), color: "#5a9e7a" },
                      { label: "進捗率", value: progress !== null ? progress + "%" : "－", color: progress !== null ? (progress >= 100 ? "#5a9e7a" : progress >= 80 ? "#e0a040" : "#e07070") : "#aaa" },
                      { label: "前月比", value: monthlyReport.prevMonthRatio !== null ? monthlyReport.prevMonthRatio + "%" : "－", color: monthlyReport.prevMonthRatio !== null ? (monthlyReport.prevMonthRatio >= 100 ? "#5a9e7a" : "#e07070") : "#aaa" },
                      { label: "前年比", value: monthlyReport.prevYearRatio !== null ? monthlyReport.prevYearRatio + "%" : "－", color: monthlyReport.prevYearRatio !== null ? (monthlyReport.prevYearRatio >= 100 ? "#5a9e7a" : "#e07070") : "#aaa" },
                    ].map(c => (
                      <div key={c.label} style={{ flex: "1 1 120px", background: "white", borderRadius: 16, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", textAlign: "center" }}>
                        <div style={{ fontSize: 11, color: "#888", marginBottom: 4 }}>{c.label}</div>
                        <div style={{ fontSize: 20, fontWeight: 700, color: c.color }}>{c.value}</div>
                      </div>
                    ))}
                  </div>

                  {/* 進捗バー */}
                  {progress !== null && target > 0 && (
                    <div style={{ background: "white", borderRadius: 16, padding: "16px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>目標達成率 {progress}%</span>
                        <span style={{ fontSize: 12, color: "#888" }}>¥{monthlyReport.projected.toLocaleString()} / ¥{target.toLocaleString()}</span>
                      </div>
                      <div style={{ height: 10, background: "#f0ebe4", borderRadius: 5, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: Math.min(progress, 100) + "%", background: progress >= 100 ? "linear-gradient(90deg,#5a9e7a,#3a7a5a)" : progress >= 80 ? "linear-gradient(90deg,#e0a040,#c08030)" : "linear-gradient(90deg,#e07070,#c05050)", borderRadius: 5 }} />
                      </div>
                    </div>
                  )}

                  {/* 直近6ヶ月推移 */}
                  <div style={{ background: "white", borderRadius: 16, padding: "20px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 14 }}>📊 直近6ヶ月推移</div>
                    <div style={{ overflowX: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                        <thead>
                          <tr style={{ background: "#f5f2ef" }}>
                            {["月","総売上","前月比","総来店","新規","リピータ","指名"].map(h => (
                              <th key={h} style={{ padding: "10px 14px", textAlign: h === "月" ? "left" : "right", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {[...monthlyReport.history].reverse().map(row => (
                            <tr key={row.month} style={{ borderTop: "1px solid #f0ebe4", background: row.month === monthlyReport.month ? "#f0f8f4" : "white" }}>
                              <td style={{ padding: "10px 14px", fontWeight: row.month === monthlyReport.month ? 700 : 400, color: "#3a5a3a", whiteSpace: "nowrap" }}>
                                {row.month.slice(0,4) + '年' + parseInt(row.month.slice(5)) + '月'}
                              </td>
                              <td style={{ padding: "10px 14px", textAlign: "right", fontWeight: 700, color: "#3a5a3a" }}>¥{row.totalSales.toLocaleString()}</td>
                              <td style={{ padding: "10px 14px", textAlign: "right", color: row.prevMonthRatio !== null ? (row.prevMonthRatio >= 100 ? "#5a9e7a" : "#e07070") : "#aaa" }}>
                                {row.prevMonthRatio !== null ? row.prevMonthRatio + "%" : "－"}
                              </td>
                              <td style={{ padding: "10px 14px", textAlign: "right", color: "#3a5a3a" }}>{row.totalVisits}</td>
                              <td style={{ padding: "10px 14px", textAlign: "right", color: "#5a9e7a" }}>{row.newCount}</td>
                              <td style={{ padding: "10px 14px", textAlign: "right", color: "#4a8a6a" }}>{row.repeatCount}</td>
                              <td style={{ padding: "10px 14px", textAlign: "right", color: "#e07070" }}>{row.nomineeCount}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* スタッフ別実績 */}
                  <div style={{ background: "white", borderRadius: 16, padding: "20px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 14 }}>👤 スタッフ別実績</div>
                    {monthlyReport.staffBreakdown.length === 0 ? (
                      <div style={{ color: "#aaa", fontSize: 13, textAlign: "center", padding: 20 }}>データなし</div>
                    ) : (
                      <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                          <thead>
                            <tr style={{ background: "#f5f2ef" }}>
                              {["スタッフ","施術回数","施術売上","物販売上","指名料","来院者数","新規数","レイシオ","1日平均"].map(h => (
                                <th key={h} style={{ padding: "10px 14px", textAlign: h === "スタッフ" ? "left" : "right", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {monthlyReport.staffBreakdown.map(s => {
                              const workDays = monthlyReport.staffWorkDays[s.staffId]?.size || 0;
                              const avg = workDays > 0 ? (s.count / workDays).toFixed(1) : "－";
                              const ratio = s.custIds.size > 0 ? (s.count / s.custIds.size).toFixed(2) : "－";
                              return (
                                <tr key={s.name} style={{ borderTop: "1px solid #f0ebe4" }}>
                                  <td style={{ padding: "10px 14px", fontWeight: 700, color: "#3a5a3a", whiteSpace: "nowrap" }}>{s.name}</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#3a5a3a" }}>{s.count}件</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#3a5a3a" }}>¥{s.courseSales.toLocaleString()}</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#5a9e7a" }}>¥{s.productSales.toLocaleString()}</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#e07070" }}>¥{s.nomineeSales.toLocaleString()}</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#3a5a3a" }}>{s.custIds.size}名</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#5a9e7a" }}>{s.newCount}名</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#888" }}>{ratio}</td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", color: "#888" }}>{avg}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* 担当者別の施術一覧（最初は閉じておく） */}
                  <details style={{ background: "white", borderRadius: 16, padding: "20px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <summary style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", cursor: "pointer" }}>👤 担当者別の施術一覧</summary>
                    <div style={{ marginTop: 14 }}>
                      {!monthlyReport.staffTreatments || monthlyReport.staffTreatments.error ? (
                        <div style={{ color: "#e07070", fontSize: 13, textAlign: "center", padding: 20 }}>
                          {monthlyReport.staffTreatments?.error || "施術一覧を読み込めませんでした"}。「更新」を押すと読み込み直します（上の売上の数字には影響しません）
                        </div>
                      ) : monthlyReport.staffTreatments.groups.length === 0 ? (
                        <div style={{ color: "#aaa", fontSize: 13, textAlign: "center", padding: 20 }}>データなし</div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          {monthlyReport.staffTreatments.groups.map(g => (
                            <div key={g.staff}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 3 }}>
                                <span>{g.staff}</span>
                                <span style={{ fontSize: 12, color: "#7a9a7a" }}>{g.people}人 / {g.total}件</span>
                              </div>
                              <div style={{ overflowX: "auto" }}>
                                <table style={{ width: "auto", borderCollapse: "collapse", fontSize: 12 }}>
                                  <thead>
                                    <tr style={{ background: "#f5f2ef" }}>
                                      {["顧客番号","お名前","回数", ...Array.from({ length: monthlyReport.staffTreatments.maxVisits || 0 }, (_, i) => `${i + 1}回目`)].map(h => (
                                        <th key={h} style={{ width: h === "顧客番号" ? 70 : h === "お名前" ? 160 : h === "回数" ? 50 : 58, padding: "3px 10px", textAlign: h === "回数" ? "right" : "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>{h}</th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {g.rows.map(r => (
                                      <tr key={r.key} style={{ borderTop: "1px solid #f0ebe4", background: r.count >= 3 ? "#FFF6E5" : undefined }}>
                                        <td style={{ padding: "3px 10px", color: r.customerNumber === "未採番" ? "#aaa" : "#3a5a3a", whiteSpace: "nowrap" }}>{r.customerNumber}</td>
                                        <td style={{ padding: "3px 10px", color: "#3a5a3a", whiteSpace: "nowrap" }}>{r.customerName}</td>
                                        <td style={{ padding: "3px 10px", color: "#3a5a3a", textAlign: "right", whiteSpace: "nowrap" }}>{r.count}</td>
                                        {Array.from({ length: monthlyReport.staffTreatments.maxVisits || 0 }, (_, i) => {
                                          const d = r.dates[i];
                                          return (
                                            <td key={i} style={{ padding: "3px 10px", color: "#3a5a3a", whiteSpace: "nowrap" }}>{d ? `${parseInt(d.slice(5, 7))}/${parseInt(d.slice(8, 10))}` : ""}</td>
                                          );
                                        })}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </details>

                </div>
              );
            })()}
          </div>
        )}

        {tab === "settings" && (
          <div>
            <div style={{ display: "flex", gap: 8, marginBottom: 24 }}>
              {[
                { id: "staff", label: "👤 スタッフ管理" },
                { id: "courses", label: "📋 メニュー管理" },
                { id: "submenus", label: "➕ サブメニュー管理" },
                { id: "products", label: "🛍️ 物販商品管理" },
                { id: "booking", label: "⏰ 予約設定" },
                { id: "tickets", label: "🎫 金券管理" },
                { id: "import", label: "📥 顧客インポート" },
              ].map(t => (
                <button key={t.id} onClick={() => setSettingsSubTab(t.id)} style={{ padding: "10px 20px", borderRadius: 10, border: `2px solid ${settingsSubTab === t.id ? "#5a9e7a" : "#e8ddd0"}`, background: settingsSubTab === t.id ? "#eaf5ec" : "white", color: settingsSubTab === t.id ? "#3a5a3a" : "#aaa", fontSize: 14, fontWeight: settingsSubTab === t.id ? 700 : 400, cursor: "pointer" }}>{t.label}</button>
              ))}
            </div>

            {settingsSubTab === "staff" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>スタッフ一覧 - {currentStore.name}</div>
                  <button onClick={() => setEditingStaff({})} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>＋ スタッフ追加</button>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {staffMembers.length === 0 && <div style={{ textAlign: "center", padding: 40, background: "white", borderRadius: 16, color: "#aaa" }}>スタッフが登録されていません</div>}
                  {staffMembers.map((s, idx) => (
                    <div key={s.id} style={{ background: "white", borderRadius: 14, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ fontSize: 28 }}>👤</div>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: s.is_active ? "#3a5a3a" : "#aaa" }}>{s.name}</div>
                          <div style={{ fontSize: 12, color: "#888" }}>{s.title} {s.specialty && `/ ${s.specialty}`}</div>
                        </div>
                        {!s.is_active && <div style={{ fontSize: 11, background: "#f0ebe4", color: "#aaa", borderRadius: 20, padding: "2px 8px" }}>退職</div>}
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button onClick={async () => { if (idx > 0) { await dbFetch(`${DB_URL}/rest/v1/staff_members?id=eq.${s.id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: staffMembers[idx-1].sort_order }) }); await dbFetch(`${DB_URL}/rest/v1/staff_members?id=eq.${staffMembers[idx-1].id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: s.sort_order }) }); fetchStaffMembers(); } }} style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>↑</button>
                        <button onClick={async () => { if (idx < staffMembers.length - 1) { await dbFetch(`${DB_URL}/rest/v1/staff_members?id=eq.${s.id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: staffMembers[idx+1].sort_order }) }); await dbFetch(`${DB_URL}/rest/v1/staff_members?id=eq.${staffMembers[idx+1].id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: s.sort_order }) }); fetchStaffMembers(); } }} style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>↓</button>
                        <button onClick={() => setEditingStaff(s)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>編集</button>
                        <button onClick={() => deleteStaff(s.id)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #ffcccc", background: "white", color: "#e07070", fontSize: 12, cursor: "pointer" }}>削除</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {settingsSubTab === "submenus" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>サブメニュー一覧</div>
                  <button onClick={() => setEditingSubMenu({})} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>＋ サブメニュー追加</button>
                </div>
                {subMenus.length === 0 && <div style={{ textAlign: "center", padding: 40, background: "white", borderRadius: 16, color: "#aaa" }}>サブメニューが登録されていません</div>}
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {subMenus.map((s, idx) => (
                    <div key={s.id} style={{ background: "white", borderRadius: 14, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: s.is_active ? "#3a5a3a" : "#aaa" }}>{s.name}</div>
                          {!s.is_active && <div style={{ fontSize: 10, background: "#f0ebe4", color: "#aaa", borderRadius: 10, padding: "2px 8px" }}>非公開</div>}
                        </div>
                        <div style={{ fontSize: 12, color: "#888" }}>¥{s.price?.toLocaleString()}</div>
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button onClick={() => setEditingSubMenu(s)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>編集</button>
                        <button onClick={() => deleteSubMenu(s.id)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #ffcccc", background: "white", color: "#e07070", fontSize: 12, cursor: "pointer" }}>削除</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

           {settingsSubTab === "courses" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>メニュー一覧</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      {["整体", "エステ"].map(cat => (
                        <button key={cat} onClick={() => setCourseTabCategory(cat)} style={{ padding: "6px 16px", borderRadius: 20, border: "2px solid " + (courseTabCategory === cat ? "#5a9e7a" : "#e8ddd0"), background: courseTabCategory === cat ? "#eaf5ec" : "white", color: courseTabCategory === cat ? "#3a5a3a" : "#aaa", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>{cat}</button>
                      ))}
                    </div>
                  </div>
                  <button onClick={() => setEditingCourse({})} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>+ コース追加</button>
                </div>
                {courseMenus.filter(c => (c.category || "整体") === courseTabCategory).length === 0 && <div style={{ textAlign: "center", padding: 40, background: "white", borderRadius: 16, color: "#aaa" }}>コースが登録されていません</div>}
                {["初回の方", "2回目以降の方"].map(visitType => {
                  const filtered = courseMenus.filter(c => (c.category || "整体") === courseTabCategory && (visitType === "初回の方" ? c.is_first_only : !c.is_first_only));
                  if (filtered.length === 0) return null;
                  return (
                    <div key={visitType} style={{ marginBottom: 24 }}>
                      <div style={{ fontSize: 12, color: "#888", fontWeight: 700, marginBottom: 8, marginLeft: 4 }}>{visitType}</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {filtered.map((c, idx) => {
                          const globalIdx = courseMenus.findIndex(x => x.id === c.id);
                          return (
                            <div key={c.id} style={{ background: "white", borderRadius: 14, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", display: "flex", flexWrap: "wrap", rowGap: 8, alignItems: "center", justifyContent: "space-between" }}>
                              <div style={{ flex: "1 1 200px" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                  <div style={{ fontSize: 14, fontWeight: 700, color: c.is_active ? "#3a5a3a" : "#aaa" }}>{c.name}</div>
                                  {c.is_first_only && <div style={{ fontSize: 10, background: "#ff8c69", color: "white", borderRadius: 10, padding: "2px 8px" }}>初回限定</div>}
                                  {!c.is_active && <div style={{ fontSize: 10, background: "#f0ebe4", color: "#aaa", borderRadius: 10, padding: "2px 8px" }}>非公開</div>}
                                </div>
                                <div style={{ fontSize: 12, color: "#888" }}>{c.duration} / {c.price ? "¥" + c.price.toLocaleString() : ""}</div>
                              </div>
                              <div style={{ display: "flex", gap: 12, marginRight: 12, flexShrink: 0 }}>
                                {[["院長料金", ownerPriceOf(c)], ["院長・既存", ownerPriceExistingOf(c)]].map(([label, v]) => (
                                  <div key={label} style={{ width: 60, textAlign: "right" }}>
                                    <div style={{ fontSize: 10, color: "#aaa" }}>{label}</div>
                                    <div style={{ fontSize: 13, fontWeight: 700, color: v ? "#3a5a3a" : "#aaa" }}>{v ? "¥" + v.toLocaleString() : "—"}</div>
                                  </div>
                                ))}
                              </div>
                              <div style={{ display: "flex", gap: 8 }}>
                                <button onClick={async () => { if (globalIdx > 0) { await dbFetch(DB_URL + "/rest/v1/course_menus?id=eq." + c.id, { method: "PATCH", headers, body: JSON.stringify({ sort_order: courseMenus[globalIdx-1].sort_order }) }); await dbFetch(DB_URL + "/rest/v1/course_menus?id=eq." + courseMenus[globalIdx-1].id, { method: "PATCH", headers, body: JSON.stringify({ sort_order: c.sort_order }) }); fetchCourseMenus(); } }} style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>↑</button>
                                <button onClick={async () => { if (globalIdx < courseMenus.length - 1) { await dbFetch(DB_URL + "/rest/v1/course_menus?id=eq." + c.id, { method: "PATCH", headers, body: JSON.stringify({ sort_order: courseMenus[globalIdx+1].sort_order }) }); await dbFetch(DB_URL + "/rest/v1/course_menus?id=eq." + courseMenus[globalIdx+1].id, { method: "PATCH", headers, body: JSON.stringify({ sort_order: c.sort_order }) }); fetchCourseMenus(); } }} style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>↓</button>
                                <button onClick={() => setEditingCourse(c)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>編集</button>
                                <button onClick={() => deleteCourse(c.id)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #ffcccc", background: "white", color: "#e07070", fontSize: 12, cursor: "pointer" }}>削除</button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {settingsSubTab === "products" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>物販商品一覧 - {currentStore.name}</div>
                  <button onClick={() => setEditingProduct({})} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>＋ 商品追加</button>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {products.length === 0 && <div style={{ textAlign: "center", padding: 40, background: "white", borderRadius: 16, color: "#aaa" }}>商品が登録されていません</div>}
                  {products.map((p, idx) => (
                    <div key={p.id} style={{ background: "white", borderRadius: 14, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>{p.name}</div>
                        <div style={{ fontSize: 12, color: "#888" }}>{p.category} / ¥{p.price?.toLocaleString()}</div>
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button onClick={async () => { if (idx > 0) { await dbFetch(`${DB_URL}/rest/v1/products?id=eq.${p.id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: products[idx-1].sort_order }) }); await dbFetch(`${DB_URL}/rest/v1/products?id=eq.${products[idx-1].id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: p.sort_order }) }); fetchProducts(); } }} style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>↑</button>
                        <button onClick={async () => { if (idx < products.length - 1) { await dbFetch(`${DB_URL}/rest/v1/products?id=eq.${p.id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: products[idx+1].sort_order }) }); await dbFetch(`${DB_URL}/rest/v1/products?id=eq.${products[idx+1].id}`, { method: "PATCH", headers, body: JSON.stringify({ sort_order: p.sort_order }) }); fetchProducts(); } }} style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, cursor: "pointer" }}>↓</button>
                        <button onClick={() => setEditingProduct(p)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>編集</button>
                        <button onClick={() => deleteProduct(p.id)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #ffcccc", background: "white", color: "#e07070", fontSize: 12, cursor: "pointer" }}>削除</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {settingsSubTab === "booking" && (
              <div style={{ maxWidth: 480 }}>
                <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 20 }}>予約設定 - {currentStore.name}</div>
                <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 8 }}>当日予約の受付締め切り</div>
                  <div style={{ fontSize: 12, color: "#aaa", marginBottom: 20 }}>予約希望時刻の何分前まで受け付けるか設定します</div>
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 24 }}>
                    {[30, 60, 90, 120].map(min => (
                      <button key={min} onClick={() => setLeadTime(min)} style={{ padding: "12px 20px", borderRadius: 12, border: `2px solid ${leadTime === min ? "#5a9e7a" : "#e8ddd0"}`, background: leadTime === min ? "#eaf5ec" : "white", color: leadTime === min ? "#3a5a3a" : "#888", fontSize: 14, fontWeight: leadTime === min ? 700 : 400, cursor: "pointer" }}>
                        {min}分前
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 13, color: "#7a9a7a", marginBottom: 20, background: "#f9f6f2", borderRadius: 10, padding: "10px 14px" }}>
                    現在の設定：<strong>予約時刻の{leadTime}分前</strong>まで受付
                  </div>
                  <button onClick={saveStoreSettings} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>保存する</button>
                </div>

                <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginTop: 20 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 4 }}>お客様側のキャンセル・変更（両院共通）</div>
                  <div style={{ fontSize: 12, color: "#aaa", marginBottom: 20 }}>マイページからの操作の締切です。管理画面からの操作はいつでもできます。保存すると両院に同じ値が入ります。</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 6 }}>キャンセル・変更の受付締切</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 14, color: "#555" }}>施術日の前日</span>
                    <input type="time" value={cancelDeadlineTime} onChange={e => setCancelDeadlineTime(e.target.value)}
                      style={{ padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 15 }} />
                    <span style={{ fontSize: 14, color: "#555" }}>まで</span>
                  </div>
                  <div style={{ fontSize: 12, color: "#aaa", marginBottom: 8 }}>空欄にすると締切なし（いつでもお客様側で操作できます）</div>
                  {/* 同意文（予約フォーム /first の7番）と HP /flow/ の7番は、この時刻を文字で書いている。設定を変えても自動では変わらない */}
                  <div style={{ fontSize: 12, color: "#8a5a00", background: "#fff8e1", border: "1px solid #f0d58a", borderRadius: 8, padding: "8px 12px", marginBottom: 18, lineHeight: 1.6, fontWeight: 700 }}>
                    ⚠ この時刻を変えたら、予約フォームの同意文（7番）と両院のHP /flow/ の7番も直してください。HP担当への連絡が必要です
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 6 }}>予約直後の猶予</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 14, color: "#555" }}>予約してから</span>
                    <input type="number" min="0" step="1" value={cancelGraceMinutes} onChange={e => setCancelGraceMinutes(e.target.value)}
                      style={{ width: 90, padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 15 }} />
                    <span style={{ fontSize: 14, color: "#555" }}>分以内</span>
                  </div>
                  <div style={{ fontSize: 12, color: "#aaa", marginBottom: 20 }}>締切を過ぎていても、予約してからこの時間内なら操作できます（押し間違いの救済）</div>
                  <div style={{ fontSize: 13, color: "#7a9a7a", marginBottom: 20, background: "#f9f6f2", borderRadius: 10, padding: "10px 14px" }}>
                    現在の設定：{cancelDeadlineTime
                      ? <><strong>施術日の前日{cancelDeadlineTime}</strong>まで受付{Number(cancelGraceMinutes) > 0 ? `（予約後${cancelGraceMinutes}分以内は締切後も可）` : ""}</>
                      : <strong>締切なし</strong>}
                  </div>
                  <button onClick={saveCancelDeadline} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>両院に保存する</button>
                </div>
              </div>
            )}

            {settingsSubTab === "tickets" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>金券テンプレート一覧</div>
                  <button onClick={() => setEditingTicketTemplate({ valid_days: 365 })} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>＋ 金券追加</button>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {giftTicketTemplates.length === 0 && <div style={{ textAlign: "center", padding: 40, background: "white", borderRadius: 16, color: "#aaa" }}>金券テンプレートがありません</div>}
                  {giftTicketTemplates.map(t => (
                    <div key={t.id} style={{ background: "white", borderRadius: 14, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>🎫 {t.name}</div>
                        <div style={{ fontSize: 12, color: "#888" }}>¥{t.face_value?.toLocaleString()}券 × {t.ticket_count ?? "—"}枚 ／ 販売価格 {t.sale_price != null ? `¥${t.sale_price.toLocaleString()}` : "未設定"} ／ 有効期限 {t.valid_days}日間</div>
                        {giftTicketTemplateSpec(t, "sell").error && <div style={{ fontSize: 11, color: "#e07070", marginTop: 2 }}>⚠️ {giftTicketTemplateSpec(t, "sell").error}</div>}
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button onClick={() => setEditingTicketTemplate(t)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>編集</button>
                        <button onClick={async () => { await dbFetch(`${DB_URL}/rest/v1/gift_ticket_templates?id=eq.${t.id}`, { method: "DELETE", headers }); fetchGiftTicketTemplates(); }} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #ffcccc", background: "white", color: "#e07070", fontSize: 12, cursor: "pointer" }}>削除</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          {settingsSubTab === "import" && (
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 16 }}>📥 顧客CSVインポート（リピッテ形式）</div>
                <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginBottom: 16 }}>
                  <div style={{ fontSize: 13, color: "#888", marginBottom: 16 }}>リピッテからエクスポートした「顧客名簿」CSVを選択してください。</div>
                  <input type="file" accept=".csv" onChange={async e => {
                    const file = e.target.files[0];
                    if (!file) return;
                    const buffer = await file.arrayBuffer();
                    const decoder = new TextDecoder('utf-16le');
                    const text = decoder.decode(buffer);
                    const lines = text.split('\n').filter(l => l.trim());
                    const rows = lines.slice(2).map(line => {
                      const cols = line.split('\t').map(c => c.replace(/^"|"$/g, '').replace(/^\uFEFF/, '').trim());
                      return {
                        name: (cols[1] + ' ' + cols[2]).trim(),
                        kana: (cols[3] + ' ' + cols[4]).trim(),
                        tel: cols[5]?.replace(/^'/, '').trim(),
                        email: cols[6]?.trim(),
                        first_visit: cols[7]?.split(' ')[0]?.trim(),
                        customer_number: cols[19]?.trim(),
                      };
                    }).filter(r => r.name && r.name !== ' ');
                    setImportData(rows);
                    setImportResult(null);
                    setImportProgress(0);
                  }} style={{ marginBottom: 16 }} />
                  {importData.length > 0 && (
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 8 }}>プレビュー：{importData.length}件</div>
                      <div style={{ background: "#f9f6f2", borderRadius: 10, padding: 12, marginBottom: 16 }}>
                        {importData.slice(0, 3).map((r, i) => (
                          <div key={i} style={{ fontSize: 12, color: "#555", marginBottom: 4 }}>{r.name}　{r.tel}　{r.customer_number}</div>
                        ))}
                        {importData.length > 3 && <div style={{ fontSize: 11, color: "#aaa" }}>...他{importData.length - 3}件</div>}
                      </div>
                      {importLoading ? (
                        <div>
                          <div style={{ background: "#e8e8e8", borderRadius: 20, height: 12, overflow: "hidden", marginBottom: 8 }}>
                            <div style={{ background: "#5a9e7a", height: "100%", borderRadius: 20, width: `${importProgress}%`, transition: "width 0.3s" }} />
                          </div>
                          <div style={{ fontSize: 13, color: "#888", textAlign: "center" }}>{Math.round(importProgress)}% 処理中...</div>
                        </div>
                      ) : (
                        <button onClick={async () => {
                          setImportLoading(true);
                          setImportProgress(0);
                          setImportResult(null);
                          let success = 0, skip = 0;
                          for (let i = 0; i < importData.length; i++) {
                            const r = importData[i];
                            // 電話番号で重複チェック（電話番号がある場合のみ）
                            if (r.tel && r.tel.length > 5) {
                              const check = await dbFetch(`${DB_URL}/rest/v1/customers?tel=eq.${r.tel}&select=id`, { headers });
                              const exists = await check.json();
                              if (exists && exists.length > 0) { skip++; setImportProgress((i + 1) / importData.length * 100); continue; }
                            }
                            await dbFetch(`${DB_URL}/rest/v1/customers`, {
                              method: "POST", headers,
                              body: JSON.stringify({ name: r.name, kana: r.kana, tel: r.tel, email: r.email, first_visit: r.first_visit || null, customer_number: r.customer_number, ...(r.email ? { notification_method: "email" } : {}) }),
                            });
                            success++;
                            setImportProgress((i + 1) / importData.length * 100);
                          }
                          setImportResult({ success, skip });
                          setImportLoading(false);
                        }} style={{ width: "100%", padding: "14px", borderRadius: 12, border: "none", background: "#5a9e7a", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                          取り込み開始（{importData.length}件）
                        </button>
                      )}
                      {importResult && (
                        <div style={{ marginTop: 16, background: "#eaf5ec", borderRadius: 12, padding: 16, textAlign: "center" }}>
                          <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>✅ 完了</div>
                          <div style={{ fontSize: 13, color: "#555", marginTop: 8 }}>成功：{importResult.success}件　スキップ（重複）：{importResult.skip}件</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

{tab === "checkin" && (
  <div>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
      <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", margin: 0 }}>🔲 QR受付 - {currentStore.name}</h2>
    </div>
    <div style={{ maxWidth: 800 }}>
      <div style={{ background: "white", borderRadius: 20, padding: 32, boxShadow: "0 4px 20px rgba(0,0,0,0.08)", marginBottom: 24, textAlign: "center" }}>
        <div style={{ fontSize: 48, marginBottom: 12 }}>🔲</div>
        <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 8 }}>QRコードをかざしてください</div>
        <div style={{ fontSize: 13, color: "#aaa", marginBottom: 20 }}>リーダーにかざすと自動で受付されます</div>
        <input
          autoFocus
          value={qrInput}
          onChange={e => setQrInput(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && qrInput) handleAdminQrInput(qrInput); }}
          style={{ width: "100%", padding: "14px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", textAlign: "center", outline: "none", color: "#aaa" }}
          placeholder="QRリーダー入力待ち..."
        />
        {checkinResult && (
          <div style={{ marginTop: 16, padding: "16px 24px", borderRadius: 14, background: checkinResult.status === "ok" ? "#eaf5ec" : "#fff0f0", border: `2px solid ${checkinResult.status === "ok" ? "#3a5a3a" : "#e07070"}`, fontSize: 16, fontWeight: 700, color: checkinResult.status === "ok" ? "#3a5a3a" : "#e07070" }}>
            {checkinResult.status === "ok" ? "✅ " : "❌ "}{checkinResult.message}
          </div>
        )}
      </div>
      <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>本日の受付済み（{todayReceived.length}名）</div>
      {todayReceived.length === 0 ? (
        <div style={{ textAlign: "center", padding: 32, background: "white", borderRadius: 16, color: "#aaa", fontSize: 13 }}>まだ受付がありません</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
          {todayReceived.map(b => (
            <div key={b.id} style={{ background: "white", borderRadius: 16, padding: "20px 16px", boxShadow: "0 2px 12px rgba(0,0,0,0.08)", borderTop: `4px solid ${statusColor(b.status)}`, textAlign: "center" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#1a1a1a", marginBottom: 4 }}>{b.customers?.name || "不明"} 様</div>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 8 }}>{b.booking_time} / {b.course_name}</div>
              <div style={{ fontSize: 12, background: statusColor(b.status), color: "white", borderRadius: 20, padding: "4px 12px", display: "inline-block" }}>{statusLabel(b.status)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  </div>
)}
        {tab === "checkout" && (
          <div style={{ maxWidth: 860, margin: "0 auto" }}>
            {!checkoutBooking ? (
              <div>
                <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", marginBottom: 8 }}>会計</h2>
                <div style={{ marginBottom: 16 }}>
                  <input type="date" defaultValue={checkoutListDate || formatDate(new Date())} onChange={e => { setCheckoutListDate(e.target.value || null); fetchTodayBookings(e.target.value); fetchCompletedBookings(e.target.value); }} style={{ padding: "10px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: "#3a5a3a" }} />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {todayBookings.length === 0 && <div style={{ textAlign: "center", padding: 40, color: "#aaa", background: "white", borderRadius: 16 }}>予約がありません</div>}
                  {todayBookings.map(b => (
                    <div key={b.id} style={{ background: "white", borderRadius: 16, padding: "20px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>{b.customers?.name || "未登録"}</div>
                          <div style={{ fontSize: 12, background: statusColor(b.status), color: "white", borderRadius: 20, padding: "2px 8px" }}>{statusLabel(b.status)}</div>
                        </div>
                        <div style={{ fontSize: 12, color: "#888" }}>{b.booking_time} / {b.course_name} / {b.staff_name}</div>
                      </div>
                      {b.status !== "completed" && b.status !== "cancelled" && (
                        <button onClick={() => startCheckout(b)} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>会計する</button>
                      )}
                    </div>
                  ))}
                </div>
                {completedBookings.length > 0 && (
                  <div style={{ marginTop: 24 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>✅ 会計済み</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {completedBookings.map(b => (
                        <div key={b.payment?.id || b.id} style={{ background: "white", borderRadius: 16, padding: "16px 20px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <div>
                              <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>{b.customers?.name || "未登録"}</div>
                              <div style={{ fontSize: 12, color: "#888" }}>{b.noBooking ? b.course_name : `${b.booking_time} / ${b.course_name} / ${b.staff_name}`}</div>
                              {b.booking_date && b.salesDate && b.booking_date !== b.salesDate && (
                                <div style={{ fontSize: 11, color: "#c06020", marginTop: 2 }}>予約日 {Number(b.booking_date.slice(5, 7))}/{Number(b.booking_date.slice(8, 10))} の施術分</div>
                              )}
                              {b.payment && <div style={{ fontSize: 13, color: "#5a9e7a", fontWeight: 700, marginTop: 4 }}>¥{b.payment.total?.toLocaleString()}</div>}
                            </div>
                            <div style={{ display: "flex", gap: 8 }}>
                              <button onClick={() => setSelectedCompletedPayment(selectedCompletedPayment?.id === b.id ? null : b)}
                                style={{ padding: "8px 14px", borderRadius: 10, border: "2px solid #5a9e7a", background: "white", color: "#5a9e7a", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                                {selectedCompletedPayment?.id === b.id ? "閉じる" : "詳細"}
                              </button>
                              {!b.noBooking && (
                                <button onClick={() => REVISE_WITHOUT_CANCEL ? openRevision(b) : revertPayment(b, { reopen: true })}
                                  style={{ padding: "8px 14px", borderRadius: 10, border: "2px solid #e07070", background: "white", color: "#e07070", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                                  修正
                                </button>
                              )}
                            </div>
                          </div>
                          {selectedCompletedPayment?.id === b.id && b.payment && (
                            <div style={{ marginTop: 12, padding: "12px", background: "#f9f6f2", borderRadius: 10 }}>
                              {!Array.isArray(b.paymentItems) && <div style={{ fontSize: 12, color: "#b71c1c", fontWeight: 700, padding: "4px 0" }}>明細を読み込めませんでした。画面を開き直してください。</div>}
                              {(b.paymentItems || []).map((item, i) => (
                                <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "4px 0", borderBottom: "1px solid #f0e8d8" }}>
                                  <span>{item.item_name}</span>
                                  <span>¥{(item.price * item.quantity).toLocaleString()}</span>
                                </div>
                              ))}
                              {b.payment.discount > 0 && (
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "4px 0", color: "#e07070" }}>
                                  <span>値引き{b.payment.discount_reason ? `（${b.payment.discount_reason}）` : ""}</span>
                                  <span>-¥{b.payment.discount?.toLocaleString()}</span>
                                </div>
                              )}
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 700, padding: "8px 0 4px", borderTop: "2px solid #e8ddd0", marginTop: 4 }}>
                                <span>合計</span>
                                <span>¥{b.payment.total?.toLocaleString()}</span>
                              </div>
                              <div style={{ fontSize: 11, color: "#888", marginTop: 4 }}>
                                {(b.payment.payment_method || "").split(",").map(id => PAYMENT_METHODS.find(m => m.id === id)?.name || id).join(" / ")}
                                {b.payment.payment_methods?.length > 0 && (
                                  <span>　{b.payment.payment_methods.map(pm => `${PAYMENT_METHODS.find(m => m.id === pm.method)?.name || pm.method}:¥${pm.amount?.toLocaleString()}`).join(" / ")}</span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : checkoutComplete ? (
              <div style={{ maxWidth: 480, margin: "0 auto", textAlign: "center", paddingTop: 40 }}>
                <div style={{ fontSize: 64, marginBottom: 16 }}>✅</div>
                <div style={{ fontSize: 22, fontWeight: 700, color: "#3a5a3a", marginBottom: 8 }}>会計完了！</div>
                <div style={{ fontSize: 14, color: "#7a9a7a", marginBottom: 32 }}>
                  {checkoutResult?.customerName} 様
                  {checkoutResult?.customerNumber && <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginTop: 6 }}>顧客番号 {checkoutResult.customerNumber}</div>}
                </div>
                <div style={{ background: "linear-gradient(135deg, #eaf5ec, #e0f0e8)", borderRadius: 16, padding: "24px", marginBottom: 24 }}>
                  <div style={{ fontSize: 13, color: "#7a9a7a", marginBottom: 4 }}>お支払い金額</div>
                  <div style={{ fontSize: 32, fontWeight: 700, color: "#3a5a3a" }}>{formatPrice(checkoutResult?.total || 0)}</div>
                  <div style={{ fontSize: 13, color: "#7a9a7a", marginTop: 8 }}>{checkoutResult?.paymentMethod?.split(",").map(id => PAYMENT_METHODS.find(m => m.id === id)?.name).join(" / ")}</div>
                </div>
                <div style={{ display: "flex", gap: 12 }}>
                  <button onClick={() => { setCheckoutBooking(null); setCheckoutComplete(false); }} style={{ flex: 1, padding: "14px", borderRadius: 14, border: "2px solid #5a9e7a", background: "white", color: "#5a9e7a", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>戻る</button>
                  <button onClick={printReceipt} style={{ flex: 1, padding: "14px", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>🖨️ レシート印刷</button>                </div>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 300 }}>
                  <div {...revisionLock} style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginBottom: 16 }}>
                    <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 16 }}>{checkoutBooking.customers?.name || "お客様"} 様の会計{checkoutRevision ? "（修正）" : ""}</div>
                    {!checkoutRevision && checkoutRetry?.leftover && (
                      <LoadErrorBand>⚠️ 保存に失敗し、作りかけの会計が残っている可能性があります。この画面を閉じずに、下の「会計を確定する」をもう一度押してください。</LoadErrorBand>
                    )}
                    {checkoutRevision && (() => {
                      const before = checkoutRevision.payment.total || 0;
                      return (
                        <div style={{ marginBottom: 16, padding: "12px 14px", borderRadius: 12, background: "#eef4fb", border: "1px solid #c8daf0", fontSize: 12, color: "#35557a", lineHeight: 1.7 }}>
                          {checkoutRevision.newPaymentId
                            ? <div style={{ fontWeight: 700, color: "#c62828" }}>⚠️ 新しい会計は保存しましたが、元の会計がまだ残っています。内容は変えられません。下の「修正を確定する」をもう一度押してください。直したいことがあれば、そのあとでもう一度「修正」を開いてください。</div>
                            : checkoutRevision.leftoverPaymentId
                              ? <div style={{ fontWeight: 700, color: "#c62828" }}>⚠️ 保存に失敗し、作りかけの会計が残っている可能性があります。下の「修正を確定する」をもう一度押してください。</div>
                              : <div style={{ fontWeight: 700 }}>確定するまで、元の会計は変わりません。「戻る」でやめられます。</div>}
                          <div>金券（使用・販売・プレゼント）は、元の会計のまま引き継いでいます。</div>
                          <div style={{ marginTop: 4, fontWeight: 700, color: before === total ? "#35557a" : "#c62828" }}>元の合計 {formatPrice(before)}{before === total ? "" : ` → いまの合計 ${formatPrice(total)}`}</div>
                          <button onClick={() => revertPayment({ ...checkoutBooking, payment: checkoutRevision.payment, paymentItems: checkoutRevision.items, salesDate: paymentSalesDate(checkoutRevision.payment) })} disabled={isSavingPayment || !!checkoutRevision.newPaymentId || !!checkoutRevision.leftoverPaymentId}
                            style={{ marginTop: 8, padding: "6px 12px", borderRadius: 8, border: "1px solid #e07070", background: "white", color: "#c05050", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
                            会計を取り消して、会計前に戻す
                          </button>
                        </div>
                      );
                    })()}
                    {(() => {
                      // 売上計上日：日報・会計一覧はこの日付で集計される
                      const bookingDate = checkoutBooking.booking_date || "";
                      const fmtMd = d => d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "";
                      const isPastBooking = bookingDate && bookingDate < jstToday();
                      const differsFromBooking = bookingDate && checkoutSalesDate && checkoutSalesDate !== bookingDate;
                      return (
                        <div style={{ marginBottom: 16, padding: "10px 14px", borderRadius: 12, background: "#f9f6f2" }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>売上計上日</span>
                            <input type="date" value={checkoutSalesDate} onChange={e => setCheckoutSalesDate(e.target.value)}
                              style={{ padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, color: "#3a5a3a" }} />
                          </div>
                          {isPastBooking && (
                            <div style={{ fontSize: 11, color: "#a06000", marginTop: 6 }}>この予約は{fmtMd(bookingDate)}です</div>
                          )}
                          {differsFromBooking && (
                            <div style={{ fontSize: 11, color: "#c06020", fontWeight: 700, marginTop: 4 }}>⚠️ 予約日（{fmtMd(bookingDate)}）とは別の日（{fmtMd(checkoutSalesDate)}）の売上として計上します</div>
                          )}
                        </div>
                      );
                    })()}
                    {connectedBooking && (
                      <div style={{ marginBottom: 16, padding: "12px 16px", borderRadius: 12, background: includeConnectedBooking ? "#e8f5ee" : "#f9f6f2", border: "2px solid " + (includeConnectedBooking ? "#52b788" : "#e8ddd0") }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div>
                            <div style={{ fontSize: 11, color: "#888", marginBottom: 2 }}>連続予約あり</div>
                            <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>{connectedBooking.course_name} も合算する</div>
                            <div style={{ fontSize: 11, color: "#aaa" }}>{connectedBooking.booking_time}〜 / {connectedBooking.course_duration}</div>
                          </div>
                          <button onClick={() => {
                            const newVal = !includeConnectedBooking;
                            setIncludeConnectedBooking(newVal);
                            if (newVal) {
                              const connCourse = courseMenus.find(c => c.id === connectedBooking.course_id) || { name: connectedBooking.course_name, price: 0 };
                              // 連続予約の行も、その予約の担当で院長料金を判定する（初回来院日は同じお客様なので取り直さない）
                              setCheckoutItems(prev => prev.find(i => i.connectedBookingId === connectedBooking.id) ? prev : [...prev, courseCheckoutItem(connCourse, connectedBooking, { connectedBookingId: connectedBooking.id })]);
                            } else {
                              setCheckoutItems(prev => prev.filter(i => i.connectedBookingId !== connectedBooking.id));
                            }
                          }} style={{ padding: "8px 14px", borderRadius: 10, border: "none", background: includeConnectedBooking ? "#52b788" : "#e8ddd0", color: includeConnectedBooking ? "white" : "#888", fontSize: 12, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}>
                            {includeConnectedBooking ? "✓ 合算中" : "合算する"}
                          </button>
                        </div>
                      </div>
                    )}
                    {(() => {
                      // 院長料金の表示（消せない控えめな帯）。新規・既存のどちらの金額を当てたか、新規かどうかを確認できなかったかを出す
                      const [sy, sm] = OWNER_NEW_PRICE_START.split("-").map(Number);
                      const candidate = !isBeforeOwnerAutoPrice(ownerPriceSalesDate) && checkoutItems.some(i => isOwnerCourseItem(i) && (i.ownerPrice || i.ownerPriceExisting));
                      const existingApplied = checkoutItems.some(i => i.ownerPriceKind === "existing");
                      if (candidate && ownerPriceCheck?.status === "loading") {
                        return <div style={{ marginBottom: 12, fontSize: 11, color: "#aaa" }}>料金を確認しています…</div>;
                      }
                      if (candidate && ownerPriceCheck?.status === "error") {
                        return <div style={{ marginBottom: 12, padding: "8px 12px", borderRadius: 10, background: "#fdf3e7", border: "1px solid #f0d9b5", fontSize: 12, color: "#a06000" }}>新規のお客様かどうかを確認できなかったため、{existingApplied ? "既存のお客様の院長料金（指名料込み）" : "メニューの価格"}にしています</div>;
                      }
                      const band = checkoutItems.some(i => i.ownerPriceKind === "new") ? `新料金（${sy}年${sm}月以降の新規のお客様）を適用しています`
                        : existingApplied ? "院長料金（既存のお客様・指名料込み）を適用しています" : null;
                      if (band) return <div style={{ marginBottom: 12, padding: "8px 12px", borderRadius: 10, background: "#eef6f0", border: "1px solid #cfe5d6", fontSize: 12, color: "#3a6a4a" }}>{band}</div>;
                      return null;
                    })()}
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
                      {checkoutItems.map((item, i) => (
                        <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px", background: "#f9f6f2", borderRadius: 10 }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 13, fontWeight: 600, color: "#3a5a3a" }}>{item.name}</div>
                            <div style={{ fontSize: 11, color: "#aaa" }}>{formatPrice(item.price)} × {item.quantity}</div>
                          </div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginRight: 12 }}>{formatPrice(item.price * item.quantity)}</div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <button onClick={() => updateQuantity(i, item.quantity - 1)} style={{ width: 24, height: 24, borderRadius: "50%", border: "1px solid #e8ddd0", background: "white", cursor: "pointer", fontSize: 14 }}>－</button>
                            <span style={{ fontSize: 13, minWidth: 16, textAlign: "center" }}>{item.quantity}</span>
                            <button onClick={() => updateQuantity(i, item.quantity + 1)} style={{ width: 24, height: 24, borderRadius: "50%", border: "1px solid #e8ddd0", background: "white", cursor: "pointer", fontSize: 14 }}>＋</button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div style={{ borderTop: "1px solid #f0ebe4", paddingTop: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                        <span style={{ fontSize: 13, color: "#888" }}>小計</span>
                        <span style={{ fontSize: 13, color: "#3a5a3a" }}>{formatPrice(subtotal)}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                        <span style={{ fontSize: 13, color: "#888" }}>割引</span>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ fontSize: 13, color: "#888" }}>¥</span>
                          <input type="number" {...numericInputProps} value={checkoutDiscount} onChange={e => setCheckoutDiscount(parseInt(e.target.value) || 0)} style={{ width: 80, padding: "4px 8px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, textAlign: "right" }} />
                        </div>
                      </div>
                      {checkoutDiscount > 0 && (
                        <div style={{ marginBottom: 8 }}>
                          <input ref={checkoutDiscountReasonRef} value={checkoutDiscountReason} onChange={e => setCheckoutDiscountReason(e.target.value)} placeholder="値引き理由を入力..." style={{ width: "100%", padding: "6px 10px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 12, boxSizing: "border-box" }} />
                        </div>
                      )}
                      <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 8, borderTop: "2px solid #e8ddd0" }}>
                        <span style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>合計</span>
                        <span style={{ fontSize: 20, fontWeight: 700, color: "#5a9e7a" }}>{formatPrice(total)}</span>
                      </div>
                    </div>
                  </div>
                  <div {...revisionLock} style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginBottom: 16 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>支払い方法</div>
                    {resolvedPaymentMethods.map((pm, idx) => {
                      const isTicket = pm.method === "ticket";
                      const hasSharedTickets = customerTickets.some(t => t.customer_id !== checkoutBooking?.customer_id);
                      const ticketRows = [
                        { key: "purchaseCount", type: "purchase", label: "購入金券", color: "#3a7a5a", border: "#b0d8b8", held: heldPurchaseTickets.length },
                        { key: "presentCount", type: "present", label: "プレゼント金券", color: "#c06020", border: "#f0c8a0", held: heldPresentTickets.length },
                      ];
                      // 修正中：元の会計から引き継いだ金券払い。使った金券も金額もそのまま
                      if (pm.carried) return (
                        <div key={idx} style={{ marginBottom: 8, padding: "10px 12px", borderRadius: 10, background: "#f9f6f2", border: "2px solid #e8ddd0", display: "flex", alignItems: "center", gap: 8 }}>
                          <div style={{ flex: 1, fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>🎫 ゆらり金券 {formatPrice(pm.amount || 0)}<div style={{ fontSize: 11, fontWeight: 400, color: "#888" }}>元の会計のまま（金券は動きません）</div></div>
                          <button onClick={reselectCarriedTickets} style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #b0d8b8", background: "white", color: "#3a7a5a", fontSize: 12, cursor: "pointer" }}>選び直す</button>
                          <button onClick={removeCarriedTickets} style={{ padding: "6px 10px", borderRadius: 8, border: "none", background: "#f0e8d8", color: "#e07070", cursor: "pointer" }}>✕</button>
                        </div>
                      );
                      return (
                      <div key={idx} style={{ marginBottom: 8 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <select value={pm.method} onChange={e => changePaymentMethodAt(idx, e.target.value)}
                            style={{ flex: 1, padding: "8px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                            {PAYMENT_METHODS.map(m => <option key={m.id} value={m.id}>{m.icon} {m.name}</option>)}
                          </select>
                          <span style={{ fontSize: 13, color: "#888" }}>¥</span>
                          {isTicket ? (
                            // 金券は使う金券の額面の合計で自動計算するため編集不可
                            <div title="使う金券の額面の合計で自動計算" style={{ width: 90, padding: "8px", borderRadius: 10, border: "2px solid #e8ddd0", background: "#f5f2ee", color: "#3a5a3a", fontSize: 13, fontWeight: 700, textAlign: "right" }}>{(pm.amount || 0).toLocaleString()}</div>
                          ) : (
                            <input type="number" {...numericInputProps} value={pm.amount || ""} onChange={e => setCheckoutPaymentMethods(checkoutPaymentMethods.map((p, i) => i === idx ? { ...p, amount: parseInt(e.target.value) || 0 } : p))}
                              style={{ width: 90, padding: "8px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13, textAlign: "right" }} />
                          )}
                          <button onClick={() => idx === 0
                            ? setCheckoutPaymentMethods(checkoutPaymentMethods.map((p, i) => i === 0 ? { method: "cash", amount: 0 } : p))
                            : setCheckoutPaymentMethods(checkoutPaymentMethods.filter((_, i) => i !== idx))}
                            style={{ padding: "6px 10px", borderRadius: 8, border: "none", background: "#f0e8d8", color: "#e07070", cursor: "pointer" }}>✕</button>
                        </div>
                        {isTicket && (
                          <div style={{ marginTop: 6, background: "#f9f6f2", borderRadius: 10, padding: "10px 12px" }}>
                            {customerTicketsLoadError && <TicketLoadErrorBand />}
                            <div style={{ fontSize: 12, color: "#555", marginBottom: 8 }}>
                              保有：購入 <b>{heldPurchaseTickets.length}</b>枚／プレゼント <b>{heldPresentTickets.length}</b>枚
                              {hasSharedTickets && <span style={{ fontSize: 10, color: "#888" }}>　※共有グループ含む</span>}
                            </div>
                            {ticketRows.map(r => (
                              <div key={r.key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                                <span style={{ fontSize: 12, fontWeight: 700, color: r.color }}>{r.label}</span>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                  <button onClick={() => changeTicketCountAt(idx, r.key, -1)} style={{ width: 28, height: 28, borderRadius: "50%", border: `1px solid ${r.border}`, background: "white", cursor: "pointer", fontSize: 15, color: r.color }}>－</button>
                                  <span style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", minWidth: 24, textAlign: "center" }}>{pm[r.key] || 0}</span>
                                  {/* 保有金券を読み込めていない間は増やせない（実在する金券が未登録扱いになるため） */}
                                  <button disabled={customerTicketsLoadError} onClick={() => { if (!customerTicketsLoadError) changeTicketCountAt(idx, r.key, 1); }} style={{ width: 28, height: 28, borderRadius: "50%", border: `1px solid ${r.border}`, background: customerTicketsLoadError ? "#eee" : "white", cursor: customerTicketsLoadError ? "not-allowed" : "pointer", fontSize: 15, color: customerTicketsLoadError ? "#bbb" : r.color }}>＋</button>
                                  <span style={{ fontSize: 11, color: "#888" }}>枚</span>
                                </div>
                              </div>
                            ))}
                            <div style={{ fontSize: 12, color: "#3a5a3a", textAlign: "right", marginTop: 4 }}>
                              {(pm.purchaseCount || 0) + (pm.presentCount || 0)}枚（額面の合計）= <b>{formatPrice(pm.amount || 0)}</b>
                            </div>
                            {ticketRows.filter(r => ticketOverCounts[r.type] > 0).map(r => (
                              <div key={r.type} style={{ marginTop: 6, padding: "6px 10px", borderRadius: 8, background: "#fff4e0", border: "1px solid #f0c060", color: "#a06000", fontSize: 12, fontWeight: 700 }}>
                                ⚠️ {r.label}：システム上の保有は{r.held}枚です。紙の金券ですか？
                                <div style={{ fontSize: 11, fontWeight: 400, marginTop: 2 }}>超過{ticketOverCounts[r.type]}枚はシステムから引き落とさず、未登録の金券として記録します。</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      );
                    })}
                    <button onClick={() => setCheckoutPaymentMethods([...checkoutPaymentMethods, { method: "cash", amount: 0 }])}
                      style={{ width: "100%", padding: "8px", borderRadius: 10, border: "2px dashed #e8ddd0", background: "white", color: "#aaa", fontSize: 13, cursor: "pointer", marginTop: 4 }}>
                      ＋ 支払い方法を追加
                    </button>
                    {(() => {
                      const paid = resolvedPaymentMethods.reduce((s, p) => s + p.amount, 0);
                      const diff = paid - total;
                      if (paid <= 0) return null;
                      if (diff === 0) {
                        return <div style={{ marginTop: 8, fontSize: 12, color: "#5a9e7a", fontWeight: 700 }}>✅ 金額が一致しています</div>;
                      }
                      // 不一致は見落とされやすいため、大きな赤字＋背景色で目立たせる
                      return (
                        <div role="alert" style={{ marginTop: 12, padding: "12px 16px", borderRadius: 12, background: "#fdecec", border: "2px solid #e04848", color: "#c62828", textAlign: "center" }}>
                          <div style={{ fontSize: 24, fontWeight: 800 }}>⚠️ {formatPrice(Math.abs(diff))} {diff < 0 ? "不足" : "超過"}</div>
                          <div style={{ fontSize: 12, fontWeight: 600, marginTop: 4 }}>合計 {formatPrice(total)} ／ 支払い内訳 {formatPrice(paid)}</div>
                        </div>
                      );
                    })()}
                  </div>
                  <div style={{ display: "flex", gap: 12 }}>
                    <button onClick={() => setCheckoutBooking(null)} disabled={isSavingPayment || !!checkoutRetry?.leftover || !!checkoutRevision?.newPaymentId || !!checkoutRevision?.leftoverPaymentId} style={{ flex: 1, padding: "14px", borderRadius: 14, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>戻る</button>
                    <button onClick={savePayment} disabled={isSavingPayment} style={{ flex: 2, padding: "14px", borderRadius: 14, border: "none", background: isSavingPayment ? "#aaa" : "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 15, fontWeight: 700, cursor: isSavingPayment ? "not-allowed" : "pointer" }}>{isSavingPayment ? "処理中..." : checkoutRevision ? "✓ 修正を確定する" : "✓ 会計を確定する"}</button>
                  </div>
                </div>
                <div {...revisionLock} style={{ width: 280, display: "flex", flexDirection: "column", gap: 16 }}>
                  <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>➕ サブメニューを追加</div>
                    {subMenus.filter(s => s.is_active).length === 0 ? (
                      <div style={{ color: "#aaa", fontSize: 13, textAlign: "center", padding: 20 }}>サブメニューが登録されていません</div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {subMenus.filter(s => s.is_active).map(s => (
                          <div key={s.id} onClick={() => addSubMenu(s)} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px", background: "#f9f6f2", borderRadius: 10, cursor: "pointer" }}>
                            <div style={{ fontSize: 13, fontWeight: 600, color: "#3a5a3a" }}>{s.name}</div>
                            <div style={{ fontSize: 13, fontWeight: 700, color: "#5a9e7a" }}>{formatPrice(s.price)}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>物販を追加</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <input
                        type="text" placeholder="品名"
                        value={checkoutFreeProduct.name}
                        onChange={e => setCheckoutFreeProduct(p => ({ ...p, name: e.target.value }))}
                        style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }}
                      />
                      <div style={{ display: "flex", gap: 8 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 11, color: "#7a9a7a", marginBottom: 3 }}>単価（円）</div>
                          <input
                            type="number" {...numericInputProps} min="0" placeholder="0"
                            value={checkoutFreeProduct.price}
                            onChange={e => setCheckoutFreeProduct(p => ({ ...p, price: e.target.value }))}
                            style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }}
                          />
                        </div>
                        <div style={{ width: 72 }}>
                          <div style={{ fontSize: 11, color: "#7a9a7a", marginBottom: 3 }}>数量</div>
                          <input
                            type="number" {...numericInputProps} min="1"
                            value={checkoutFreeProduct.quantity}
                            onChange={e => setCheckoutFreeProduct(p => ({ ...p, quantity: Math.max(1, parseInt(e.target.value) || 1) }))}
                            style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }}
                          />
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          if (!checkoutFreeProduct.name || !checkoutFreeProduct.price) return;
                          setCheckoutItems(prev => [...prev, {
                            type: "product",
                            name: checkoutFreeProduct.name,
                            price: parseInt(checkoutFreeProduct.price) || 0,
                            quantity: checkoutFreeProduct.quantity,
                          }]);
                          setCheckoutFreeProduct({ name: "", price: "", quantity: 1 });
                        }}
                        disabled={!checkoutFreeProduct.name || !checkoutFreeProduct.price}
                        style={{ width: "100%", padding: "9px", borderRadius: 10, border: "none", background: checkoutFreeProduct.name && checkoutFreeProduct.price ? "linear-gradient(135deg, #5a9e7a, #3a7a5a)" : "#e8ddd0", color: checkoutFreeProduct.name && checkoutFreeProduct.price ? "white" : "#bbb", fontSize: 13, fontWeight: 700, cursor: checkoutFreeProduct.name && checkoutFreeProduct.price ? "pointer" : "not-allowed" }}>
                        ＋ 追加
                      </button>
                    </div>
                  </div>
                  <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>🎫 金券</div>
                    {checkoutBooking?.customer_id ? (
                      <>
                        {/* 保有枚数（使用は「支払い方法」で金券を選び、枚数で指定する） */}
                        <div style={{ marginBottom: 16 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", marginBottom: 8 }}>保有枚数</div>
                          {customerTicketsLoadError && <TicketLoadErrorBand />}
                          {customerTicketsLoadError ? null : customerTickets.length === 0 ? (
                            <div style={{ fontSize: 13, color: "#aaa", textAlign: "center", padding: 12 }}>金券がありません</div>
                          ) : (
                            <>
                              {[
                                { type: "purchase", label: "A. 購入金券", color: "#5a9e7a", bg: "#f0f8f4" },
                                { type: "present", label: "B. プレゼント金券", color: "#e07b39", bg: "#fff8f0" },
                              ].map(r => {
                                const list = customerTickets.filter(t => t.ticket_type === r.type);
                                if (list.length === 0) return null;
                                return (
                                  <div key={r.type} style={{ background: r.bg, borderRadius: 12, padding: "10px 14px", marginBottom: 8 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: r.color }}>{r.label}（{list.length}枚）{list.some(t => t.customer_id !== checkoutBooking.customer_id) && <span style={{ fontSize: 10, color: "#888", fontWeight: 400 }}>　※共有含む</span>}</div>
                                    <div style={{ fontSize: 10, color: "#aaa", marginTop: 4 }}>最短期限: {list[0]?.expires_at}</div>
                                  </div>
                                );
                              })}
                            </>
                          )}
                          <div style={{ fontSize: 10, color: "#888", marginTop: 4 }}>※ 使用するときは「支払い方法」で「ゆらり金券」を選び、枚数を指定してください（会計確定時に引き落とします）</div>
                        </div>

                        {/* 金券販売 */}
                        <div style={{ borderTop: "1px solid #f0ebe4", paddingTop: 14, marginBottom: 14 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", marginBottom: 8 }}>🎫 販売</div>
                          <select value={checkoutSellTicketId || ""} onChange={e => setCheckoutSellTicketId(e.target.value)}
                            style={{ width: "100%", padding: "8px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13, background: "white", marginBottom: 8, boxSizing: "border-box" }}>
                            <option value="">金券を選択</option>
                            {giftTicketTemplates.filter(t => t.is_active).map(t => (
                              <option key={t.id} value={t.id}>{t.name}（¥{t.face_value?.toLocaleString()}券×{t.ticket_count ?? "—"}枚／販売価格 {t.sale_price != null ? `¥${t.sale_price.toLocaleString()}` : "未設定"}）</option>
                            ))}
                          </select>
                          <button onClick={async () => {
                            if (!checkoutSellTicketId) return;
                            const template = giftTicketTemplates.find(t => t.id === checkoutSellTicketId);
                            if (!template) return;
                            // 1枚の額面（face_value に入れる）とセットの販売価格（会計明細に入れる）は別の値
                            const spec = giftTicketTemplateSpec(template, "sell");
                            if (spec.error) { alert(spec.error); return; }
                            const count = spec.ticketCount;
                            const today = new Date();
                            const expires = new Date(today);
                            expires.setFullYear(expires.getFullYear() + 1);
                            const groupId = crypto.randomUUID();
                            setIsIssuingGiftTicket(true);
                            try {
                              const beforeState = await captureGiftTicketState(checkoutBooking.customer_id);
                              const row = {
                                store_id: currentStore.id,
                                customer_id: checkoutBooking.customer_id,
                                ticket_type: "purchase",
                                purchase_group_id: groupId,
                                ticket_name: template.name,
                                face_value: spec.faceValue,
                                issued_at: formatDate(today),
                                expires_at: formatDate(expires),
                                status: "active",
                                booking_id: checkoutBooking.id,
                                checkout_action: "sold_at_checkout",
                                notes: checkoutIssueNotes("sold_at_checkout", checkoutBooking.id),
                              };
                              // 全枚数を1回で発行する。1枚でも欠けたら1枚も残さず、会計明細にも追加しない
                              const result = await issueGiftTicketsAllOrNothing(Array.from({ length: count }, () => ({ ...row })));
                              if (!result.ok) {
                                await fetchCustomerTickets(checkoutBooking.customer_id);
                                alert(`⚠️ 金券の発行に失敗しました。会計は確定していません。\n\n${template.name}は1枚も発行されておらず、会計の明細にも追加していません。\n通信状態を確認して、もう一度「販売して発行」を押してください。${result.cleanupFailed ? giftIssueCleanupNote(checkoutBooking.customers?.name) : ""}`);
                                return;
                              }
                              await logGiftTicketAction("sell", checkoutBooking.customer_id, beforeState, await captureGiftTicketState(checkoutBooking.customer_id));
                              await fetchCustomerTickets(checkoutBooking.customer_id);
                              setCheckoutSellTicketId("");
                              // 合計に追加。会計確定時（savePayment）に、この発行グループの金券が全枚数そろっているかを再確認する
                              // 修正で戻した同じ金券の行があれば、行は増やさず（金額も当時のまま）、発行した金券をその行に結びつける
                              setCheckoutItems(prev => {
                                const idx = prev.findIndex(i => isRestoredTicketItemOf(i, template.name));
                                if (idx < 0) return [...prev, { type: "gift", name: `金券販売 ${template.name}`, price: spec.salePrice, quantity: 1, ticketGroupId: groupId, ticketCount: count }];
                                return prev.map((i, k) => k === idx ? { ...i, needsTicketReissue: false, ticketGroupId: groupId, ticketCount: count } : i);
                              });
                              alert(`${template.name}を${count}枚発行しました`);
                            } finally {
                              setIsIssuingGiftTicket(false);
                            }
                          }} disabled={!checkoutSellTicketId || isIssuingGiftTicket}
                            style={{ width: "100%", padding: "9px", borderRadius: 10, border: "none", background: checkoutSellTicketId ? "linear-gradient(135deg, #5a9e7a, #3a7a5a)" : "#e8ddd0", color: checkoutSellTicketId ? "white" : "#bbb", fontSize: 13, fontWeight: 700, cursor: checkoutSellTicketId ? "pointer" : "not-allowed" }}>
                            💳 販売して発行
                          </button>
                        </div>

                        {/* 金券プレゼント */}
                        <div style={{ borderTop: "1px solid #f0ebe4", paddingTop: 14 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "#e0a040", marginBottom: 8 }}>🎁 プレゼント</div>
                          <select value={checkoutPresentTicketId || ""} onChange={e => setCheckoutPresentTicketId(e.target.value)}
                            style={{ width: "100%", padding: "8px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13, background: "white", marginBottom: 8, boxSizing: "border-box" }}>
                            <option value="">金券を選択</option>
                            {giftTicketTemplates.filter(t => t.is_active).map(t => (
                              <option key={t.id} value={t.id}>{t.name}（¥{t.face_value?.toLocaleString()}券×1枚）</option>
                            ))}
                          </select>
                          <button onClick={async () => {
                            if (!checkoutPresentTicketId) return;
                            const template = giftTicketTemplates.find(t => t.id === checkoutPresentTicketId);
                            if (!template) return;
                            const spec = giftTicketTemplateSpec(template, "present");
                            if (spec.error) { alert(spec.error); return; }
                            const today = new Date();
                            const expires = new Date(today);
                            expires.setFullYear(expires.getFullYear() + 1);
                            setIsIssuingGiftTicket(true);
                            try {
                              const beforeState = await captureGiftTicketState(checkoutBooking.customer_id);
                              const result = await issueGiftTicketsAllOrNothing([{
                                store_id: currentStore.id,
                                customer_id: checkoutBooking.customer_id,
                                ticket_type: "present",
                                purchase_group_id: crypto.randomUUID(),
                                ticket_name: template.name,
                                face_value: spec.faceValue,
                                issued_at: formatDate(today),
                                expires_at: formatDate(expires),
                                status: "active",
                                booking_id: checkoutBooking.id,
                                checkout_action: "gifted_at_checkout",
                                notes: checkoutIssueNotes("gifted_at_checkout", checkoutBooking.id),
                              }]);
                              if (!result.ok) {
                                await fetchCustomerTickets(checkoutBooking.customer_id);
                                alert(`⚠️ 金券のプレゼントに失敗しました。\n\n${template.name}は発行されていません。\n通信状態を確認して、もう一度「プレゼントとして発行」を押してください。${result.cleanupFailed ? giftIssueCleanupNote(checkoutBooking.customers?.name) : ""}`);
                                return;
                              }
                              await logGiftTicketAction("gift", checkoutBooking.customer_id, beforeState, await captureGiftTicketState(checkoutBooking.customer_id));
                              await fetchCustomerTickets(checkoutBooking.customer_id);
                              setCheckoutPresentTicketId("");
                              alert(`${template.name}を1枚プレゼントしました`);
                            } finally {
                              setIsIssuingGiftTicket(false);
                            }
                          }} disabled={!checkoutPresentTicketId || isIssuingGiftTicket}
                            style={{ width: "100%", padding: "9px", borderRadius: 10, border: "none", background: checkoutPresentTicketId ? "linear-gradient(135deg, #e0a040, #c07020)" : "#e8ddd0", color: checkoutPresentTicketId ? "white" : "#bbb", fontSize: 13, fontWeight: 700, cursor: checkoutPresentTicketId ? "pointer" : "not-allowed" }}>
                            🎁 プレゼントとして発行
                          </button>
                        </div>
                      </>
                    ) : (
                      <div style={{ color: "#aaa", fontSize: 12, textAlign: "center", padding: 12 }}>顧客情報がある予約のみ金券を利用できます</div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {changeBookingModal && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ background: "white", borderRadius: 20, padding: 28, width: 360, boxShadow: "0 8px 32px rgba(0,0,0,0.15)", maxHeight: "90vh", overflowY: "auto" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 4 }}>📝 予約変更</div>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 20 }}>{changeBookingModal.customers?.name || ""}様 → {changeBookingModal.booking_date} {changeBookingModal.booking_time}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>新しい日付</div>
                  <input type="date" value={changeBookingForm.booking_date || ""} onChange={e => setChangeBookingForm({ ...changeBookingForm, booking_date: e.target.value })}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box" }} />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>新しい時間</div>
                  <select value={changeBookingForm.booking_time || ""} onChange={e => setChangeBookingForm({ ...changeBookingForm, booking_time: e.target.value })}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                    <option value="">選択してください</option>
                    {["09:00","09:30","10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00","19:30","20:00","20:30"].map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>担当スタッフ</div>
                  <select value={changeBookingForm.staff_id || ""} onChange={e => setChangeBookingForm({ ...changeBookingForm, staff_id: e.target.value })}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                    <option value="">選択してください</option>
                    {/* そのメニューを担当できるスタッフだけ（専任スタッフ → 担当カテゴリ） */}
                    {staffMembers.filter(s => !changeBookingForm.course_id || canStaffHandleCourse(s, courseMenus.find(c => c.id === changeBookingForm.course_id))).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>コース</div>
                  <select value={changeBookingForm.course_id || ""} onChange={e => {
                    const course = courseMenus.find(c => c.id === e.target.value);
                    const staffOk = !changeBookingForm.staff_id || !course || canStaffHandleCourse(staffMembers.find(s => s.id === changeBookingForm.staff_id), course);
                    setChangeBookingForm({ ...changeBookingForm, course_id: e.target.value, course_duration: course?.duration || "30分", staff_id: staffOk ? changeBookingForm.staff_id : "" });
                  }}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                    <option value="">選択してください</option>
                    {courseMenus.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>所要時間</div>
                  <select value={changeBookingForm.course_duration || "30分"} onChange={e => setChangeBookingForm({ ...changeBookingForm, course_duration: e.target.value })}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                    {["30分", "60分", "90分", "120分", "150分"].map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <button onClick={saveChangeBooking} disabled={isSavingChangeBooking || !changeBookingForm.booking_date || !changeBookingForm.booking_time || !changeBookingForm.course_id}
                  style={{ width: "100%", padding: "14px", borderRadius: 12, border: "none", background: !isSavingChangeBooking && changeBookingForm.booking_date && changeBookingForm.booking_time && changeBookingForm.course_id ? "#5a9e7a" : "#e8ddd0", color: "white", fontSize: 14, fontWeight: 700, cursor: !isSavingChangeBooking && changeBookingForm.booking_date && changeBookingForm.booking_time && changeBookingForm.course_id ? "pointer" : "not-allowed" }}>
                  {isSavingChangeBooking ? "変更中..." : "変更を確定する"}
                </button>
                <button onClick={() => { setChangeBookingModal(null); setChangeBookingForm({}); }}
                  style={{ width: "100%", padding: "10px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#aaa", fontSize: 13, cursor: "pointer" }}>
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        )}

        {durationEditModal && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 1001, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ background: "white", borderRadius: 20, padding: 28, width: 320, boxShadow: "0 8px 32px rgba(0,0,0,0.15)" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 4 }}>⏱ 所要時間を変える</div>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>{durationEditModal.booking.customers?.name || ""}様 {durationEditModal.booking.booking_date} {durationEditModal.booking.booking_time}</div>
              <div style={{ fontSize: 11, color: "#aaa", marginBottom: 20 }}>予約番号はそのままで、お客様への通知は送りません</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>所要時間</div>
                  <select value={durationEditModal.value} onChange={e => setDurationEditModal(m => m && { ...m, value: e.target.value })}
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                    {durationOptionsFor(durationEditModal.value).map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <button onClick={saveBookingDuration} disabled={isSavingDuration}
                  style={{ width: "100%", padding: "14px", borderRadius: 12, border: "none", background: !isSavingDuration ? "#5a9e7a" : "#e8ddd0", color: "white", fontSize: 14, fontWeight: 700, cursor: !isSavingDuration ? "pointer" : "not-allowed" }}>
                  {isSavingDuration ? "変更中..." : "変更を確定する"}
                </button>
                <button onClick={() => setDurationEditModal(null)} disabled={isSavingDuration}
                  style={{ width: "100%", padding: "10px", borderRadius: 12, border: "2px solid #e8ddd0", background: "white", color: "#aaa", fontSize: 13, cursor: "pointer" }}>
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        )}

        {blockModal && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ background: "white", borderRadius: 20, padding: 28, width: 320, boxShadow: "0 8px 32px rgba(0,0,0,0.15)" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a", marginBottom: 4 }}>⏰ {blockModal.time}</div>
              <div style={{ fontSize: 13, color: "#888", marginBottom: 20 }}>{staffList.find(s => s.id === blockModal.staffId)?.name}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <button onClick={() => { setBlockModal(null); setDirectBookingStore(currentStore.id); setDirectBookingModal({ date: selectedDate, staffId: blockModal.staffId, time: blockModal.time, storeId: currentStore.id }); setDirectBookingForm({ staff_id: blockModal.staffId, booking_time: blockModal.time }); setCustomerSearchQuery(""); setCustomerSearchResult(null); fetchCourseMenus(); }}
                  style={{ padding: "14px", borderRadius: 12, border: "none", background: "#5a9e7a", color: "white", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                  📅 予約を入れる
                </button>
                <div style={{ background: "#f9f6f2", borderRadius: 12, padding: 16 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a", marginBottom: 10 }}>🔒 ブロックする</div>
                  <div style={{ marginBottom: 8 }}>
                    <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>時間</div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {[1,2,3,4,5].map(n => (
                        <button key={n} onClick={() => setBlockDuration(n)}
                          style={{ padding: "6px 12px", borderRadius: 8, border: `2px solid ${blockDuration === n ? "#e07070" : "#e8ddd0"}`, background: blockDuration === n ? "#fdf0f0" : "white", color: blockDuration === n ? "#e07070" : "#888", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                          {n * 30}分
                        </button>
                      ))}
                    </div>
                  </div>
                  <input value={blockReason} onChange={e => setBlockReason(e.target.value)} placeholder="理由（例：社内研修）" style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "2px solid #e8ddd0", fontSize: 13, boxSizing: "border-box", marginBottom: 10 }} />
                  <button onClick={addBlock} style={{ width: "100%", padding: "10px", borderRadius: 10, border: "none", background: "#e07070", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                    🔒 ブロックする
                  </button>
                </div>
                <button onClick={() => { setBlockModal(null); setBlockReason(""); setBlockDuration(1); }} style={{ padding: "10px", borderRadius: 10, border: "2px solid #e8ddd0", background: "white", color: "#aaa", fontSize: 13, cursor: "pointer" }}>
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === "calendar" && (
          <div>
            {bookingForCustomer && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, background: "#eaf5ec", border: "2px solid #5a9e7a", borderRadius: 12, padding: "12px 16px", marginBottom: 12 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a" }}>
                  📅 {bookingForCustomer.name} 様の予約を入れます。空いている枠を選んでください。
                </div>
                <button onClick={() => setBookingForCustomer(null)} style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, fontWeight: 700, cursor: "pointer", flexShrink: 0 }}>やめる</button>
              </div>
            )}
            <div
              onDragOver={draggedBooking && !draggedBooking.isStaged ? (e => { e.preventDefault(); setDragOverStaging(true); }) : undefined}
              onDragLeave={draggedBooking && !draggedBooking.isStaged ? (() => setDragOverStaging(false)) : undefined}
              onDrop={draggedBooking && !draggedBooking.isStaged ? (e => { e.preventDefault(); dropToStaging(); }) : undefined}
              style={{ marginBottom: 8 }}
            >
              <div style={{ background: dragOverStaging ? "#d4f0dc" : stagedBookings.length > 0 ? "#f0f8f4" : "#f9f9f9", border: `2px dashed ${dragOverStaging ? "#5a9e7a" : stagedBookings.length > 0 ? "#a0d4b8" : "#e0e0e0"}`, borderRadius: 12, padding: "10px 16px", transition: "all 0.15s" }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "#7a9a7a", marginBottom: stagedBookings.length > 0 ? 8 : 0 }}>
                    📌 仮置きエリア{stagedBookings.length > 0 ? `（${stagedBookings.length}件）` : "　← 予約をここにドロップで仮置き"}
                  </div>
                  {stagedBookings.length > 0 && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {stagedBookings.map(b => (
                        <div key={b.id}
                          draggable={true}
                          onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; setDraggedBooking({ ...b, isStaged: true }); }}
                          onDragEnd={() => { setDraggedBooking(null); setDragOverCell(null); }}
                          style={{ display: "flex", alignItems: "center", gap: 6, background: "white", border: "2px solid #a0d4b8", borderRadius: 10, padding: "6px 10px", cursor: "grab", opacity: draggedBooking?.id === b.id ? 0.5 : 1 }}
                        >
                          <div>
                            <div style={{ fontSize: 12, fontWeight: 700, color: "#3a5a3a" }}>{b.customers?.name || "予約"}</div>
                            <div style={{ fontSize: 10, color: "#888" }}>元：{b.booking_date} {b.booking_time}　{b.staff_name}</div>
                          </div>
                          <button onClick={() => setStagedBookings(prev => prev.filter(s => s.id !== b.id))}
                            style={{ border: "none", background: "none", color: "#e07070", fontSize: 16, cursor: "pointer", padding: "0 2px", lineHeight: 1 }}>×</button>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
            </div>
            <div style={{ display: "flex", gap: 16, flexWrap: "nowrap", alignItems: "flex-start" }}>
              <div style={{ background: "white", borderRadius: 16, padding: 16, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", minWidth: 240 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                <button onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth()-1, 1))} style={{ border: "none", background: "none", fontSize: 20, cursor: "pointer", color: "#5a9e7a" }}>‹</button>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>{currentMonth.getFullYear()}年{currentMonth.getMonth()+1}月</div>
                  <button onClick={() => { const today = new Date(); setCurrentMonth(new Date(today.getFullYear(), today.getMonth(), 1)); setSelectedDate(today); fetchAll(today); }} style={{ padding: "2px 10px", borderRadius: 6, border: "2px solid #5a9e7a", background: "#eaf5ec", color: "#3a5a3a", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>今日</button>
                </div>
                <button onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth()+1, 1))} style={{ border: "none", background: "none", fontSize: 20, cursor: "pointer", color: "#5a9e7a" }}>›</button>              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginBottom: 8 }}>
                {DAYS_JP.map(d => <div key={d} style={{ textAlign: "center", fontSize: 11, color: "#aaa", padding: "4px 0" }}>{d}</div>)}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 }}>
                {getDaysInMonth(currentMonth).map((d, i) => {
                  if (!d) return <div key={i} />;
                  const isSelected = selectedDate && d.toDateString() === selectedDate.toDateString();
                  const isToday = d.toDateString() === new Date().toDateString();
                  const dayIdx = d.getDay();
                  const dateStr = formatDate(d);
                  const hasBooking = monthBookingDates.has(dateStr);
                  return (
                    <div key={i} onClick={() => setSelectedDate(d)} style={{ textAlign: "center", padding: "8px 4px", borderRadius: 8, cursor: "pointer", background: isSelected ? "#3a5a3a" : isToday ? "#eaf5ec" : "white", color: isSelected ? "white" : dayIdx === 0 ? "#e07070" : dayIdx === 6 ? "#7090e0" : "#3a5a3a", fontWeight: isToday ? 700 : 400, fontSize: 13, border: hasBooking && !isSelected ? "2px solid #e07070" : isToday && !isSelected ? "2px solid #5a9e7a" : "2px solid transparent" }}>                      {d.getDate()}
                    </div>
                  );
                })}
              </div>
            </div>
            {selectedDate && (
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ background: "white", borderRadius: 16, padding: 20, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginBottom: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                    <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>{selectedDate.getMonth()+1}月{selectedDate.getDate()}日（{DAYS_JP[selectedDate.getDay()]}）</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {["09:00","09:30"].map(t => (
                        <button key={t} onClick={() => toggleSlot(t)} style={{ padding: "6px 12px", borderRadius: 8, border: `2px solid ${isSlotExtended(t) ? "#5a9e7a" : "#e8ddd0"}`, background: isSlotExtended(t) ? "#eaf5ec" : "white", color: isSlotExtended(t) ? "#3a5a3a" : "#aaa", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>{isSlotExtended(t) ? "✓" : ""} {t}追加</button>
                      ))}
                      {["13:30","14:00","14:30"].map(t => (
                        <button key={t} onClick={() => toggleBreakSlot(t)} style={{ padding: "6px 12px", borderRadius: 8, border: `2px solid ${isSlotBreakReleased(t) ? "#e0a040" : "#e8ddd0"}`, background: isSlotBreakReleased(t) ? "#fdf5f0" : "white", color: isSlotBreakReleased(t) ? "#e0a040" : "#aaa", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>{isSlotBreakReleased(t) ? "✓" : ""} {t}解放</button>
                      ))}
                      {["20:00","20:30"].map(t => (
                        <button key={t} onClick={() => toggleSlot(t)} style={{ padding: "6px 12px", borderRadius: 8, border: `2px solid ${isSlotExtended(t) ? "#5a9e7a" : "#e8ddd0"}`, background: isSlotExtended(t) ? "#eaf5ec" : "white", color: isSlotExtended(t) ? "#3a5a3a" : "#aaa", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>{isSlotExtended(t) ? "✓" : ""} {t}追加</button>
                      ))}
                    </div>
                  </div>
                </div>
                {loading ? <div style={{ textAlign: "center", padding: 40, color: "#aaa" }}>読み込み中...</div> : (<>
                  {renderBookingLoadError(true)}
                  {renderScheduleLoadError()}
                  {(() => {
                    // 枠に載らない予約（非在籍スタッフ担当・時刻の列がない・前の予約と重なる等）も見落とさないよう一覧で出す
                    const hidden = [
                      ...unplacedBookings(bookings, staffList).map(b => ({ b, storeName: currentStore.name, main: true })),
                      ...unplacedBookings(subBookings, subStaffList).map(b => ({ b, storeName: subStoreName, main: false })),
                    ];
                    if (hidden.length === 0) return null;
                    return (
                      <div style={{ background: "#fdecea", border: "2px solid #d32f2f", borderRadius: 12, padding: "12px 16px", marginBottom: 12 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: "#d32f2f", marginBottom: 6 }}>⚠ カレンダーの枠に表示できない予約が{hidden.length}件あります（指名なし、または担当スタッフ・時刻をご確認ください）</div>
                        {hidden.map(({ b, storeName, main }) => (
                          <div key={b.id} onClick={main ? () => setSelectedBooking(b) : undefined} style={{ fontSize: 12, color: "#3a3a3a", padding: "2px 0", cursor: main ? "pointer" : "default" }}>
                            {b.booking_time} {b.customers?.name || "予約"}様 / {b.course_name || ""} / 担当：{b.staff_id === "any" ? "指名なし" : (b.staff_name || b.staff_id || "未設定")}（{storeName}）
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                  <div style={{ background: "white", borderRadius: 16, overflow: "auto", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                    <table style={{ borderCollapse: "collapse", minWidth: "100%" }}>
                      <thead>
                        <tr style={{ background: "#f5f5f5" }}>
                          <th style={{ padding: "10px 16px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", minWidth: 100, position: "sticky", left: 0, background: "#f5f5f5", zIndex: 1 }}>スタッフ</th>
                          {timeSlots.map(time => {
                            const isBreak = BREAK_SLOTS.includes(time);
                            const isExt = ["09:00","09:30","20:00","20:30"].includes(time) && isSlotExtended(time);
                            const breakActive = isBreak && !isSlotBreakReleased(time);
                            return <th key={time} style={{ padding: "6px 4px", textAlign: "center", fontSize: 11, fontWeight: 700, color: breakActive ? "#e0a040" : isExt ? "#5a9e7a" : "#7a9a7a", minWidth: 38, borderLeft: "1px solid #f0ebe4", background: breakActive ? "#fdf5f0" : isExt ? "#f0f8f4" : "#f5f5f5" }}>{time}{breakActive && <div style={{ fontSize: 9, color: "#e0a040" }}>休憩</div>}{isExt && <div style={{ fontSize: 9, color: "#5a9e7a" }}>拡張</div>}</th>;
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {/* ── メイン院（ログイン院）ラベル ── */}
                        <tr style={{ background: "#eaf5ec" }}>
                          <td colSpan={timeSlots.length + 1} style={{ padding: "6px 16px", borderTop: "1px solid #f0ebe4" }}>
                            <div style={{ position: "sticky", left: 16, display: "inline-block", fontSize: 12, fontWeight: 700, color: "#3a5a3a" }}>🏥 {currentStore.name}（メイン）</div>
                          </td>
                        </tr>
                        {/* スタッフが0件のまま黙って空にしない（その日の予約が一切見えなくなるため） */}
                        {staffList.length === 0 && (
                          <tr><td colSpan={timeSlots.length + 1} style={{ padding: "12px 16px", background: "#fdecea", borderTop: "2px solid #d32f2f", borderBottom: "2px solid #d32f2f" }}>
                            <div style={{ position: "sticky", left: 16, display: "inline-block", fontSize: 13, fontWeight: 700, color: "#d32f2f" }}>
                              ⚠ {currentStore.name}のスタッフを表示できません。予約が見えていない可能性があります。
                              <button onClick={() => { fetchStaffMembers(); if (selectedDate) { fetchAll(selectedDate); fetchSubAll(selectedDate); } }} style={{ marginLeft: 12, padding: "4px 12px", borderRadius: 8, border: "2px solid #d32f2f", background: "white", color: "#d32f2f", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>再読み込み</button>
                              <div style={{ fontSize: 11, fontWeight: 400, color: "#a33", marginTop: 4 }}>直らない場合はログアウトしてログインし直してください。{staffLoadError ? `（エラー：${staffLoadError.slice(0, 120)}）` : staffMembers.length > 0 ? "（在籍中のスタッフが0人です）" : ""}</div>
                            </div>
                          </td></tr>
                        )}
                        {staffList.map(s => (
                          <tr key={s.id} style={{ borderTop: "1px solid #f0ebe4" }}>
                            <td style={{ padding: "8px 16px", fontSize: 12, fontWeight: 700, color: isOnShift(s.id) ? "#3a5a3a" : "#ccc", position: "sticky", left: 0, background: "white", zIndex: 1, minWidth: 100 }}>{s.name}{!isOnShift(s.id) ? <div style={{ fontSize: 10, color: "#ccc" }}>休み</div> : shiftLabel(shifts, s.id) && <div style={{ fontSize: 10, color: "#aaa", fontWeight: 400 }}>{shiftLabel(shifts, s.id)}</div>}{bookings.some(b => b.staff_id === s.id && b.status !== "cancelled" && !isOnShiftAt(s.id, b.booking_time)) && <div style={{ fontSize: 10, color: "#d32f2f", fontWeight: 700 }}>⚠シフト外の予約あり</div>}</td>
                            {(() => {
                              const cells = [];
                              const skipSlots = new Set();
                              timeSlots.forEach(time => {
                                if (skipSlots.has(time)) return;
                                const isBreak = BREAK_SLOTS.includes(time);
                                const booking = getBookingForCell(s.id, time);
                                const blocked = isBlocked(s.id, time);
                                const onShift = isOnShiftAt(s.id, time);
                                const isExt = ["09:00","09:30","20:00","20:30"].includes(time) && isSlotExtended(time);

                                // 予約の所要時間からcolSpanを計算（横軸＝時間列に展開）
                                let colSpan = 1;
                                if (booking && booking.status !== "cancelled") {
                                  colSpan = bookingSpan(booking);
                                  // colSpanで占有する後続の時間列をスキップ登録
                                  const startIdx = timeSlots.indexOf(time);
                                  for (let i = 1; i < colSpan; i++) {
                                    if (timeSlots[startIdx + i]) skipSlots.add(timeSlots[startIdx + i]);
                                  }
                                }

                                const isDroppable = !!draggedBooking && onShift && !(isBreak && !isSlotBreakReleased(time)) && !(booking && booking.status !== "cancelled") && !blocked && (draggedBooking.isStaged || draggedBooking.id !== (booking?.id));
                                const isDragOver = isDroppable && dragOverCell?.staffId === s.id && dragOverCell?.time === time;
                                const cellBg = isDragOver ? "#d4f0dc" : (BREAK_SLOTS.includes(time) && !isSlotBreakReleased(time)) ? "#fdf5f0" : isExt ? "#f0f8f4" : "white";
                                cells.push(
                                  <td key={time} colSpan={colSpan} draggable={!!(booking && booking.status !== "cancelled")} onDragStart={booking && booking.status !== "cancelled" ? (e => { e.dataTransfer.effectAllowed = 'move'; setDraggedBooking(booking); }) : undefined} onDragEnd={booking && booking.status !== "cancelled" ? (() => { setDraggedBooking(null); setDragOverCell(null); }) : undefined} style={{ padding: "4px", textAlign: "center", borderLeft: "1px solid #f0ebe4", background: cellBg, minWidth: 38, maxWidth: colSpan * 60, width: colSpan * 60, verticalAlign: "top", overflow: "hidden", cursor: booking && booking.status !== "cancelled" ? "grab" : "default" }} onDragOver={isDroppable ? (e => { e.preventDefault(); setDragOverCell({ staffId: s.id, time }); }) : undefined} onDragLeave={isDroppable ? (() => setDragOverCell(null)) : undefined} onDrop={isDroppable ? (e => { e.preventDefault(); if (draggedBooking && draggedBooking.store_id && draggedBooking.store_id !== currentStore.id) { dropBookingCrossStore(currentStore.id, time); } else { dropBooking(s.id, time); } }) : undefined}>                                    {/* 予約はシフト・休憩に関係なく必ず表示する（シフト外は赤枠で警告） */}
                                    {booking && booking.status !== "cancelled" ? <div onClick={() => setSelectedBooking(booking)} style={{ background: statusColor(booking.status), color: "white", borderRadius: 6, padding: "4px 4px", fontSize: 11, fontWeight: 600, cursor: "grab", lineHeight: 1.4, minHeight: 30, width: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-start", alignItems: "center", opacity: 1, ...(!onShift ? OUTSIDE_SHIFT_STYLE : {}) }} title={bookingCardTitle(booking)}><div>{booking.customers?.name || "予約"}</div><div style={{ fontSize: 10, opacity: 0.9 }}>{(booking.course_name || "").slice(0, 6)}</div><div style={{ fontSize: 9, opacity: 0.7 }}>{booking.booking_time}</div>{!onShift && <OutsideShiftTag />}{renderTicketMarks(booking.customer_id)}<IntakeCardMark status={intakeStatus} customerId={booking.customer_id} /></div>
                                    : isBreak && !isSlotBreakReleased(time) ? <div style={{ fontSize: 11, color: "#e0a040" }}>－</div>
                                    : !onShift ? <div style={{ fontSize: 11, color: "#ddd" }}>－</div>
                                    : blocked ? (() => { const blk = getBlock(s.id, time); return <div style={{ background: "#e0e0e0", color: "#888", borderRadius: 6, padding: "3px 4px", fontSize: 10, cursor: "pointer", lineHeight: 1.3 }} onClick={() => { if (window.confirm("ブロックを解除しますか？")) toggleBlock(s.id, time); }}><div>🔒</div>{blk?.reason && <div style={{ fontSize: 9, color: "#aaa" }}>{blk.reason.slice(0, 6)}</div>}</div>; })()                                    : <div onClick={() => setBlockModal({ staffId: s.id, time })} style={{ color: "#bbb", fontSize: 18, cursor: "pointer", lineHeight: 1, fontWeight: 300 }}>＋</div>}                                  </td>
                                );
                              });
                              return cells;
                            })()}
                          </tr>
                        ))}
                        {/* ── サブ院セクション（区切り線＋院名ラベル） ── */}
                        <tr style={{ background: "#f0f4f8", borderTop: "3px solid #5a9e7a" }}>
                          <td colSpan={timeSlots.length + 1} style={{ padding: "6px 16px" }}>
                            <div style={{ position: "sticky", left: 16, display: "inline-block", fontSize: 12, fontWeight: 700, color: "#4a6a8a" }}>🏥 {subStoreName}（サブ院）</div>
                          </td>
                        </tr>
                        {subStaffList.length === 0 && (
                          <tr><td colSpan={timeSlots.length + 1} style={{ padding: "10px 16px", fontSize: 12, color: "#aaa" }}>サブ院のスタッフが登録されていません</td></tr>
                        )}
                        {subStaffList.map(s => (
                          <tr key={`sub-${s.id}`} style={{ borderTop: "1px solid #f0ebe4" }}>
                            <td style={{ padding: "8px 16px", fontSize: 12, fontWeight: 700, color: isSubOnShift(s.id) ? "#4a6a8a" : "#ccc", position: "sticky", left: 0, background: "#fafbfd", zIndex: 1, minWidth: 100 }}>{s.name}{!isSubOnShift(s.id) ? <div style={{ fontSize: 10, color: "#ccc" }}>休み</div> : shiftLabel(subShifts, s.id) && <div style={{ fontSize: 10, color: "#aaa", fontWeight: 400 }}>{shiftLabel(subShifts, s.id)}</div>}{subBookings.some(b => b.staff_id === s.id && b.status !== "cancelled" && !isSubOnShiftAt(s.id, b.booking_time)) && <div style={{ fontSize: 10, color: "#d32f2f", fontWeight: 700 }}>⚠シフト外の予約あり</div>}</td>
                            {(() => {
                              const cells = [];
                              const skipSlots = new Set();
                              timeSlots.forEach(time => {
                                if (skipSlots.has(time)) return;
                                const isBreak = BREAK_SLOTS.includes(time);
                                const booking = getSubBookingForCell(s.id, time);
                                const blocked = isSubBlocked(s.id, time);
                                const onShift = isSubOnShiftAt(s.id, time);

                                let colSpan = 1;
                                if (booking) {
                                  colSpan = bookingSpan(booking);
                                  const startIdx = timeSlots.indexOf(time);
                                  for (let i = 1; i < colSpan; i++) {
                                    if (timeSlots[startIdx + i]) skipSlots.add(timeSlots[startIdx + i]);
                                  }
                                }

                                // メイン院の予約と仮置きエリアの予約（元の院を問わず）をサブ院の空き枠にドロップ可能にする
                                const isDroppable = !!draggedBooking && (draggedBooking.store_id === currentStore.id || draggedBooking.isStaged) && onShift && !booking && !blocked && !(isBreak && !isSlotBreakReleased(time));
                                const isDragOver = isDroppable && dragOverCell?.staffId === s.id && dragOverCell?.time === time;
                                cells.push(
                                  <td key={time} colSpan={colSpan} draggable={!!booking} onDragStart={booking ? (e => { e.dataTransfer.effectAllowed = 'move'; setDraggedBooking(booking); }) : undefined} onDragEnd={booking ? (() => { setDraggedBooking(null); setDragOverCell(null); }) : undefined} onDragOver={isDroppable ? (e => { e.preventDefault(); setDragOverCell({ staffId: s.id, time }); }) : undefined} onDragLeave={isDroppable ? (() => setDragOverCell(null)) : undefined} onDrop={isDroppable ? (e => { e.preventDefault(); dropBookingCrossStore(subStoreId, time); }) : undefined} style={{ padding: "4px", textAlign: "center", borderLeft: "1px solid #f0ebe4", background: isDragOver ? "#d4f0dc" : "#fafbfd", minWidth: 38, maxWidth: colSpan * 60, width: colSpan * 60, verticalAlign: "top", overflow: "hidden", cursor: booking ? "grab" : "default" }}>
                                    {booking ? <div style={{ background: statusColor(booking.status), color: "white", borderRadius: 6, padding: "4px 4px", fontSize: 11, fontWeight: 600, lineHeight: 1.4, minHeight: 30, width: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-start", alignItems: "center", opacity: 0.85, ...(!onShift ? OUTSIDE_SHIFT_STYLE : {}) }} title={bookingCardTitle(booking)}><div>{booking.customers?.name || "予約"}</div><div style={{ fontSize: 10, opacity: 0.9 }}>{(booking.course_name || "").slice(0, 6)}</div><div style={{ fontSize: 9, opacity: 0.7 }}>{booking.booking_time}</div>{!onShift && <OutsideShiftTag />}{renderTicketMarks(booking.customer_id)}<IntakeCardMark status={intakeStatus} customerId={booking.customer_id} /></div>
                                    : !onShift ? <div style={{ fontSize: 11, color: "#ddd" }}>－</div>
                                    : blocked ? (() => { const blk = getSubBlock(s.id, time); return <div style={{ background: "#e0e0e0", color: "#888", borderRadius: 6, padding: "3px 4px", fontSize: 10, lineHeight: 1.3 }}><div>🔒</div>{blk?.reason && <div style={{ fontSize: 9, color: "#aaa" }}>{blk.reason.slice(0, 6)}</div>}</div>; })()
                                    : (isBreak && !isSlotBreakReleased(time)) ? <div style={{ fontSize: 11, color: "#e0a040" }}>－</div>
                                    : <div onClick={() => { setDirectBookingStore(subStoreId); setDirectBookingModal({ date: selectedDate, staffId: s.id, time, storeId: subStoreId }); setDirectBookingForm({ staff_id: s.id, booking_time: time }); setCustomerSearchQuery(""); setCustomerSearchResult(null); fetchCourseMenus(); }} style={{ color: "#bbb", fontSize: 18, cursor: "pointer", lineHeight: 1, fontWeight: 300 }}>＋</div>}
                                  </td>
                                );
                              });
                              return cells;
                            })()}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>)}
              </div>
            )}
            {!selectedDate && <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "#aaa", fontSize: 14 }}>← 日付を選択してください</div>}
            </div>
          </div>
        )}

        {tab === "shifts" && (
          <div>
            <div style={{ display: "flex", gap: 8, marginBottom: 24 }}>
              {[{ id: "monthly", label: "📅 月間シフト" }, { id: "templates", label: "📋 テンプレート" }].map(t => (
                <button key={t.id} onClick={() => setShiftSubTab(t.id)} style={{ padding: "10px 20px", borderRadius: 10, border: `2px solid ${shiftSubTab === t.id ? "#5a9e7a" : "#e8ddd0"}`, background: shiftSubTab === t.id ? "#eaf5ec" : "white", color: shiftSubTab === t.id ? "#3a5a3a" : "#aaa", fontSize: 14, fontWeight: shiftSubTab === t.id ? 700 : 400, cursor: "pointer" }}>{t.label}</button>
              ))}
            </div>
            {shiftSubTab === "monthly" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
                  <button onClick={() => setShiftMonth(new Date(shiftMonth.getFullYear(), shiftMonth.getMonth()-1, 1))} style={{ border: "none", background: "none", fontSize: 20, cursor: "pointer", color: "#5a9e7a" }}>‹</button>
                  <div style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a" }}>{shiftMonth.getFullYear()}年{shiftMonth.getMonth()+1}月 シフト</div>
                  <button onClick={() => setShiftMonth(new Date(shiftMonth.getFullYear(), shiftMonth.getMonth()+1, 1))} style={{ border: "none", background: "none", fontSize: 20, cursor: "pointer", color: "#5a9e7a" }}>›</button>
                </div>
                <div style={{ fontSize: 12, color: "#aaa", marginBottom: 12 }}>💡 セルをクリックしてシフトを設定できます</div>
                <div style={{ background: "white", borderRadius: 16, overflow: "auto", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <table style={{ borderCollapse: "collapse", width: "100%" }}>
                    <thead>
                      <tr style={{ background: "#f5f5f5" }}>
                        <th style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", minWidth: 70, position: "sticky", left: 0, background: "#f5f5f5" }}>スタッフ</th>
                        {getDaysInMonth(shiftMonth).filter(d => d).map(d => {
                          const dayIdx = d.getDay();
                          const dateStr = formatDate(d);
                          const closed = isClosedDay(dateStr);
                          return (
                            <th key={dateStr} style={{ padding: "8px 4px", textAlign: "center", fontSize: 11, minWidth: 52, borderLeft: "1px solid #f0ebe4", background: closed ? "#fdf5f0" : "#f5f5f5" }}>
                              <div style={{ color: dayIdx === 0 ? "#e07070" : dayIdx === 6 ? "#7090e0" : "#7a9a7a", fontWeight: 700 }}>{d.getDate()}</div>
                              <div style={{ color: "#aaa", fontSize: 10 }}>{DAYS_JP[dayIdx]}</div>
                              {closed && <div style={{ color: "#e0a040", fontSize: 9 }}>休院</div>}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {staffList.map(s => (
                        <tr key={s.id} style={{ borderTop: "1px solid #f0ebe4" }}>
                          <td style={{ padding: "10px 16px", fontSize: 12, fontWeight: 700, color: "#3a5a3a", position: "sticky", left: 0, background: "white" }}>{s.name}</td>
                          {getDaysInMonth(shiftMonth).filter(d => d).map(d => {
                            const dateStr = formatDate(d);
                            const shift = getShiftForCell(s.id, dateStr);
                            const closed = isClosedDay(dateStr);
                            const isOpen = popover?.staffId === s.id && popover?.date === dateStr;
                            return (
                              <td key={dateStr} style={{ padding: "4px", textAlign: "center", borderLeft: "1px solid #f0ebe4", background: closed ? "#fdf5f0" : "white", minWidth: 52, position: "relative" }}>
                                <div onClick={() => setPopover(isOpen ? null : { staffId: s.id, staffName: s.name, date: dateStr, shift, closed })} style={{ cursor: "pointer", pointerEvents: isSavingShift ? "none" : "auto", opacity: isSavingShift ? 0.5 : 1, minHeight: 40, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
                                  {closed ? <div style={{ fontSize: 12, color: "#ccc" }}>ー</div>
                                  : shift ? <div><div style={{ fontSize: 13, color: "#5a9e7a", fontWeight: 700 }}>〇</div><div style={{ fontSize: 9, color: "#aaa" }}>{shift.start_time?.slice(0,5)}</div><div style={{ fontSize: 9, color: "#aaa" }}>{shift.end_time?.slice(0,5)}</div></div>
                                  : <div style={{ fontSize: 18, color: "#eee" }}>+</div>}
                                </div>
                                {isOpen && <ShiftPopover staffId={s.id} staffName={s.name} date={dateStr} shift={shift} closed={closed} />}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                      <tr style={{ borderTop: "2px solid #e8ddd0", background: "#fdf9f4" }}>
                        <td style={{ padding: "10px 16px", fontSize: 11, fontWeight: 700, color: "#e0a040", position: "sticky", left: 0, background: "#fdf9f4" }}>🏥 休院日</td>
                        {getDaysInMonth(shiftMonth).filter(d => d).map(d => {
                          const dateStr = formatDate(d);
                          const closed = isClosedDay(dateStr);
                          const isOpen = popover?.type === "closed" && popover?.date === dateStr;
                          return (
                            <td key={dateStr} style={{ padding: "4px", textAlign: "center", borderLeft: "1px solid #f0ebe4", background: closed ? "#fdf5f0" : "white", minWidth: 52, position: "relative" }}>
                              <div onClick={() => setPopover(isOpen ? null : { type: "closed", date: dateStr, closed })} style={{ cursor: "pointer", pointerEvents: isSavingShift ? "none" : "auto", opacity: isSavingShift ? 0.5 : 1, minHeight: 40, display: "flex", alignItems: "center", justifyContent: "center" }}>
                                <div style={{ fontSize: 14, color: closed ? "#e0a040" : "#ddd", fontWeight: closed ? 700 : 400 }}>{closed ? "ー" : "+"}</div>
                              </div>
                              {isOpen && <ClosedPopover date={dateStr} closed={closed} />}
                            </td>
                          );
                        })}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {shiftSubTab === "templates" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>シフトテンプレート一覧</div>
                  <button onClick={() => { setEditingPlan({}); setNewPlanName(""); }} style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>＋ 新しいテンプレート</button>
                </div>
                {shiftPlans.length === 0 && <div style={{ textAlign: "center", padding: 40, background: "white", borderRadius: 16, color: "#aaa" }}>テンプレートがまだありません。</div>}
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {shiftPlans.map(plan => (
                    <div key={plan.id} style={{ background: "white", borderRadius: 16, padding: "20px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                        <div style={{ fontSize: 16, fontWeight: 700, color: "#3a5a3a" }}>📋 {plan.plan_name}</div>
                        <div style={{ display: "flex", gap: 8 }}>
                          <button onClick={() => { setApplyPlanModal(plan); setApplyWeekStart(""); setApplyWeekEnd(""); }} style={{ padding: "8px 16px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>適用する</button>
                          <button onClick={() => { setEditingPlan(plan); setNewPlanName(plan.plan_name); }} style={{ padding: "8px 16px", borderRadius: 10, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>編集</button>
                          <button onClick={() => deletePlan(plan.id)} style={{ padding: "8px 16px", borderRadius: 10, border: "2px solid #ffcccc", background: "white", color: "#e07070", fontSize: 12, cursor: "pointer" }}>削除</button>
                        </div>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        {staffList.map(s => {
                          const staffData = plan.plan_data?.[s.id] || {};
                          const workDays = [1,2,3,4,5,6,0].filter(d => staffData[d]?.enabled);
                          return (
                            <div key={s.id} style={{ background: "#f5f5f5", borderRadius: 8, padding: "6px 12px" }}>
                              <div style={{ fontSize: 11, fontWeight: 700, color: "#3a5a3a" }}>{s.name}</div>
                              <div style={{ fontSize: 11, color: "#888" }}>{workDays.length > 0 ? workDays.map(d => DAYS_JP[d]).join("・") : "設定なし"}</div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "bookings" && (
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", marginBottom: 16 }}>予約一覧 - {currentStore.name}</h2>
            <div style={{ marginBottom: 16 }}>
              <input type="date" value={selectedDate ? formatDate(selectedDate) : formatDate(new Date())} onChange={e => { const d = new Date(e.target.value + "T00:00:00"); setSelectedDate(d); fetchBookings(d); }} style={{ padding: "10px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: "#3a5a3a" }} />
            </div>
            {renderBookingLoadError(false)}
            {loading ? <div style={{ textAlign: "center", padding: 40, color: "#aaa" }}>読み込み中...</div> : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {bookings.length === 0 && !bookingLoadError && <div style={{ textAlign: "center", padding: 40, color: "#aaa", background: "white", borderRadius: 16 }}>予約がありません</div>}
                {bookings.map(b => (
                  <div key={b.id} style={{ background: "white", borderRadius: 16, padding: "20px 24px", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", cursor: "pointer" }} onClick={() => setSelectedBooking(b)}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>{b.booking_number}</div>
                        <div style={{ fontSize: 12, background: statusColor(b.status), color: "white", borderRadius: 20, padding: "3px 10px" }}>{statusLabel(b.status)}</div>
                      </div>
                      <div style={{ fontSize: 12, color: "#aaa" }}>{b.booking_date} {b.booking_time}</div>
                    </div>
                    <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
                      <div><span style={{ fontSize: 11, color: "#7a9a7a" }}>お名前</span><div style={{ fontSize: 14, color: "#3a5a3a", fontWeight: 600 }}>{b.customers?.name || "未登録"}</div></div>
                      <div><span style={{ fontSize: 11, color: "#7a9a7a" }}>コース</span><div style={{ fontSize: 14, color: "#3a5a3a", fontWeight: 600 }}>{b.course_name}</div></div>
                      <div><span style={{ fontSize: 11, color: "#7a9a7a" }}>担当</span><div style={{ fontSize: 14, color: "#3a5a3a", fontWeight: 600 }}>{b.staff_name}</div></div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "notifications" && (
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", margin: 0 }}>🔔 通知送信</h2>
            </div>
            {notifySent && <div style={{ background: "#eaf5ec", border: "1px solid #5a9e7a", borderRadius: 12, padding: "12px 16px", marginBottom: 20, fontSize: 14, color: "#3a5a3a", fontWeight: 700 }}>✓ 送信完了しました！</div>}
            <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 320 }}>
                <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginBottom: 20 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 16 }}>送信先</div>
                  <div style={{ display: "flex", gap: 10, marginBottom: 16 }}>
                    {[{ id: "all", label: "全顧客" }, { id: "individual", label: "個別指定" }].map(t => (
                      <button key={t.id} onClick={() => { setNotifyTarget(t.id); setNotifyCustomerId(""); setNotifyCustomerResult(null); setNotifyCustomerSearch(""); }}
                        style={{ flex: 1, padding: "10px", borderRadius: 10, border: `2px solid ${notifyTarget === t.id ? "#5a9e7a" : "#e8ddd0"}`, background: notifyTarget === t.id ? "#eaf5ec" : "white", color: notifyTarget === t.id ? "#3a5a3a" : "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                  {notifyTarget === "individual" && (
                    <div style={{ marginBottom: 16 }}>
                      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                        <input value={notifyCustomerSearch} onChange={e => setNotifyCustomerSearch(e.target.value)} onKeyDown={e => e.key === "Enter" && searchNotifyCustomer(notifyCustomerSearch)}
                          placeholder="名前・フリガナ・電話番号・顧客番号で検索" style={{ flex: 1, padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                        <button onClick={() => searchNotifyCustomer(notifyCustomerSearch)}
                          style={{ padding: "10px 16px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>検索</button>
                      </div>
                      {notifySearchError && <LoadErrorBand>顧客を検索できませんでした。もう一度お試しください</LoadErrorBand>}
                      {notifyCustomerResult && notifyCustomerResult.map(c => (
                        <div key={c.id} onClick={() => { setNotifyCustomerId(c.id); setNotifyCustomerResult(null); setNotifyCustomerSearch(c.name); }}
                          style={{ padding: "10px 14px", background: notifyCustomerId === c.id ? "#eaf5ec" : "#f9f6f2", borderRadius: 10, cursor: "pointer", marginBottom: 4, fontSize: 13 }}>
                          {c.name}{c.customer_number && `（No.${c.customer_number}）`} / {c.tel}
                          <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: c.line_user_id ? "#06c755" : "#aaa" }}>{c.line_user_id ? "LINE連携済" : "LINE未連携"}</span>
                        </div>
                      ))}
                      {notifyCustomerId && <div style={{ fontSize: 12, color: "#5a9e7a", marginTop: 4 }}>✓ {notifyCustomerSearch} を選択中</div>}
                    </div>
                  )}
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>タイトル</label>
                    <input value={notifyTitle} onChange={e => setNotifyTitle(e.target.value)} placeholder="例：次回予約のご案内"
                      style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                  <div style={{ marginBottom: 20 }}>
                    <label style={{ fontSize: 12, fontWeight: 700, color: "#5a9e7a", display: "block", marginBottom: 6 }}>本文</label>
                    <textarea value={notifyBody} onChange={e => setNotifyBody(e.target.value)} placeholder="メッセージ内容を入力..." rows={5}
                      style={{ width: "100%", padding: "10px 16px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 14, boxSizing: "border-box", resize: "vertical", fontFamily: "inherit" }} />
                  </div>
                  <button onClick={sendNotification} disabled={notifySending || !notifyTitle || !notifyBody || (notifyTarget === "individual" && !notifyCustomerId)}
                    style={{ width: "100%", padding: "14px", borderRadius: 14, border: "none", background: notifySending || !notifyTitle || !notifyBody ? "#e8ddd0" : "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: notifySending || !notifyTitle || !notifyBody ? "#bbb" : "white", fontSize: 15, fontWeight: 700, cursor: notifySending ? "not-allowed" : "pointer" }}>
                    {notifySending ? "送信中..." : "🔔 送信する"}
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, minWidth: 320 }}>
                <div style={{ background: "white", borderRadius: 16, padding: 24, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#3a5a3a", marginBottom: 16 }}>送信履歴</div>
                  {notifications.length === 0 ? (
                    <div style={{ textAlign: "center", padding: 40, color: "#aaa", fontSize: 13 }}>送信履歴がありません</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {notifications.map(n => (
                        <div key={n.id} style={{ padding: "12px 16px", background: "#f9f6f2", borderRadius: 12 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: "#3a5a3a" }}>{n.type === "booking_change" ? "🔄 予約変更" : n.type === "new_booking" ? "🆕 新規予約" : n.title}</div>
                            <div style={{ fontSize: 10, color: "#aaa" }}>{new Date(dbTimeIso(n.created_at)).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}</div>
                          </div>
                          <div onClick={n.customer_id ? () => { setCustomerTickets([]); setTab("customers"); fetchCustomerDetail(n.customer_id); fetchCustomerTickets(n.customer_id); fetchCustomerHistory(n.customer_id); } : undefined} style={{ fontSize: 12, color: n.customer_id ? "#5a9e7a" : "#888", cursor: n.customer_id ? "pointer" : "default", textDecoration: n.customer_id ? "underline" : "none", marginBottom: 4 }}>{n.body?.slice(0, 50)}{n.body?.length > 50 ? "..." : ""}</div>
                          <div style={{ fontSize: 11, color: "#aaa" }}>送信方法: {n.sent_via || "-"}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === "gifts" && (
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", marginBottom: 24 }}>🎫 金券管理</h2>

            {giftHistoryError && (
              <div style={{ background: "#fdecea", border: "1px solid #e57373", color: "#b71c1c", borderRadius: 8, padding: "12px 16px", marginBottom: 20, fontSize: 14, fontWeight: 600, lineHeight: 1.6 }}>
                金券の一覧を読み込めませんでした。表示されている内容は古い可能性があります。<br />
                ページを再読み込みしてください。
              </div>
            )}

            {(() => {
              const today = jstToday();
              const fmtDate = d => {
                if (!d || d === "-") return "-";
                const m = d.slice(5, 7).replace(/^0/, "");
                const day = d.slice(8, 10).replace(/^0/, "");
                return `${m}/${day}`;
              };
              const fmtDateY = d => {
                if (!d || d === "-") return "-";
                const yy = d.slice(2, 4);
                const m = d.slice(5, 7).replace(/^0/, "");
                const day = d.slice(8, 10).replace(/^0/, "");
                return `${yy}/${m}/${day}`;
              };

              // ── 購入金券：purchase_group_id（nullなら顧客+発行日）でグループ化 ──
              const purchaseGroups = {};
              giftHistory.filter(g => g.ticket_type === "purchase").forEach(g => {
                const key = g.purchase_group_id || `${g.customer_id}_${g.issued_at}`;
                if (!purchaseGroups[key]) {
                  purchaseGroups[key] = {
                    key,
                    customer: g.customers,
                    customer_id: g.customer_id,
                    issuedAt: g.issued_at || "",
                    purchaseGroupId: g.purchase_group_id || null,
                    tickets: [],
                    active: 0,
                  };
                }
                const grp = purchaseGroups[key];
                grp.tickets.push({ id: g.id, expires_at: g.expires_at || "", used_at: g.used_at || "", status: g.status });
                if (g.status === "active") grp.active++;
              });

              // 購入：顧客ごとにまとめ50音順
              const purchaseByCustomer = {};
              Object.values(purchaseGroups).forEach(grp => {
                const cid = grp.customer_id || "unknown";
                if (!purchaseByCustomer[cid]) purchaseByCustomer[cid] = { customer: grp.customer, rows: [] };
                purchaseByCustomer[cid].rows.push(grp);
              });
              const purchaseCustomerList = Object.values(purchaseByCustomer).sort((a, b) =>
                (a.customer?.kana || a.customer?.name || "").localeCompare(b.customer?.kana || b.customer?.name || "", "ja")
              );
              purchaseCustomerList.forEach(({ rows }) =>
                rows.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
              );

              // ── プレゼント金券：顧客ごとに個別チケットをまとめる ──
              const presentByCustomer = {};
              giftHistory.filter(g => g.ticket_type === "present").forEach(g => {
                const cid = g.customer_id || "unknown";
                if (!presentByCustomer[cid]) presentByCustomer[cid] = { customer: g.customers, customerId: g.customer_id, tickets: [], active: 0 };
                presentByCustomer[cid].tickets.push({
                  id: g.id,
                  issued_at: g.issued_at || "",
                  expires_at: g.expires_at || "",
                  used_at: g.used_at || "",
                  status: g.status,
                });
                if (g.status === "active") presentByCustomer[cid].active++;
              });
              const presentCustomerList = Object.values(presentByCustomer).sort((a, b) =>
                (a.customer?.kana || a.customer?.name || "").localeCompare(b.customer?.kana || b.customer?.name || "", "ja")
              );
              // チケットを issued_at 昇順にソート
              presentCustomerList.forEach(c => c.tickets.sort((a, b) => a.issued_at.localeCompare(b.issued_at)));

              // ── 購入テーブル描画 ──
              const purchaseTableRows = [];
              purchaseCustomerList.forEach(({ customer, rows }, ci) => {
                const cid = (rows[0]?.customer_id || "unknown") + "_purchase";
                const isExpanded = expandedGiftCustomer === cid;
                const displayRows = isExpanded ? rows : [rows[0]];
                displayRows.forEach((row, ri) => {
                  const expiresAt = row.tickets.length > 0 ? [...row.tickets].sort((a,b)=>a.expires_at.localeCompare(b.expires_at))[0].expires_at : "-";
                  const isExpired = expiresAt && expiresAt < today;
                  // 使用済チケットをused_at昇順で並べて表示
                  const usedSlots = [...row.tickets]
                    .filter(t => t.status === "used")
                    .sort((a, b) => a.used_at.localeCompare(b.used_at))
                    .slice(0, 10);
                  const nameCell = ri === 0 ? (
                    <td
                      rowSpan={displayRows.length}
                      onClick={() => setExpandedGiftCustomer(isExpanded ? null : cid)}
                      style={{ padding: "9px 14px", fontSize: 13, fontWeight: 600, color: "#3a7a5a", whiteSpace: "nowrap", cursor: "pointer", verticalAlign: "top", userSelect: "none" }}
                    >
                      {customer?.name || "-"}
                      {rows.length > 1 && <span style={{ fontSize: 10, color: "#aaa", marginLeft: 4 }}>{isExpanded ? "▾" : `▸${rows.length}`}</span>}
                    </td>
                  ) : <></>;
                  purchaseTableRows.push(
                    <tr key={row.key} style={{ borderTop: "1px solid #f0ebe4", background: (ci + ri) % 2 === 0 ? "white" : "#fafafa" }}>
                      <td style={{ padding: "9px 14px", fontSize: 12, color: "#3a5a3a", whiteSpace: "nowrap" }}>{row.customer?.customer_number || "-"}</td>
                      {nameCell}
                      <td style={{ padding: "9px 14px", fontSize: 12, color: "#3a5a3a", whiteSpace: "nowrap" }}>{fmtDateY(row.issuedAt)}</td>
                      <td style={{ padding: "9px 14px", fontSize: 12, color: isExpired ? "#e07070" : "#3a5a3a", fontWeight: isExpired ? 700 : 400, whiteSpace: "nowrap" }}>{fmtDateY(expiresAt)}{isExpired ? " ⚠" : ""}</td>
                      {[0,1,2,3,4,5,6,7,8,9].map(idx => (
                        <td key={idx} style={{ padding: "9px 14px", fontSize: 12, color: "#3a5a3a", whiteSpace: "nowrap" }}>{usedSlots[idx] ? fmtDate(usedSlots[idx].used_at) : "-"}</td>
                      ))}
                      <td style={{ padding: "9px 14px", whiteSpace: "nowrap" }}>
                        <span style={{ fontSize: 12, fontWeight: 700, background: row.active > 0 ? "#eaf5ec" : "#f5f5f5", color: row.active > 0 ? "#3a7a5a" : "#aaa", borderRadius: 20, padding: "2px 10px" }}>{row.active}枚</span>
                      </td>
                      <td style={{ padding: "9px 10px", whiteSpace: "nowrap", display: "flex", gap: 4 }}>
                        <button
                          onClick={() => setEditGiftGroupModal({
                            key: row.key,
                            purchaseGroupId: row.purchaseGroupId,
                            customerId: row.customer_id,
                            customer: row.customer,
                            activeCount: row.active,
                            ticketType: "purchase",
                            allTickets: row.tickets,
                            newIssuedAt: row.issuedAt || "",
                            newExpiresAt: expiresAt !== "-" ? expiresAt : "",
                            newCount: row.active,
                            newTicketType: "purchase",
                            initial: { issuedAt: row.issuedAt || "", expiresAt: expiresAt !== "-" ? expiresAt : "", ticketType: "purchase" },
                            ticketEdits: Object.fromEntries(row.tickets.map(t => [t.id, t.used_at || ""])),
                            sortedTickets: [...row.tickets].filter(t => t.status !== "cancelled").sort((a, b) => a.id.localeCompare(b.id)),
                            ticketDates: [...row.tickets].filter(t => t.status !== "cancelled").sort((a, b) => a.id.localeCompare(b.id)).map(t => t.used_at ? t.used_at.slice(0,10) : ""),
                          })}
                          style={{ padding: "4px 10px", borderRadius: 8, border: "1px solid #b0d8b8", background: "#eaf5ec", color: "#3a7a5a", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
                        >編集</button>
                        <button
                          onClick={() => deleteGiftTickets(row.tickets.map(t => t.id), row.customer?.name, row.customer_id)}
                          style={{ padding: "4px 8px", borderRadius: 8, border: "1px solid #f0b0b0", background: "#fff0f0", color: "#c06060", fontSize: 12, cursor: "pointer" }}
                        >🗑</button>
                      </td>
                    </tr>
                  );
                });
              });

              // ── プレゼントテーブル描画 ──
              const presentTableRows = presentCustomerList.map((c, ci) => {
                const slots = c.tickets.slice(0, 10);
                const latestIssuedAt = c.tickets.reduce((max, t) => t.issued_at > max ? t.issued_at : max, "");
                const latestExpiresAt = c.tickets.reduce((max, t) => t.expires_at > max ? t.expires_at : max, "");
                return (
                  <tr key={c.customer?.customer_number || ci} style={{ borderTop: "1px solid #f0ebe4", background: ci % 2 === 0 ? "white" : "#fafafa" }}>
                    <td style={{ padding: "9px 14px", fontSize: 12, color: "#3a5a3a", whiteSpace: "nowrap" }}>{c.customer?.customer_number || "-"}</td>
                    <td style={{ padding: "9px 14px", fontSize: 13, fontWeight: 600, color: "#c06020", whiteSpace: "nowrap" }}>{c.customer?.name || "-"}</td>
                    {[0,1,2,3,4,5,6,7,8,9].map(idx => {
                      const t = slots[idx];
                      if (!t) return <td key={idx} style={{ padding: "9px 14px", fontSize: 12, color: "#ccc", whiteSpace: "nowrap" }}>-</td>;
                      const tooltip = t.status === "used" ? `使用日：${fmtDate(t.used_at)}` : "未使用";
                      return (
                        <td
                          key={idx}
                          title={tooltip}
                          style={{ padding: "9px 14px", fontSize: 12, whiteSpace: "nowrap", cursor: "default",
                            color: t.status === "used" ? "#aaa" : "#c06020",
                            textDecoration: t.status === "used" ? "line-through" : "none" }}
                        >
                          {fmtDate(t.issued_at)}
                        </td>
                      );
                    })}
                    <td style={{ padding: "9px 14px", whiteSpace: "nowrap" }}>
                      <span style={{ fontSize: 12, fontWeight: 700, background: c.active > 0 ? "#fff5ee" : "#f5f5f5", color: c.active > 0 ? "#c06020" : "#aaa", borderRadius: 20, padding: "2px 10px" }}>{c.active}枚</span>
                    </td>
                    <td style={{ padding: "9px 10px", whiteSpace: "nowrap", display: "flex", gap: 4 }}>
                      <button
                        onClick={() => setEditGiftGroupModal({
                          key: `${c.customerId}_present`,
                          purchaseGroupId: null,
                          customerId: c.customerId,
                          customer: c.customer,
                          activeCount: c.active,
                          ticketType: "present",
                          allTickets: c.tickets,
                          newIssuedAt: latestIssuedAt || "",
                          newExpiresAt: latestExpiresAt || "",
                          newCount: c.active,
                          newTicketType: "present",
                          initial: { issuedAt: latestIssuedAt || "", expiresAt: latestExpiresAt || "", ticketType: "present" },
                          ticketEdits: Object.fromEntries(c.tickets.map(t => [t.id, t.used_at || ""])),
                          // 使用N は表の「支給N」と同じ並び（issued_at 昇順）にそろえる
                          sortedTickets: c.tickets.filter(t => t.status !== "cancelled"),
                          ticketDates: c.tickets.filter(t => t.status !== "cancelled").map(t => t.used_at ? t.used_at.slice(0,10) : ""),
                        })}
                        style={{ padding: "4px 10px", borderRadius: 8, border: "1px solid #f0c8a0", background: "#fff5ee", color: "#c06020", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
                      >編集</button>
                      <button
                        onClick={() => deleteGiftTickets(c.tickets.map(t => t.id), c.customer?.name, c.customerId)}
                        style={{ padding: "4px 8px", borderRadius: 8, border: "1px solid #f0b0b0", background: "#fff0f0", color: "#c06060", fontSize: 12, cursor: "pointer" }}
                      >🗑</button>
                    </td>
                  </tr>
                );
              });

              return (
                <>
                  {/* 購入金券テーブル */}
                  <div style={{ marginBottom: 32 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: "#3a5a3a", marginBottom: 12 }}>🎫 購入金券</div>
                    <div style={{ background: "white", borderRadius: 16, overflow: "auto", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                      {purchaseTableRows.length === 0 ? (
                        <div style={{ textAlign: "center", padding: 32, color: "#aaa", fontSize: 13 }}>履歴がありません</div>
                      ) : (
                        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 900 }}>
                          <thead>
                            <tr style={{ background: "#f0f8f0" }}>
                              {["顧客番号","氏名","購入日","有効期限"].map(h => (
                                <th key={h} style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>{h}</th>
                              ))}
                              {[1,2,3,4,5,6,7,8,9,10].map(n => (
                                <th key={n} style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>使用{n}</th>
                              ))}
                              <th style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>残枚数</th>
                              <th style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a", whiteSpace: "nowrap" }}>操作</th>
                            </tr>
                          </thead>
                          <tbody>{purchaseTableRows}</tbody>
                        </table>
                      )}
                    </div>
                  </div>

                  {/* プレゼント金券テーブル */}
                  <div style={{ marginBottom: 32 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: "#c06020", marginBottom: 12 }}>🎁 プレゼント金券</div>
                    <div style={{ background: "white", borderRadius: 16, overflow: "auto", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                      {presentTableRows.length === 0 ? (
                        <div style={{ textAlign: "center", padding: 32, color: "#aaa", fontSize: 13 }}>履歴がありません</div>
                      ) : (
                        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 900 }}>
                          <thead>
                            <tr style={{ background: "#fff8f0" }}>
                              {["顧客番号","氏名"].map(h => (
                                <th key={h} style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#c0a070", whiteSpace: "nowrap" }}>{h}</th>
                              ))}
                              {[1,2,3,4,5,6,7,8,9,10].map(n => (
                                <th key={n} style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#c0a070", whiteSpace: "nowrap" }}>支給{n}</th>
                              ))}
                              <th style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#c0a070", whiteSpace: "nowrap" }}>残枚数</th>
                              <th style={{ padding: "10px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#c0a070", whiteSpace: "nowrap" }}>操作</th>
                            </tr>
                          </thead>
                          <tbody>{presentTableRows}</tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {tab === "customers" && (
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: "#3a5a3a", margin: 0 }}>顧客一覧</h2>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="text" value={customerListSearch} onChange={e => setCustomerListSearch(e.target.value)} placeholder="氏名・電話番号で絞り込み" style={{ padding: "8px 14px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13, width: 180 }} />
                <select value={customerSortKey} onChange={e => setCustomerSortKey(e.target.value)} style={{ padding: "8px 12px", borderRadius: 10, border: "2px solid #e8ddd0", fontSize: 13 }}>
                  <option value="customer_number">顧客番号</option>
                  <option value="kana">50音順</option>
                </select>
                <button onClick={() => setCustomerSortOrder(o => o === "asc" ? "desc" : "asc")} style={{ padding: "8px 12px", borderRadius: 10, border: "2px solid #e8ddd0", background: "white", fontSize: 13, cursor: "pointer" }}>
                  {customerSortOrder === "asc" ? "↑ 昇順" : "↓ 降順"}
                </button>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#888", cursor: "pointer" }}>
                <input type="checkbox" checked={showDeleted} onChange={async e => {
                  const val = e.target.checked;
                  setShowDeleted(val);
                  setLoading(true);
                  const rows = await fetchCustomersList(val);
                  if (rows === null) {
                    // 失敗したら切り替えを戻す（チェックと一覧の中身が食い違わないように）
                    setShowDeleted(!val);
                    setCustomersError(true);
                  } else {
                    setCustomersError(false);
                    setCustomers(rows);
                  }
                  setLoading(false);
                }} />
                非表示顧客を表示
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#888", cursor: "pointer" }}>
                <input type="checkbox" checked={showUnnumberedOnly} onChange={e => setShowUnnumberedOnly(e.target.checked)} />
                未来院（顧客番号なし）だけ表示
              </label>
              <button onClick={findDuplicates} style={{ padding: "8px 16px", borderRadius: 10, border: "2px solid #e07070", background: "white", color: "#e07070", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>🔍 重複検出</button>
              <button onClick={openNewCustomerForm} style={{ padding: "8px 16px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #5a9e7a, #3a7a5a)", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>＋ 新規顧客を登録</button>
              <NewIntakeButton storeId={currentStore?.id} password={password} setPassword={setPassword} />
            </div>
            {(customersError || customerTicketsError) && (
              <div style={{ background: "#fdecea", border: "1px solid #e57373", color: "#b71c1c", borderRadius: 8, padding: "12px 16px", marginBottom: 16, fontSize: 14, fontWeight: 600, lineHeight: 1.6 }}>
                {customersError ? "顧客の一覧" : "保有金券の枚数"}を読み込めませんでした。表示されている内容は古い可能性があります。<br />
                ページを再読み込みしてください。
              </div>
            )}
            {showDuplicates && duplicates.length > 0 && (
              <div style={{ background: "white", borderRadius: 16, padding: 20, boxShadow: "0 2px 8px rgba(0,0,0,0.06)", marginBottom: 16 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#e07070" }}>⚠️ 重複が{duplicates.length}件見つかりました</div>
                  <button onClick={() => setShowDuplicates(false)} style={{ padding: "4px 12px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#aaa", fontSize: 12, cursor: "pointer" }}>閉じる</button>
                </div>
                {duplicates.map((group, gi) => (
                  <div key={gi} style={{ background: "#fdf5f0", borderRadius: 12, padding: 16, marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: "#e07070", marginBottom: 8 }}>重複グループ {gi + 1}</div>
                    {group.map(c => (
                      <div key={c.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderBottom: "1px solid #f0e8d8" }}>
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 700 }}>{c.name}</div>
                          <div style={{ fontSize: 11, color: "#aaa" }}>No.{c.customer_number} / {c.tel} / {c.points}P</div>
                          <div style={{ fontSize: 11, color: "#aaa" }}>LINE：{c.line_user_id ? "連携済" : "未連携"}</div>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button onClick={() => setMergeTarget(c)} style={{ padding: "6px 12px", borderRadius: 8, border: `2px solid ${mergeTarget?.id === c.id ? "#5a9e7a" : "#e8ddd0"}`, background: mergeTarget?.id === c.id ? "#eaf5ec" : "white", color: mergeTarget?.id === c.id ? "#3a5a3a" : "#888", fontSize: 12, cursor: "pointer" }}>統合先</button>
                          <button onClick={() => setMergeSource(c)} style={{ padding: "6px 12px", borderRadius: 8, border: `2px solid ${mergeSource?.id === c.id ? "#e07070" : "#e8ddd0"}`, background: mergeSource?.id === c.id ? "#fdf0f0" : "white", color: mergeSource?.id === c.id ? "#e07070" : "#888", fontSize: 12, cursor: "pointer" }}>統合元</button>
                        </div>
                      </div>
                    ))}
                    {mergeTarget && mergeSource && group.some(c => c.id === mergeTarget.id) && group.some(c => c.id === mergeSource.id) && (
                      <button onClick={() => mergeCustomers(mergeTarget.id, mergeSource.id)}
                        style={{ width: "100%", marginTop: 12, padding: "10px", borderRadius: 10, border: "none", background: "#e07070", color: "white", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                        🔗 「{mergeTarget.name}」に「{mergeSource.name}」を統合する
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {showDuplicates && duplicates.length === 0 && (
              <div style={{ background: "#eaf5ec", borderRadius: 12, padding: 16, marginBottom: 16, textAlign: "center", fontSize: 13, color: "#3a5a3a" }}>✅ 重複は見つかりませんでした</div>
            )}
            {loading ? <div style={{ textAlign: "center", padding: 40, color: "#aaa" }}>読み込み中...</div> : (
              <div style={{ background: "white", borderRadius: 16, overflow: "auto", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr style={{ background: "#f5f5f5" }}>
                      {["顧客番号","氏名","電話番号","メール","LINE","登録日","保有金券"].map(h => (
                        <th key={h} style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 700, color: "#7a9a7a" }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {customers.length === 0 && <tr><td colSpan={7} style={{ textAlign: "center", padding: 40, color: "#aaa" }}>顧客がいません</td></tr>}
                    {customers.length > 0 && showUnnumberedOnly && !customers.some(c => !String(c.customer_number ?? "").trim()) && (
                      <tr><td colSpan={7} style={{ textAlign: "center", padding: 40, color: "#aaa" }}>未来院（顧客番号なし）の方はいません</td></tr>
                    )}
                  {customers
                    .filter(c => !showUnnumberedOnly || !String(c.customer_number ?? "").trim())
                    .filter(c => !customerListSearch || c.name?.includes(customerListSearch) || c.tel?.includes(customerListSearch) || c.kana?.includes(customerListSearch))
                    .sort((a, b) => {
                      const aVal = customerSortKey === "customer_number" ? (parseInt(a.customer_number) || 99999) : (a.kana || a.name || "");
                      const bVal = customerSortKey === "customer_number" ? (parseInt(b.customer_number) || 99999) : (b.kana || b.name || "");
                      if (aVal < bVal) return customerSortOrder === "asc" ? -1 : 1;
                      if (aVal > bVal) return customerSortOrder === "asc" ? 1 : -1;
                      return 0;
                    })
                    .map((c, i) => {
                      // purchase / present は共有グループならグループ全体の枚数。ownPurchase / ownPresent は本人名義の枚数
                      const tkt = allCustomerTickets[c.id] || { purchase: 0, present: 0, ownPurchase: 0, ownPresent: 0, shared: false };
                      return (
                        <tr key={c.id} style={{ borderTop: "1px solid #f0ebe4", cursor: "pointer" }} onClick={() => { setCustomerTickets([]); setSelectedCustomer(c); fetchCustomerDetail(c.id); fetchCustomerHistory(c.id); fetchCustomerTickets(c.id); }}>
                          {/* 番号が空の方に行番号を出すと本物の顧客番号と見分けがつかないので「未採番」と出す（番号は受付時に付く） */}
                          <td style={{ padding: "12px 16px", fontSize: 13, color: "#3a5a3a" }}>{String(c.customer_number ?? "").trim() ? c.customer_number : <span style={{ color: "#bbb", fontSize: 12 }}>未採番</span>}</td>
                          <td style={{ padding: "12px 16px", fontSize: 13, fontWeight: 600, color: "#5a9e7a" }}>{c.name}</td>
                          <td style={{ padding: "12px 16px", fontSize: 13, color: "#3a5a3a" }}>{c.tel}</td>
                          <td style={{ padding: "12px 16px", fontSize: 13, color: "#3a5a3a" }}>{c.email}</td>
                          <td style={{ padding: "12px 16px", fontSize: 13, color: c.line_user_id ? "#5a9e7a" : "#ccc" }}>{c.line_user_id ? "✓ 連携済" : "未連携"}</td>
                          {/* 登録日（customers.created_at）。日本時間の日付で YYYY/MM/DD */}
                          <td style={{ padding: "12px 16px", fontSize: 13, color: "#3a5a3a", whiteSpace: "nowrap" }}>{toJstDate(c.created_at)}</td>
                          <td style={{ padding: "8px 16px", fontSize: 12, color: "#3a5a3a" }} onClick={e => e.stopPropagation()}>
                            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                              {/* 枚数編集の初期値は本人名義の枚数（そのまま保存しても枚数が変わらないように）。共有の合計は modal に表示する */}
                              <button onClick={() => setEditTicketModal({ customer: c, type: "purchase", count: tkt.ownPurchase, date: formatDate(new Date()), shared: tkt.shared, groupCount: tkt.purchase })}
                                style={{ padding: "3px 8px", borderRadius: 6, border: "1px solid #b0d8b8", background: tkt.purchase > 0 ? "#eaf5ec" : "#f5f5f5", color: tkt.purchase > 0 ? "#3a7a5a" : "#aaa", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                                A:{tkt.purchase}
                              </button>
                              <button onClick={() => setEditTicketModal({ customer: c, type: "present", count: tkt.ownPresent, date: formatDate(new Date()), shared: tkt.shared, groupCount: tkt.present })}
                                style={{ padding: "3px 8px", borderRadius: 6, border: "1px solid #f0c8a0", background: tkt.present > 0 ? "#fff5ee" : "#f5f5f5", color: tkt.present > 0 ? "#c06020" : "#aaa", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                                B:{tkt.present}
                              </button>
                              {tkt.shared && <span title="ご家族と共有している金券を含む、グループ全体の枚数です" style={{ fontSize: 11, color: "#7a9a7a", whiteSpace: "nowrap" }}>（共有）</span>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
