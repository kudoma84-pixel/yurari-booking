import { NextResponse } from "next/server";
import { isKnownLineUser, pushLine } from "../_lib/server";
import { adminStoreFromRequest } from "../_lib/admin-auth";

// 管理画面からのLINE送信（予約の通知・個別／一斉通知・トークの返信）。
// 管理画面にログインしている場合だけ受け付ける（/api/admin/login が発行するCookieを確認する）。
// お客様の操作がきっかけの送信はここを使わない：
//   予約確定・変更 … /api/booking-create ／ 登録完了 … /api/signup-welcome（宛先も本文もサーバーで決める）
export async function POST(request) {
  if (!adminStoreFromRequest(request)) {
    return NextResponse.json({ success: false, error: "管理画面にログインし直してください", code: "admin_login_required" }, { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "invalid JSON" }, { status: 400 });
  }

  const { to, messages } = payload || {};
  if (!to || !Array.isArray(messages) || messages.length === 0) {
    return NextResponse.json({ success: false, error: "to / messages は必須です" }, { status: 400 });
  }

  // 宛先を「登録済み顧客」または「LINEで問い合わせ履歴のあるユーザー」に限定する。
  if (!(await isKnownLineUser(to))) {
    console.warn("[send-line] 未知の宛先を拒否しました");
    return NextResponse.json({ success: false, error: "宛先が登録されていません" }, { status: 403 });
  }

  const r = await pushLine(to, messages, "send-line");
  if (!r.ok) return NextResponse.json({ success: false, error: "送信に失敗しました" }, { status: r.status });
  return NextResponse.json({ success: true, data: r.data });
}
