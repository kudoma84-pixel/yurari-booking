import { NextResponse } from "next/server";
import { requireServiceHeaders, verifiedLineUserId, customerByLineUserId, mypageCustomer } from "../_lib/booking-auth";
import { recordAttemptAndCheckLimit } from "../_lib/mypage-auth";
import { monshinUrlForLine } from "../_lib/intake";
import { pushLine } from "../_lib/server";

// /signup（登録とLINE連携だけの入口）の、登録完了のLINEメッセージ。
// 宛先は本人だけ：サーバーで検証済みのLINE（登録済みの顧客に限る）、無ければマイページのセッションの本人のLINE。
// 本文は下の3通りだけ。画面からは種類（kind）だけを受け取り、宛先や文章は受け取らない。
const GREETING = "ご登録ありがとうございます。\n整体院 癒楽里 です。\n\n"
  + "LINEとの連携が完了しました。\n次回からこのトークからご予約いただけます。\n\n";
const TEXTS = {
  // すでにLINE連携がお済みの方 … 何もしていないので「登録・連携が完了しました」とは言わない
  line_already: () => "整体院 癒楽里 です。\n\n"
    + "すでにご登録・LINE連携はお済みです。\nご予約・ご変更は下のメニューからどうぞ。",
  // カウンセリングシートが未記入のまま完了した初めての方 … シートの案内を入れる
  intake: () => GREETING
    + "ご来院前に、カウンセリングシート（約5分）の\nご記入をお願いしております。\n▶ " + monshinUrlForLine() + "\n\n"
    + "ご予約・ご変更は下のメニューからどうぞ。\nご不明な点は、このトークにお送りください。",
  linked: () => GREETING
    + "ご予約・ご変更は下のメニューからどうぞ。\n前日にはリマインドをお送りします。\nご不明な点は、このトークにお送りください。",
};

export async function POST(request) {
  const s = requireServiceHeaders();
  if (s.error) return s.error;

  let kind;
  try {
    ({ kind } = await request.json());
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (typeof kind !== "string" || !Object.prototype.hasOwnProperty.call(TEXTS, kind)) {
    return NextResponse.json({ error: "kind が不正です" }, { status: 400 });
  }

  try {
    let to = null;
    const verified = await verifiedLineUserId(request);
    if (verified) {
      const hit = await customerByLineUserId(s.headers, verified);
      if (hit.customer || hit.multiple) to = verified;
    }
    if (!to) to = (await mypageCustomer(request, s.headers))?.line_user_id || null;
    if (!to) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

    // 本人にしか届かないが、繰り返し呼んで通数を使われないようにする
    if (await recordAttemptAndCheckLimit(request, s.headers, "signup-welcome")) {
      return NextResponse.json({ error: "時間をおいてお試しください" }, { status: 429 });
    }
    const r = await pushLine(to, [{ type: "text", text: TEXTS[kind]() }], "signup-welcome");
    return NextResponse.json({ ok: r.ok }, { status: r.ok ? 200 : r.status });
  } catch (e) {
    console.error("[signup-welcome]", e.message);
    return NextResponse.json({ error: "送信に失敗しました" }, { status: 500 });
  }
}
