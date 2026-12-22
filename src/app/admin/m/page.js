// admin/m：スマホ専用の管理画面（見る専用）
// 既存の /admin（PC向け）には手を入れず、外出先や自宅からスマホで
// 「予約」「顧客」「売上」を見るためだけの軽い画面。書き込みは一切しない。
"use client";
import React, { useState, useEffect, useCallback } from "react";
import { dbTimeIso, toJstDate } from "../../_lib/db-time";

// ── 店舗・ログイン ──────────────────────────────
// パスワードはここに書かない（配信ファイルに入るため）。照合は /api/admin/login でサーバー側が行う。
const STORES = [
  { id: "minamiurawa", name: "南浦和本院" },
  { id: "toda", name: "戸田院" },
];
// 既存の /admin と同じキー（PCでログインしていれば引き継がれる）
const LS_STORE = "yurari_admin_store";
const LS_EXPIRE = "yurari_admin_expire";
const LOGIN_HOURS = 12;

const readLogin = () => {
  try {
    const storeId = localStorage.getItem(LS_STORE);
    const expire = Number(localStorage.getItem(LS_EXPIRE));
    if (storeId && expire && Date.now() < expire) return STORES.find(s => s.id === storeId) || null;
  } catch (e) {
    // localStorage が使えない（プライベートモード等）ときは未ログイン扱い
  }
  return null;
};
const saveLogin = (storeId) => {
  try {
    localStorage.setItem(LS_STORE, storeId);
    localStorage.setItem(LS_EXPIRE, String(Date.now() + LOGIN_HOURS * 60 * 60 * 1000));
  } catch (e) { /* 保存できなくても、この画面を開いている間は使える */ }
};
const clearLogin = () => {
  try { localStorage.removeItem(LS_STORE); localStorage.removeItem(LS_EXPIRE); } catch (e) { /* 何もしない */ }
};

// ── 日付（日本時間） ──────────────────────────────
// 日本時間の今日 YYYY-MM-DD
const jstToday = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
// YYYY-MM-DD を days 日ずらす（日付だけの計算なので UTC で行う）
const shiftDate = (ymd, days) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
// DBのタイムスタンプを日本時間の YYYY-MM-DD に（必ず db-time を通す。通さないと9時間ずれる）
const jstYmdOf = (ts) => (toJstDate(ts) || "").replace(/\//g, "-") || null;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const formatYmd = (ymd) => {
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  const w = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}月${d}日（${w}）`;
};
const formatBirthday = (ymd) => {
  if (!ymd) return "";
  const [y, m, d] = String(ymd).slice(0, 10).split("-").map(Number);
  return y && m && d ? `${y}年${m}月${d}日` : String(ymd);
};
const yen = (n) => `¥${Math.round(Number(n) || 0).toLocaleString("ja-JP")}`;
// 全角数字も半角にそろえてから数字だけにする
const telDigits = (s) => String(s ?? "").replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/[^0-9]/g, "");

// ── データ取得（Supabase 公開キーでの直接読み取り） ──────────────────────────────
// この画面のDBアクセスはすべてここに集める。読み取り（GET）だけで、書き込みはしない。
// 今後サーバー経由に移すときは、この db の中身だけを差し替えればよい。
const db = (() => {
  const SUPABASE_URL = "https://pbjekdzmvjqhqbbrzbfk.supabase.co";
  const SUPABASE_KEY = "sb_publishable_I_98PawL-eNS__SZa0DlPA_80VwFUZc";
  const headers = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` };

  // 1回分の取得。失敗したら null（呼び出し側は「読み込めませんでした」を出す。少ない数字を見せない）
  const getRows = async (path) => {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers, cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data) ? data : null;
    } catch (e) {
      console.error("[admin/m] 読み込みに失敗", path, e);
      return null;
    }
  };

  // 1,000件を超えうる取得は分割して全件取る（PostgREST の既定の上限で打ち切られるため）。
  // path の order には id を含めること。件数が総数と合わなければ null。
  const getAllRows = async (path) => {
    const STEP = 1000;
    let all = [];
    let total = null;
    try {
      for (let offset = 0; offset <= 50000; offset += STEP) {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
          headers: { ...headers, Prefer: "count=exact", "Range-Unit": "items", Range: `${offset}-${offset + STEP - 1}` },
          cache: "no-store",
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (!Array.isArray(data)) return null;
        const m = (res.headers.get("Content-Range") || "").match(/\/(\d+)$/);
        if (m) total = Number(m[1]);
        all = all.concat(data);
        if (data.length < STEP || (total !== null && all.length >= total)) break;
      }
    } catch (e) {
      console.error("[admin/m] 読み込みに失敗", path, e);
      return null;
    }
    const seen = new Set();
    all = all.filter(r => (seen.has(r.id) ? false : (seen.add(r.id), true)));
    return total !== null && all.length !== total ? null : all;
  };

  // 売上計上日（sales_date。無い会計は入力日時の日本時間の日付）。既存の /admin の日報・月報と同じ考え方
  const salesDateOf = (p) => p?.sales_date || jstYmdOf(p?.created_at);
  const salesDateRangeFilter = (startDate, endDate) => {
    const utcStart = new Date(dbTimeIso(`${startDate}T00:00:00+09:00`)).toISOString().slice(0, 19);
    const utcEnd = new Date(dbTimeIso(`${endDate}T23:59:59+09:00`)).toISOString().slice(0, 19);
    return `or=(and(sales_date.gte.${startDate},sales_date.lte.${endDate}),and(sales_date.is.null,created_at.gte.${utcStart},created_at.lte.${utcEnd}))`;
  };

  return {
    // その店舗・その日の予約（時刻順）
    async bookings(storeId, ymd) {
      return getRows(`bookings?store_id=eq.${encodeURIComponent(storeId)}&booking_date=eq.${ymd}&select=id,booking_date,booking_time,status,course_name,staff_name,customer_id,customers(name,customer_number)&order=booking_time.asc,id.asc`);
    },

    // 顧客の検索（名前・かな・電話番号・顧客番号）。最大50件
    async searchCustomers(query) {
      const q = String(query ?? "").replace(/[(),.*"\\:]/g, " ").trim();
      if (q.length < 2) return [];
      const digits = telDigits(q);
      const looksLikeNumber = digits.length >= 2 && /^[0-9０-９\-－ー\s]+$/.test(q);
      const select = "select=id,customer_number,name,kana,tel,tel2&is_deleted=eq.false&order=customer_number.asc.nullslast,id.asc";
      if (looksLikeNumber) {
        // 電話番号はハイフンの有無にかかわらず当たるよう、数字の間に何があってもよい形で探し、
        // 数字だけにして本当に含まれるかを確かめる
        const pattern = `*${digits.split("").join("*")}*`;
        const rows = await getRows(`customers?or=(tel.ilike.${pattern},tel2.ilike.${pattern},customer_number.ilike.*${digits}*)&${select}&limit=500`);
        if (rows === null) return null;
        return rows.filter(c =>
          telDigits(c.tel).includes(digits) || telDigits(c.tel2).includes(digits) || String(c.customer_number ?? "").includes(digits)
        ).slice(0, 50);
      }
      const kw = encodeURIComponent(q);
      return getRows(`customers?or=(name.ilike.*${kw}*,kana.ilike.*${kw}*,customer_number.ilike.*${kw}*)&${select}&limit=50`);
    },

    // 顧客の詳細（基本情報・来院・保有金券）
    async customerDetail(customerId) {
      const id = encodeURIComponent(customerId);
      const today = jstToday();
      const [rows, visits] = await Promise.all([
        getRows(`customers?id=eq.${id}&select=id,customer_number,name,kana,tel,tel2,birthday,zipcode,address,points,line_user_id,notification_method,share_group_id`),
        // 来院＝会計済みの予約
        getAllRows(`bookings?customer_id=eq.${id}&status=eq.completed&select=id,booking_date&order=booking_date.desc,id.asc`),
      ]);
      const customer = rows?.[0];
      if (!customer || visits === null) return null;
      // 金券は共有グループの分も保有として数える（既存の /admin の会計画面と同じ範囲）
      let memberIds = [customer.id];
      if (customer.share_group_id) {
        const members = await getRows(`customers?share_group_id=eq.${encodeURIComponent(customer.share_group_id)}&select=id`);
        if (members === null) return null;
        if (members.length > 0) memberIds = members.map(m => m.id);
      }
      const tickets = await getRows(`gift_tickets?customer_id=in.(${memberIds.map(encodeURIComponent).join(",")})&status=eq.active&expires_at=gte.${today}&select=id,ticket_type`);
      if (tickets === null) return null;
      return {
        customer,
        visitCount: visits.length,
        lastVisit: visits[0]?.booking_date || null,
        tickets: {
          purchase: tickets.filter(t => t.ticket_type === "purchase").length,
          present: tickets.filter(t => t.ticket_type === "present").length,
          shared: memberIds.length > 1,
        },
      };
    },

    // 売上（本日・今月、ログイン店舗と全店）と本日の来院数（会計の件数）
    async sales(storeId) {
      const today = jstToday();
      const monthStart = `${today.slice(0, 7)}-01`;
      const [y, m] = today.split("-").map(Number);
      const monthEnd = `${today.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
      const payments = await getAllRows(`payments?${salesDateRangeFilter(monthStart, monthEnd)}&select=id,store_id,total,sales_date,created_at&order=id.asc`);
      if (payments === null) return null;
      const sum = (list) => list.reduce((s, p) => s + (Number(p.total) || 0), 0);
      const monthList = payments.filter(p => (salesDateOf(p) || "").slice(0, 7) === today.slice(0, 7));
      const todayList = monthList.filter(p => salesDateOf(p) === today);
      const mine = (list) => list.filter(p => p.store_id === storeId);
      return {
        today,
        todayStore: sum(mine(todayList)),
        todayAll: sum(todayList),
        monthStore: sum(mine(monthList)),
        monthAll: sum(monthList),
        visitsStore: mine(todayList).length,
        visitsAll: todayList.length,
      };
    },
  };
})();

// ── 見た目 ──────────────────────────────
const C = {
  bg: "#f5f2ec",
  card: "#ffffff",
  text: "#33402f",
  sub: "#6f7d6a",
  line: "#e6dfd3",
  accent: "#3a5a3a",
  accent2: "#5a9e7a",
  danger: "#c0504d",
};
const STATUS = {
  confirmed: { label: "確認済", bg: "#e3f2e8", fg: "#2f7a4f" },
  received: { label: "受付", bg: "#e3eafc", fg: "#3d5bb5" },
  treatment_done: { label: "施術終了", bg: "#fdf0dc", fg: "#9a6410" },
  cancelled: { label: "キャンセル", bg: "#f3e3e3", fg: "#a04545" },
  completed: { label: "会計済", bg: "#ececec", fg: "#666666" },
  pending: { label: "未確認", bg: "#f1f1f1", fg: "#777777" },
};
const NOTIFY_LABEL = { line: "LINE", email: "メール", none: "通知なし" };

const S = {
  page: { minHeight: "100vh", background: C.bg, color: C.text, fontSize: 16, lineHeight: 1.5, fontFamily: "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Noto Sans JP', sans-serif", WebkitTextSizeAdjust: "100%", overflowX: "hidden" },
  main: { boxSizing: "border-box", width: "100%", maxWidth: 720, margin: "0 auto", padding: "16px 16px calc(80px + env(safe-area-inset-bottom))" },
  header: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 },
  title: { fontSize: 18, fontWeight: 700, color: C.accent, margin: 0, minWidth: 0, overflowWrap: "anywhere" },
  card: { boxSizing: "border-box", width: "100%", background: C.card, borderRadius: 14, padding: 16, marginBottom: 12, boxShadow: "0 1px 3px rgba(0,0,0,0.06)", overflowWrap: "anywhere" },
  button: { boxSizing: "border-box", minHeight: 44, padding: "10px 14px", borderRadius: 12, border: `1px solid ${C.line}`, background: C.card, color: C.text, fontSize: 16, fontWeight: 700, cursor: "pointer" },
  primary: { boxSizing: "border-box", width: "100%", minHeight: 48, borderRadius: 12, border: "none", background: C.accent2, color: "#fff", fontSize: 17, fontWeight: 700, cursor: "pointer" },
  input: { boxSizing: "border-box", width: "100%", minHeight: 48, padding: "10px 14px", borderRadius: 12, border: `1px solid ${C.line}`, background: "#fff", fontSize: 16, color: C.text },
  label: { fontSize: 16, color: C.sub, fontWeight: 700 },
  muted: { color: C.sub },
  error: { boxSizing: "border-box", width: "100%", background: "#fbeaea", color: C.danger, borderRadius: 12, padding: 14, marginBottom: 12, fontWeight: 700 },
  tabs: { position: "fixed", left: 0, right: 0, bottom: 0, display: "flex", background: "#fff", borderTop: `1px solid ${C.line}`, paddingBottom: "env(safe-area-inset-bottom)", zIndex: 10 },
  tab: { flex: 1, minWidth: 0, minHeight: 60, border: "none", background: "none", fontSize: 16, fontWeight: 700, cursor: "pointer" },
};

// ── ログイン ──────────────────────────────
function LoginView({ onLogin }) {
  const [storeId, setStoreId] = useState(STORES[0].id);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!password) { setError("パスワードを入力してください"); return; }
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ store: storeId, password }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.ok) {
        setPassword(""); // 見る専用なので、ログイン後はパスワードを持たない
        saveLogin(storeId);
        onLogin(STORES.find(s => s.id === storeId));
        return;
      }
      setError(r.status === 401 ? "パスワードが違います" : "ログインできませんでした。時間をおいてお試しください");
    } catch (err) {
      setError("通信エラーでログインできませんでした");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={S.page}>
      <main style={{ ...S.main, paddingBottom: 32 }}>
        <h1 style={{ ...S.title, fontSize: 22, margin: "24px 0 4px" }}>癒楽里 管理（スマホ）</h1>
        <p style={{ ...S.muted, marginTop: 0, marginBottom: 20 }}>見る専用の画面です</p>
        <form onSubmit={submit} style={S.card}>
          <label style={{ display: "block", marginBottom: 16 }}>
            <span style={S.label}>店舗</span>
            <select value={storeId} onChange={e => setStoreId(e.target.value)} style={{ ...S.input, marginTop: 6 }}>
              {STORES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label style={{ display: "block", marginBottom: 16 }}>
            <span style={S.label}>パスワード</span>
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" style={{ ...S.input, marginTop: 6 }} />
          </label>
          {error && <div style={S.error} role="alert">{error}</div>}
          <button type="submit" disabled={busy} style={{ ...S.primary, opacity: busy ? 0.6 : 1 }}>{busy ? "確認中…" : "ログイン"}</button>
        </form>
      </main>
    </div>
  );
}

// ── ① 予約 ──────────────────────────────
function BookingsTab({ store }) {
  const today = jstToday();
  const [date, setDate] = useState(today);
  const [rows, setRows] = useState(null); // null＝読み込み中
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    setRows(null);
    setError(false);
    db.bookings(store.id, date).then(data => {
      if (!alive) return;
      if (data === null) { setError(true); setRows([]); return; }
      setRows(data);
    });
    return () => { alive = false; };
  }, [store.id, date]);

  const active = (rows || []).filter(b => b.status !== "cancelled");
  const dayLabel = date === today ? "本日" : formatYmd(date);

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
        <button onClick={() => setDate(d => shiftDate(d, -1))} style={{ ...S.button, flex: 1 }} aria-label="前日">◀ 前日</button>
        <button onClick={() => setDate(today)} style={{ ...S.button, flex: 1, background: date === today ? C.accent2 : C.card, color: date === today ? "#fff" : C.text }}>今日</button>
        <button onClick={() => setDate(d => shiftDate(d, 1))} style={{ ...S.button, flex: 1 }} aria-label="翌日">翌日 ▶</button>
      </div>
      <div style={{ fontSize: 20, fontWeight: 700, textAlign: "center", margin: "12px 0" }}>{formatYmd(date)}</div>

      {error && <div style={S.error}>予約を読み込めませんでした。通信状態を確かめて、日付を選び直してください。</div>}
      {rows === null && <div style={{ ...S.card, ...S.muted }}>読み込み中…</div>}
      {rows !== null && !error && (
        <>
          <div style={{ ...S.card, fontWeight: 700 }}>
            {dayLabel} {rows.length}件<span style={S.muted}>（キャンセル除く {active.length}件）</span>
          </div>
          {rows.length === 0 && <div style={{ ...S.card, ...S.muted, textAlign: "center" }}>予約はありません</div>}
          {rows.map(b => {
            const st = STATUS[b.status] || { label: b.status || "-", bg: "#f1f1f1", fg: "#777" };
            const cancelled = b.status === "cancelled";
            return (
              <div key={b.id} style={{ ...S.card, opacity: cancelled ? 0.5 : 1 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ fontSize: 24, fontWeight: 800, textDecoration: cancelled ? "line-through" : "none" }}>{String(b.booking_time || "").slice(0, 5) || "--:--"}</div>
                  <span style={{ background: st.bg, color: st.fg, borderRadius: 999, padding: "4px 12px", fontSize: 16, fontWeight: 700, whiteSpace: "nowrap" }}>{st.label}</span>
                </div>
                <div style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                  {b.customers?.name || "（お名前なし）"}
                  {b.customers?.customer_number && <span style={{ fontSize: 14, color: C.sub, fontWeight: 400, marginLeft: 8 }}>No.{b.customers.customer_number}</span>}
                </div>
                <div style={{ marginTop: 2 }}>{b.course_name || "-"}</div>
                <div style={S.muted}>担当：{b.staff_name || "指名なし"}</div>
              </div>
            );
          })}
        </>
      )}
    </>
  );
}

// ── ② 顧客 ──────────────────────────────
function CustomersTab() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [state, setState] = useState("idle"); // idle | loading | done | error
  const [openId, setOpenId] = useState(null);

  // 入力が止まってから検索する
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults([]); setState("idle"); return; }
    let alive = true;
    setState("loading");
    const t = setTimeout(async () => {
      const data = await db.searchCustomers(q);
      if (!alive) return;
      if (data === null) { setState("error"); setResults([]); return; }
      setResults(data);
      setState("done");
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [query]);

  if (openId) return <CustomerDetail customerId={openId} onBack={() => setOpenId(null)} />;

  return (
    <>
      <input
        type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder="名前・かな・電話番号・顧客番号" enterKeyHint="search"
        style={{ ...S.input, marginBottom: 12 }} aria-label="顧客を検索"
      />
      {state === "idle" && <div style={{ ...S.muted, padding: "4px 2px" }}>2文字以上で検索します</div>}
      {state === "loading" && <div style={{ ...S.card, ...S.muted }}>検索中…</div>}
      {state === "error" && <div style={S.error}>検索できませんでした。通信状態を確かめてください。</div>}
      {state === "done" && results.length === 0 && <div style={{ ...S.card, ...S.muted }}>見つかりませんでした</div>}
      {state === "done" && results.length >= 50 && <div style={{ ...S.muted, marginBottom: 8 }}>50件まで表示しています。もう少し詳しく入力してください。</div>}
      {state === "done" && results.map(c => (
        <button key={c.id} onClick={() => setOpenId(c.id)} style={{ ...S.card, display: "block", textAlign: "left", border: "none", cursor: "pointer", minHeight: 44, font: "inherit", color: C.text }}>
          <div style={{ fontSize: 14, color: C.sub }}>No.{c.customer_number || "-"}</div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>{c.name || "（お名前なし）"}</div>
          {c.kana && <div style={S.muted}>{c.kana}</div>}
          {c.tel && <div>{c.tel}</div>}
        </button>
      ))}
    </>
  );
}

function CustomerDetail({ customerId, onBack }) {
  const [data, setData] = useState(undefined); // undefined＝読み込み中、null＝失敗

  useEffect(() => {
    let alive = true;
    db.customerDetail(customerId).then(d => { if (alive) setData(d); });
    return () => { alive = false; };
  }, [customerId]);

  const c = data?.customer;
  const Row = ({ label, children }) => (
    <div style={{ padding: "10px 0", borderBottom: `1px solid ${C.line}` }}>
      <div style={S.label}>{label}</div>
      <div style={{ fontSize: 16, marginTop: 2 }}>{children || <span style={S.muted}>-</span>}</div>
    </div>
  );
  const TelLink = ({ tel }) => tel ? (
    <a href={`tel:${telDigits(tel)}`} style={{ display: "inline-flex", alignItems: "center", minHeight: 44, color: C.accent2, fontWeight: 700, fontSize: 18 }}>📞 {tel}</a>
  ) : null;

  return (
    <>
      <button onClick={onBack} style={{ ...S.button, marginBottom: 12 }}>◀ 検索に戻る</button>
      {data === undefined && <div style={{ ...S.card, ...S.muted }}>読み込み中…</div>}
      {data === null && <div style={S.error}>お客様の情報を読み込めませんでした。戻って開き直してください。</div>}
      {c && (
        <>
          <div style={S.card}>
            <div style={{ fontSize: 14, color: C.sub }}>No.{c.customer_number || "-"}</div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{c.name || "（お名前なし）"}</div>
            {c.kana && <div style={S.muted}>{c.kana}</div>}
          </div>
          <div style={S.card}>
            <Row label="電話番号">
              {(c.tel || c.tel2) && <div style={{ display: "flex", flexDirection: "column" }}><TelLink tel={c.tel} /><TelLink tel={c.tel2} /></div>}
            </Row>
            <Row label="誕生日">{formatBirthday(c.birthday)}</Row>
            <Row label="住所">{[c.zipcode && `〒${c.zipcode}`, c.address].filter(Boolean).join(" ")}</Row>
          </div>
          <div style={S.card}>
            <Row label="直近の来院日">{data.lastVisit ? `${data.lastVisit.slice(0, 4)}年${formatYmd(data.lastVisit)}` : "来院記録なし"}</Row>
            <Row label="来院回数">{`${data.visitCount}回`}</Row>
          </div>
          <div style={S.card}>
            <Row label="保有金券（有効なもの）">
              <div>購入 <b style={{ fontSize: 20 }}>{data.tickets.purchase}</b>枚 ／ プレゼント <b style={{ fontSize: 20 }}>{data.tickets.present}</b>枚</div>
              {data.tickets.shared && <div style={S.muted}>共有グループの金券を含みます</div>}
            </Row>
            <Row label="ポイント"><b style={{ fontSize: 20 }}>{Number(c.points) || 0}</b>P</Row>
            <Row label="LINE連携">{c.line_user_id ? "連携済" : "未連携"}</Row>
            <Row label="通知方法">{NOTIFY_LABEL[c.notification_method] || c.notification_method}</Row>
          </div>
        </>
      )}
    </>
  );
}

// ── ③ 売上 ──────────────────────────────
function SalesTab({ store }) {
  const [data, setData] = useState(undefined);
  const load = useCallback(() => {
    setData(undefined);
    db.sales(store.id).then(setData);
  }, [store.id]);
  useEffect(() => { load(); }, [load]);

  const Big = ({ label, value, sub }) => (
    <div style={{ padding: "8px 0" }}>
      <div style={S.label}>{label}</div>
      <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: 0.5, overflowWrap: "anywhere" }}>{value}</div>
      {sub && <div style={S.muted}>{sub}</div>}
    </div>
  );

  return (
    <>
      {data === undefined && <div style={{ ...S.card, ...S.muted }}>読み込み中…</div>}
      {data === null && <div style={S.error}>売上を読み込めませんでした。少ない数字を出さないよう、表示を止めています。</div>}
      {data && (
        <>
          <div style={{ ...S.muted, marginBottom: 8 }}>{formatYmd(data.today)} 現在（売上計上日で集計）</div>
          <div style={S.card}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>本日の売上</div>
            <Big label={store.name} value={yen(data.todayStore)} />
            <Big label="全店" value={yen(data.todayAll)} />
          </div>
          <div style={S.card}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>今月の売上</div>
            <Big label={store.name} value={yen(data.monthStore)} />
            <Big label="全店" value={yen(data.monthAll)} />
          </div>
          <div style={S.card}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>本日の来院数</div>
            <Big label={store.name} value={`${data.visitsStore.toLocaleString("ja-JP")}人`} sub={`全店 ${data.visitsAll.toLocaleString("ja-JP")}人（会計の件数）`} />
          </div>
        </>
      )}
      <button onClick={load} style={{ ...S.button, width: "100%" }}>最新にする</button>
    </>
  );
}

// ── 画面全体 ──────────────────────────────
const TABS = [
  { id: "bookings", label: "予約", icon: "📅" },
  { id: "customers", label: "顧客", icon: "👤" },
  { id: "sales", label: "売上", icon: "💴" },
];

export default function AdminMobilePage() {
  const [store, setStore] = useState(undefined); // undefined＝確認中、null＝未ログイン
  const [tab, setTab] = useState("bookings");

  useEffect(() => { setStore(readLogin()); }, []);
  // 開いたまま12時間を過ぎたらログイン画面へ戻す
  useEffect(() => {
    if (!store) return;
    const t = setInterval(() => { if (!readLogin()) setStore(null); }, 60 * 1000);
    return () => clearInterval(t);
  }, [store]);

  if (store === undefined) return <div style={S.page} />;
  if (!store) return <LoginView onLogin={setStore} />;

  const logout = () => { fetch("/api/admin/login", { method: "DELETE" }).catch(() => {}); clearLogin(); setStore(null); setTab("bookings"); };

  return (
    <div style={S.page}>
      <main style={S.main}>
        <div style={S.header}>
          <h1 style={S.title}>{store.name}</h1>
          <button onClick={logout} style={{ ...S.button, fontWeight: 400, color: C.sub }}>ログアウト</button>
        </div>
        {tab === "bookings" && <BookingsTab store={store} />}
        {tab === "customers" && <CustomersTab />}
        {tab === "sales" && <SalesTab store={store} />}
      </main>
      <nav style={S.tabs} aria-label="画面の切り替え">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-current={tab === t.id ? "page" : undefined}
            style={{ ...S.tab, color: tab === t.id ? C.accent2 : C.sub, borderTop: `3px solid ${tab === t.id ? C.accent2 : "transparent"}` }}>
            <div style={{ fontSize: 20, lineHeight: 1.2 }}>{t.icon}</div>
            <div>{t.label}</div>
          </button>
        ))}
      </nav>
    </div>
  );
}
