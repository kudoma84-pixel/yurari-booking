// 管理画面（院ごとのパスワード）の照合。サーバー側でのみ使う。
// パスワードはソースに書かず、Vercel の環境変数から読む：
//   ADMIN_PASSWORD_MINAMIURAWA … 南浦和本院
//   ADMIN_PASSWORD_TODA        … 戸田院
// 未設定の院はログインできない（安全側に倒す）。
import crypto from "crypto";

const ENV_KEYS = {
  minamiurawa: "ADMIN_PASSWORD_MINAMIURAWA",
  toda: "ADMIN_PASSWORD_TODA",
};

function expectedPassword(store) {
  const key = Object.prototype.hasOwnProperty.call(ENV_KEYS, store) ? ENV_KEYS[store] : null;
  const v = key ? process.env[key] : null;
  return typeof v === "string" && v.length > 0 ? v : null;
}

// 長さの差や途中までの一致で時間が変わらないよう、ハッシュ同士を定数時間で比べる
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkAdminStore(store, password) {
  if (typeof store !== "string" || typeof password !== "string" || !password) return false;
  const expected = expectedPassword(store);
  if (!expected) return false;
  return safeEqual(password, expected);
}

export function isAdminStoreConfigured(store) {
  return !!expectedPassword(store);
}

// ── ログイン済みの印（署名付きCookie） ─────────────────────
// /api/admin/login が発行し、管理者だけが使えるAPI（/api/send-line）が確認する。
// 有効期間は画面側のログイン（localStorage の yurari_admin_expire）と同じ12時間。
// 署名キーに院のパスワードを混ぜているので、パスワードを変えると発行済みのCookieも無効になる。
export const ADMIN_COOKIE = "yurari_admin_session";
const ADMIN_MAX_AGE = 12 * 60 * 60; // 秒

export const adminCookieOptions = { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: ADMIN_MAX_AGE };

function signAdmin(payload, store) {
  const base = process.env.NEXTAUTH_SECRET;
  const pw = expectedPassword(store);
  if (!base || !pw) return null;
  return crypto.createHmac("sha256", base + ":admin-session-v1:" + pw).update(payload).digest("base64url");
}

export function createAdminToken(store) {
  const payload = Buffer.from(JSON.stringify({ store, exp: Date.now() + ADMIN_MAX_AGE * 1000, p: "admin-session" })).toString("base64url");
  const sig = signAdmin(payload, store);
  return sig ? payload + "." + sig : null;
}

// ログイン済みなら院のID、未ログイン・期限切れ・改ざんなら null
export function adminStoreFromRequest(request) {
  const token = request.cookies.get(ADMIN_COOKIE)?.value;
  if (!token || token.length > 1000) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (v?.p !== "admin-session" || typeof v.store !== "string" || typeof v.exp !== "number" || Date.now() > v.exp) return null;
    const expected = signAdmin(payload, v.store);
    return expected && safeEqual(sig, expected) ? v.store : null;
  } catch {
    return null;
  }
}
