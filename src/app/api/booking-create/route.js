import { NextResponse } from "next/server";
import {
  requireServiceHeaders, sbFetch, verifiedLineUserId, mypageCustomer, digits, isSafeId, isDate,
} from "../_lib/booking-auth";
import { canStaffHandleCourse } from "../../_lib/staff-eligibility";
import { isWithinShift } from "../../_lib/shift-hours";
import { canCustomerModify, fetchDeadlineSettings, deadlinePassedBody } from "../_lib/modify-deadline";
import { waitUntil } from "@vercel/functions";
import { customersNeedingIntake, createCustomerToken } from "../_lib/intake";
import { pushLine, sendEmail } from "../_lib/server";
import { bookingLineText, bookingMailHtml, BOOKING_MAIL_SUBJECT } from "../_lib/booking-notice";
import { TERMS_VERSION, TERMS_CANCEL_DEADLINE, termsToSave } from "../../_lib/terms";
import { formatDeadlineTime } from "../../_lib/store-contacts";

// 顧客向け予約フォームからの予約登録。
// 登録の直前に「customer_id が、フォームで確定した顧客本人か」をサーバー側で再検証する。
// 過去に、画面の顧客情報が空のまま予約され、電話番号が空の別の顧客に紐づく事故が起きたため、
// 一致しない・判断できない場合は登録せずにエラーを返す（fail-closed）。
//
// 本人確認の材料（クライアントから送られた顧客ID・LINEユーザーIDそのものは信用しない）：
//   - フォームの電話番号が DB の電話番号と一致
//   - サーバーで検証できたLINEユーザーID（LIFF の検証済みCookie / NextAuth）が DB と一致
//   - マイページのセッションの顧客と一致
//
// 予約変更（change_booking_id）の場合は、新しい予約の登録に成功した後でのみ、
// 元の予約が同じ顧客のものであることを確認してキャンセルする（cancelled_at も記録）。

// クライアントから受け取る予約の項目（これ以外は捨てる）
const BOOKING_FIELDS = [
  "store_id", "course_id", "course_name", "course_duration",
  "staff_id", "staff_name", "booking_date", "booking_time", "notes", "booking_number",
];
const pickBooking = (b) => {
  const out = {};
  for (const k of BOOKING_FIELDS) if (b?.[k] !== undefined) out[k] = b[k];
  return out;
};

const fail = (status, error, log, code) => {
  console.error("[booking-create] 登録拒否", JSON.stringify({ status, error, ...log }));
  return NextResponse.json(code ? { error, code } : { error }, { status });
};

// ── 空き枠の再確認で使う部品 ─────────────────────────
// 予約フォームの時刻の選択肢（src/app/src/page.js の TIME_SLOTS と同じ。10:00〜19:00 の30分刻み）
const TIME_SLOTS = Array.from({ length: 19 }, (_, i) => fromMin(600 + i * 30));
// 有効な予約の状態（画面の空き枠 /api/booking-form/booked-slots と同じ。キャンセル・会計済みなどは含めない）
const ACTIVE_STATUSES = "confirmed,received,treatment_done";
// 休憩（13:30〜14:30）。time_extensions で解放されていなければ予約できない（画面と同じ）
const BREAK_SLOTS = [["13:30", "break_released_1330"], ["14:00", "break_released_1400"], ["14:30", "break_released_1430"]];

function toMin(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t ?? ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
function fromMin(n) {
  return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
}
// 所要時間は「30分」「90」などの表記ゆれがあるため、画面と同じく数字だけを取り出して分とする（読めなければ30分）
function durationMin(d) {
  return parseInt(String(d ?? "").replace(/[^0-9]/g, ""), 10) || 30;
}
// 予約 w（担当・日・開始・所要時間）と時間帯が重なる予約があるか
function overlapsAny(existing, w) {
  return existing.some((r) => String(r.staff_id) === String(w.staff_id) && r.booking_date === w.date
    && r.start < w.start + w.dur && w.start < r.start + r.dur);
}

// 対象の担当・日の有効な予約（変更元の予約は除く）。所要時間が入っていない予約はコースの所要時間で補う（booked-slots と同じ）
async function fetchActiveBookings(headers, slots, changeBookingId) {
  if (slots.length === 0) return [];
  const staffIds = [...new Set(slots.map((x) => x.staff_id))].join(",");
  const dates = [...new Set(slots.map((x) => x.date))].join(",");
  const exclude = changeBookingId ? `&id=neq.${encodeURIComponent(changeBookingId)}` : "";
  const rows = await sbFetch(headers,
    `bookings?staff_id=in.(${staffIds})&booking_date=in.(${dates})&status=in.(${ACTIVE_STATUSES})${exclude}` +
    `&select=id,staff_id,booking_date,booking_time,course_id,course_duration`);
  const list = Array.isArray(rows) ? rows : [];
  const missing = [...new Set(list.filter((r) => !r.course_duration && r.course_id).map((r) => String(r.course_id)))].filter(isSafeId);
  let courses = [];
  if (missing.length > 0) {
    const c = await sbFetch(headers, `course_menus?id=in.(${missing.join(",")})&select=id,duration`);
    courses = Array.isArray(c) ? c : [];
  }
  return list
    .map((r) => ({
      ...r,
      start: toMin(r.booking_time),
      dur: durationMin(r.course_duration || courses.find((c) => String(c.id) === String(r.course_id))?.duration),
    }))
    .filter((r) => Number.isFinite(r.start));
}

// その院・その日の「予約できない時刻」（解放されていない休憩＋ブロック）を担当ごとに返す関数を作る。
// 画面（src/app/src/page.js の fetchBookedSlots。材料は /api/booking-form/booked-slots）と同じ扱い：
//   ・休憩 13:30・14:00・14:30 は、time_extensions の最新1件（created_at の新しい順）で解放されていなければ予約できない
//   ・blocks は store_id・block_date で絞り、staff_id がその担当のものと "all" のものを見る。時刻は block_time の先頭5文字
async function fetchBlockedFor(headers, storeId, date) {
  const [extRows, blockRows] = await Promise.all([
    sbFetch(headers, `time_extensions?store_id=eq.${storeId}&extension_date=eq.${date}&order=created_at.desc&limit=1`),
    sbFetch(headers, `blocks?store_id=eq.${storeId}&block_date=eq.${date}&select=staff_id,block_time`),
  ]);
  const ext = Array.isArray(extRows) ? extRows[0] || null : null;
  const blocks = Array.isArray(blockRows) ? blockRows : [];
  return (staffId) => {
    const set = new Set(BREAK_SLOTS.filter(([, key]) => !ext?.[key]).map(([t]) => t));
    for (const b of blocks) if (b.staff_id === staffId || b.staff_id === "all") { const t = String(b.block_time || "").slice(0, 5); if (t) set.add(t); }
    return set;
  };
}
// 開始〜開始＋所要時間の30分刻みのうち、予約できない時刻に当たる最初の時刻（なければ null）。画面の枠の埋め方と同じ刻み
function firstBlockedSlot(blocked, start, dur) {
  for (let m = start; m < start + dur; m += 30) if (blocked.has(fromMin(m))) return fromMin(m);
  return null;
}

// 同じ日・同じ担当で、希望の時刻に近い空き時刻を最大3つ（早い順）。
// 予約フォームで選べる時刻と同じ条件で絞る：時刻の選択肢・受付時間（シフト）・休院日・休憩・ブロック・当日の受付締切・他の予約。
// 連続予約は、1件目の開始時刻をずらし、2件目は今までどおり1件目の終了時刻から始まるものとして確認する。
// blockedFor は確定時の検証で作った fetchBlockedFor の結果（同じ院・同じ日）を使い回す。
async function findAlternatives(headers, bookings, want, existing, blockedFor) {
  const first = bookings[0];
  const storeId = first?.store_id;
  const date = first?.booking_date;
  if (!isSafeId(storeId) || !isDate(date) || bookings.some((b) => b?.store_id !== storeId || b?.booking_date !== date)) return [];
  const staffIds = [...new Set([...want.map((w) => w.staff_id).filter((id) => id !== "any"), "closed"])];
  const [shiftRows, settingRows] = await Promise.all([
    sbFetch(headers, `shifts?store_id=eq.${storeId}&work_date=eq.${date}&staff_id=in.(${staffIds.join(",")})&select=staff_id,start_time,end_time`),
    sbFetch(headers, `store_settings?store_id=eq.${storeId}&select=same_day_lead_time`),
  ]);
  const shifts = Array.isArray(shiftRows) ? shiftRows : [];
  if (shifts.some((r) => r.staff_id === "closed")) return [];
  const leadMin = Number(Array.isArray(settingRows) ? settingRows[0]?.same_day_lead_time : NaN);
  const lead = Number.isFinite(leadMin) ? leadMin : 60; // 画面の既定値と同じ
  // 今日なら、受付締切（同日の何分前まで）を過ぎた時刻は出さない（日本時間で判定）
  const nowJst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const isToday = nowJst.toISOString().slice(0, 10) === date;
  const nowMin = nowJst.getUTCHours() * 60 + nowJst.getUTCMinutes();

  const offsets = want.map((w) => w.start - want[0].start); // 2件目は1件目の終了時刻から（今までと同じずれ）
  const okAt = (t0) => want.every((w, i) => {
    const start = t0 + offsets[i];
    if (i === 0) {
      // 1件目は、所要時間ぶんの枠がすべて時刻の選択肢に収まること（画面と同じ）
      for (let m = start; m < start + w.dur; m += 30) if (!TIME_SLOTS.includes(fromMin(m))) return false;
      if (isToday && start - nowMin < lead) return false;
    }
    if (w.staff_id === "any") return true;
    const shift = shifts.find((r) => String(r.staff_id) === String(w.staff_id));
    if (!isWithinShift(shift, fromMin(start))) return false;
    if (firstBlockedSlot(blockedFor(String(w.staff_id)), start, w.dur)) return false;
    return !overlapsAny(existing, { ...w, start });
  });
  return TIME_SLOTS.map(toMin)
    .filter((t) => t !== want[0].start && okAt(t))
    .sort((a, b) => Math.abs(a - want[0].start) - Math.abs(b - want[0].start) || a - b)
    .slice(0, 3)
    .sort((a, b) => a - b)
    .map(fromMin);
}

export async function POST(request) {
  const s = requireServiceHeaders();
  if (s.error) return s.error;
  const headers = s.headers;

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const { customer_id, tel, match, bookings, change_booking_id, terms, notify } = payload || {};

  const lineUserId = await verifiedLineUserId(request);

  // 再発時にVercelのログで追えるよう、照合条件（電話番号の有無・ヒット件数）を必ず残す
  const log = {
    customer_id: customer_id || null,
    form_has_tel: digits(tel).length > 0,
    has_verified_line: !!lineUserId,
    match_source: match?.source ?? null,
    match_has_tel: match?.has_tel ?? null,
    match_hits: match?.hits ?? null,
    change: !!change_booking_id,
  };

  if (!customer_id || typeof customer_id !== "string" || !isSafeId(customer_id)) {
    return fail(400, "お客様情報が確認できませんでした", log);
  }
  if (!Array.isArray(bookings) || bookings.length < 1 || bookings.length > 2) {
    return fail(400, "予約内容が不正です", log);
  }
  if (change_booking_id != null && !isSafeId(change_booking_id)) {
    return fail(400, "変更元の予約が不正です", log);
  }

  // ── 顧客の再検証 ─────────────────────────────
  let c;
  let fromMypage = null;
  try {
    const rows = await sbFetch(headers, `customers?id=eq.${encodeURIComponent(customer_id)}&select=id,name,tel,email,line_user_id,notification_method,is_deleted`);
    if (!Array.isArray(rows) || rows.length !== 1) {
      return fail(409, "お客様情報が確認できませんでした", { ...log, server_hits: Array.isArray(rows) ? rows.length : null });
    }
    c = rows[0];
    fromMypage = await mypageCustomer(request, headers);
  } catch (e) {
    console.error("[booking-create] 顧客取得失敗", e.message);
    return fail(500, "お客様情報の確認に失敗しました", log);
  }
  if (c.is_deleted) {
    return fail(409, "お客様情報が確認できませんでした", { ...log, reason: "deleted" });
  }

  // 空同士は一致とみなさない（空の電話番号の顧客に紐づく事故の再発防止）。
  const formTel = digits(tel);
  const dbTel = digits(c.tel);
  const telOk = formTel.length > 0 && dbTel.length > 0 && formTel === dbTel;
  const lineOk = !!lineUserId && !!c.line_user_id && lineUserId === c.line_user_id;
  const mypageOk = !!fromMypage && String(fromMypage.id) === String(c.id);
  if (!telOk && !lineOk && !mypageOk) {
    return fail(409, "お客様情報が一致しないため予約を登録できませんでした", {
      ...log, db_has_tel: dbTel.length > 0, db_has_line: !!c.line_user_id,
    });
  }

  console.log("[booking-create] 顧客照合OK", JSON.stringify({ ...log, verified_by: telOk ? "tel" : lineOk ? "line" : "mypage" }));

  // ── 担当スタッフがメニューを担当できるかの検証 ─────────────
  // 画面でも絞っているが、古い画面が残った端末から誤った組み合わせが送られても登録しない（全件を登録前に確認）。
  const pairs = bookings.map((b) => ({ course_id: b?.course_id, staff_id: b?.staff_id }));
  if (pairs.some((p) => typeof p.course_id !== "string" || !isSafeId(p.course_id) || typeof p.staff_id !== "string" || !isSafeId(p.staff_id))) {
    return fail(400, "予約内容が不正です", { ...log, reason: "course_or_staff_missing" });
  }
  let courseRows = [];
  let staffRows = [];
  try {
    const courseIds = [...new Set(pairs.map((p) => p.course_id))].join(",");
    const staffIds = [...new Set(pairs.map((p) => p.staff_id))].join(",");
    [courseRows, staffRows] = await Promise.all([
      sbFetch(headers, `course_menus?id=in.(${courseIds})&select=id,name,category,exclusive_staff_id`),
      sbFetch(headers, `staff_members?id=in.(${staffIds})&select=id,name,categories`),
    ]);
    for (const p of pairs) {
      const course = Array.isArray(courseRows) ? courseRows.find((r) => String(r.id) === p.course_id) : null;
      const staff = Array.isArray(staffRows) ? staffRows.find((r) => String(r.id) === p.staff_id) : null;
      if (!canStaffHandleCourse(staff, course)) {
        return fail(422, "選択された担当スタッフはこのメニューを担当できません。お手数ですが、担当スタッフを選び直してください。", {
          ...log, reason: "staff_not_eligible", course_id: p.course_id, staff_id: p.staff_id,
          course_found: !!course, staff_found: !!staff,
        });
      }
    }
  } catch (e) {
    console.error("[booking-create] 担当スタッフの確認に失敗", e.message);
    return fail(500, "予約内容の確認に失敗しました", log);
  }

  // ── 担当スタッフのシフト（受付時間）の検証 ─────────────
  // 画面でも絞っているが、シフト変更前に開いた画面や直接の呼び出しから受付時間外の予約が入らないようにする。
  // 開始時刻が start_time〜end_time（end_time は最終受付時刻）に入っていること、休院日でないことを全件確認する。
  // 指名なし（staff_id = "any"）は担当が決まっていないため対象外。
  const slots = bookings
    .map((b) => ({ store_id: b?.store_id, staff_id: b?.staff_id, date: b?.booking_date, time: b?.booking_time }))
    .filter((x) => x.staff_id !== "any");
  if (slots.some((x) => typeof x.store_id !== "string" || !isSafeId(x.store_id) || !isDate(x.date)
    || typeof x.time !== "string" || !/^\d{2}:\d{2}(:\d{2})?$/.test(x.time))) {
    return fail(400, "予約内容が不正です", { ...log, reason: "date_or_time_invalid" });
  }
  try {
    const storeIds = [...new Set(slots.map((x) => x.store_id))].join(",");
    const dates = [...new Set(slots.map((x) => x.date))].join(",");
    const staffIds = [...new Set([...slots.map((x) => x.staff_id), "closed"])].join(",");
    const shiftRows = slots.length === 0 ? [] : await sbFetch(headers, `shifts?store_id=in.(${storeIds})&work_date=in.(${dates})&staff_id=in.(${staffIds})&select=store_id,staff_id,work_date,start_time,end_time`);
    const rows = Array.isArray(shiftRows) ? shiftRows : [];
    for (const x of slots) {
      const sameDay = rows.filter((r) => String(r.store_id) === x.store_id && r.work_date === x.date);
      const closed = sameDay.some((r) => r.staff_id === "closed");
      const shift = sameDay.find((r) => String(r.staff_id) === x.staff_id);
      if (closed || !isWithinShift(shift, x.time)) {
        return fail(422, "選択された日時は担当スタッフの受付時間外です。お手数ですが、日時を選び直してください。", {
          ...log, reason: closed ? "store_closed" : shift ? "outside_shift_hours" : "no_shift",
          store_id: x.store_id, staff_id: x.staff_id, booking_date: x.date, booking_time: x.time,
          shift_start: shift?.start_time ?? null, shift_end: shift?.end_time ?? null,
        });
      }
    }
  } catch (e) {
    console.error("[booking-create] シフトの確認に失敗", e.message);
    return fail(500, "予約内容の確認に失敗しました", log);
  }

  // ── 空き枠の再確認 ─────────────────────────────
  // 日時を選んでから確定するまでの間に、受付（管理画面）が同じ枠に予約を入れた場合に二重に入らないようにする。
  // 同じ担当・同じ日で、時間帯（開始時刻〜所要時間）が重なる有効な予約があれば登録しない。
  //   ・有効な予約：画面の空き枠（/api/booking-form/booked-slots）と同じ confirmed・received・treatment_done
  //   ・予約変更のときは変更元の予約を除く（同じ時間のままメニューだけ変える場合に自分自身とぶつかるため）
  //   ・連続予約（2件）は、それぞれの担当・時間帯で確認する
  //   ・指名なし（"any"）は担当が決まっていないため対象外（シフトの検証と同じ）
  // あわせて、ブロック・解放されていない休憩に当たっていないかも確認する（画面の空き枠と同じ条件。選んだ後にブロックされた場合）。
  //   範囲は予約と同じく 開始〜開始＋所要時間 の30分刻みすべて。休院日（closed）は上のシフトの検証で先に止まる。
  // 埋まっていたら、同じ日・同じ担当で近い空き時刻（最大3つ）を alternatives として返す。
  // お客様向けの文言は、予約で埋まった場合もブロック・休憩の場合も同じ（ログの reason で区別する）。
  try {
    const existing = await fetchActiveBookings(headers, slots, change_booking_id);
    const want = bookings.map((b) => ({
      staff_id: b?.staff_id, date: b?.booking_date, store_id: b?.store_id,
      start: toMin(b?.booking_time), dur: durationMin(b?.course_duration),
    }));
    // 院・日ごとに休憩とブロックを1回だけ取る（連続予約は同じ院・同じ日）
    const blockedByDay = {};
    for (const w of want) {
      if (w.staff_id === "any") continue;
      const key = w.store_id + "|" + w.date;
      if (!blockedByDay[key]) blockedByDay[key] = await fetchBlockedFor(headers, w.store_id, w.date);
    }
    let hit = null;
    let reason = null;
    let blockedAt = null;
    for (const w of want) {
      if (w.staff_id === "any") continue;
      if (overlapsAny(existing, w)) { hit = w; reason = "slot_taken"; break; }
      const t = firstBlockedSlot(blockedByDay[w.store_id + "|" + w.date](String(w.staff_id)), w.start, w.dur);
      if (t) { hit = w; reason = "blocked"; blockedAt = t; break; }
    }
    if (hit) {
      let alternatives = [];
      try {
        const firstKey = want[0].store_id + "|" + want[0].date;
        const blockedFor = blockedByDay[firstKey]
          || (isSafeId(want[0].store_id) && isDate(want[0].date) ? await fetchBlockedFor(headers, want[0].store_id, want[0].date) : () => new Set());
        alternatives = await findAlternatives(headers, bookings, want, existing, blockedFor);
      } catch (e) {
        console.error("[booking-create] 近い空き時刻の確認に失敗", e.message);
      }
      console.error("[booking-create] 登録拒否", JSON.stringify({
        status: 422, ...log, reason, staff_id: hit.staff_id, booking_date: hit.date,
        booking_time: fromMin(hit.start), duration_min: hit.dur, blocked_at: blockedAt, alternatives,
      }));
      return NextResponse.json({
        error: "申し訳ございません。ご希望の時間は、ちょうど他の方のご予約が入りました。\nお手数ですが、日時を選び直してください。",
        code: "slot_taken", alternatives,
      }, { status: 422 });
    }
  } catch (e) {
    console.error("[booking-create] 空き枠の確認に失敗", e.message);
    return fail(500, "予約内容の確認に失敗しました", log);
  }

  // ── 予約変更の事前確認（新しい予約を登録する前に判定し、だめなら何も登録しない） ──
  // 予約変更は「新しい予約を作って元の予約をキャンセルする」流れのため、
  // 元の予約をキャンセルできない状態で新しい予約だけが残らないよう、登録前にすべて確認する：
  //   元の予約が存在する・本人のもの・キャンセル済み/会計済みでない・受付締切を過ぎていない
  // 変更画面を締切前に開いたまま締切後に確定した場合や、直接の呼び出しもここで止める。
  if (change_booking_id) {
    try {
      const src = await sbFetch(headers, `bookings?id=eq.${encodeURIComponent(change_booking_id)}&select=id,customer_id,store_id,status,booking_date,created_at`);
      const orig = Array.isArray(src) ? src[0] : null;
      if (!orig || String(orig.customer_id) !== String(c.id)) {
        return fail(409, "変更元の予約が見つかりませんでした。お手数ですがマイページからやり直してください。", { ...log, reason: "change_source_not_owned", found: !!orig }, "change_source_invalid");
      }
      if (orig.status === "cancelled" || orig.status === "completed") {
        return fail(409, "変更元の予約はすでにキャンセル済み、またはご来院済みのため変更できません。", { ...log, reason: "change_source_closed", source_status: orig.status }, "change_source_invalid");
      }
      const settings = await fetchDeadlineSettings(headers, [orig.store_id]);
      if (!canCustomerModify(orig, settings[orig.store_id])) {
        console.error("[booking-create] 登録拒否", JSON.stringify({ status: 403, reason: "change_deadline_passed", ...log }));
        return NextResponse.json(deadlinePassedBody(orig.store_id, settings[orig.store_id]), { status: 403 });
      }
    } catch (e) {
      console.error("[booking-create] 変更元の予約の確認に失敗", e.message);
      return fail(500, "予約内容の確認に失敗しました", log);
    }
  }

  // ── 予約の登録 ─────────────────────────────
  const insert = async (body) => {
    try {
      const data = await sbFetch(headers, "bookings", {
        method: "POST",
        prefer: "return=representation",
        body: JSON.stringify({ ...body, customer_id: c.id, status: "confirmed" }),
      });
      return { ok: true, id: Array.isArray(data) ? data[0]?.id : null };
    } catch (e) {
      return { ok: false, id: null, error: e.message };
    }
  };

  const first = pickBooking(bookings[0]);
  const b1 = await insert(first);
  if (!b1.ok || !b1.id) {
    console.error("[booking-create] 予約登録失敗", b1.error);
    return NextResponse.json({ error: "予約の登録に失敗しました" }, { status: 500 });
  }

  let booking2Id = null;
  if (bookings[1]) {
    const b2 = await insert({ ...pickBooking(bookings[1]), connected_booking_id: b1.id });
    if (b2.ok && b2.id) {
      booking2Id = b2.id;
      await sbFetch(headers, `bookings?id=eq.${encodeURIComponent(b1.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ connected_booking_id: b2.id }),
      }).catch((e) => console.error("[booking-create] 連続予約の紐付け失敗", e.message));
    } else {
      console.error("[booking-create] 2件目の予約登録失敗", b2.error);
    }
  }

  // ── 予約変更：元の予約をキャンセル（新しい予約の登録に成功した後でのみ） ──
  // 本人確認・状態・受付締切は登録前に確認済み。ここで元の予約をキャンセルできなかった場合は、
  // 新しい予約だけが残らないよう、今回登録した予約を取り消してエラーを返す。
  let changeCancelled = false;
  if (change_booking_id) {
    try {
      const updated = await sbFetch(headers,
        `bookings?id=eq.${encodeURIComponent(change_booking_id)}&customer_id=eq.${encodeURIComponent(c.id)}&status=not.in.(cancelled,completed)`, {
          method: "PATCH",
          prefer: "return=representation",
          body: JSON.stringify({ status: "cancelled", cancelled_at: new Date().toISOString() }),
        });
      changeCancelled = Array.isArray(updated) && updated.length > 0;
      if (!changeCancelled) console.error("[booking-create] 元の予約が更新対象になりませんでした（登録前の確認後に状態が変わった）");
    } catch (e) {
      console.error("[booking-create] 元の予約のキャンセルに失敗", e.message);
    }
    if (!changeCancelled) {
      const newIds = [b1.id, booking2Id].filter(Boolean);
      try {
        await sbFetch(headers, `bookings?id=in.(${newIds.map(encodeURIComponent).join(",")})`, {
          method: "PATCH",
          body: JSON.stringify({ status: "cancelled", cancelled_at: new Date().toISOString() }),
        });
      } catch (e) {
        // ここまで失敗した場合は新旧両方が残る。スタッフが管理画面で直せるようログに予約IDを残す
        console.error("[booking-create] 要確認：新しい予約の取り消しにも失敗", JSON.stringify({ new_booking_ids: newIds, change_booking_id, error: e.message }));
      }
      return NextResponse.json({ error: "予約の変更に失敗しました。お手数ですが、もう一度お試しいただくか、お電話でご連絡ください。", code: "change_failed" }, { status: 500 });
    }
  }

  // ── 管理画面への通知（失敗しても予約は成立しているのでログのみ） ──
  try {
    await sbFetch(headers, "admin_notifications", {
      method: "POST",
      body: JSON.stringify({
        store_id: first.store_id,
        type: change_booking_id ? "booking_change" : "new_booking",
        title: change_booking_id ? "予約変更" : "新規予約",
        body: (c.name || "") + "様 " + first.booking_date + " " + first.booking_time + " " + first.course_name,
        customer_id: c.id,
      }),
    });
  } catch (e) {
    console.error("[booking-create] 管理画面への通知に失敗", e.message);
  }

  // ── 予約前の同意（/first の②はじめにお読みください）の保存 ──
  // LINEで既存の方と分かった場合などは登録API（booking-form/register）を通らないため、予約が確定したこの時点で保存する。
  // 画面から terms が届いたときだけ（/src からは届かない）。この版の同意がまだ保存されていない場合だけ書く
  // （登録APIで保存済みの時刻は上書きしない）。失敗しても予約は成立しているので、ログに残すだけ。
  const termsRow = termsToSave(terms);
  if (termsRow) {
    try {
      const updated = await sbFetch(headers,
        `customers?id=eq.${encodeURIComponent(c.id)}&or=(terms_version.is.null,terms_version.neq.${encodeURIComponent(`"${TERMS_VERSION}"`)})&select=id`, {
          method: "PATCH", prefer: "return=representation", body: JSON.stringify(termsRow),
        });
      console.log("[booking-create] 同意の保存", JSON.stringify({ customer_id: c.id, version: termsRow.terms_version, saved: Array.isArray(updated) && updated.length === 1 }));
    } catch (e) {
      console.error("[booking-create] 同意の保存に失敗しました（予約は登録済み）", JSON.stringify({ customer_id: c.id, error: e.message }));
    }
  }

  // ── 同意文の締切（7番の「前日の17:30」）と設定値のズレの検知 ──
  // 同意文は固定の文字（TERMS_CANCEL_DEADLINE）で出しているため、管理画面で store_settings.cancel_deadline_time を
  // 変えても同意文は変わらない。予約のたびに両院の設定と照合し、食い違っていればログに警告を出す。予約は止めない。
  try {
    const deadlineSettings = await fetchDeadlineSettings(headers, ["minamiurawa", "toda"]);
    for (const storeId of ["minamiurawa", "toda"]) {
      const setting = formatDeadlineTime(deadlineSettings[storeId]?.cancel_deadline_time);
      if (setting !== TERMS_CANCEL_DEADLINE) {
        console.warn(`[booking-create] 同意文の締切（${TERMS_CANCEL_DEADLINE}）と設定（${setting ?? "読めません"}）が食い違っています`, JSON.stringify({ store_id: storeId, terms_version: TERMS_VERSION }));
      }
    }
  } catch (e) {
    console.warn("[booking-create] 同意文の締切と設定の照合ができませんでした", e.message);
  }

  // 問診票（カウンセリングシート）が未記入 かつ 来院実績なし（物販のみは来院としない）の方には、
  // 確定メッセージに事前記入の案内を付ける（画面側で needs_intake を見て追記する）。確認できなければ付けない。
  let needsIntake = false;
  try {
    needsIntake = (await customersNeedingIntake(headers, [String(c.id)])).has(String(c.id));
  } catch (e) {
    console.error("[booking-create] 問診票の記入状況を確認できませんでした", e.message);
  }

  // 記入が必要な方にだけ、予約完了画面でその場で記入できるよう顧客限定トークン（2時間）を渡す。
  // 既存の /api/monshin/context・/api/monshin/submit がそのまま使える。作れなければ（設定不備など）渡さない。
  let intakeToken = null;
  if (needsIntake) {
    try {
      intakeToken = createCustomerToken(c.id, first.store_id, false).token || null;
    } catch (e) {
      console.error("[booking-create] カウンセリングシートのトークンを作れませんでした", e.message);
    }
  }

  // ── 予約確定（変更も同じ）の通知 ──
  // 画面からは受け取り方（notify: "line" | "email" | "none"）だけを受け取り、宛先と本文はすべてここで決める。
  //   LINEの宛先 … サーバーで検証済みの、いま操作している方のLINE。無ければ予約したお客様の登録済みのLINE
  //   メールの宛先 … 予約したお客様の登録済みのメールアドレス
  //   本文 … 決まった文面。コース名・担当名も画面から届いた文字ではなくDBの名前を使う
  // LINEで送れなかったとき（友だちでない・ブロック中など）は、同じ内容をメールで送る。
  // notify が無いのは、この変更より前に開いた画面。その画面からの送信はログイン確認で止まるので、登録済みの連絡方法で送る。
  const method = notify === undefined ? c.notification_method : notify;
  let lineSent = false;
  let mailQueued = false;
  if (method === "line" || method === "email") {
    const notice = {
      name: c.name || "",
      number: /^YR-\d{1,12}$/.test(first.booking_number || "") ? first.booking_number : "",
      storeId: first.store_id, date: first.booking_date, time: first.booking_time,
      course: (courseRows || []).find((r) => String(r.id) === pairs[0].course_id)?.name || "",
      staff: (staffRows || []).find((r) => String(r.id) === pairs[0].staff_id)?.name || "",
      needsIntake,
    };
    const lineTo = method === "line" ? lineUserId || c.line_user_id : null;
    if (lineTo) lineSent = (await pushLine(lineTo, [{ type: "text", text: bookingLineText(notice) }], "booking-create")).ok;
    if (!lineSent && c.email) {
      // 予約完了の画面を待たせないよう、応答のあとで送る（失敗しても予約は成立しているのでログのみ）
      mailQueued = true;
      waitUntil(sendEmail({ to: c.email, subject: BOOKING_MAIL_SUBJECT, html: bookingMailHtml(notice) })
        .catch((e) => console.error("[booking-create] 予約確定メールの送信に失敗", b1.id, e.message)));
    }
  }

  console.log("[booking-create] 予約登録", JSON.stringify({ notify: method || null, line_sent: lineSent, mail_queued: mailQueued, customer_id: c.id, booking_id: b1.id, booking2_id: booking2Id, change_cancelled: changeCancelled, needs_intake: needsIntake, intake_token: !!intakeToken }));
  return NextResponse.json({
    ok: true, customer_id: c.id, booking_id: b1.id, booking2_id: booking2Id, change_cancelled: changeCancelled, needs_intake: needsIntake,
    ...(intakeToken ? { intake_token: intakeToken } : {}),
  });
}
