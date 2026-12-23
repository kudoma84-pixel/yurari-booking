import { isKnownCustomerEmail, sendEmail } from "../_lib/server";
import { adminStoreFromRequest } from "../_lib/admin-auth";

// 管理画面からのメール送信（予約の通知・個別／一斉通知）。/api/send-line と同じく、管理画面にログインしている場合だけ受け付ける。
// お客様の予約確定・変更のメールはここを使わず、/api/booking-create が宛先も本文もサーバーで決めて送る。
export async function POST(request) {
  if (!adminStoreFromRequest(request)) {
    return Response.json({ success: false, error: "管理画面にログインし直してください", code: "admin_login_required" }, { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ success: false, error: "invalid JSON" }, { status: 400 });
  }

  const { to, subject, html } = payload || {};
  if (!to || !subject || !html) {
    return Response.json({ success: false, error: "to / subject / html は必須です" }, { status: 400 });
  }

  // 宛先を登録済み顧客のメールアドレスに限定する。
  const recipients = Array.isArray(to) ? to : [to];
  for (const addr of recipients) {
    if (!(await isKnownCustomerEmail(addr))) {
      console.warn("[send-email] 未登録の宛先を拒否しました");
      return Response.json({ success: false, error: "宛先が登録されていません" }, { status: 403 });
    }
  }

  try {
    // 送信エラーは sendEmail が例外にする（以前は失敗しても success: true を返していた）
    const data = await sendEmail({ to, subject, html });
    return Response.json({ success: true, data });
  } catch (error) {
    console.error("[send-email] 送信失敗", error.message);
    return Response.json({ success: false, error: "送信に失敗しました" }, { status: 500 });
  }
}
