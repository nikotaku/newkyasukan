// HPのニュースをO2（店舗アカウント）へ出すときの本文と画像。サーバー（server/o2-store-news.ts）とテストで使う。

/** O2の投稿本文の上限。O2の実際の上限は280文字（艶華OS側を1000にしていたため、長い記事は拒否されていた。2026-12-26に実測に合わせた） */
export const O2_NEWS_MAX_LENGTH = 280;

/** 記事本文の見出し記号・強調などを外して、O2でそのまま読める文にする */
export function plainArticleText(content: string | null | undefined) {
  return (content ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/[*_`>|]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 上限を超える本文を、なるべく文の切れ目（。！？♡ など・改行）で切る。絵文字の途中では切らない */
export function clipO2NewsText(text: string, max: number) {
  if (text.length <= max) return text;
  if (max <= 0) return "";
  const cut = text.slice(0, max);
  const boundary = cut.match(/^[\s\S]*[。！？!?♡❤✨♪…\n]/);
  if (boundary && boundary[0].trim().length >= Math.floor(max / 2)) return boundary[0].trimEnd();
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end).trimEnd();
}

/**
 * 【タイトル】＋本文。上限を超えるときは本文を切って「…」を付け、最後にHPへのリンクを付ける。
 * siteUrl が無いときはリンクを付けずに切るだけ。
 */
export function buildO2NewsBody(title: string, content: string | null | undefined, siteUrl: string | null, limit = O2_NEWS_MAX_LENGTH) {
  const head = `【${title.trim()}】`;
  const text = plainArticleText(content);
  const full = text ? `${head}\n\n${text}` : head;
  if (full.length <= limit) return full;
  const tail = siteUrl ? `…\n\n続きはHPで👇\n${siteUrl}` : "…";
  const room = limit - tail.length;
  if (room <= 0) return tail.slice(0, limit);
  return `${clipO2NewsText(full, room)}${tail}`;
}

/** O2に送れる画像の置き場所（サーバーの downloadImage と同じ決まり） */
export function isO2ImageUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    const r2Host = ((import.meta.env?.VITE_R2_PUBLIC_URL as string | undefined) || "https://media.enka-salon.jp").replace(/^https?:\/\//, "").split("/")[0];
    return url.protocol === "https:"
      && (url.hostname.endsWith(".supabase.co") || url.hostname === r2Host || url.hostname === "drive.google.com" || url.hostname === "storage.googleapis.com");
  } catch {
    return false;
  }
}

/** 記事の1枚目の画像。無ければお店の画像（ロゴ → HPのトップバナー）を使う */
export function pickO2NewsImage(articleImages: readonly unknown[] | null | undefined, storeImages: readonly unknown[]) {
  return (articleImages ?? []).find(isO2ImageUrl) ?? storeImages.find(isO2ImageUrl) ?? null;
}
