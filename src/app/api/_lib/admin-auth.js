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
