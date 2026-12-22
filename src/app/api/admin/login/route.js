import { NextResponse } from "next/server";
import {
  checkAdminStore, isAdminStoreConfigured, ADMIN_COOKIE, adminCookieOptions, createAdminToken, adminStoreFromRequest,
} from "../../_lib/admin-auth";

export const dynamic = "force-dynamic";

// 管理画面のログイン。院とパスワードをサーバー側で環境変数と照合する。
// 成功 { ok: true } / 不一致 401。成功したら、ログイン済みの印（署名付きCookie・12時間）も発行する。
//
// 総当たり対策：同一IPの失敗回数を数え、一定回数を超えたら応答を遅らせる。
// サーバーレスのインスタンスごとのメモリなので厳密ではないが、手早い連打は十分に鈍らせられる。
const WINDOW_MS = 15 * 60 * 1000; // 失敗回数を数える期間
const FREE_FAILURES = 3;          // ここまでは待たせない
const STEP_MS = 1000;             // 超えた1回ごとに1秒ずつ追加
const MAX_DELAY_MS = 10 * 1000;   // 待ち時間の上限
const MAX_TRACKED = 5000;         // メモリ肥大を防ぐ上限

const failures = new Map(); // ip -> { count, first }

function clientIp(request) {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return request.headers.get("x-real-ip") || "unknown";
}

function currentFailures(ip, now) {
  const f = failures.get(ip);
  if (!f) return 0;
  if (now - f.first > WINDOW_MS) { failures.delete(ip); return 0; }
  return f.count;
}

function recordFailure(ip, now) {
  const f = failures.get(ip);
  if (!f || now - f.first > WINDOW_MS) {
    if (failures.size >= MAX_TRACKED) {
      for (const [k, v] of failures) if (now - v.first > WINDOW_MS) failures.delete(k);
      if (failures.size >= MAX_TRACKED) failures.delete(failures.keys().next().value);
    }
    failures.set(ip, { count: 1, first: now });
  } else {
    f.count += 1;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function POST(request) {
  const ip = clientIp(request);
  const now = Date.now();

  const prior = currentFailures(ip, now);
  if (prior >= FREE_FAILURES) {
    await sleep(Math.min((prior - FREE_FAILURES + 1) * STEP_MS, MAX_DELAY_MS));
  }

  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }
  const { store, password } = body || {};

  if (typeof store === "string" && !isAdminStoreConfigured(store) && (store === "minamiurawa" || store === "toda")) {
    console.error(`[admin/login] パスワードの環境変数が未設定です（store=${store}）`);
  }

  if (!checkAdminStore(store, password)) {
    recordFailure(ip, Date.now());
    return NextResponse.json({ ok: false, error: "パスワードが違います" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  failures.delete(ip);
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  const token = createAdminToken(store);
  if (token) response.cookies.set(ADMIN_COOKIE, token, adminCookieOptions);
  else console.error("[admin/login] NEXTAUTH_SECRET が未設定のため、ログイン済みのCookieを発行できません（LINE送信が使えません）");
  return response;
}

// ログイン済みか（Cookie が有効か）の確認。管理画面を開いたときと、一斉送信の前に使う。
export async function GET(request) {
  const ok = !!adminStoreFromRequest(request);
  return NextResponse.json({ ok }, { status: ok ? 200 : 401, headers: { "Cache-Control": "no-store" } });
}

// ログアウト
export async function DELETE() {
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(ADMIN_COOKIE, "", { ...adminCookieOptions, maxAge: 0 });
  return response;
}
