// 店舗のX（店垢）の投稿をHPタイムラインに出すときの文字処理（URL・#ハッシュタグをリンクに分ける）。

export type XTextToken = {
  type: "text" | "url" | "hashtag";
  value: string;
  href?: string;
};

const TOKEN_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+|[#＃][^\s#＃.,、。!?！？()（）「」]+/g;

/** Xの本文を、素の文字・URL・#ハッシュタグの切れ目で分ける（本文は変えない） */
export function splitXText(text: string | null | undefined): XTextToken[] {
  const source = String(text ?? "").replace(/\r\n?/g, "\n");
  const tokens: XTextToken[] = [];
  let cursor = 0;
  for (const match of source.matchAll(TOKEN_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) tokens.push({ type: "text", value: source.slice(cursor, index) });
    const raw = match[0];
    if (raw.startsWith("#") || raw.startsWith("＃")) {
      const tag = raw.replace(/^＃/, "#");
      tokens.push({
        type: "hashtag",
        value: raw,
        href: `https://x.com/search?q=${encodeURIComponent(tag)}&src=typed_query&f=live`,
      });
    } else {
      const trimmed = raw.replace(/[),.;:!?、。]+$/u, "");
      tokens.push({ type: "url", value: trimmed, href: trimmed });
      const trailing = raw.slice(trimmed.length);
      if (trailing) tokens.push({ type: "text", value: trailing });
    }
    cursor = index + raw.length;
  }
  if (cursor < source.length) tokens.push({ type: "text", value: source.slice(cursor) });
  return tokens;
}

/** 2026/12/25 15:50（日本時間） */
export function formatXTimelineDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** site_content の store_sns_x（URLや@付き）から X の@IDを取り出す */
export function storeHandleFromSnsUrl(raw: string | null | undefined): string {
  let value = String(raw ?? "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(url.hostname)) return "";
      value = url.pathname.split("/").filter(Boolean)[0] ?? "";
    } catch {
      return "";
    }
  }
  value = value.replace(/^@+/, "").trim();
  return /^[A-Za-z0-9_]{1,15}$/.test(value) ? value : "";
}
