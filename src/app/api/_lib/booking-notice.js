// お客様の予約確定（変更も同じ）のLINE・メールの文面。
// 引数はサーバー側で確かめた値だけを渡すこと（コース名・担当名・お名前はDBの値）。
import { storeName, INTAKE_INVITE_TEXT, MONSHIN_WEB_URL, monshinUrlForLine } from "./intake";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function bookingLineText({ number, storeId, date, time, course, staff, needsIntake }) {
  return "ご予約が確定しました！\n\n"
    + (number ? "予約番号：" + number + "\n" : "")
    + "店舗：整体院 癒楽里 " + storeName(storeId)
    + "\n日時：" + date + " " + time
    + "\nコース：" + course + "\n担当：" + staff
    + "\n\nご来院をお待ちしております。"
    + (needsIntake ? "\n\n" + INTAKE_INVITE_TEXT + "\n▶ " + monshinUrlForLine() : "");
}

export const BOOKING_MAIL_SUBJECT = "ご予約確定のお知らせ｜整体院 癒楽里";

export function bookingMailHtml({ name, number, storeId, date, time, course, staff, needsIntake }) {
  const row = (label, value, width = "") => "<tr><td style='padding:6px 0;color:#7a9a7a;" + width + "'>" + label + "</td><td style='padding:6px 0;'>" + esc(value) + "</td></tr>";
  return "<div style='font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;'><h2 style='color:#3a5a3a;'>ご予約確定のお知らせ</h2><p>" + esc(name) + " 様</p><p>ご予約が確定しました。</p>"
    + "<div style='background:#f9f6f2;border-radius:8px;padding:16px;margin:20px 0;'><table style='width:100%;border-collapse:collapse;'>"
    + row("予約番号", number, "width:120px;") + row("店舗", "整体院 癒楽里 " + storeName(storeId)) + row("日時", date + " " + time) + row("コース", course) + row("担当", staff)
    + "</table></div><p>ご来院をお待ちしております。</p>"
    + (needsIntake ? "<div style='background:#fff8ec;border:1px solid #f0d58a;border-radius:8px;padding:14px 16px;margin:20px 0;font-size:13px;color:#555;'>" + INTAKE_INVITE_TEXT + "<br>▶ <a href='" + MONSHIN_WEB_URL + "' style='color:#3a5a3a;font-weight:bold;'>" + MONSHIN_WEB_URL + "</a></div>" : "")
    + "<div style='background:#f0f8f4;border-radius:8px;padding:14px 16px;margin:20px 0;font-size:13px;color:#555;'>📱 スマホのホーム画面に「癒楽里」のアイコンを置くと、予約・マイページがアプリのようにすぐ開けます。<br><a href='https://yurari-booking.vercel.app/app-guide' style='color:#3a5a3a;font-weight:bold;'>追加のしかたはこちら</a></div><p style='color:#aaa;font-size:12px;'>整体院 癒楽里</p></div>";
}
