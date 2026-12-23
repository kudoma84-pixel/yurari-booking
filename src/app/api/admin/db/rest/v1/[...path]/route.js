// 管理画面専用の中継API。
// 管理画面（/admin・/admin/checkin・/admin/m）は、ブラウザから直接DBを読み書きせず、必ずここを通す。
//   1. 管理画面にログインしているか（/api/admin/login が発行するCookie）
//   2. 許可した表・操作か（_lib/admin-db.js）
// を確かめてから、サーバー用のキーでDBに問い合わせ、応答をそのまま返す。
// サーバー用のキーが未設定なら 500（公開キーでは代わりをしない）。
import { SUPABASE_URL } from "../../../../../_lib/server";
import { serviceRoleHeaders } from "../../../../../_lib/mypage-auth";
import { adminStoreFromRequest } from "../../../../../_lib/admin-auth";
import { allowedPrefer, checkAdminDbRequest, rebuildQuery } from "../../../../../_lib/admin-db";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status, code, message) => Response.json({ code, message }, { status, headers: NO_STORE });

async function handle(request, { params }) {
  const store = adminStoreFromRequest(request);
  if (!store) return fail(401, "admin_login_required", "管理画面にログインし直してください");
  const auth = serviceRoleHeaders();
  if (!auth) {
    console.error("[admin-db] SUPABASE_SERVICE_ROLE_KEY が未設定です");
    return fail(500, "server_config", "サーバーの設定に問題があります");
  }
  const method = request.method;
  const path = params.path;
  const query = new URL(request.url).searchParams;
  const check = checkAdminDbRequest(method, path, query);
  if (!check.ok) {
    // お客様の情報がログに残らないよう、条件の値は出さない
    console.warn("[admin-db] 拒否", JSON.stringify({ store, method, path: path.join("/").slice(0, 80), keys: [...new Set(query.keys())].slice(0, 20), reason: check.reason }));
    return fail(403, "admin_db_denied", check.reason);
  }

  const headers = { ...auth, "Content-Type": "application/json" };
  const prefer = allowedPrefer(request.headers.get("prefer"));
  if (prefer) headers.Prefer = prefer;
  const qs = rebuildQuery(query);
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/${path.join("/")}${qs ? "?" + qs : ""}`, {
      method, headers, cache: "no-store",
      body: method === "POST" || method === "PATCH" ? await request.text() : undefined,
    });
  } catch (e) {
    console.error("[admin-db] DBに接続できません", method, path.join("/"), e.message);
    return fail(502, "db_unreachable", "データベースに接続できませんでした");
  }
  if (res.status === 401 || res.status === 403) {
    // 管理画面の「ログイン切れ」と取り違えないよう、DB側の拒否は 502 にする
    console.error("[admin-db] DBに拒否されました", res.status, method, path.join("/"));
    return fail(502, "db_denied", "データベースに拒否されました");
  }
  if (!res.ok) console.error("[admin-db] DBエラー", res.status, method, path.join("/"));
  const out = { ...NO_STORE };
  for (const h of ["content-type", "content-range"]) if (res.headers.get(h)) out[h] = res.headers.get(h);
  // 件数つきの一部取得（206）は、途中の仕組みに左右されないよう 200 で返す（件数は Content-Range にある）
  const status = res.status === 206 ? 200 : res.status;
  return new Response(status === 204 ? null : res.body, { status, headers: out });
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
