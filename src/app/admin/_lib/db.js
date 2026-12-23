// 管理画面からDBを読み書きするときの共通の入り口。
// DBには直接つながず、ログインを確かめる中継API（/api/admin/db）を必ず通す。
export const DB_URL = "/api/admin/db";

// renew     … ログインを取り直す（できたら true）。画面を開いたまま12時間を過ぎたときに使う
// onExpired … 取り直せなかったとき、画面にログインし直してもらう
let hooks = { renew: null, onExpired: null };
export const setAdminDbHooks = (h) => { hooks = h; };

let renewing = null;
// fetch と同じ使い方。ログイン切れなら1回だけ取り直してやり直す。
// それでもだめなら例外にする（保存できていないのに、次の処理や「完了」の表示へ進まないように）。
export async function dbFetch(url, init) {
  const res = await fetch(url, init);
  if (res.status !== 401) return res;
  if (hooks.renew) {
    renewing = renewing || Promise.resolve(hooks.renew()).catch(() => false).finally(() => { renewing = null; });
    if (await renewing) {
      const again = await fetch(url, init);
      if (again.status !== 401) return again;
    }
  }
  hooks.onExpired?.();
  throw new Error("管理画面のログインの有効期限が切れています");
}
