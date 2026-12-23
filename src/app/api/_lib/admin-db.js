// 管理画面専用の中継API（/api/admin/db/rest/v1/*）で許可する表・操作の一覧と、その確認。
// ここに無い表・操作・書き方はすべて拒否する（問診票 intake_forms は /api/admin/intake だけで扱うので、ここには入れない）。

// 表ごとの許可。
//   methods … 許可する操作
//   keys    … 更新（PATCH）・削除（DELETE）で必ず絞り込みに使う列。どれか1組の列すべてが「= 値」か「in (値,…)」で指定されていること。
//             条件のない一括更新・削除や、「南浦和の予約すべて」のような広すぎる更新を防ぐ。
const T = (methods, ...keys) => ({ methods: methods.split(" "), keys });
const ALL = "GET POST PATCH DELETE";
export const TABLES = {
  // 顧客の削除は、DB側の1つの処理（rpc/admin_delete_customer・admin_merge_customers）だけで行う
  customers: T("GET POST PATCH", ["id"]),
  bookings: T(ALL, ["id"]),
  payments: T("GET POST DELETE", ["id"]),
  payment_items: T("GET POST DELETE", ["payment_id"]),
  payment_methods: T("POST DELETE", ["payment_id"]),
  gift_tickets: T(ALL, ["id"], ["booking_id"], ["purchase_group_id"], ["notes"], ["customer_id", "store_id", "ticket_type"]),
  gift_ticket_logs: T("GET POST"),
  gift_ticket_templates: T(ALL, ["id"]),
  line_messages: T("GET POST PATCH", ["line_user_id"]),
  notifications: T("GET POST"),
  admin_notifications: T("GET POST PATCH", ["id"], ["store_id", "is_read"]),
  staff_members: T(ALL, ["id"]),
  course_menus: T(ALL, ["id"]),
  sub_menus: T(ALL, ["id"]),
  products: T(ALL, ["id"]),
  blocks: T("GET POST DELETE", ["id"]),
  shifts: T("GET POST DELETE", ["id"], ["store_id", "staff_id", "work_date"]),
  shift_plans: T(ALL, ["id"]),
  time_extensions: T("GET POST PATCH", ["id"]),
  store_settings: T("GET PATCH", ["store_id"]),
};
export const RPCS = new Set(["assign_customer_number", "admin_merge_customers", "admin_delete_customer"]);
// select=*,customers(name) のように一緒に読める表（bookings・payments は会計の「院長の新料金」の判定で使う）
const EMBEDS = "customers|bookings|payments|payment_methods";

const isNarrow = (v) => /^eq\../s.test(v) || /^in\.\([^)]/s.test(v);
const deny = (reason) => ({ ok: false, reason });

// path … ["customers"] や ["rpc", "assign_customer_number"]。params … URLSearchParams
export function checkAdminDbRequest(method, path, params) {
  if (path.length === 2 && path[0] === "rpc") {
    if (!RPCS.has(path[1])) return deny("許可していない処理です");
    if (method !== "POST" || [...params.keys()].length) return deny("許可していない呼び方です");
    return { ok: true };
  }
  const table = path.length === 1 && Object.prototype.hasOwnProperty.call(TABLES, path[0]) ? TABLES[path[0]] : null;
  if (!table) return deny("許可していない表です");
  if (!table.methods.includes(method)) return deny("許可していない操作です");
  for (const [k, v] of params) {
    // 書き込み時の on_conflict・columns は使っていないので通さない
    if (k === "on_conflict" || k === "columns") return deny("許可していない指定です");
    // 一緒に読む表は、上の EMBEDS だけ。それ以外（問診票など）を紛れ込ませられないよう「(」の直前をすべて確かめる
    if (k === "select" && v.replace(new RegExp(`(^|[,(])\\s*(${EMBEDS})\\(`, "g"), "$1").includes("(")) return deny("一緒に読めない表です");
  }
  if (method === "PATCH" || method === "DELETE") {
    const narrowed = table.keys.some((cols) => cols.every((c) => params.getAll(c).some(isNarrow)));
    if (!narrowed) return deny("対象を絞り込む条件がない更新・削除はできません");
  }
  if (method === "POST" && [...params.keys()].some((k) => k !== "select")) return deny("許可していない指定です");
  return { ok: true };
}

// 確認した内容と同じものだけがDBに届くよう、クエリは読み取った値から組み立て直す
export const rebuildQuery = (params) =>
  [...params].map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v).replace(/%2C/g, ",").replace(/%3A/g, ":")).join("&");

const PREFER = new Set(["return=representation", "return=minimal", "count=exact"]);
export const allowedPrefer = (value) =>
  String(value || "").split(",").map((s) => s.trim()).filter((s) => PREFER.has(s)).join(",");
