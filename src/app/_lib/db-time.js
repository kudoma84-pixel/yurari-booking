// DBの日時（created_at など）を正しく読む（管理画面・マイページで共通）。
// timestamp（タイムゾーンなし）の列は '2026-11-26T02:57:32.646915' のように表記なしで返る。
// これをそのまま new Date() に渡すとブラウザのローカル時刻（日本時間）として読まれ、9時間ずれる
// （UTC 15:00〜24:00 に登録された方の登録日が1日前になる）。値はUTCで保存されているので、表記が無ければ UTC として扱う。
// 末尾に Z や +00:00 などの表記がある場合（timestamptz の列）はそのまま使う。

// new Date() に渡せる文字列にする。空の値はそのまま返す（呼び出し側の今までの扱いを変えない）
export const dbTimeIso = (s) => {
  if (!s) return s;
  const str = String(s);
  if (/[Zz]$|[+-]\d{2}:?\d{2}$/.test(str)) return str;
  if (/T.*[+-]\d{2}$/.test(str)) return str + ":00"; // '+00' のように分が無い表記は Date が読めないので補う
  return str + "Z";
};

// 日本時間の日付（YYYY/MM/DD）。空や読めない値は空文字
export const toJstDate = (s) => {
  if (!s) return "";
  const d = new Date(dbTimeIso(s));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
};
