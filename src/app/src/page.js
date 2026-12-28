"use client";
import { useState, useEffect, useRef, Suspense } from "react";
import { signIn, useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { canStaffHandleCourse } from "../_lib/staff-eligibility";
import { isWithinShift } from "../_lib/shift-hours";
import HomeScreenGuide from "../_lib/HomeScreenGuide";
import { storeTel, formatDeadlineTime } from "../_lib/store-contacts";
import { TERMS_VERSION, TERMS_RULES_TITLE, TERMS_RULES, TERMS_NOTES_TITLE, TERMS_NOTES } from "../_lib/terms";
import { toJstDate } from "../_lib/db-time";
import IntakeForm from "../monshin/IntakeForm";

// 予約フォームのデータはすべて /api/booking-form/* などのサーバーAPIを経由する（Supabase を直接呼ばない）。
// 本人確認はサーバー側で行う（電話番号の一致／検証済みLINEユーザーID／マイページのセッション）。
const api = async (path, init) => {
  const res = await fetch("/api/" + path, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
};

const STORES = [
  { id: "minamiurawa", name: "南浦和本院", address: "埼玉県さいたま市南区文蔵2-17-6", tel: "048-762-8333", hours: "10:00〜19:30（最終受付19:00）", lineUrl: "https://lin.ee/MINAMIURAWA" },
  { id: "toda", name: "戸田院", address: "埼玉県戸田市新曽736-1", tel: "048-287-3318", hours: "10:00〜19:30（最終受付19:00）", lineUrl: "https://lin.ee/TODA" },
];

const TIME_SLOTS = ["10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00"];
const DAYS_JP = ["日","月","火","水","木","金","土"];
const LOGO_URL = "https://seitai-yurari.com/wp-content/uploads/2025/11/logo.webp";

const IMAGES = {
  hero: "https://seitai-yurari.com/wp-content/themes/lightning_child/img/top/mainimg.webp",
};

const GREEN = "#2d6a4f";
const LIGHT_GREEN = "#52b788";
const ORANGE = "#e07b39";
const CREAM = "#fdf8f0";
const DARK = "#1a1a1a";

// ===== 院長料金の表示（整体のメニューだけ。エステは今までどおり）=====
// 金額は course_menus の列から読む。owner_price：新規のお客様、owner_price_existing：既存のお客様（どちらも指名料込み）。空・0・数値でないものは null
const validOwnerPrice = (v) => (typeof v === "number" && v > 0 ? v : null);
// この日（日本時間）以降に登録された方を新規のお客様とする。admin/page.js の OWNER_NEW_PRICE_START と揃えること
const OWNER_NEW_PRICE_START = "2026-12-28";
// ご本人が分かっているときの区分："existing"（既存）・"new"（新規）。分からない・登録日が取れないときは null
const customerPriceKind = (customer) => {
  const registered = toJstDate(customer?.created_at).replace(/\//g, "-");
  return registered ? (registered < OWNER_NEW_PRICE_START ? "existing" : "new") : null;
};
// メニューごとの表示。{ price }：院長とスタッフの金額を並べる、{ unknown: true }：院長の金額は出さず案内を出す、null：メニューの価格だけ
//   初回限定は「初めての方」が選ぶものなので、分からないときは新規のお客様として扱う
//   その方に当てはまる金額が空のときは、会計もメニューの価格になるので価格だけを出す
const ownerPriceViewOf = (c, kind) => {
  const newPrice = validOwnerPrice(c?.owner_price), existingPrice = validOwnerPrice(c?.owner_price_existing);
  if (!c || c.category === "エステ" || (!newPrice && !existingPrice)) return null;
  if (!kind && c.is_first_only !== true) return { unknown: true };
  const price = kind === "existing" ? existingPrice : newPrice;
  return price ? { price } : null;
};
// 初回限定の併記の2行目「2回目以降も◯円」の金額は、このメニューの院長料金を使う（名前は course_menus.name と完全一致）
const REPEAT_MENU_NAME = "高濃度炭酸整体(2回目以降の方)";
const OWNER_PRICE_VARIES = "※院長をご指名の場合は料金が異なります";
// 院長（工藤昌彦は院ごとに id が別。s1：南浦和、s4：戸田）。id と名前の両方が一致したときだけ院長とみなす
const OWNER_STAFF = { name: "工藤昌彦", ids: ["s1", "s4"] };
const isOwnerStaff = (s) => !!s && OWNER_STAFF.ids.includes(s.id) && s.name === OWNER_STAFF.name;
// 確認画面に出す金額。担当が院長ならコースを選ぶ画面と同じ院長の金額、それ以外はメニューの価格。
// 院長の金額が分からないときは、メニューの価格を院長の金額と取り違えないように書く
const confirmPriceText = (c, s, kind) => {
  const view = isOwnerStaff(s) ? ownerPriceViewOf(c, kind) : null;
  if (view?.unknown) return "スタッフ ¥" + (c.price || 0).toLocaleString() + " " + OWNER_PRICE_VARIES;
  return "¥" + (view?.price || c.price || 0).toLocaleString();
};

function addMinutesToTime(timeStr, minutes) {
  const [h, m] = timeStr.split(":").map(Number);
  const total = h * 60 + m + minutes;
  return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
}

function formatDate(d) {
  return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0");
}

const bookingSteps = ["店舗選択","コース選択","スタッフ・日時","確認"];

// 公式LINEの友だち追加（/signup の完了画面とLINE連携のあとに使う。マイページと同じ扱い）
const LINE_ADD_FRIEND_URL = "https://line.me/R/ti/p/@fdm5378y";
// 連携後、公式LINEを友だち追加していなければ案内する（友だちでないとLINEに通知が届かないため）。
// マイページ（src/app/mypage/page.js）の promptAddFriendIfNeeded と同じ処理
async function promptAddFriendIfNeeded(liff) {
  try {
    const f = await liff.getFriendship();
    if (f && f.friendFlag === false) {
      alert("LINEと連携しました。\nお知らせを受け取るため、癒楽里の公式LINEを友だち追加してください。");
      window.location.href = LINE_ADD_FRIEND_URL;
      return true;
    }
  } catch (e) {
    console.error("友だち状態の確認に失敗しました:", e);
  }
  return false;
}

// ── 予約フォームの到達数・完了数の記録（/api/form-events → public.form_events） ──
// 同じセッションで「入口に着いた（arrive）／予約が確定した（done）」を1回ずつ送り、素直な通過率を出す。
// 記録は予約の邪魔をしてはいけない：
//   ・送信は投げっぱなし（await しない）。失敗しても画面には何も出さない
//   ・この関数の中で起きたエラーはすべて握りつぶす（sessionStorage が使えない端末・crypto.randomUUID が無い環境など）
// session_key は sessionStorage に1つ作って使い回す（タブを閉じるまで同じ）。kind と route の組ごとに送信済みの印を持ち、二度送らない
// （同じタブで /src を見たあとに /first を開いても、/first の arrive は別に送る。form_events の一意制約も (session_key, kind, route)）。
// 注意：LINEで登録・ログインするとLINEアプリに移るため、戻ってきたときに sessionStorage が引き継がれず、
// 別のセッションとして数えられることがある（arrive が増え、done が別のセッションに付く）。そういうものとして読むこと。
// 予約変更（?change=）も同じように記録する。区別は後から bookings 側で付ける。
const FORM_ROUTE = "/src"; // 段階3で新しい入口ができたら、そこからは別の値を渡す
const FIRST_ROUTE = "/first"; // 初めての方の入口（/first）から送るときの route
const SIGNUP_ROUTE = "/signup"; // 登録とLINE連携だけの入口（/signup）から送るときの route。done は完了画面に着いた時点
const FORM_SESSION_KEY = "yurari_form_session_key";
const BOT_UA = /bot|crawler|spider|slurp|facebookexternalhit/i;
function sendFormEvent(kind, route = FORM_ROUTE) {
  try {
    if (typeof window === "undefined" || BOT_UA.test(navigator.userAgent || "")) return;
    const ss = window.sessionStorage;
    const sentMark = "yurari_form_event_sent_" + kind + "_" + route;
    if (ss.getItem(sentMark)) return;
    let key = ss.getItem(FORM_SESSION_KEY);
    if (!key) {
      key = window.crypto.randomUUID();
      ss.setItem(FORM_SESSION_KEY, key);
    }
    ss.setItem(sentMark, "1");
    fetch("/api/form-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, session_key: key, route }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // 記録できなくても何もしない
  }
}

// ── /first の画面ごとの記録 ──
// どの画面でやめたかを数えるため、/first でその画面に初めて着いたときに1回だけ送る（送り方・失敗時の扱いは sendFormEvent と同じ）。
// お客様の入力内容（店舗・メニュー・日時・お名前など）は送らない。
//   step_line_tap / step_email_tap … ①で「LINEで登録する」／「メールで登録する」を選んだ（LINEアプリ内の自動通過も step_line_tap に入る）
//   step_terms → step_store → step_menu → step_slot → step_profile → step_confirm … その画面に着いた
// 読み方：LINEを選ぶとLINEアプリに移って別のセッションになることがある。step_line_tap だけあって step_terms が無いセッションは、
// 「やめた」と「LINEアプリに移った」の両方を含む。LINEで照合できた既存の方は step_profile を通らない。
// 止めるときは false にする（arrive・done の記録はそのまま残る）。
const FIRST_STEP_LOG_ENABLED = true;
const FIRST_BOOKING_STEP_KINDS = ["step_store", "step_menu", "step_slot", "step_confirm"]; // 予約画面の step（0〜3）の順
function firstStepKind(screen, step) {
  if (screen === "terms") return "step_terms";
  if (screen === "register") return "step_profile";
  if (screen === "booking") return FIRST_BOOKING_STEP_KINDS[step] || null;
  return null;
}
function sendFirstStep(kind) {
  if (FIRST_STEP_LOG_ENABLED && kind) sendFormEvent(kind, FIRST_ROUTE);
}

// entry：入口の違いだけを分ける（予約フォーム本体は /src と /first で共通）。
//   "src"   … 従来の入口 /src。トップ画面（店舗案内つきの大きな画像）から始まる。今までと同じ動き
//   "first" … 初めての方の入口 /first（HP の /reserve/「初めての方」から来る）。トップ画面は出さず、
//             ①ご連絡方法 → ②はじめにお読みください（同意）→ 登録画面／予約画面 の順に進む
//   "signup" … 登録とLINE連携だけの入口 /signup（院内のQRから来る）。予約はしない。
//             ①ご登録方法 → ご来院は初めてですか → 初めて：②同意 → お客様情報 → カウンセリングシート → 完了
//                                                  2回目以降：8桁コード → LINE連携／メールアドレス → 完了
//             LINEで照合できた方（連携済み）は①のあとすぐ完了。画面の名前は signup_* と complete（完了）
function AppInner({ entry = "src" }) {
  const { data: session, status: sessionStatus } = useSession();
  const searchParams = useSearchParams();
  const changeBookingId = searchParams?.get('change');
  const notifyFromUrl = searchParams?.get('notify');
  const isFirst = entry === "first";
  const isSignup = entry === "signup";
  const entryPath = isFirst ? "/first" : isSignup ? "/signup" : "/src";          // URL を戻すとき・LINEログインの戻り先
  const homeScreen = (isFirst || isSignup) ? "auth" : "top";                     // 最初の画面・最初からやり直すときの画面
  const formRoute = isFirst ? FIRST_ROUTE : isSignup ? SIGNUP_ROUTE : FORM_ROUTE; // 計測（form_events）の route

  // LIFF（LINEアプリ内）で開かれた場合に検証済みのLINEユーザー情報を入れる
  const [liffUser, setLiffUser] = useState(null);
  // LIFFの判定結果：LIFFで取得できたLINEユーザーID、LIFFでなければ／失敗時は null で解決する
  const liffReadyRef = useRef(null);
  // liff.init の結果（「LINEで登録」を押したときの分岐に使う）。init 失敗時は initOk=false のまま
  const liffStateRef = useRef({ initOk: false, isInClient: null });
  // /first をLIFFで開いたときの①自動通過用。
  // authStartedRef：①のご登録方法が一度でも選ばれたら true（利用者が押した場合も、自動通過した場合も）。自動通過は1回だけ
  // handleAuthSelectRef / screenRef：起動時の useEffect から最新の handleAuthSelect と画面を参照するため
  const authStartedRef = useRef(false);
  const handleAuthSelectRef = useRef(null);
  const screenRef = useRef(null);

  // LINEアプリ内ブラウザで開かれた場合は外部ブラウザへ引き渡す（LIFFでない場合の従来動作）。
  // 内部ブラウザでLINEログインを始めると、戻り先（Safari等）に state cookie が無く OAuthCallback エラーになるため。
  const handOffToExternalBrowser = () => {
    try {
      if (!/ line\//i.test(navigator.userAgent)) return;
      const params = new URLSearchParams(window.location.search);
      if (params.get("openExternalBrowser") === "1") return;
      // ログイン復帰中はセッションがこのブラウザにあるため引き渡さない
      if (params.get("notify")) return;
      // 無限ループ防止：一度実行したら二度目は何もしない
      if (sessionStorage.getItem("yurari_open_external")) return;
      sessionStorage.setItem("yurari_open_external", "1");
      params.set("openExternalBrowser", "1");
      window.location.replace(`${window.location.pathname}?${params.toString()}${window.location.hash}`);
    } catch (e) {
      console.error("[src] 外部ブラウザへの引き渡しに失敗", e);
    }
  };

  // 起動時：LIFFとして開かれていればLIFFでLINEユーザーIDを取得（リダイレクトなし）。
  // LIFFでない／失敗した場合は従来どおり外部ブラウザ引き渡し＋NextAuthのLINEログイン。
  useEffect(() => {
    liffReadyRef.current = (async () => {
      // [診断] LIFFがどこで失敗しているかを auth_error_logs に記録する（トークン等の認証情報は記録しない）
      const liffIdEnv = process.env.NEXT_PUBLIC_LIFF_ID;
      const diag = {
        liffIdSet: !!liffIdEnv,
        liffIdHead: liffIdEnv ? String(liffIdEnv).slice(0, 10) : null,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
        initResult: "failed",
        initError: null,
        isInClient: null,
        isLoggedIn: null,
        idTokenGot: null,
        verifyStatus: null,
        verifyError: null,
        finalUserId: false,
        stepError: null,
      };
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("NEXT_PUBLIC_LIFF_ID が未設定です");
        const liff = (await import("@line/liff")).default;
        // init が応答しない環境でも操作不能にならないようタイムアウトで従来フローへ落とす
        await Promise.race([
          liff.init({ liffId }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("liff.init タイムアウト")), 8000)),
        ]);
        diag.initResult = "ok";
        diag.isInClient = liff.isInClient();
        liffStateRef.current = { initOk: true, isInClient: liff.isInClient() };
        diag.isLoggedIn = liff.isLoggedIn();
        if (!liff.isInClient()) {
          handOffToExternalBrowser();
          return null;
        }
        if (!liff.isLoggedIn()) {
          liff.login();
          return new Promise(() => {}); // ログイン画面へ遷移するため解決しない
        }
        const idToken = liff.getIDToken();
        diag.idTokenGot = !!idToken;
        if (!idToken) throw new Error("IDトークンが取得できません（LIFFのスコープに openid が必要）");
        const res = await fetch("/api/liff-verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken }),
        });
        diag.verifyStatus = res.status;
        if (!res.ok) {
          diag.verifyError = await res.text().catch(() => null);
          throw new Error("IDトークン検証失敗 status=" + res.status);
        }
        const data = await res.json();
        if (!data?.lineUserId) throw new Error("検証結果に lineUserId がありません");
        setLiffUser({ lineUserId: data.lineUserId, displayName: data.displayName || "" });
        diag.finalUserId = true;
        return data;
      } catch (e) {
        const errInfo = { name: e?.name, message: e?.message };
        if (diag.initResult !== "ok") diag.initError = errInfo;
        else diag.stepError = errInfo;
        console.error("[LIFF] 初期化・認証に失敗したため従来フローで続行します", e);
        handOffToExternalBrowser();
        return null;
      } finally {
        // どの経路でも必ず1回記録。await せず、失敗しても画面の動作に影響させない
        try {
          fetch("/api/booking-form/liff-log", {
            method: "POST",
            keepalive: true, // 外部ブラウザ引き渡し・liff.login の遷移中でも送信を完了させる
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ detail: JSON.stringify(diag) }),
          }).catch(err => console.error("[LIFF] 診断ログ記録失敗", err));
        } catch (err) {
          console.error("[LIFF] 診断ログ記録失敗", err);
        }
      }
    })();
  }, []);

  // LINEユーザーID：LIFFで検証済みのID、なければNextAuthセッションのID
  const authLineUserId = liffUser?.lineUserId || session?.lineUserId || null;

  // NextAuthのLINEログイン復帰中（?notify=line）はローディング表示
  const [screen, setScreen] = useState(notifyFromUrl === 'line' ? "loading" : homeScreen);
  screenRef.current = screen;
  // 到達数・完了数の記録（投げっぱなし。sendFormEvent の説明を参照）
  useEffect(() => { sendFormEvent("arrive", formRoute); }, []);
  useEffect(() => { if (screen === "complete") sendFormEvent("done", formRoute); }, [screen]);
  // /signup の完了画面：LIFFで開かれていて、まだ公式LINEを友だち追加していなければ「友だち追加」のボタンを出す。
  // LINEで登録された方には、公式LINEから登録完了のメッセージを1通送る（sendSignupWelcome）。
  // 送信は友だち判定（friendFlag）とは切り離し、LIFFの準備や getFriendship の成否にかかわらず最初に呼ぶ。
  // 友だちでない方への送信は /api/signup-welcome が失敗を返すだけで、画面は完了のまま（その方には公式LINEのあいさつが届く）
  useEffect(() => {
    if (!isSignup || screen !== "complete") return;
    sendSignupWelcome(); // 送る条件・1回だけの判定は sendSignupWelcome の中。例外は中で握りつぶす
    let cancelled = false;
    (async () => {
      try { await liffReadyRef.current; } catch {}
      const { initOk, isInClient } = liffStateRef.current;
      if (!initOk || !isInClient) return;
      try {
        const liff = (await import("@line/liff")).default;
        const f = await liff.getFriendship();
        // friendFlag は「公式LINEを友だち追加する」ボタンを出すかどうかの判定にだけ使う
        if (!cancelled && f && f.friendFlag === false) setSignupNeedFriend(true);
      } catch (e) {
        console.error("[signup] 友だち状態の確認に失敗しました", e);
      }
    })();
    return () => { cancelled = true; };
  }, [screen]);
  // 登録完了のメッセージ（/signup だけ）。送るのは次をすべて満たすときの1回だけ：
  //   完了画面・画面1で「LINEではじめる」を選んだ（notificationMethod が "line"）・LINE連携が済んだ（signupResult.lineLinked）・
  //   サーバー側で本人のLINEを確認できる（公式LINEの友だちかどうかは条件にしない。友だちでなければ送信が失敗するだけ）
  // 完了画面の useEffect は再実行されることがあるので、signupWelcomeSentRef で二重送信を防ぐ。
  // 送信は /api/signup-welcome（宛先・本文はサーバーが決める）。失敗しても画面は完了のまま
  const signupWelcomeSentRef = useRef(false);
  const sendSignupWelcome = async () => {
    if (!isSignup || signupWelcomeSentRef.current) return;
    if (notificationMethod !== "line" || !signupResult?.lineLinked) return;
    signupWelcomeSentRef.current = true; // 送る前に立てる（送信中に再実行されても二重に送らない）
    // 画面からは種類だけを送る。宛先（本人のLINE）と本文は /api/signup-welcome がサーバー側で決める
    const kind = signupResult.kind === "line_already" ? "line_already"
      : signupResult.kind === "new" && signupResult.intakeLater ? "intake" : "linked";
    try {
      await fetch("/api/signup-welcome", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
    } catch (e) {
      console.error("[signup] 登録完了のLINEメッセージの送信に失敗しました", e);
    }
  };
  // ②はじめにお読みください（/first だけ）：同意した版と時刻（画面の中だけで持ち、登録・電話番号での照合のときに保存する）
  const [termsAgreement, setTermsAgreement] = useState(null); // { version, agreed_at }
  const [termsNext, setTermsNext] = useState(null);           // 同意のあとに進む画面（"register" | "booking"）
  const [termsChecked, setTermsChecked] = useState(false);    // ②の「上記の内容を読み、了承しました」のチェック（入れるまで「同意して進む」は押せない）
  // /signup（登録だけの入口）だけで使う状態
  //   signupResult：完了画面に出す内容 { kind, lineLinked, intakeLater }
  //     kind … "line_already"（LINEで照合できた＝連携済み）| "existed"（電話番号が既存の方と一致）| "new"（新規登録）| "returning"（2回目以降の方）
  //   signupCode：2回目以降の方の8桁コード。signupLoggedIn：8桁コードでマイページのセッションが取れたか
  //   signupLineError：2回目以降の方のLINE連携に失敗したときの文言。signupEmail：2回目以降の方のメールアドレス
  //   signupNeedFriend：完了画面の「公式LINEを友だち追加する」を強調するか（LIFF内で、まだ友だちでないと分かった）。
  //     案内とボタン自体は、LINEで登録された方（signupResult.lineLinked）には必ず出す
  const [signupResult, setSignupResult] = useState(null);
  const [signupBusy, setSignupBusy] = useState(false);
  // /first のお客様情報の送信中（日時を選んだあとに登録するので、二度押しで register を二重に送らない）
  const [firstRegisterBusy, setFirstRegisterBusy] = useState(false);
  const [signupCode, setSignupCode] = useState("");
  const [signupLoggedIn, setSignupLoggedIn] = useState(false);
  const [signupLineError, setSignupLineError] = useState("");
  const [signupEmail, setSignupEmail] = useState("");
  const [signupNeedFriend, setSignupNeedFriend] = useState(false);
  // 2回目以降の方が8桁コードを使えず（コードが分からない・誕生日が未登録）、初めての方と同じ流れ（同意 → お客様情報）に来たか。
  // お客様情報の画面に「同じ内容で照合します」の一行を出すために使う
  const [signupViaFallback, setSignupViaFallback] = useState(false);
  // /signup だけ：画面1（ご登録方法）・画面2（ご来院は初めてですか）に来たら、前の方の同意と完了の内容を消す。
  // 受付で続けて何人も登録するとき、前の方の同意（termsAgreement）が次の方に引き継がれないようにするため。
  // あわせて、同意のチェック・友だち判定・登録完了メッセージの送信済みの印も戻す（次の方の分として扱う）。
  // /src・/first では何もしない
  useEffect(() => {
    if (!isSignup || (screen !== "auth" && screen !== "signup_visit")) return;
    setTermsAgreement(null);
    setTermsChecked(false);
    setSignupResult(null);
    setSignupNeedFriend(false);
    signupWelcomeSentRef.current = false;
  }, [screen]);
  const [notificationMethod, setNotificationMethod] = useState(null);
  const [step, setStep] = useState(0);
  // /first の画面ごとの記録（投げっぱなし。sendFirstStep の説明を参照）
  useEffect(() => { if (isFirst && !changeBookingId) sendFirstStep(firstStepKind(screen, step)); }, [screen, step]);
  const [store, setStore] = useState(null);
  const [course, setCourse] = useState(null);
  const [courseCategory, setCourseCategory] = useState(null);
  const [courseVisitType, setCourseVisitType] = useState(null);
  const [staff, setStaff] = useState(null);
  // 連続予約（エステ追加）の2件目の担当。2件目のメニューを担当できるスタッフから選ぶ
  const [staff2, setStaff2] = useState(null);
  const [date, setDate] = useState(null);
  const [time, setTime] = useState(null);
  const [profile, setProfile] = useState({
    name: "", kana: "", zipcode: "", address: "", tel: "",
    birthYear: "", birthMonth: "", birthDay: "", birthday: "",
    email: "", firstVisit: "初めて", notes: ""
  });
  const [bookingNum, setBookingNum] = useState("");
  // 予約完了画面に埋め込むカウンセリングシート（booking-create が needs_intake のときだけ返す顧客限定トークン）
  //   intakeView: "form"（開いている）| "done"（記入が終わった。フォームの完了表示を残す）| "later"（「あとで記入する」で閉じた）| "expired"（トークンの期限切れ）
  const [intakeToken, setIntakeToken] = useState(null);
  const [intakeView, setIntakeView] = useState("form");
  // 生年月日3分割入力の自動フォーカス移動用
  const yearRef = useRef(null);
  const monthRef = useRef(null);
  const dayRef = useRef(null);
  const [pushGranted, setPushGranted] = useState(false);
  const [pushStatus, setPushStatus] = useState("idle"); // "idle" | "loading" | "done"
  const [isStandalone, setIsStandalone] = useState(true); // デフォルトtrue=iOS警告非表示（SSR安全）
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [courses, setCourses] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [existingCustomer, setExistingCustomer] = useState(null);
  const priceKind = customerPriceKind(existingCustomer);
  const repeatOwnerPrice = ownerPriceViewOf(courses.find(c => c.name === REPEAT_MENU_NAME), priceKind || "new")?.price;
  // existingCustomer をどう特定したか（予約登録時にサーバーのログへ渡す）
  const customerMatchRef = useRef(null);
  const [sameDayLeadTime, setSameDayLeadTime] = useState(60);
  // 変更・キャンセルの締切時刻（store_settings.cancel_deadline_time）。確認画面・完了画面の案内に使う
  const [cancelDeadlineTime, setCancelDeadlineTime] = useState(null);
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [staffShiftDates, setStaffShiftDates] = useState({});
  // 受付時間（start_time〜end_time）の判定用：期間内のシフトと在籍中スタッフのID（指名なし用）
  const [shiftRows, setShiftRows] = useState({ shifts: [], activeIds: [] });
  const shiftReqRef = useRef(0);
  const [bookedSlots, setBookedSlots] = useState([]);
  const [bookedSlots2, setBookedSlots2] = useState([]);
  // 確定の直前に枠が埋まっていたとき、サーバーが返す近い空き時刻（確認画面に「この時間はいかがですか」として出す）
  const [slotAlternatives, setSlotAlternatives] = useState([]);
  // 確認画面を離れたら（日時の選び直しなど）出していた空き時刻は消す
  useEffect(() => { if (step !== 3) setSlotAlternatives([]); }, [step]);
  const [showAddEsthe, setShowAddEsthe] = useState(false);
  const [course2, setCourse2] = useState(null);
  const [courseVisitType2, setCourseVisitType2] = useState(null);
  useEffect(() => { fetchCourses(); }, []);

  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      setPushGranted(true);
    }
    // navigator.standaloneはSSRで参照できないのでuseEffect内で設定
    if (typeof navigator !== "undefined") {
      setIsStandalone(navigator.standalone === true);
    }
  }, []);

  const handleRequestPush = async () => {
    if (pushStatus === "loading" || pushStatus === "done") return;
    setPushStatus("loading");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") { setPushStatus("idle"); return; }
      setPushGranted(true);
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
      });
      // 登録先の顧客はサーバーが本人確認する（フォームの電話番号 or 検証済みLINE or マイページのセッション）
      const r = await api("push-subscribe", {
        method: "POST",
        body: JSON.stringify({ subscription: sub, customer_id: existingCustomer?.id || null, tel: profile.tel || "" }),
      });
      if (!r.ok) throw new Error("push-subscribe " + r.status);
      setPushStatus("done");
    } catch (e) {
      console.error("push subscribe error", e);
      setPushStatus("idle");
    }
  };

  // NextAuth LINE復帰処理：?notify=line で戻った後、セッションが確立したら顧客照合へ
  useEffect(() => {
    if (notifyFromUrl !== 'line') return;
    setNotificationMethod('line');

    // 診断ログ（Vercelのブラウザコンソールで確認）
    console.log("[NextAuth診断]", {
      sessionStatus,
      lineUserId: session?.lineUserId ?? "(なし)",
      sessionKeys: session ? Object.keys(session) : [],
      url: typeof window !== "undefined" ? window.location.href : "",
    });

    if (sessionStatus === 'loading') return; // セッション確立待ち（最大数秒）

    if (sessionStatus === 'unauthenticated') {
      // pages.signIn:'/src' によりNextAuthが再度ここへリダイレクトしループするのを防ぐ
      // URLからnotify=lineを除去してからエラー表示する
      if (typeof window !== "undefined") window.history.replaceState({}, "", entryPath);
      setScreen("auth");
      console.error("[LINEログイン] セッションが確立できませんでした。NEXTAUTH_SECRET / NEXTAUTH_URL / LINE_CLIENT_ID / LINE_CLIENT_SECRET の設定とコールバックURLを確認してください。");
      alert("LINEログインに失敗しました。お手数ですが、もう一度お試しください。");
      return;
    }

    if (!session?.lineUserId) {
      if (typeof window !== "undefined") window.history.replaceState({}, "", entryPath);
      setScreen("auth");
      console.error("[LINEログイン] lineUserIdが取得できません。セッション:", session);
      alert("LINEログインに失敗しました。お手数ですが、もう一度お試しください。");
      return;
    }

    // 成功パスでもURLから?notify=lineを除去してループを防ぐ
    if (typeof window !== "undefined") window.history.replaceState({}, "", entryPath);
    checkExistingCustomer(session.lineUserId, session.user?.name || "");
  }, [notifyFromUrl, session, sessionStatus]);

  useEffect(() => {
    if (notifyFromUrl === 'line') return; // NextAuth LINE復帰時はスキップ（上のuseEffectに任せる）
    if (changeBookingId) return; // 予約変更は下の useEffect で扱う
    // /first（初めての方の入口）では自動ログインしない。①ご連絡方法 → ②同意 を必ず通し、
    // 登録画面（電話番号での照合）で同意を保存するため。/signup（登録だけの入口）も予約画面へ進めないので自動ログインしない
    if (isFirst || isSignup) return;
    // 自動ログイン：従来は localStorage の顧客ID／LINEユーザーIDをそのまま信用していたが、
    // サーバーが確認できた本人（マイページのセッション → 検証済みLINEユーザーID）だけを使う。
    const autoLogin = async () => {
      // LIFF の検証（検証済みCookieの発行）が終わってから問い合わせる
      try { await liffReadyRef.current; } catch {}
      const r = await api("booking-form/me");
      const c = r.data?.customer;
      if (!r.ok || !c?.id) return;
      setProfile({
        name: c.name || "", kana: c.kana || "",
        tel: c.tel || "", email: c.email || "",
        address: c.address || "", zipcode: c.zipcode || "",
        birthYear: "", birthMonth: "", birthDay: "",
        birthday: c.birthday || "", firstVisit: "2回目以降", notes: "",
      });
      setExistingCustomer(c);
      customerMatchRef.current = { source: r.data.source, has_tel: !!(c.tel || "").trim(), hits: 1 };
      setNotificationMethod(r.data.source === "verified_line" ? "line" : (c.notification_method || "email"));
      // 予約確定のLINE通知の送信先（従来どおり localStorage から読む）
      if (r.data.source === "verified_line" && c.line_user_id) localStorage.setItem('yurari_line_user_id', c.line_user_id);
      setScreen(s => (s === "top" ? "booking" : s));
    };
    autoLogin().catch(e => console.error("[自動ログイン] 失敗", e));
  }, []);

  // /first をLINEアプリ内（LIFF）で開いたときは、①ご登録方法を自動で「LINEで登録する」に進める。
  // 条件：/first・NextAuthのLINE復帰中ではない・LIFFで lineUserId が取れた・利用者がまだ何も押していない（①のまま）。
  // 待っている間は①を表示したまま。lineUserId が取れない／liff.init 失敗／タイムアウトのときは何もしない（①のまま）。
  // 進めるのは①だけ。②はじめにお読みください（同意のチェック）は goAfterAuth で必ず通る。
  // /signup（登録だけの入口）でも同じように①を自動で通過する（②同意は「初めてです」を選んだ方だけが通る）。
  // /src（isFirst=false・isSignup=false）では何もしない。
  useEffect(() => {
    if (!isFirst && !isSignup) return;
    if (notifyFromUrl === 'line') return;
    let cancelled = false;
    (async () => {
      let liffData = null;
      try { liffData = await liffReadyRef.current; } catch { return; }
      if (cancelled || !liffData?.lineUserId) return;
      if (authStartedRef.current) return;                // 利用者が先に押した／自動通過済み
      if (screenRef.current !== homeScreen) return;      // 利用者が別の画面へ進んでいる
      handleAuthSelectRef.current?.("line");
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (store) { fetchStaff(store.id); fetchStoreSettings(store.id); }
  }, [store]);

  useEffect(() => {
    if (staff && store) fetchStaffShifts(staff.id, store.id, staff2?.id || null);
  }, [staff, staff2, store]);

  // メニューを担当できるスタッフだけを選択肢にする（専任スタッフ → 担当カテゴリの順に判定）
  const staffForCourse = course ? staffList.filter(s => canStaffHandleCourse(s, course)) : [];
  const staffForCourse2 = course2 ? staffList.filter(s => canStaffHandleCourse(s, course2)) : [];

  // メニューを選び直して担当できなくなったスタッフは選択を外す
  useEffect(() => {
    if (staff && !canStaffHandleCourse(staff, course)) { setStaff(null); setDate(null); setTime(null); }
  }, [course, staff]);
  useEffect(() => {
    if (staff2 && !canStaffHandleCourse(staff2, course2)) { setStaff2(null); setDate(null); setTime(null); }
  }, [course2, staff2]);


  useEffect(() => {
    if (changeBookingId) {
      setNotificationMethod("email");
      const fetchBookingCustomer = async () => {
        // 予約IDだけで顧客情報を返さないよう、サーバーで本人確認（マイページのセッション or 検証済みLINE）する
        try { await liffReadyRef.current; } catch {}
        const r = await api("booking-form/change-source?id=" + encodeURIComponent(changeBookingId));
        if (!r.ok) {
          console.error("[予約変更] 元の予約を取得できませんでした", r.status);
          alert(r.data?.code === "deadline_passed"
            ? r.data.error // 変更の受付締切を過ぎている
            : r.status === 403
            ? "ご本人確認ができませんでした。マイページにログインしてから「予約を変更する」を押してください。"
            : "変更元の予約が見つかりませんでした。");
          // 顧客が確定しないまま予約画面に残さない（予約変更はマイページから始まる）
          window.location.href = "/mypage";
          return;
        }
        if (r.data?.customer) {
          const c = r.data.customer;
          setProfile({
            name: c.name || "", kana: c.kana || "",
            tel: c.tel || "", email: c.email || "",
            address: c.address || "", zipcode: c.zipcode || "",
            birthYear: "", birthMonth: "", birthDay: "",
            birthday: c.birthday || "", firstVisit: "2回目以降", notes: "",
          });
          setExistingCustomer(c);
          customerMatchRef.current = { source: "change_booking", has_tel: !!(c.tel || "").trim(), hits: 1 };
          setNotificationMethod(c.notification_method || "email");
        }
      };
      fetchBookingCustomer();
      setScreen("booking");
    }
  }, [changeBookingId]);

  const fetchCourses = async () => {
    const r = await api("booking-form/courses");
    setCourses(r.ok && Array.isArray(r.data.courses) ? r.data.courses : []);
  };

  const fetchStaff = async (storeId) => {
    const r = await api("booking-form/staff?store_id=" + encodeURIComponent(storeId));
    setStaffList(r.ok && Array.isArray(r.data.staff) ? r.data.staff : []);
  };

  const fetchStoreSettings = async (storeId) => {
    const r = await api("booking-form/store-settings?store_id=" + encodeURIComponent(storeId));
    if (r.ok && r.data.settings) setSameDayLeadTime(r.data.settings.same_day_lead_time);
    if (r.ok) setCancelDeadlineTime(r.data.settings?.cancel_deadline_time ?? null);
  };

  // setSlots：1件目の担当は setBookedSlots、連続予約の2件目の担当は setBookedSlots2
  const fetchBookedSlots = async (staffId, storeId, dateStr, setSlots = setBookedSlots) => {
    // 予約済みの時間帯・休憩解放（time_extensions）・ブロック（blocks）をまとめて取得
    const r = await api("booking-form/booked-slots?store_id=" + encodeURIComponent(storeId)
      + "&staff_id=" + encodeURIComponent(staffId) + "&date=" + encodeURIComponent(dateStr));
    const data = r.ok ? r.data.bookings : null;
    const ext = r.ok ? r.data.extension : null;

    const blocked = new Set();

    // 休憩時間（13:30〜14:30）をデフォルトでブロック、解放されていれば除外
    if (!ext?.break_released_1330) blocked.add("13:30");
    if (!ext?.break_released_1400) blocked.add("14:00");
    if (!ext?.break_released_1430) blocked.add("14:30");

    if (!Array.isArray(data)) { setSlots([...blocked]); return; }

    // 予約済みスロットをブロック（所要時間分）。所要時間が未設定の予約はサーバーがコースの所要時間で補って返す
    for (const b of data) {
      const durationStr = b.course_duration || "30分";
      const durationMin = parseInt(durationStr.replace(/[^0-9]/g, "")) || 30;
      const slots = durationMin / 30;
      const startIdx = TIME_SLOTS.indexOf(b.booking_time);
      if (startIdx >= 0) {
        for (let i = 0; i < slots; i++) {
          if (TIME_SLOTS[startIdx + i]) blocked.add(TIME_SLOTS[startIdx + i]);
        }
      }
    }
    // ブロック情報（同じAPIで取得済み）
    const blocksData = r.data.blocks;
    if (Array.isArray(blocksData)) {
      blocksData.forEach(b => {
        if (staffId === "any" || b.staff_id === staffId || b.staff_id === "all") {
          const t = b.block_time?.slice(0, 5);
          if (t) blocked.add(t);
        }
      });
    }

    setSlots([...blocked]);
  };
  // staff2Id：連続予約（エステ追加）の2件目の担当。指定時は両方の担当が出勤している日だけON
  const fetchStaffShifts = async (staffId, storeId, staff2Id = null) => {
    const today = new Date();
    const maxDate = new Date();
    maxDate.setMonth(maxDate.getMonth() + 2);
    const from = today.getFullYear() + "-" + String(today.getMonth()+1).padStart(2,"0") + "-01";
    const toYear = maxDate.getFullYear();
    const toMonth = maxDate.getMonth();
    const toDay = new Date(toYear, toMonth + 1, 0).getDate();
    const to = toYear + "-" + String(toMonth+1).padStart(2,"0") + "-" + String(toDay).padStart(2,"0");
    // 取得し直す間は前のスタッフの出勤日・受付時間を使わせない（選び直した直後に前のスタッフの出勤日を押せないように）。
    // 古い応答が後から届いても上書きしない。
    const reqId = ++shiftReqRef.current;
    setStaffShiftDates({}); setShiftRows({ shifts: [], activeIds: [] });
    const r = await api("booking-form/shifts?store_id=" + encodeURIComponent(storeId)
      + "&from=" + from + "&to=" + to);
    if (reqId !== shiftReqRef.current) return;
    const shifts = r.ok && Array.isArray(r.data.shifts) ? r.data.shifts : [];
    setShiftRows({ shifts, activeIds: r.ok && Array.isArray(r.data.active_staff_ids) ? r.data.active_staff_ids : [] });

    const shiftDatesOf = (id) => {
      const dateMap = {};
      if (id === "any") {
        // 指名なし：アクティブスタッフが1人でも出勤している日はON
        const activeIds = r.ok && Array.isArray(r.data.active_staff_ids) ? r.data.active_staff_ids : [];
        shifts.filter(s => activeIds.includes(s.staff_id)).forEach(s => {
          dateMap[s.work_date] = "on";
        });
      } else {
        // 特定スタッフ：シフトにレコードがある日だけON
        shifts.filter(s => s.staff_id === id).forEach(s => {
          dateMap[s.work_date] = "on";
        });
        // 休院日（closed）は強制的にOFFにする
        shifts.filter(s => s.staff_id === "closed").forEach(s => {
          dateMap[s.work_date] = "off";
        });
      }
      return dateMap;
    };
    const dateMap = shiftDatesOf(staffId);
    if (staff2Id) {
      const dateMap2 = shiftDatesOf(staff2Id);
      for (const d of Object.keys(dateMap)) if (dateMap2[d] !== "on") dateMap[d] = "off";
    }
    setStaffShiftDates(dateMap);
  };
  // lineUserId はLIFF検証済みのID またはNextAuthセッションのID（authLineUserId 参照）
  const checkExistingCustomer = async (lineUserId = authLineUserId, displayName = liffUser?.displayName || session?.user?.name || "") => {
    if (!lineUserId) return;
    // LINE通知の送信先に使う（照合そのものはサーバーが検証済みのLINEユーザーIDで行う）
    localStorage.setItem('yurari_line_user_id', lineUserId);
    const r = await api("booking-form/line-customer", { method: "POST", body: "{}" });
    if (!r.ok) {
      console.error("[顧客照合] LINEでの照合に失敗", r.status);
      setScreen("auth");
      alert(r.data?.error || "LINEでの確認に失敗しました。お手数ですが、もう一度お試しください。");
      return;
    }
    if (r.data.found && r.data.customer) {
      const c = r.data.customer;
      customerMatchRef.current = { source: "line", has_tel: !!(c.tel || "").trim(), hits: 1 };
      setExistingCustomer(c);
      setProfile({
        name: c.name || "", kana: c.kana || "",
        zipcode: c.zipcode || "", address: c.address || "",
        tel: c.tel || "", email: c.email || "",
        birthYear: "", birthMonth: "", birthDay: "",
        birthday: c.birthday || "", firstVisit: "2回目以降", notes: "",
      });
      goAfterAuth("booking");
    } else {
      // 新規ユーザー：LINEの表示名をプリセットして登録画面へ
      setProfile(p => ({ ...p, name: displayName }));
      goAfterAuth("register");
    }
  };

  // ①ご連絡方法が済んだあとの画面へ進む。/first では、同意がまだなら先に②はじめにお読みくださいを出す。
  // /src では今までどおりそのまま進む
  // /signup では予約へ進まない：LINEで照合できた方（next="booking"）は完了へ、それ以外は「ご来院は初めてですか」へ
  const goAfterAuth = (next) => {
    if (isSignup) {
      if (next === "booking") {
        // line-customer は照合できた方の notification_method を line に更新してから found を返す（更新に失敗すると 500 で、ここには来ない）。
        // そのため email・none だった方も、ここに来た時点でDBは line になっている
        setSignupResult({ kind: "line_already", lineLinked: true });
        setScreen("complete");
      } else {
        setScreen("signup_visit");
      }
      window.scrollTo(0, 0);
      return;
    }
    // /first では、お客様情報（register）より先にメニューと日時（booking）を選んでいただく。
    // 顧客はまだいないので、日時を選んだあと（スタッフ・日時の「次へ」）でお客様情報へ進み、
    // そこで booking-form/register を呼んでから確認画面（booking-create）へ進む。/src は今までどおり
    if (isFirst && next === "register") next = "booking";
    if (isFirst && !termsAgreement) {
      setTermsNext(next);
      setScreen("terms");
      window.scrollTo(0, 0);
      return;
    }
    setScreen(next);
  };

  const handleAuthSelect = (method) => {
    if (isFirst) sendFirstStep(method === "line" ? "step_line_tap" : "step_email_tap");
    authStartedRef.current = true; // /first のLIFF自動通過と二重に進めないための印（自動通過の判定でだけ使う）
    localStorage.removeItem('yurari_customer_id');
    localStorage.removeItem('yurari_login_expire');
    localStorage.removeItem('yurari_line_user_id');
    setNotificationMethod(method);
    if (method === "line") {
      localStorage.setItem('yurari_notification_method', 'line');
      const startLineLogin = async () => {
        // LIFF（LINEアプリ内）ならリダイレクトせず、検証済みのLINEユーザーIDでそのまま照合
        let liffData = null;
        try { liffData = await liffReadyRef.current; } catch {}
        if (liffData?.lineUserId) {
          checkExistingCustomer(liffData.lineUserId, liffData.displayName || "");
          return;
        }
        const { initOk, isInClient } = liffStateRef.current;
        if (initOk && isInClient) {
          // LIFF内でユーザーIDが取れなかった場合は従来どおり（この経路は変更しない）
          // NextAuth LINE OAuth → /src?notify=line に戻り、checkExistingCustomer で処理
          signIn("line", { callbackUrl: entryPath + "?notify=line" });
          return;
        }

        // ここに来るのは通常ブラウザ（isInClient=false）か liff.init 失敗のとき。
        // 通常ブラウザで NextAuth の OAuth を始めると、戻り先で state cookie が見つからず失敗しやすい
        // （"State cookie was missing."）。そのため OAuth は使わず LIFF URL で LINEアプリを開く。
        const ua = navigator.userAgent || "";
        if (!/Mobile|iPhone|Android/i.test(ua)) {
          // PCで LIFF URL を開くと LINE のログイン画面になり、PC版LINEにログインしていない方は進めない
          alert("LINEでのご登録はスマートフォンからお願いします。\nパソコンの方はメールでご登録ください。");
          localStorage.removeItem('yurari_notification_method');
          setNotificationMethod("email");
          goAfterAuth("register");
          return;
        }
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) {
          console.error("[LINE登録] NEXT_PUBLIC_LIFF_ID が未設定のため LIFF URL を作れません");
          alert("ただいまLINEでのご登録をご利用いただけません。\nお手数ですがメールでご登録ください。");
          localStorage.removeItem('yurari_notification_method');
          setNotificationMethod("email");
          goAfterAuth("register");
          return;
        }
        // 端末によっては LINEアプリが起動せず、このブラウザで開き直ることがある。
        // 同じタブで2回目以降なら、メール登録も選べるようにして行き止まりを防ぐ。
        let triedBefore = false;
        try { triedBefore = !!sessionStorage.getItem("yurari_liff_redirected"); } catch {}
        if (triedBefore && !window.confirm("LINEアプリが開かない場合は、メールでのご登録をお願いします。\n\nもう一度LINEアプリを開きますか？\n（「キャンセル」でメール登録に進みます）")) {
          localStorage.removeItem('yurari_notification_method');
          setNotificationMethod("email");
          goAfterAuth("register");
          return;
        }
        if (!triedBefore && !window.confirm(isSignup
          ? "LINEアプリが開きます。\nLINEアプリ内でもう一度「LINEではじめる」を押してお進みください。"
          : isFirst
          ? "LINEアプリが開きます。\nLINEアプリ内でもう一度「LINEで登録する」を押してお進みください。"
          : "LINEアプリが開きます。\nLINEアプリ内でもう一度「今すぐ予約する」→「LINEで登録する」を押してお進みください。")) return;
        try { sessionStorage.setItem("yurari_liff_redirected", "1"); } catch {}
        // /first は LIFF URL の後ろにパス「/first」を付けて開く。LINE は LIFF のエンドポイントURLの後ろにこのパスを足して開くため、
        // エンドポイントが /src なら /src/first（src/app/src/first/page.js。/first と同じ入口）に着く。/signup も同じ（/src/signup）
        window.location.href = isFirst ? `https://liff.line.me/${liffId}/first`
          : isSignup ? `https://liff.line.me/${liffId}/signup`
          : `https://liff.line.me/${liffId}`;
      };
      startLineLogin();
    } else {
      goAfterAuth("register");
    }
  };
  handleAuthSelectRef.current = handleAuthSelect; // /first のLIFF自動通過が最新の handleAuthSelect を呼ぶため

  const handleRegisterSubmit = async () => {
    if (!profile.name || !profile.kana || !profile.tel || !profile.email || !profile.address || !profile.zipcode) {
      setError("全ての項目を入力してください");
      return;
    }
    if (!profile.birthday) {
      setError(
        (profile.birthYear || profile.birthMonth || profile.birthDay)
          ? "生年月日が正しくありません。実在する日付を入力してください。"
          : "生年月日を入力してください"
      );
      return;
    }
    setError("");
    // 電話番号が空（空白・記号のみを含む）なら照合しない。
    // 空のまま tel=eq. で検索すると、電話番号が空の別の顧客がヒットしてしまう。
    const tel = String(profile.tel || "").trim();
    if (tel.replace(/[^0-9]/g, "").length === 0) {
      setError("電話番号を入力してください");
      return;
    }
    // 照合・登録はサーバーで行う。同じ電話番号の顧客が既にいる場合は上書きせず、その顧客で予約に進む。
    // 2件以上いる場合はエラー。LINEユーザーIDはサーバーが検証済みのものだけを保存する。
    const r = await api("booking-form/register", {
      method: "POST",
      body: JSON.stringify({
        name: profile.name, kana: profile.kana, tel,
        email: profile.email, address: profile.address,
        zipcode: profile.zipcode, birthday: profile.birthday,
        notification_method: notificationMethod || "email",
        ...(termsAgreement ? { terms: termsAgreement } : {}),
      }),
    });
    // 登録に失敗したまま予約画面へ進むと、予約が顧客に紐づかなくなる
    if (!r.ok || !r.data.customer_id) {
      console.error("顧客登録に失敗:", r.status);
      setError(r.data?.error || "お客様情報の確認に失敗しました。通信状態をご確認のうえ、もう一度お試しください。");
      return;
    }
    // /signup は予約へ進まず、登録の結果で分ける（既存の方は完了へ、新規の方はカウンセリングシートへ）
    if (isSignup) {
      await afterSignupRegister(r.data, tel);
      return;
    }
    // 既存の方の登録内容はサーバーから受け取らない（入力された内容で予約・確認メールを送る）
    setExistingCustomer({ id: r.data.customer_id, ...profile, tel, has_line: !!r.data.has_line });
    customerMatchRef.current = r.data.existed
      ? { source: "register_tel", has_tel: true, hits: 1 }
      : { source: "register_new", has_tel: true, hits: 0 };
    // /first はメニューと日時を選び終えてからここに来るので、選んだ内容のまま確認画面へ進む（確定で booking-create）
    if (isFirst && step === 2 && date && time) { setStep(3); window.scrollTo(0, 0); }
    setScreen("booking");
  };

  // ── /signup（登録とLINE連携だけの入口）の処理 ─────────────────────
  // サーバーは既存のAPIだけを使う（booking-form/register・mypage/login・mypage/line-link・mypage/profile・mypage/notification-method）。

  // 8桁コード（携帯番号の下4桁＋誕生日の月日4桁）でマイページのセッションを作る。成功すると Cookie が発行される
  const signupMypageLogin = async (code) => {
    try {
      const r = await api("mypage/login", { method: "POST", body: JSON.stringify({ code }) });
      return { ok: r.ok, error: r.data?.error || "" };
    } catch (e) {
      console.error("[signup] マイページのログインに失敗", e);
      return { ok: false, error: "" };
    }
  };

  // 初めての方：お客様情報の登録が済んだあと。
  //   existed（電話番号が既存の方と一致）… カウンセリングシートは出さず完了へ
  //   新規 … いま登録した本人の8桁コードでマイページのセッションを作り、カウンセリングシートへ。
  //          セッションが取れなければシートは出さずに完了へ（登録自体は済んでいるので止めない）
  // lineLinked は「DBの notification_method が line になった」ときだけ真にする（完了画面の「LINEに届きます」の表示に使う）。
  //   新規 … LINEを選んでいれば notification_method=line・検証済みのLINE IDで作られる（has_line）
  //   existed … register がLINEを紐づけて通知方法も更新したとき（linked）だけ。
  //             別のLINEに連携済みの方（has_line だが linked でない）は通知方法を書き換えないので、LINEに届くとは言えない
  const afterSignupRegister = async (data, tel) => {
    const lineLinked = notificationMethod === "line" && (data.existed ? !!data.linked : !!data.has_line);
    if (data.existed) {
      setSignupResult({ kind: "existed", lineLinked });
      setScreen("complete");
      window.scrollTo(0, 0);
      return;
    }
    const code = String(tel).replace(/[^0-9]/g, "").slice(-4) + profile.birthday.slice(5, 7) + profile.birthday.slice(8, 10);
    const lr = await signupMypageLogin(code);
    if (lr.ok) {
      setSignupResult({ kind: "new", lineLinked });
      setScreen("signup_intake");
    } else {
      console.error("[signup] 登録直後のマイページのログインに失敗しました（カウンセリングシートは後ほど）");
      setSignupResult({ kind: "new", lineLinked, intakeLater: true });
      setScreen("complete");
    }
    window.scrollTo(0, 0);
  };

  // 2回目以降の方：8桁コードで本人確認 → LINEを選んでいればLINE連携、メールならメールアドレスの入力へ
  const handleSignupCode = async () => {
    const clean = signupCode.replace(/[^0-9]/g, "");
    if (clean.length !== 8) {
      setError("携帯下4桁＋誕生日4桁（合計8桁）を入力してください");
      return;
    }
    setError("");
    setSignupBusy(true);
    const lr = await signupMypageLogin(clean);
    setSignupBusy(false);
    if (!lr.ok) {
      setError(lr.error || "コードが正しくありません"); // マイページのログインと同じ文言
      return;
    }
    setSignupLoggedIn(true);
    if (notificationMethod === "line") await signupLinkLine();
    else await goSignupEmail();
  };

  // 2回目以降の方のLINE連携（マイページの「LINE通知」ボタンと同じ処理）。
  // LIFF のアクセストークンを /api/mypage/line-link に送り、サーバーが検証したLINEユーザーIDを本人に保存する
  const signupLinkLine = async () => {
    setSignupLineError("");
    setSignupBusy(true);
    try {
      try { await liffReadyRef.current; } catch {}
      const { initOk, isInClient } = liffStateRef.current;
      const liff = initOk && isInClient ? (await import("@line/liff")).default : null;
      if (!liff || !liff.isLoggedIn()) {
        setSignupLineError("LINEアプリの中で開かれていないため、LINE連携ができませんでした。");
        return;
      }
      const r = await api("mypage/line-link", { method: "POST", body: JSON.stringify({ accessToken: liff.getAccessToken() }) });
      if (!r.ok) {
        setSignupLineError(r.data?.error || "LINE連携に失敗しました");
        return;
      }
      const nm = await api("mypage/notification-method", { method: "POST", body: JSON.stringify({ method: "line" }) });
      if (!nm.ok) console.error("[signup] 通知方法（LINE）の保存に失敗", nm.status); // line-link でも notification_method は line になっている
      setSignupResult({ kind: "returning", lineLinked: true });
      setScreen("complete");
      window.scrollTo(0, 0);
      // 友だち追加の案内は完了画面のボタンで出す（初めての方と同じ。ここで強制的に遷移させない）
    } catch (e) {
      console.error("[signup] LINE連携に失敗", e);
      setSignupLineError("LINE連携に失敗しました");
    } finally {
      setSignupBusy(false);
    }
  };

  // 2回目以降の方のメールアドレス入力へ。登録済みのアドレスがあれば初期値にする
  const goSignupEmail = async () => {
    setError("");
    setNotificationMethod("email");
    const r = await api("mypage/me");
    setSignupEmail(r.ok && typeof r.data?.customer?.email === "string" ? r.data.customer.email : "");
    setScreen("signup_email");
    window.scrollTo(0, 0);
  };

  const handleSignupEmail = async () => {
    const email = signupEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("メールアドレスを正しく入力してください");
      return;
    }
    setError("");
    setSignupBusy(true);
    try {
      const pr = await api("mypage/profile", { method: "POST", body: JSON.stringify({ email }) });
      if (!pr.ok) { setError(pr.data?.error || "保存に失敗しました"); return; }
      const nm = await api("mypage/notification-method", { method: "POST", body: JSON.stringify({ method: "email" }) });
      if (!nm.ok) { setError(nm.data?.error || "保存に失敗しました"); return; }
      setSignupResult({ kind: "returning", lineLinked: false });
      setScreen("complete");
      window.scrollTo(0, 0);
    } catch (e) {
      console.error("[signup] メールアドレスの保存に失敗", e);
      setError("保存に失敗しました");
    } finally {
      setSignupBusy(false);
    }
  };

  const canNext = () => {
    if (step === 0) return !!store;
    if (step === 1) return !!course;
    if (step === 2) return !!staff && (!course2 || !!staff2) && !!date && !!time;
    return true;
  };

  const handleSubmit = async () => {
    setLoading(true);
    setError("");
    setSlotAlternatives([]);
    const num = "YR-" + Date.now().toString().slice(-6);
    try {
      // 顧客はログイン・登録の段階で確定している必要がある。
      // ここで電話番号から照合し直すと、画面の情報が空のときに電話番号が空の別の顧客に紐づいてしまう
      // （2026-10-01「別の予約をする」で笛木様に紐づいた不具合）。確定していなければ登録しない。
      const customerId = existingCustomer?.id;
      if (!customerId) {
        console.error("[予約] 顧客が確定していないため登録を中止しました");
        setError("お客様情報が確認できませんでした。お手数ですが最初からやり直してください。");
        setLoading(false);
        return;
      }
      const bookingBodies = [{
        store_id: store.id,
        course_id: course.id, course_name: course.name, course_duration: course.duration || "30分",
        staff_id: staff.id, staff_name: staff.name,
        booking_date: formatDate(date), booking_time: time,
        notes: profile.notes, booking_number: num,
      }];
      if (course2) {
        const dur1Min = parseInt((course.duration || "30分").replace(/[^0-9]/g, "")) || 30;
        bookingBodies.push({
          store_id: store.id,
          course_id: course2.id, course_name: course2.name, course_duration: course2.duration || "30分",
          staff_id: staff2.id, staff_name: staff2.name,
          booking_date: formatDate(date), booking_time: addMinutesToTime(time, dur1Min),
          notes: profile.notes, booking_number: "YR-" + (Date.now() + 1).toString().slice(-6),
        });
      }
      // 登録はサーバーで行い、customer_id がフォームの顧客（電話番号 or 検証済みLINE ID or マイページのセッションが一致）かを検証してもらう。
      // 予約変更の場合、元の予約のキャンセル（本人の予約か確認のうえ）と管理画面への通知もサーバーが行う。
      const createRes = await fetch("/api/booking-create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customer_id: customerId,
          // 照合の材料は「フォームの電話番号」。LINEユーザーIDはサーバーが検証済みCookie/セッションから取得する。
          // existingCustomer 自身の値を送ると検証が素通りになるため使わない
          tel: profile.tel || "",
          match: customerMatchRef.current,
          bookings: bookingBodies,
          change_booking_id: changeBookingId || null,
          // 予約確定の知らせの受け取り方。予約の登録後にサーバーが送る（宛先と本文はサーバーが決める）
          notify: notificationMethod === "line" || notificationMethod === "email" ? notificationMethod : "none",
          // /first で同意した版と時刻（LINEで既存の方と分かった場合など、登録APIを通らない方の分をここで保存する）。/src では送らない
          ...(termsAgreement ? { terms: termsAgreement } : {}),
        }),
      });
      const createData = await createRes.json().catch(() => ({}));
      const booking1Id = createData?.booking_id;
      // 予約が保存できていないのに「完了」と表示しないよう、ここで必ず検証する
      if (!createRes.ok || !booking1Id) {
        console.error("予約の登録に失敗:", createRes.status, createData);
        setError((createData?.code === "deadline_passed" || createData?.code === "change_source_invalid" || createData?.code === "change_failed")
          ? createData.error // 変更の受付締切を過ぎている・変更元の予約が変更できない状態・変更の途中で失敗（新しい予約は取り消し済み）
          : createRes.status === 409
          ? "お客様情報が確認できなかったため、予約を登録できませんでした。お手数ですが最初からやり直してください。"
          : createRes.status === 422 && createData?.error
            ? createData.error // 担当スタッフがメニューを担当できない・受付時間外・確定の直前に枠が埋まった
            : "予約の登録に失敗しました。通信状態をご確認のうえ、もう一度お試しください。");
        if (createRes.status === 422 && createData?.code === "slot_taken") {
          // 近い空き時刻があればボタンで出す。日時を選び直しに戻ったときに埋まった枠が選べないよう、空き枠も取り直す
          setSlotAlternatives(Array.isArray(createData.alternatives) ? createData.alternatives.filter((t) => TIME_SLOTS.includes(t)).slice(0, 3) : []);
          if (store && staff && date) {
            fetchBookedSlots(staff.id, store.id, formatDate(date));
            if (course2 && staff2) fetchBookedSlots(staff2.id, store.id, formatDate(date), setBookedSlots2);
          }
        }
        setLoading(false);
        return;
      }
      // 初めての方（問診票が未記入・来院実績なし）には、カウンセリングシートの事前記入を案内する
      const needsIntake = createData?.needs_intake === true;
      // 元の予約のキャンセルは booking-create が新しい予約の登録成功後に行う
      if (changeBookingId && !createData?.change_cancelled) console.error("元の予約のキャンセルに失敗しました");
      // 予約確定のLINE・メール（LINEで送れなかったときのメールへの切り替えも）は booking-create がサーバー側で送る
      // 管理画面への通知は booking-create がサーバー側で行う
      setIntakeToken(needsIntake && typeof createData?.intake_token === "string" && createData.intake_token ? createData.intake_token : null);
      setIntakeView("form");
      setBookingNum(num);
      setScreen("complete");
    } catch (e) {
      // 予約が保存できたか不明な状態で「完了」と表示しない
      console.error("予約処理エラー:", e);
      setError("予約の登録に失敗しました。通信状態をご確認のうえ、もう一度お試しください。");
    } finally {
      setLoading(false);
    }
  };

  const reset = () => {
    window.history.replaceState({}, '', entryPath);
    setScreen(homeScreen); setNotificationMethod(null); setStep(0);
    setStore(null); setCourse(null); setCourseCategory(null); setCourseVisitType(null);
    setShowAddEsthe(false); setCourse2(null); setCourseVisitType2(null);
    setStaff(null); setStaff2(null); setDate(null); setTime(null);
    setProfile({ name: "", kana: "", zipcode: "", address: "", tel: "", birthYear: "", birthMonth: "", birthDay: "", birthday: "", email: "", firstVisit: "初めて", notes: "" });
    setBookingNum(""); setError(""); setIntakeToken(null); setIntakeView("form"); setExistingCustomer(null);
    customerMatchRef.current = null;
    setStaffShiftDates({}); setShiftRows({ shifts: [], activeIds: [] });
    // /signup の状態（/src・/first では使っていないので、戻しても何も変わらない）
    setSignupResult(null); setSignupCode(""); setSignupLoggedIn(false); setSignupLineError(""); setSignupEmail(""); setSignupNeedFriend(false); setSignupViaFallback(false);
  };

  // 「別の予約をする」用：確定済みの顧客（existingCustomer・profile・通知方法）は残し、予約内容だけ初期化する。
  // 以前は reset() で顧客まで消したまま予約画面に戻していたため、2件目が電話番号の空の別人に紐づいていた。
  const resetForNextBooking = () => {
    window.history.replaceState({}, '', entryPath);
    setStep(0);
    setStore(null); setCourse(null); setCourseCategory(null); setCourseVisitType(null);
    setShowAddEsthe(false); setCourse2(null); setCourseVisitType2(null);
    setStaff(null); setStaff2(null); setDate(null); setTime(null);
    setProfile(p => ({ ...p, notes: "" }));
    setBookingNum(""); setError(""); setIntakeToken(null); setIntakeView("form");
    setStaffShiftDates({}); setShiftRows({ shifts: [], activeIds: [] });
    setScreen(existingCustomer ? "booking" : homeScreen);
  };

  // 実在する日付かを検証する（「13月40日」のような値をDBに送らない）
  const isValidBirthday = (year, month, day) => {
    const y = parseInt(year, 10), m = parseInt(month, 10), d = parseInt(day, 10);
    if (!y || !m || !d) return false;
    if (String(year).length !== 4 || y < 1900 || y > new Date().getFullYear()) return false;
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  };

  const updateBirthday = (year, month, day) => {
    if (year && month && day && isValidBirthday(year, month, day)) {
      return year + "-" + String(month).padStart(2,"0") + "-" + String(day).padStart(2,"0");
    }
    return "";
  };

  // 担当スタッフが選択日の t に受付時間内か（シフトの start_time〜end_time。end_time は最終受付時刻）。
  // 指名なし（"any"）は担当が決まっていないため対象外（booking-create と同じ）。
  const isOnShiftAt = (staffId, t) => {
    if (!date || !staffId) return false;
    if (staffId === "any") return true;
    const d = formatDate(date);
    return shiftRows.shifts.some(s => s.work_date === d && s.staff_id === staffId && isWithinShift(s, t));
  };

  const isSlotDisabled = (t) => {
    if (!date) return false;
    const isToday = formatDate(date) === formatDate(new Date());
    if (!isToday) return false;
    const now = new Date();
    const parts = t.split(":").map(Number);
    const slotTime = new Date();
    slotTime.setHours(parts[0], parts[1], 0, 0);
    return slotTime.getTime() - now.getTime() < sameDayLeadTime * 60 * 1000;
  };

  const Header = ({ showBack }) => (
    <div style={{ background: "white", borderBottom: "3px solid " + GREEN, padding: "12px 20px", position: "sticky", top: 0, zIndex: 100 }}>
      <div style={{ maxWidth: 640, margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div onClick={showBack ? reset : undefined} style={{ cursor: showBack ? "pointer" : "default" }}>
          <img src={LOGO_URL} alt="癒楽里ロゴ" style={{ height: 44, width: "auto" }} />
        </div>
        {!showBack && (
          <div style={{ display: "flex", gap: 8 }}>
            <a href="/mypage" style={{ padding: "10px 20px", borderRadius: 25, border: "2px solid " + GREEN, background: "white", color: GREEN, fontSize: 13, fontWeight: 700, textDecoration: "none", display: "flex", alignItems: "center" }}>マイページ</a>
          </div>
        )}
      </div>
    </div>
  );

  if (notifyFromUrl === 'line' && screen === "top") {
    return (
      <div style={{ minHeight: "100vh", background: CREAM, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'Noto Sans JP', sans-serif" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🌿</div>
          <div style={{ fontSize: 14, color: "#888" }}>読み込み中...</div>
        </div>
      </div>
    );
  }

  if (screen === "loading") {
    return <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, color: "#888" }}>読み込み中...</div>;
  }

  if (screen === "top" && !notifyFromUrl) {
    return (
      <>
      <style>{`@media (min-width: 640px) { .store-grid { grid-template-columns: repeat(2, 1fr) !important; } }`}</style>
      <div style={{ fontFamily: "'Noto Sans JP', sans-serif", background: CREAM, height: "100dvh", overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <Header showBack={false} />
        <div style={{ position: "relative", flex: 1, overflow: "hidden" }}>
          <img src={IMAGES.hero} alt="癒楽里" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to bottom, rgba(0,0,0,0.2), rgba(0,0,0,0.5))" }} />
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: 20 }}>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              {["歪み","痛み","痺れ"].map(t => <div key={t} style={{ background: GREEN, color: "white", padding: "4px 16px", borderRadius: 4, fontSize: 16, fontWeight: 700 }}>{t}</div>)}
            </div>
            <div style={{ fontSize: 48, fontWeight: 900, color: ORANGE, textShadow: "2px 2px 8px rgba(0,0,0,0.5)", marginBottom: 12 }}>根本改善へ</div>
            <div style={{ background: "rgba(255,255,255,0.9)", borderRadius: 12, padding: "10px 24px", marginBottom: 20 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>
                <span style={{ color: "#4285f4" }}>G</span><span style={{ color: "#ea4335" }}>o</span><span style={{ color: "#fbbc05" }}>o</span><span style={{ color: "#4285f4" }}>g</span><span style={{ color: "#34a853" }}>l</span><span style={{ color: "#ea4335" }}>e</span>
                　口コミ評価　<span style={{ fontSize: 20, color: ORANGE, fontWeight: 900 }}>4.8</span>
              </div>
              <div style={{ fontSize: 11, color: "#666", marginTop: 2 }}>多数のお喜びの声を頂いております！</div>
            </div>
            <button onClick={() => setScreen("auth")} style={{ padding: "16px 40px", borderRadius: 30, border: "none", background: ORANGE, color: "white", fontSize: 16, fontWeight: 700, cursor: "pointer" }}>
              今すぐ予約する →
            </button>
          </div>
        </div>
        <div style={{ background: GREEN, padding: "10px 20px" }}>
          <div style={{ maxWidth: 640, margin: "0 auto", display: "grid", gridTemplateColumns: "1fr", gap: 8 }}>
            <a href="https://seitai-yurari.com" target="_blank" rel="noopener noreferrer" style={{ background: "rgba(255,255,255,0.1)", borderRadius: 12, padding: "8px 16px", textDecoration: "none" }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: "white", marginBottom: 4 }}>整体院癒楽里　南浦和本院</div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)", marginBottom: 2 }}>〒336-0025　埼玉県さいたま市南区文蔵2-17-6</div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,0.9)", marginBottom: 2 }}>📞 048-762-8333</div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)", marginBottom: 2 }}>⏱ 10:00〜13:30／15:00〜19:30</div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)" }}>定休日：日曜日・月曜日・木曜日</div>
            </a>
            <a href="https://seitai-yurari-kitatoda.com" target="_blank" rel="noopener noreferrer" style={{ background: "rgba(255,255,255,0.1)", borderRadius: 12, padding: "8px 16px", textDecoration: "none" }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: "white", marginBottom: 4 }}>整体院癒楽里　戸田院</div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)", marginBottom: 2 }}>〒335-0021　埼玉県戸田市新曽736-1</div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,0.9)", marginBottom: 2 }}>📞 048-287-3318</div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)", marginBottom: 2 }}>⏱ 10:00〜13:30／15:00〜19:30</div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.8)" }}>定休日：月曜日（日曜日・木曜日は隔週休診）</div>
            </a>
          </div>
        </div>
      </div>
      </>
    );
  }

  // ②はじめにお読みください（/first だけ）。「上記の内容を読み、了承しました」にチェックを入れて「同意して進む」を押すまで先に進めない
  // チェックボックスの見た目はカウンセリングシート（IntakeForm）の同意のページに合わせる
  // 本文は src/app/_lib/terms.js の固定の文字だけで出す（通信に頼らない。変更・キャンセルの締切は7番に含む）
  if (screen === "terms") {
    return (
      <div style={{ minHeight: "100vh", background: CREAM, fontFamily: "'Noto Sans JP', sans-serif" }}>
        <Header showBack={true} />
        <div style={{ maxWidth: 640, margin: "0 auto", padding: "32px 20px 40px" }}>
          <div style={{ textAlign: "center", marginBottom: 24 }}>
            <div style={{ fontSize: 22, fontWeight: 700, color: GREEN, marginBottom: 8 }}>はじめにお読みください</div>
            <div style={{ fontSize: 13, color: "#888" }}>{isSignup ? "ご登録の前に" : "ご予約の前に"}、当院からのお願いをご確認ください。</div>
          </div>
          <div style={{ background: "white", borderRadius: 16, padding: "20px 22px", boxShadow: "0 2px 12px rgba(0,0,0,0.06)", fontSize: 14, color: DARK, lineHeight: 1.85 }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>{TERMS_RULES_TITLE}</div>
            <ol style={{ margin: "0 0 22px", paddingLeft: "1.4em" }}>
              {TERMS_RULES.map((t, i) => <li key={i} style={{ marginBottom: 4 }}>{t}</li>)}
            </ol>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>{TERMS_NOTES_TITLE}</div>
            <ul style={{ margin: 0, paddingLeft: "1.4em" }}>
              {TERMS_NOTES.map((t, i) => <li key={i} style={{ marginBottom: 4 }}>{t}</li>)}
            </ul>
            <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 14, fontWeight: 700, cursor: "pointer" }}>
              <input type="checkbox" checked={termsChecked} onChange={(e) => setTermsChecked(e.target.checked)}
                style={{ width: 24, height: 24, margin: "3px 0 0", flexShrink: 0, accentColor: "#5a9e7a", cursor: "pointer" }} />
              上記の内容を読み、了承しました
            </label>
          </div>
          <button disabled={!termsChecked} onClick={() => {
            if (!termsChecked) return;
            setTermsAgreement({ version: TERMS_VERSION, agreed_at: new Date().toISOString() });
            setScreen(termsNext || "register");
            window.scrollTo(0, 0);
          }} style={{ width: "100%", marginTop: 24, padding: "16px", borderRadius: 14, border: "none", background: GREEN, color: "white", fontSize: 16, fontWeight: 700, cursor: termsChecked ? "pointer" : "default", opacity: termsChecked ? 1 : 0.45 }}>
            同意して進む
          </button>
          {!termsChecked && (
            <div style={{ textAlign: "center", marginTop: 10, fontSize: 14, fontWeight: 700, color: "#888" }}>上のチェックを入れてください</div>
          )}
        </div>
      </div>
    );
  }

  // ── /signup の画面（/src・/first では isSignup が偽なので通らない） ──
  // 共通の見た目
  const signupWrap = (children, maxWidth = 480) => (
    <div style={{ minHeight: "100vh", background: CREAM, fontFamily: "'Noto Sans JP', sans-serif" }}>
      <Header showBack={true} />
      <div style={{ maxWidth, margin: "0 auto", padding: "40px 20px 48px" }}>{children}</div>
    </div>
  );
  const signupTitle = (title, sub) => (
    <div style={{ textAlign: "center", marginBottom: 28 }}>
      <div style={{ fontSize: 22, fontWeight: 700, color: GREEN, marginBottom: 8 }}>{title}</div>
      {sub && <div style={{ fontSize: 13, color: "#888", lineHeight: 1.7 }}>{sub}</div>}
    </div>
  );
  const signupError = (msg) => msg ? (
    <div style={{ background: "#fff0f0", border: "1px solid #ffcccc", borderRadius: 12, padding: "12px 16px", marginBottom: 20, fontSize: 13, color: "#cc4444", whiteSpace: "pre-line" }}>{msg}</div>
  ) : null;
  const signupMainButton = (label, onClick, { color = GREEN, disabled = false } = {}) => (
    <button onClick={onClick} disabled={disabled} style={{ width: "100%", padding: "16px", borderRadius: 14, border: "none", background: disabled ? "#aaa" : color, color: "white", fontSize: 16, fontWeight: 700, cursor: disabled ? "not-allowed" : "pointer" }}>{label}</button>
  );

  // 【画面1】ご登録方法。LINE連携が目的なので「LINEではじめる」を大きく、「メールではじめる」は控えめに
  if (isSignup && screen === "auth") {
    return signupWrap(<>
      {signupTitle("ご登録方法を選んでください", "ご予約の確認やリマインドの受け取り方法です")}
      <button onClick={() => handleAuthSelect("line")} style={{ width: "100%", padding: "22px 20px", borderRadius: 18, border: "none", background: "#06C755", color: "white", cursor: "pointer", boxShadow: "0 4px 16px rgba(6,199,85,0.3)", textAlign: "center" }}>
        <div style={{ fontSize: 20, fontWeight: 700 }}>💚 LINEではじめる</div>
        <div style={{ fontSize: 12, marginTop: 6, opacity: 0.95 }}>確認・リマインドをLINEで受け取れます</div>
      </button>
      <div style={{ textAlign: "center", marginTop: 28 }}>
        <button onClick={() => handleAuthSelect("email")} style={{ border: "none", background: "none", color: "#888", fontSize: 14, textDecoration: "underline", cursor: "pointer", padding: 8 }}>
          LINEを使っていない方は、メールではじめる
        </button>
      </div>
    </>);
  }

  // 【画面2】ご来院は初めてですか。初めて → ②同意 → お客様情報、2回目以降 → 8桁コード
  // LINEで照合できなかった方もここに来る（まだLINE連携していない既存の方もいるため、初めてと決めつけない）
  if (isSignup && screen === "signup_visit") {
    const choice = (label, sub, onClick) => (
      <button onClick={onClick} style={{ width: "100%", padding: "20px", borderRadius: 16, border: "2px solid " + GREEN + "30", background: "white", cursor: "pointer", boxShadow: "0 2px 12px rgba(0,0,0,0.06)", textAlign: "center" }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: GREEN }}>{label}</div>
        {sub && <div style={{ fontSize: 12, color: "#888", marginTop: 4 }}>{sub}</div>}
      </button>
    );
    return signupWrap(<>
      {signupTitle("ご来院は初めてですか？")}
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {choice("初めてです", "お客様情報のご登録に進みます", () => {
          setError("");
          setSignupViaFallback(false);
          if (termsAgreement) setScreen("register");
          else { setTermsNext("register"); setScreen("terms"); }
          window.scrollTo(0, 0);
        })}
        {choice("2回目以降です", "ご本人確認に進みます", () => { setError(""); setScreen("signup_code"); window.scrollTo(0, 0); })}
      </div>
    </>);
  }

  // 【画面4】カウンセリングシート（新規登録の方）。マイページのセッションで開くので受付トークンは不要。
  // ②で同意済みなので、シート側の同意のページは priorConsent で飛ばす
  if (isSignup && screen === "signup_intake") {
    return signupWrap(<>
      {signupTitle("カウンセリングシートのご記入", "ご来院前にご記入いただくと、当日スムーズにご案内できます（約5分）。")}
      <div style={{ boxShadow: "0 2px 12px rgba(0,0,0,0.06)", borderRadius: 16, textAlign: "left" }}>
        <IntakeForm entry="mypage" embedded priorConsent={termsAgreement} onDone={() => { setScreen("complete"); window.scrollTo(0, 0); }} />
      </div>
      <button onClick={() => { setSignupResult(r => ({ ...(r || { kind: "new" }), intakeLater: true })); setScreen("complete"); window.scrollTo(0, 0); }}
        style={{ display: "block", width: "100%", marginTop: 16, padding: "12px", borderRadius: 12, border: "2px solid #e3e3dc", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
        あとで記入する
      </button>
    </>, 640);
  }

  // 【画面5】2回目以降の方：8桁コードで本人確認（マイページと同じ入力欄）
  if (isSignup && screen === "signup_code") {
    // 本人確認は済んだが、LINE連携に失敗した場合
    if (signupLoggedIn && signupLineError) {
      return signupWrap(<>
        {signupTitle("LINE連携ができませんでした")}
        {signupError(signupLineError)}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {signupMainButton(signupBusy ? "確認中..." : "もう一度LINE連携する", signupLinkLine, { color: "#06C755", disabled: signupBusy })}
          <button onClick={goSignupEmail} disabled={signupBusy} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "2px solid " + GREEN, background: "white", color: GREEN, fontSize: 15, fontWeight: 700, cursor: "pointer" }}>
            メールで受け取る
          </button>
        </div>
      </>);
    }
    return signupWrap(<>
      {signupTitle("ご本人確認", "ご登録の携帯番号と誕生日で確認します")}
      {signupError(error)}
      <div style={{ background: "white", borderRadius: 20, padding: 28, boxShadow: "0 4px 20px rgba(0,0,0,0.08)" }}>
        <div style={{ marginBottom: 28 }}>
          <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 8 }}>ログインコード（8桁）</label>
          <div style={{ fontSize: 12, color: "#888", marginBottom: 10, lineHeight: 1.6 }}>
            携帯番号の下4桁 ＋ 誕生日（月日）4桁 = 合計8桁
          </div>
          <input
            type="tel"
            value={signupCode}
            onChange={e => setSignupCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
            onKeyDown={e => e.key === "Enter" && !signupBusy && handleSignupCode()}
            placeholder="12340804"
            inputMode="numeric"
            maxLength={8}
            style={{ width: "100%", padding: "18px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 24, color: DARK, background: "white", boxSizing: "border-box", outline: "none", letterSpacing: "0.2em", textAlign: "center" }}
          />
        </div>
        {signupMainButton(signupBusy ? "確認中..." : "次へ →", handleSignupCode, { disabled: signupBusy })}
      </div>
      {/* 8桁コードを作れない方（誕生日が未登録など）の逃げ道。初めての方と同じ流れ（②同意 → お客様情報）を使う。
          booking-form/register は電話番号の完全一致で既存の方を照合し、登録内容は上書きしない（existed: true → 完了へ） */}
      <div style={{ textAlign: "center", marginTop: 24 }}>
        <button onClick={() => {
          setError("");
          setSignupViaFallback(true);
          if (termsAgreement) setScreen("register");
          else { setTermsNext("register"); setScreen("terms"); }
          window.scrollTo(0, 0);
        }} disabled={signupBusy} style={{ border: "none", background: "none", color: LIGHT_GREEN, fontSize: 13, cursor: "pointer", padding: 8 }}>
          コードが分からない方・誕生日をご登録でない方はこちら →
        </button>
      </div>
    </>);
  }

  // 【画面5】2回目以降の方（メールを選んだ方）：メールアドレスの登録。登録済みのアドレスがあれば初期値にして、変更もできる
  if (isSignup && screen === "signup_email") {
    return signupWrap(<>
      {signupTitle("メールアドレスのご登録", "ご予約の確認やリマインドをお送りするメールアドレスです")}
      {signupError(error)}
      <div style={{ background: "white", borderRadius: 20, padding: 28, boxShadow: "0 4px 20px rgba(0,0,0,0.08)" }}>
        <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 8 }}>メールアドレス</label>
        <input type="email" value={signupEmail} onChange={e => setSignupEmail(e.target.value)} placeholder="example@email.com"
          style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none", marginBottom: 24 }} />
        {signupMainButton(signupBusy ? "保存中..." : "登録する", handleSignupEmail, { disabled: signupBusy })}
      </div>
    </>);
  }

  // 【画面6】完了（/signup）。予約はしていないので、予約の完了画面とは別に出す
  if (isSignup && screen === "complete") {
    const r = signupResult || {};
    const note = r.kind === "line_already" ? "すでにLINE連携がお済みです"
      : r.kind === "existed" ? "すでにご登録いただいておりました"
      : null;
    return signupWrap(<div style={{ textAlign: "center" }}>
      <div style={{ fontSize: 64, marginBottom: 16 }}>🌿</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: GREEN, marginBottom: 12 }}>ご登録ありがとうございます</div>
      {note && <div style={{ fontSize: 14, color: DARK, fontWeight: 700, marginBottom: 12 }}>{note}</div>}
      <div style={{ background: "#f0f8f4", borderRadius: 16, padding: "16px 20px", margin: "20px 0", fontSize: 14, color: GREEN, fontWeight: 700, lineHeight: 1.7 }}>
        {r.lineLinked ? "💚 ご予約の確認やリマインドがLINEに届きます" : "📧 ご予約の確認やリマインドをメールでお送りします"}
      </div>
      {r.intakeLater && (
        <div style={{ background: "#fff8ec", border: "1px solid #f0d58a", borderRadius: 16, padding: "14px 18px", marginBottom: 20, fontSize: 13, color: "#555", lineHeight: 1.8, textAlign: "left" }}>
          カウンセリングシートは、後ほどマイページからご記入いただけます。
        </div>
      )}
      {/* LINEで登録された方には、友だち判定（signupNeedFriend）の結果にかかわらず友だち追加の案内を必ず出す。
          getFriendship() は外部ブラウザでは使えず、友だちの方でも friendFlag が true にならないことがあるため、判定には頼らない。
          すでに友だちの方が押しても公式LINEのトークが開くだけ。まだ友だちでないと分かったとき（signupNeedFriend）だけ強調する */}
      {r.lineLinked && (
        <div style={{ background: signupNeedFriend ? "#fff8ec" : "white", border: signupNeedFriend ? "2px solid #f0d58a" : "1px solid #e3e3dc", borderRadius: 16, padding: "16px 18px", marginBottom: 20, textAlign: "left" }}>
          {signupNeedFriend && (
            <div style={{ fontSize: 14, color: "#b06a00", fontWeight: 700, marginBottom: 8 }}>友だち追加をしないと、LINEにお知らせが届きません。</div>
          )}
          <div style={{ fontSize: 13, color: "#555", lineHeight: 1.8, marginBottom: 12 }}>
            LINEでお知らせを受け取るには、公式LINE「整体院癒楽里～ゆらり～」の友だち追加が必要です。まだの方は下のボタンから追加してください。
          </div>
          <a href={LINE_ADD_FRIEND_URL} style={{ display: "block", width: "100%", padding: "16px", borderRadius: 14, background: "#06C755", color: "white", fontSize: 16, fontWeight: 700, textDecoration: "none", textAlign: "center", boxSizing: "border-box" }}>
            公式LINEを友だち追加する
          </a>
        </div>
      )}
      <div style={{ marginTop: 32 }}>
        <a href="/src" style={{ fontSize: 13, color: LIGHT_GREEN, textDecoration: "none" }}>このままご予約もできます →</a>
      </div>
      {/* 受付で「止まった」と誤解して読み直されないように */}
      <div style={{ marginTop: 28, fontSize: 13, color: "#888" }}>設定は完了しました。この画面は閉じて大丈夫です。</div>
    </div>);
  }

  if (screen === "auth") {
    return (
      <div style={{ minHeight: "100vh", background: CREAM, fontFamily: "'Noto Sans JP', sans-serif" }}>
        <Header showBack={true} />
        <div style={{ maxWidth: 480, margin: "0 auto", padding: "40px 20px" }}>
          <div style={{ textAlign: "center", marginBottom: 32 }}>
            <div style={{ fontSize: 11, color: LIGHT_GREEN, letterSpacing: "0.2em", marginBottom: 8 }}>STEP 0</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: GREEN, marginBottom: 8 }}>ご登録方法を選んでください</div>
            <div style={{ fontSize: 13, color: "#888" }}>予約確認・リマインドの受け取り方法を選んでください</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {[
              { id: "line", icon: "💚", label: "LINEで登録する", desc: "LINEログインで簡単登録。確認・リマインドをLINEで受け取れます。", color: "#06C755" },
              { id: "email", icon: "📧", label: "メールで登録する", desc: "メールアドレスで登録。確認・リマインドをメールで受け取れます。", color: GREEN },
                          ].map(m => (
              <button key={m.id} onClick={() => handleAuthSelect(m.id)} style={{ display: "flex", alignItems: "center", gap: 16, padding: "20px 24px", borderRadius: 16, border: "2px solid " + m.color + "30", background: "white", cursor: "pointer", textAlign: "left", boxShadow: "0 2px 12px rgba(0,0,0,0.06)" }}>
                <div style={{ fontSize: 36, flexShrink: 0 }}>{m.icon}</div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: m.color, marginBottom: 4 }}>{m.label}</div>
                  <div style={{ fontSize: 12, color: "#888", lineHeight: 1.5 }}>{m.desc}</div>
                </div>
                <div style={{ color: "#aaa", fontSize: 18, flexShrink: 0 }}>›</div>
              </button>
            ))}
          </div>
          {isFirst && (
            <div style={{ textAlign: "center", marginTop: 28, fontSize: 13 }}>
              <a href="/mypage" style={{ color: GREEN, fontWeight: 700 }}>2回目以降の方はこちら（マイページ）</a>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (screen === "register") {
    if (existingCustomer && !isSignup) {
      setScreen("booking");
      return null;
    }
    return (
      <div style={{ minHeight: "100vh", background: CREAM, fontFamily: "'Noto Sans JP', sans-serif" }}>
        <Header showBack={true} />
        <div style={{ maxWidth: 640, margin: "0 auto", padding: "24px 16px 100px" }}>
          <div style={{ marginBottom: 24 }}>
            <div style={{ fontSize: 11, color: LIGHT_GREEN, letterSpacing: "0.2em", marginBottom: 4 }}>お客様情報</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: GREEN }}>お客様情報をご入力ください</div>
            <div style={{ fontSize: 12, color: "#888", marginTop: 4 }}>初回のみ入力が必要です。次回からは自動入力されます。</div>
            {/* /signup で8桁コードの代わりにこちらへ来た方（既存の方の可能性が高い）に、登録情報が書き換わらないことを伝える。
                booking-form/register は既存の方の登録内容を上書きしない（照合できない場合は新しい顧客になるので「新しく登録されない」とは言わない） */}
            {isSignup && signupViaFallback && (
              <div style={{ fontSize: 13, color: GREEN, background: "#f0f8f4", borderRadius: 10, padding: "10px 14px", marginTop: 12, lineHeight: 1.7 }}>
                すでにご登録のある方は、お電話番号で照合します。入力された内容で登録情報が上書きされることはありません。
              </div>
            )}
          </div>
          {error && <div style={{ background: "#fff0f0", border: "1px solid #ffcccc", borderRadius: 12, padding: "12px 16px", marginBottom: 16, fontSize: 13, color: "#cc4444", whiteSpace: "pre-line" }}>{error}</div>}
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>お名前 <span style={{ color: ORANGE }}>*</span></label>
              <input type="text" value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} placeholder="山田 花子"
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none" }} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>フリガナ <span style={{ color: ORANGE }}>*</span></label>
              <input type="text" value={profile.kana} onChange={e => setProfile({ ...profile, kana: e.target.value })} placeholder="ヤマダ ハナコ"
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none" }} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>携帯番号 <span style={{ color: ORANGE }}>*</span></label>
              <input type="tel" value={profile.tel} onChange={e => setProfile({ ...profile, tel: e.target.value })} placeholder="090-0000-0000"
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none" }} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>メールアドレス <span style={{ color: ORANGE }}>*</span></label>
              <input type="email" value={profile.email} onChange={e => setProfile({ ...profile, email: e.target.value })} placeholder="example@email.com"
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none" }} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>郵便番号 <span style={{ color: ORANGE }}>*</span></label>
              <input type="text" value={profile.zipcode} maxLength={7} placeholder="1234567（ハイフンなし）"
                onChange={async (e) => {
                  const zip = e.target.value.replace(/[^0-9]/g, "");
                  setProfile({ ...profile, zipcode: zip });
                  if (zip.length === 7) {
                    const res = await fetch("https://zipcloud.ibsnet.co.jp/api/search?zipcode=" + zip);
                    const data = await res.json();
                    if (data.results) {
                      const r = data.results[0];
                      setProfile(p => ({ ...p, zipcode: zip, address: r.address1 + r.address2 + r.address3 }));
                    }
                  }
                }}
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none" }} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>住所 <span style={{ color: ORANGE }}>*</span></label>
              <input type="text" value={profile.address} onChange={e => setProfile({ ...profile, address: e.target.value })} placeholder="自動入力されます（番地・部屋番号を追加してください）"
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 15, color: DARK, background: "white", boxSizing: "border-box", outline: "none" }} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>生年月日 <span style={{ color: ORANGE }}>*</span></label>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input ref={yearRef} inputMode="numeric" maxLength={4} placeholder="1990" value={profile.birthYear}
                  onChange={e => {
                    const y = e.target.value.replace(/\D/g, "").slice(0, 4);
                    setProfile({ ...profile, birthYear: y, birthday: updateBirthday(y, profile.birthMonth, profile.birthDay) });
                    if (y.length === 4) monthRef.current?.focus();
                  }}
                  style={{ flex: 2, minWidth: 0, padding: "12px 8px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: DARK, background: "white", textAlign: "center", boxSizing: "border-box", outline: "none" }} />
                <span style={{ fontSize: 13, color: "#888", flexShrink: 0 }}>年</span>
                <input ref={monthRef} inputMode="numeric" maxLength={2} placeholder="04" value={profile.birthMonth}
                  onChange={e => {
                    const m = e.target.value.replace(/\D/g, "").slice(0, 2);
                    setProfile({ ...profile, birthMonth: m, birthday: updateBirthday(profile.birthYear, m, profile.birthDay) });
                    if (m.length === 2) dayRef.current?.focus();
                  }}
                  style={{ flex: 1, minWidth: 0, padding: "12px 8px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: DARK, background: "white", textAlign: "center", boxSizing: "border-box", outline: "none" }} />
                <span style={{ fontSize: 13, color: "#888", flexShrink: 0 }}>月</span>
                <input ref={dayRef} inputMode="numeric" maxLength={2} placeholder="01" value={profile.birthDay}
                  onChange={e => {
                    const d = e.target.value.replace(/\D/g, "").slice(0, 2);
                    setProfile({ ...profile, birthDay: d, birthday: updateBirthday(profile.birthYear, profile.birthMonth, d) });
                  }}
                  style={{ flex: 1, minWidth: 0, padding: "12px 8px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: DARK, background: "white", textAlign: "center", boxSizing: "border-box", outline: "none" }} />
                <span style={{ fontSize: 13, color: "#888", flexShrink: 0 }}>日</span>
              </div>
            </div>
            {/* ご来院歴・お悩みは予約のための欄。/signup（予約しない・来院歴は前の画面で答えた）では出さない */}
            {!isSignup && <>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>ご来院歴</label>
              <div style={{ display: "flex", gap: 10 }}>
                {["初めて","2回目以降"].map(v => (
                  <div key={v} onClick={() => setProfile({ ...profile, firstVisit: v })} style={{ flex: 1, padding: "12px", borderRadius: 12, border: "2px solid " + (profile.firstVisit === v ? GREEN : "#e8ddd0"), background: profile.firstVisit === v ? GREEN + "10" : "white", textAlign: "center", cursor: "pointer", fontSize: 14, fontWeight: 700, color: profile.firstVisit === v ? GREEN : "#aaa" }}>{v}</div>
                ))}
              </div>
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: GREEN, display: "block", marginBottom: 6 }}>お悩み・ご要望（任意）</label>
              <textarea value={profile.notes} onChange={e => setProfile({ ...profile, notes: e.target.value })} placeholder="肩こりがひどく、特に右肩が気になります..." rows={3}
                style={{ width: "100%", padding: "12px 16px", borderRadius: 12, border: "2px solid #e8ddd0", fontSize: 14, color: DARK, background: "white", boxSizing: "border-box", outline: "none", resize: "none", fontFamily: "inherit" }} />
            </div>
            </>}
          </div>
        </div>
        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "rgba(255,255,255,0.95)", backdropFilter: "blur(12px)", borderTop: "3px solid " + GREEN + "20", padding: "12px 16px", paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}>
          <div style={{ maxWidth: 640, margin: "0 auto" }}>
            {isSignup ? (
              <button onClick={async () => {
                if (signupBusy) return; // 二度押しで登録を二重に送らない（/signup のときだけ）
                setSignupBusy(true);
                try { await handleRegisterSubmit(); } finally { setSignupBusy(false); }
              }} disabled={signupBusy} style={{ width: "100%", padding: "16px", borderRadius: 14, border: "none", background: signupBusy ? "#aaa" : GREEN, color: "white", fontSize: 16, fontWeight: 700, cursor: signupBusy ? "not-allowed" : "pointer" }}>
                {signupBusy ? "登録中..." : "登録する"}
              </button>
            ) : isFirst ? (
              // /first：選んだメニューと日時はそのまま。戻るとスタッフ・日時の画面に、選んだ日時を残したまま戻る
              <div style={{ display: "flex", gap: 12 }}>
                <button onClick={() => { if (firstRegisterBusy) return; setError(""); setScreen("booking"); window.scrollTo(0, 0); }} disabled={firstRegisterBusy}
                  style={{ flex: 1, padding: "16px", borderRadius: 14, border: "2px solid " + GREEN + "40", background: "white", color: GREEN, fontSize: 15, fontWeight: 700, cursor: firstRegisterBusy ? "not-allowed" : "pointer" }}>
                  ← 戻る
                </button>
                <button onClick={async () => {
                  if (firstRegisterBusy) return;
                  setFirstRegisterBusy(true);
                  try { await handleRegisterSubmit(); } finally { setFirstRegisterBusy(false); }
                }} disabled={firstRegisterBusy} style={{ flex: 2, padding: "16px", borderRadius: 14, border: "none", background: firstRegisterBusy ? "#aaa" : GREEN, color: "white", fontSize: 16, fontWeight: 700, cursor: firstRegisterBusy ? "not-allowed" : "pointer" }}>
                  {firstRegisterBusy ? "確認中..." : "次へ → 予約内容の確認"}
                </button>
              </div>
            ) : (
            <button onClick={handleRegisterSubmit} style={{ width: "100%", padding: "16px", borderRadius: 14, border: "none", background: GREEN, color: "white", fontSize: 16, fontWeight: 700, cursor: "pointer" }}>
              次へ → 予約内容を選ぶ
            </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (screen === "complete") {
    // LINE連携済みの方は通知がLINEに届くため、ホーム画面追加・プッシュ通知の案内は出さない（通知の二重化を防ぐ）
    const isLineLinked = !!(existingCustomer?.line_user_id || existingCustomer?.has_line || authLineUserId
      || (typeof localStorage !== "undefined" && localStorage.getItem('yurari_line_user_id')));
    return (
      <div style={{ minHeight: "100vh", background: CREAM, fontFamily: "'Noto Sans JP', sans-serif" }}>
        <Header showBack={true} />
        <div style={{ maxWidth: 640, margin: "0 auto", padding: "40px 20px", textAlign: "center" }}>
          <div style={{ fontSize: 64, marginBottom: 16 }}>🌿</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: GREEN, marginBottom: 8 }}>{changeBookingId ? "予約を変更しました！" : "ご予約が完了しました！"}</div>
          <div style={{ fontSize: 14, color: "#888", marginBottom: 32 }}>ありがとうございます</div>
          <div style={{ background: "white", borderRadius: 20, padding: "24px", marginBottom: 24, boxShadow: "0 4px 20px rgba(0,0,0,0.08)", border: "2px solid " + LIGHT_GREEN }}>
            <div style={{ fontSize: 11, color: LIGHT_GREEN, marginBottom: 4 }}>予約番号</div>
            <div style={{ fontSize: 28, fontWeight: 700, color: GREEN, letterSpacing: "0.1em" }}>{bookingNum}</div>
          </div>
          <div style={{ background: "white", borderRadius: 16, padding: "20px 24px", marginBottom: 28, textAlign: "left", boxShadow: "0 2px 12px rgba(0,0,0,0.06)" }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: GREEN, marginBottom: 12 }}>ご予約詳細</div>
            {[
              { label: "店舗", value: "癒楽里 " + (store ? store.name : "") },
              { label: "コース", value: course ? course.name : "" },
              { label: "担当", value: staff ? staff.name : "" },
              { label: "日時", value: date && time ? (date.getMonth()+1) + "月" + date.getDate() + "日（" + DAYS_JP[date.getDay()] + "） " + time + "〜" : "" },
            ].map((row, i) => (
              <div key={i} style={{ display: "flex", padding: "8px 0", borderBottom: i < 3 ? "1px solid #f0ebe4" : "none" }}>
                <div style={{ fontSize: 12, color: "#888", width: 60, flexShrink: 0 }}>{row.label}</div>
                <div style={{ fontSize: 13, color: DARK, fontWeight: 600 }}>{row.value}</div>
              </div>
            ))}
          </div>
          {/* 初めての方（記入が必要な方）だけ、予約内容の下にカウンセリングシートを開いた状態で出す */}
          {intakeToken && (intakeView === "form" || intakeView === "done") && (
            <div style={{ marginBottom: 28, textAlign: "left" }}>
              {intakeView === "form" && <div style={{ background: "#fff8ec", border: "1px solid #f0d58a", borderRadius: 16, padding: "14px 18px", marginBottom: 12, fontSize: 13, color: "#555", lineHeight: 1.8 }}>
                <div style={{ fontWeight: 700, color: GREEN, fontSize: 14 }}>初めてご来院の方へ</div>
                このままカウンセリングシートをご記入いただくと、当日スムーズにご案内できます（約5分）。
                <button onClick={() => setIntakeView("later")} style={{ display: "block", width: "100%", marginTop: 10, padding: "10px", borderRadius: 12, border: "2px solid #e3e3dc", background: "white", color: "#888", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>あとで記入する</button>
              </div>}
              <div style={{ boxShadow: "0 2px 12px rgba(0,0,0,0.06)", borderRadius: 16 }}>
                <IntakeForm entry="token" k={intakeToken} embedded priorConsent={termsAgreement} onExpired={() => setIntakeView("expired")} onDone={() => setIntakeView("done")} />
              </div>
            </div>
          )}
          {intakeToken && (intakeView === "later" || intakeView === "expired") && (
            <div style={{ background: "#fff8ec", border: "1px solid #f0d58a", borderRadius: 16, padding: "14px 18px", marginBottom: 28, textAlign: "left", fontSize: 13, color: "#555", lineHeight: 1.8 }}>
              {intakeView === "expired"
                ? "カウンセリングシートは、ご予約確定のメッセージからご記入いただけます。"
                : "カウンセリングシートは、ご予約確定のメッセージからいつでもご記入いただけます。"}
            </div>
          )}
          <div style={{ fontSize: 12, color: "#aaa", marginBottom: 24, lineHeight: 1.8 }}>
            当日は予約時間の5分前にお越しください。<br/>
            {formatDeadlineTime(cancelDeadlineTime) ? (
              <>
                マイページからの変更・キャンセルは前日{formatDeadlineTime(cancelDeadlineTime)}まで承ります。<br/>
                当日の変更・キャンセルは、お電話でご連絡ください。<br/>
                {storeTel(store?.id).name} <a href={"tel:" + storeTel(store?.id).tel} style={{ color: GREEN }}>{storeTel(store?.id).label}</a>
              </>
            ) : (
              <>変更・キャンセルはマイページから承ります。</>
            )}
          </div>
          <a href="/mypage" style={{ display: "block", width: "100%", padding: "14px", borderRadius: 14, background: GREEN, color: "white", fontSize: 15, fontWeight: 700, textDecoration: "none", textAlign: "center", marginBottom: 12, boxSizing: "border-box" }}>マイページで予約を確認する</a>
          <button onClick={resetForNextBooking} style={{ width: "100%", padding: "14px", borderRadius: 14, border: "2px solid " + GREEN, background: "white", color: GREEN, fontSize: 15, fontWeight: 700, cursor: "pointer", marginBottom: 20 }}>別の予約をする</button>
          {isLineLinked && (
            <div style={{ background: "#f0f8f4", borderRadius: 16, padding: "16px 20px", marginBottom: 16, textAlign: "left", fontSize: 13, color: GREEN, fontWeight: 700, lineHeight: 1.7 }}>
              💚 予約の確認やお知らせはLINEに届きます
            </div>
          )}
          {!isLineLinked && !pushGranted && (
            <div style={{ background: "linear-gradient(135deg, #e8f5ee, #d4eddf)", borderRadius: 16, padding: "20px", marginBottom: 16, textAlign: "left", border: "1px solid " + LIGHT_GREEN }}>
              {pushStatus === "done" ? (
                <div style={{ fontSize: 14, fontWeight: 700, color: GREEN, textAlign: "center" }}>✅ 通知を設定しました</div>
              ) : (
                <>
                  <div style={{ fontSize: 14, fontWeight: 700, color: GREEN, marginBottom: 6 }}>🔔 予約リマインドを受け取りますか？</div>
                  <div style={{ fontSize: 12, color: "#555", marginBottom: 14, lineHeight: 1.7 }}>前日・当日にLINEまたはプッシュ通知でお知らせします</div>
                  <button onClick={handleRequestPush} disabled={pushStatus === "loading"} style={{ width: "100%", padding: "12px", borderRadius: 12, border: "none", background: pushStatus === "loading" ? "#aaa" : GREEN, color: "white", fontSize: 14, fontWeight: 700, cursor: pushStatus === "loading" ? "not-allowed" : "pointer" }}>
                    {pushStatus === "loading" ? "設定中..." : "通知を受け取る"}
                  </button>
                  {!isStandalone && (
                    <div style={{ fontSize: 11, color: "#888", marginTop: 10, textAlign: "center" }}>📱 iPhoneの方はホーム画面に追加後に有効になります</div>
                  )}
                </>
              )}
            </div>
          )}
          {!isLineLinked && <HomeScreenGuide />}
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: CREAM, fontFamily: "'Noto Sans JP', sans-serif" }}>
      <Header showBack={true} />
      <div style={{ maxWidth: 640, margin: "0 auto", padding: "0 16px 100px" }}>
        <div style={{ padding: "20px 0 8px" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            {bookingSteps.map((s, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", flex: i < bookingSteps.length - 1 ? 1 : "none" }}>
                <div style={{ width: 28, height: 28, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, flexShrink: 0, background: i < step ? GREEN : i === step ? ORANGE : "#e0d5c8", color: i <= step ? "white" : "#999" }}>{i < step ? "✓" : i+1}</div>
                {i < bookingSteps.length - 1 && <div style={{ flex: 1, height: 2, background: i < step ? GREEN : "#e0d5c8", margin: "0 2px" }} />}
              </div>
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, fontSize: 9 }}>
            {bookingSteps.map((s, i) => <span key={i} style={{ color: i === step ? ORANGE : "#aaa", fontWeight: i === step ? 700 : 400 }}>{s}</span>)}
          </div>
        </div>

        {step === 0 && (
          <div style={{ paddingTop: 24 }}>
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 11, color: LIGHT_GREEN, letterSpacing: "0.2em", marginBottom: 4 }}>STEP 1</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: GREEN }}>店舗を選んでください</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {STORES.map(s => (
                <div key={s.id} onClick={() => setStore(s)} style={{ background: store && store.id === s.id ? GREEN + "15" : "white", border: "2px solid " + (store && store.id === s.id ? GREEN : "#e8ddd0"), borderRadius: 16, padding: "20px 24px", cursor: "pointer", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <img src={LOGO_URL} alt="ロゴ" style={{ height: 36, width: "auto" }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 18, fontWeight: 700, color: GREEN }}>癒楽里 {s.name}</div>
                      <div style={{ fontSize: 12, color: "#888", marginTop: 2 }}>{s.address}</div>
                      <div style={{ fontSize: 12, color: LIGHT_GREEN, marginTop: 2 }}>📞 {s.tel}</div>
                      <div style={{ fontSize: 11, color: "#aaa", marginTop: 4 }}>🕐 {s.hours}</div>
                    </div>
                    {store && store.id === s.id && <div style={{ color: GREEN, fontSize: 24 }}>✓</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {step === 1 && (
          <div style={{ paddingTop: 24 }}>
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 11, color: LIGHT_GREEN, letterSpacing: "0.2em", marginBottom: 4 }}>STEP 2</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: GREEN }}>コースを選んでください</div>
            </div>
            {!courseCategory ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {["整体", "エステ"].map(cat => (
                  <div key={cat} onClick={() => setCourseCategory(cat)} style={{ background: "white", border: "2px solid #e8ddd0", borderRadius: 16, padding: "28px 20px", cursor: "pointer", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", textAlign: "center" }}>
                    <div style={{ fontSize: 20, fontWeight: 700, color: GREEN }}>{cat}</div>
                    <div style={{ fontSize: 12, color: "#aaa", marginTop: 6 }}>タップして選ぶ</div>
                  </div>
                ))}
              </div>
            ) : !courseVisitType ? (
              <div>
                <button onClick={() => { setCourseCategory(null); setCourse(null); }} style={{ marginBottom: 16, padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 13, cursor: "pointer" }}>← 戻る</button>
                <div style={{ fontSize: 16, fontWeight: 700, color: GREEN, marginBottom: 16 }}>{courseCategory}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {["初回の方", "2回目以降の方"].map(vt => (
                    <div key={vt} onClick={() => setCourseVisitType(vt)} style={{ background: "white", border: "2px solid #e8ddd0", borderRadius: 16, padding: "28px 20px", cursor: "pointer", boxShadow: "0 2px 8px rgba(0,0,0,0.06)", textAlign: "center" }}>
                      <div style={{ fontSize: 18, fontWeight: 700, color: GREEN }}>{vt}</div>
                      <div style={{ fontSize: 12, color: "#aaa", marginTop: 6 }}>タップして選ぶ</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div>
                <button onClick={() => { setCourseVisitType(null); setCourse(null); }} style={{ marginBottom: 16, padding: "6px 14px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 13, cursor: "pointer" }}>← 戻る</button>
                <div style={{ fontSize: 14, fontWeight: 700, color: GREEN, marginBottom: 16 }}>{courseCategory} / {courseVisitType}</div>
                {courses.length === 0 ? (
                  <div style={{ textAlign: "center", padding: 40, color: "#aaa" }}>読み込み中...</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {courses.filter(c => {
                      const catMatch = (c.category || "整体") === courseCategory;
                      const visitMatch = courseVisitType === "初回の方" ? c.is_first_only === true : c.is_first_only !== true;
                      return catMatch && visitMatch;
                    }).map(c => {
                      const view = ownerPriceViewOf(c, priceKind);
                      return (
                      <div key={c.id} onClick={() => setCourse(c)} style={{ background: course && course.id === c.id ? GREEN + "15" : "white", border: "2px solid " + (course && course.id === c.id ? GREEN : "#e8ddd0"), borderRadius: 16, padding: "18px 20px", cursor: "pointer", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 15, fontWeight: 700, color: GREEN, marginBottom: 4 }}>{c.name}</div>
                            <div style={{ fontSize: 12, color: "#888" }}>{c.description}</div>
                          </div>
                          <div style={{ textAlign: "right", marginLeft: 12 }}>
                            {!view && <div style={{ fontSize: 18, fontWeight: 700, color: ORANGE }}>{"¥" + (c.price ? c.price.toLocaleString() : "0")}</div>}
                            <div style={{ fontSize: 11, color: "#aaa", whiteSpace: view ? "nowrap" : undefined }}>{c.duration}</div>
                          </div>
                        </div>
                        {view && (
                          <div style={{ marginTop: 8 }}>
                            <div style={{ fontSize: 15, fontWeight: 700, color: ORANGE, lineHeight: 1.5 }}>
                              {view.price && <><span style={{ whiteSpace: "nowrap" }}>院長 {view.price.toLocaleString()}円</span>{" ／ "}</>}<span style={{ whiteSpace: "nowrap" }}>スタッフ {(c.price || 0).toLocaleString()}円</span>
                            </div>
                            {view.unknown && <div style={{ fontSize: 11, color: "#888", marginTop: 2, lineHeight: 1.5 }}>{OWNER_PRICE_VARIES}<br />LINE連携でお客様の料金が表示されます</div>}
                            {view.price && c.is_first_only === true && repeatOwnerPrice && <div style={{ fontSize: 11, color: "#888", marginTop: 2, lineHeight: 1.5 }}>※院長をご指名の場合、2回目以降も{repeatOwnerPrice.toLocaleString()}円です</div>}
                          </div>
                        )}
                      </div>
                      );
                    })}
                    {courses.filter(c => {
                      const catMatch = (c.category || "整体") === courseCategory;
                      const visitMatch = courseVisitType === "初回の方" ? c.is_first_only === true : c.is_first_only !== true;
                      return catMatch && visitMatch;
                    }).length === 0 && (
                      <div style={{ textAlign: "center", padding: 40, color: "#aaa", background: "white", borderRadius: 16 }}>
                        該当するコースがありません。<br/>管理画面でコースのカテゴリーを設定してください。
                      </div>
                    )}
                  </div>
                )}
                {/* エステ追加ボタン（整体選択時のみ） */}
                {course && courseCategory === "整体" && !showAddEsthe && (
                  <button onClick={() => setShowAddEsthe(true)} style={{ marginTop: 16, width: "100%", padding: "14px", borderRadius: 14, border: "2px dashed " + LIGHT_GREEN, background: "#f0faf5", color: GREEN, fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
                    ＋ エステも追加する（連続予約）
                  </button>
                )}
                {showAddEsthe && (
                  <div style={{ marginTop: 16, background: "#f0faf5", borderRadius: 16, padding: 16, border: "2px solid " + LIGHT_GREEN }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: GREEN }}>連続予約 ― エステ</div>
                      <button onClick={() => { setShowAddEsthe(false); setCourse2(null); setCourseVisitType2(null); }}
                        style={{ padding: "4px 10px", borderRadius: 8, border: "none", background: "#e0e0e0", color: "#888", fontSize: 12, cursor: "pointer" }}>✕ 取消</button>
                    </div>
                    {!courseVisitType2 ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {["初回の方", "2回目以降の方"].map(vt => (
                          <div key={vt} onClick={() => setCourseVisitType2(vt)} style={{ background: "white", border: "2px solid #e8ddd0", borderRadius: 12, padding: "16px", cursor: "pointer", textAlign: "center" }}>
                            <div style={{ fontSize: 15, fontWeight: 700, color: GREEN }}>{vt}</div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div>
                        <button onClick={() => { setCourseVisitType2(null); setCourse2(null); }} style={{ marginBottom: 10, padding: "4px 12px", borderRadius: 8, border: "2px solid #e8ddd0", background: "white", color: "#888", fontSize: 12, cursor: "pointer" }}>← 戻る</button>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          {courses.filter(c => (c.category || "整体") === "エステ" && (courseVisitType2 === "初回の方" ? c.is_first_only === true : c.is_first_only !== true)).map(c => (
                            <div key={c.id} onClick={() => setCourse2(c)} style={{ background: course2?.id === c.id ? GREEN + "15" : "white", border: "2px solid " + (course2?.id === c.id ? GREEN : "#e8ddd0"), borderRadius: 12, padding: "14px 16px", cursor: "pointer" }}>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                                <div style={{ flex: 1 }}>
                                  <div style={{ fontSize: 14, fontWeight: 700, color: GREEN }}>{c.name}</div>
                                  <div style={{ fontSize: 12, color: "#888" }}>{c.description}</div>
                                </div>
                                <div style={{ textAlign: "right", marginLeft: 12 }}>
                                  <div style={{ fontSize: 16, fontWeight: 700, color: ORANGE }}>{"¥" + (c.price ? c.price.toLocaleString() : "0")}</div>
                                  <div style={{ fontSize: 11, color: "#aaa" }}>{c.duration}</div>
                                </div>
                              </div>
                            </div>
                          ))}
                          {courses.filter(c => (c.category || "整体") === "エステ" && (courseVisitType2 === "初回の方" ? c.is_first_only === true : c.is_first_only !== true)).length === 0 && (
                            <div style={{ textAlign: "center", padding: 20, color: "#aaa", background: "white", borderRadius: 12 }}>エステのコースがありません</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div style={{ paddingTop: 24 }}>
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 11, color: LIGHT_GREEN, letterSpacing: "0.2em", marginBottom: 4 }}>STEP 3</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: GREEN }}>スタッフ・日時を選んでください</div>
            </div>

            {/* 担当スタッフ選択（メニューを担当できるスタッフだけ。連続予約は2件目の担当も選ぶ） */}
            {[
              { key: "1", label: course2 ? "担当スタッフ（" + course.name + "）" : "担当スタッフ", list: staffForCourse, selected: staff, select: setStaff },
              ...(course2 ? [{ key: "2", label: "担当スタッフ（" + course2.name + "）", list: staffForCourse2, selected: staff2, select: setStaff2 }] : []),
            ].map(g => (
              <div key={g.key} style={{ marginBottom: 28 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: GREEN, marginBottom: 12, paddingBottom: 6, borderBottom: "2px solid " + GREEN + "20" }}>{g.label}</div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {g.list.map(s => (
                    <div key={s.id} onClick={() => { g.select(s); setDate(null); setTime(null); }} style={{ background: g.selected && g.selected.id === s.id ? GREEN + "15" : "white", border: "2px solid " + (g.selected && g.selected.id === s.id ? GREEN : "#e8ddd0"), borderRadius: 12, padding: "12px 16px", cursor: "pointer", textAlign: "center", minWidth: 90 }}>
                      <div style={{ fontSize: 28 }}>👤</div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: GREEN, marginTop: 4 }}>{s.name}</div>
                      <div style={{ fontSize: 10, color: "#888" }}>{s.title}</div>
                    </div>
                  ))}
                  {g.list.length === 0 && staffList.length > 0 && (
                    <div style={{ fontSize: 13, color: "#888", padding: "8px 0" }}>こちらのメニューを担当できるスタッフがいません。お手数ですが店舗までお問い合わせください。</div>
                  )}
                </div>
              </div>
            ))}

            {/* 日付選択カレンダー */}
            {staff && (!course2 || staff2) && (
              <div style={{ marginBottom: 24 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: GREEN, marginBottom: 12, paddingBottom: 6, borderBottom: "2px solid " + GREEN + "20" }}>ご希望日</div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                  <button onClick={() => {
                    const now = new Date();
                    if (calendarMonth.getFullYear() > now.getFullYear() || calendarMonth.getMonth() > now.getMonth()) {
                      setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1));
                    }
                  }}
                    style={{ border: "none", background: "none", fontSize: 22, cursor: "pointer", color: GREEN, padding: "4px 8px" }}>‹</button>
                  <div style={{ fontSize: 16, fontWeight: 700, color: GREEN }}>{calendarMonth.getFullYear()}年{calendarMonth.getMonth() + 1}月</div>
                  <button onClick={() => {
                    const maxMonth = new Date();
                    maxMonth.setMonth(maxMonth.getMonth() + 2);
                    if (calendarMonth < new Date(maxMonth.getFullYear(), maxMonth.getMonth(), 1)) {
                      setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1));
                    }
                  }} style={{ border: "none", background: "none", fontSize: 22, cursor: "pointer", color: GREEN, padding: "4px 8px" }}>›</button>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginBottom: 8 }}>
                  {["日","月","火","水","木","金","土"].map(d => (
                    <div key={d} style={{ textAlign: "center", fontSize: 11, color: "#aaa", padding: "4px 0" }}>{d}</div>
                  ))}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 }}>
                  {(() => {
                    const year = calendarMonth.getFullYear();
                    const month = calendarMonth.getMonth();
                    const firstDay = new Date(year, month, 1).getDay();
                    const daysInMonth = new Date(year, month + 1, 0).getDate();
                    const today = new Date();
                    today.setHours(0,0,0,0);
                    const maxDate = new Date();
                    maxDate.setMonth(maxDate.getMonth() + 2);
                    maxDate.setHours(0,0,0,0);
                    const cells = [];
                    for (let i = 0; i < firstDay; i++) cells.push(null);
                    for (let i = 1; i <= daysInMonth; i++) {
                      cells.push(new Date(year, month, i));
                    }
                    return cells.map((d, i) => {
                      if (!d) return <div key={i} />;
                      const dateStr = formatDate(d);
                      const isPast = d < today;
                      const isFuture = d > maxDate;
                      const isSelected = date && d.toDateString() === date.toDateString();
                      const dayIdx = d.getDay();
                      const isOff = staffShiftDates[dateStr] !== "on";
                      const disabled = isPast || isFuture || isOff;
                      return (
                        <div key={i} onClick={() => { if (!disabled) { setDate(d); setTime(null); if (store) { fetchStoreSettings(store.id); fetchBookedSlots(staff.id, store.id, dateStr); if (course2 && staff2) { setBookedSlots2([]); fetchBookedSlots(staff2.id, store.id, dateStr, setBookedSlots2); } } } }}
                          style={{ textAlign: "center", padding: "8px 4px", borderRadius: 8, cursor: disabled ? "not-allowed" : "pointer", background: isSelected ? GREEN : "white", color: isSelected ? "white" : disabled ? "#ccc" : dayIdx === 0 ? "#e07070" : dayIdx === 6 ? "#7090e0" : DARK, fontWeight: isSelected ? 700 : 400, fontSize: 13, border: isSelected ? "2px solid " + GREEN : "2px solid transparent", opacity: disabled ? 0.4 : 1 }}>
                          {d.getDate()}
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )}

            {/* 時間選択 */}
            {staff && date && (
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: GREEN, marginBottom: 12, paddingBottom: 6, borderBottom: "2px solid " + GREEN + "20" }}>ご希望時間</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {TIME_SLOTS.map(t => {
                    const isSelected = time === t;
                    const durationMin = course ? parseInt((course.duration || "30分").replace(/[^0-9]/g, "")) || 30 : 30;
                    const slotsNeeded = durationMin / 30;
                    const startIdx = TIME_SLOTS.indexOf(t);
                    const hasEnoughSlots = Array.from({ length: slotsNeeded }, (_, i) => TIME_SLOTS[startIdx + i])
                      .every(slot => slot && !bookedSlots.includes(slot) && !isSlotDisabled(slot));
                    // 連続予約：2件目（1件目の終了後）の時間帯が2件目の担当で空いているか
                    const slotsNeeded2 = course2 ? (parseInt((course2.duration || "30分").replace(/[^0-9]/g, "")) || 30) / 30 : 0;
                    const secondFree = Array.from({ length: slotsNeeded2 }, (_, i) => TIME_SLOTS[startIdx + Math.ceil(slotsNeeded) + i])
                      .every(slot => !slot || !bookedSlots2.includes(slot));
                    // 開始時刻が担当のシフトの受付時間内か（連続予約は2件目の開始時刻が2件目の担当の受付時間内か）
                    const inShift = isOnShiftAt(staff.id, t)
                      && (!course2 || !staff2 || isOnShiftAt(staff2.id, addMinutesToTime(t, durationMin)));
                    const disabled = !inShift || isSlotDisabled(t) || bookedSlots.includes(t) || !hasEnoughSlots || !secondFree;
                    return (
                      <div key={t} onClick={() => !disabled && setTime(t)} style={{ background: isSelected ? GREEN : disabled ? "#f0f0f0" : "white", border: "2px solid " + (isSelected ? GREEN : disabled ? "#ddd" : "#e8ddd0"), borderRadius: 10, padding: "8px 14px", cursor: disabled ? "not-allowed" : "pointer", fontSize: 13, fontWeight: 600, color: isSelected ? "white" : disabled ? "#bbb" : DARK }}>
                        {t}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {step === 3 && (
          <div style={{ paddingTop: 24 }}>
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 11, color: LIGHT_GREEN, letterSpacing: "0.2em", marginBottom: 4 }}>STEP 4</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: GREEN }}>ご予約内容を確認してください</div>
            </div>
            <div style={{ background: "white", borderRadius: 16, padding: "20px 24px", border: "2px solid " + GREEN + "20", marginBottom: 20, boxShadow: "0 4px 20px rgba(0,0,0,0.06)" }}>
              {[
                { label: "店舗", value: "癒楽里 " + (store ? store.name : "") },
                { label: "コース①", value: course ? course.name + "（" + course.duration + " / " + confirmPriceText(course, staff, priceKind) + "）" : "" },
                ...(course2 ? [{ label: "コース②", value: course2.name + "（" + course2.duration + " / " + confirmPriceText(course2, staff2, priceKind) + "）" }] : []),
                { label: course2 ? "担当①" : "担当", value: staff ? staff.name : "" },
                ...(course2 ? [{ label: "担当②", value: staff2 ? staff2.name : "" }] : []),
                { label: "日時", value: date && time ? date.getFullYear() + "年" + (date.getMonth()+1) + "月" + date.getDate() + "日（" + DAYS_JP[date.getDay()] + "） " + time + "〜" + (course2 && course ? " → " + addMinutesToTime(time, parseInt((course.duration||"30分").replace(/[^0-9]/g,""))||30) + "〜（連続）" : "") : "" },
                { label: "お名前", value: profile.name },
                { label: "電話番号", value: profile.tel },
                { label: "通知方法", value: notificationMethod === "line" ? "LINE" : notificationMethod === "email" ? "メール" : "SMS" },
                profile.notes ? { label: "ご要望", value: profile.notes } : null,
              ].filter(Boolean).map((row, i) => (
                <div key={i} style={{ display: "flex", padding: "10px 0", borderBottom: "1px solid #f0ebe4" }}>
                  <div style={{ fontSize: 12, color: "#888", fontWeight: 700, width: 80, flexShrink: 0 }}>{row.label}</div>
                  <div style={{ fontSize: 13, color: DARK, flex: 1 }}>{row.value}</div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 12, color: "#aaa", marginBottom: 20, lineHeight: 1.7, padding: "12px 16px", background: "white", borderRadius: 12 }}>
              {/* 締切時刻は store_settings.cancel_deadline_time から（完了画面と同じ）。読めなければ時刻は出さない */}
              {formatDeadlineTime(cancelDeadlineTime) ? (
                <>
                  キャンセル・変更は前日{formatDeadlineTime(cancelDeadlineTime)}まで承ります。<br/>
                  当日の変更・キャンセルは、お電話でご連絡ください。
                </>
              ) : (
                <>キャンセル・変更はマイページから承ります。</>
              )}
            </div>
            {error && <div style={{ background: "#fff0f0", border: "1px solid #ffcccc", borderRadius: 12, padding: "12px 16px", marginBottom: 16, fontSize: 13, color: "#cc4444", whiteSpace: "pre-line" }}>{error}</div>}
            {/* 確定の直前に枠が埋まったとき：近い空き時刻を出し、押すと時刻だけ差し替えてこの確認画面のまま（店舗・メニュー・担当・お客様情報はそのまま） */}
            {slotAlternatives.length > 0 && !loading && (
              <div style={{ background: "white", border: "2px solid " + LIGHT_GREEN, borderRadius: 12, padding: "14px 16px", marginBottom: 16 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: GREEN, marginBottom: 10 }}>この時間はいかがですか</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {slotAlternatives.map((t) => (
                    <button key={t} onClick={() => { setTime(t); setError(""); setSlotAlternatives([]); }}
                      style={{ padding: "10px 18px", borderRadius: 10, border: "2px solid " + GREEN, background: "white", color: GREEN, fontSize: 15, fontWeight: 700, cursor: "pointer" }}>
                      {t}〜
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: "#888", marginTop: 8 }}>押すと時間だけ変わります。内容をご確認のうえ、もう一度「確定する」を押してください。</div>
              </div>
            )}
            <button onClick={handleSubmit} disabled={loading} style={{ width: "100%", padding: "18px", borderRadius: 14, border: "none", cursor: loading ? "not-allowed" : "pointer", background: loading ? "#aaa" : GREEN, color: "white", fontSize: 16, fontWeight: 700 }}>
              {loading ? "送信中..." : changeBookingId ? "✓ この内容で予約を変更する" : "✓ この内容で予約を確定する"}
            </button>
          </div>
        )}

        {step < 3 && (
          <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "rgba(255,255,255,0.95)", backdropFilter: "blur(12px)", borderTop: "3px solid " + GREEN + "20", padding: "12px 16px", paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}>
            <div style={{ maxWidth: 640, margin: "0 auto", display: "flex", gap: 12 }}>
              {step > 0 && <button onClick={() => { setStep(step - 1); setDate(null); setTime(null); if (step === 1) { setCourseCategory(null); setCourseVisitType(null); setCourse(null); } }} style={{ flex: 1, padding: "14px", borderRadius: 14, border: "2px solid " + GREEN + "40", background: "white", color: GREEN, fontSize: 15, fontWeight: 700, cursor: "pointer" }}>← 戻る</button>}
              {/* /first で顧客がまだいない方は、日時を選んだあとにお客様情報へ（step は 2 のまま。戻ったときに選んだ日時を残すため） */}
              <button onClick={() => { if (canNext()) { if (isFirst && step === 2 && !existingCustomer) { setError(""); setScreen("register"); window.scrollTo(0, 0); return; } if (step < 2) { setDate(null); setTime(null); } setStep(step + 1); } }} style={{ flex: 2, padding: "14px", borderRadius: 14, border: "none", background: canNext() ? GREEN : "#e8ddd0", color: canNext() ? "white" : "#bbb", fontSize: 15, fontWeight: 700, cursor: canNext() ? "pointer" : "not-allowed" }}>次へ →</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// /src から使うときは entry を渡さない（今までどおり）。/first（src/app/first/page.js・src/app/src/first/page.js）からは entry="first"、
// /signup（src/app/signup/page.js・src/app/src/signup/page.js）からは entry="signup" を渡す。それ以外の値と未指定は "src" として扱う
export default function App({ entry }) {
  return (
    <Suspense fallback={<div style={{ minHeight: "100vh", background: "#fdf8f0", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, color: "#888" }}>読み込み中...</div>}>
      <AppInner entry={entry === "first" ? "first" : entry === "signup" ? "signup" : "src"} />
    </Suspense>
  );
}
