// 本人のXの投稿を、APIキー不要・無料の FxTwitter（fxtwitter.com）から読む。
//  - 1st: RSS（https://fxtwitter.com/<@ID>/feed.xml）… リポストは混ざるので、投稿の作者が本人のときだけ残す。返信は既定で入らない。
//  - 2nd: FxTwitter API v2（https://api.fxtwitter.com/2/profile/<@ID>/statuses）… RSS が 5xx / 404 / 空のときの予備（どちらも無料）
// 公式 X API は使わない（有料）。テストは tests/fxTwitter.test.ts。

export interface FxTweet {
  id: string;
  text: string;
  created_at: string; // ISO
  url: string;
  author: string;
  has_media: boolean;
  /** 静止画（photo）の画像URL。動画・GIFは含めない */
  photo_urls: string[];
  is_reply: boolean;
  is_retweet: boolean;
}

export interface FxUserTweetsResult {
  ok: boolean;
  status: number;
  tweets: FxTweet[];
  via: "rss" | "api" | null;
  error?: string;
  needsAttention?: boolean;
}

export const FX_FEED_URL = "https://fxtwitter.com";
export const FX_API_URL = "https://api.fxtwitter.com";
const MAX_ITEMS = 100;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
};

export function decodeXmlEntities(value: string) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (all, name) => NAMED_ENTITIES[String(name).toLowerCase()] ?? all);
}

function cdataOf(block: string, tag: string) {
  const m = block.match(new RegExp(`<${tag}[^>]*>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${tag}>`, "i"));
  return m ? m[1] : null;
}

function tagText(block: string, tag: string) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? m[1] : null;
}

/** RSS の description（HTML）を素の文章にする。引用（blockquote）とメディアへのリンクは投稿の本文ではないので外す */
export function htmlToText(html: string) {
  let text = html.replace(/<blockquote\b[\s\S]*?<\/blockquote>/gi, "");
  text = text.replace(/<a\b[^>]*href="https?:\/\/[^"]*(?:twimg\.com)[^"]*"[^>]*>[\s\S]*?<\/a>/gi, "");
  text = text.replace(/<img\b[^>]*>/gi, "");
  text = text.replace(/<br\s*\/?>\s*/gi, "\n");
  text = text.replace(/<\/p>\s*<p[^>]*>\s*/gi, "\n\n");
  text = text.replace(/<[^>]+>/g, "");
  text = decodeXmlEntities(text);
  return text.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const authorOfLink = (link: string) => link.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/]+)\/status\//i)?.[1] ?? "";

/** Xの画像URLを、原寸の pbs.twimg.com/media の写真URLに揃える（動画サムネイル等は除く） */
export function normalizeFxPhotoUrl(raw: string | null | undefined): string | null {
  const value = decodeXmlEntities(String(raw ?? "")).trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "pbs.twimg.com") return null;
  if (!/^\/media\/[A-Za-z0-9_-]+(?:\.(?:jpg|jpeg|png|webp))?$/i.test(url.pathname)) return null;
  return `${url.origin}${url.pathname}?name=orig`;
}

function tagAttr(block: string, name: string) {
  const double = block.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1];
  if (double !== undefined) return decodeXmlEntities(double);
  return block.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, "i"))?.[1] ?? "";
}

/** RSSの1項目から写真URLを拾う。引用（blockquote）の中の写真と、動画のサムネイルは含めない */
export function extractRssPhotoUrls(item: string, description: string): string[] {
  const urls: string[] = [];
  const add = (raw: string | null | undefined) => {
    const url = normalizeFxPhotoUrl(raw);
    if (url && !urls.includes(url)) urls.push(url);
  };
  for (const match of item.matchAll(/<enclosure\b([^>]*)>/gi)) {
    const attrs = match[1];
    const type = tagAttr(attrs, "type");
    if (type && !/^image\//i.test(type)) continue;
    add(tagAttr(attrs, "url"));
  }
  for (const match of item.matchAll(/<media:content\b([^>]*)>/gi)) {
    const attrs = match[1];
    const type = tagAttr(attrs, "type");
    if (type && !/^image\//i.test(type)) continue;
    add(tagAttr(attrs, "url"));
  }
  const ownDescription = description.replace(/<blockquote\b[\s\S]*?<\/blockquote>/gi, "");
  for (const match of ownDescription.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    add(match[1]);
  }
  return urls;
}

function apiMediaItems(media: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(media)) return media as Array<Record<string, unknown>>;
  if (!media || typeof media !== "object") return [];
  const row = media as Record<string, unknown>;
  if (Array.isArray(row.photos)) return row.photos as Array<Record<string, unknown>>;
  if (Array.isArray(row.all)) return row.all as Array<Record<string, unknown>>;
  return [];
}

function apiPhotoUrls(media: unknown): string[] {
  const urls: string[] = [];
  for (const row of apiMediaItems(media)) {
    if (!row || row.type !== "photo") continue;
    const raw = typeof row.url === "string" ? row.url : typeof row.previewUrl === "string" ? row.previewUrl : "";
    const url = normalizeFxPhotoUrl(raw);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/** RSS 2.0 の XML を項目に分ける（本人の投稿かどうか・返信かは呼び出し側で見る） */
export function parseFxRss(xml: string): FxTweet[] {
  const tweets: FxTweet[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = match[1];
    const link = decodeXmlEntities(tagText(item, "link") ?? tagText(item, "guid") ?? "").trim();
    const id = link.match(/\/status\/(\d+)/)?.[1];
    if (!id) continue;
    const author = authorOfLink(link);
    const pub = (tagText(item, "pubDate") ?? "").trim();
    const time = Date.parse(pub);
    if (Number.isNaN(time)) continue;
    const title = decodeXmlEntities(tagText(item, "title") ?? "").trim();
    const description = cdataOf(item, "description") ?? decodeXmlEntities(tagText(item, "description") ?? "");
    const text = htmlToText(description) || title;
    const photoUrls = extractRssPhotoUrls(item, description);
    const hasMedia = photoUrls.length > 0 || /<enclosure\b|<media:(?:thumbnail|content)\b/i.test(item);
    tweets.push({
      id,
      text,
      created_at: new Date(time).toISOString(),
      url: `https://x.com/${author || "i"}/status/${id}`,
      author,
      has_media: hasMedia,
      photo_urls: photoUrls,
      is_reply: false, // RSS は既定で返信を入れない（with_replies を付けない）
      is_retweet: false, // 作者が本人かどうかで後で判定する
    });
  }
  return tweets;
}

/** FxTwitter API v2 の /2/profile/{handle}/statuses の JSON を項目に分ける */
export function parseFxApiStatuses(body: unknown): FxTweet[] {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const tweets: FxTweet[] = [];
  for (const raw of results) {
    const r = raw as Record<string, unknown>;
    if (!r || r.type !== "status" || !r.id) continue;
    const authorRow = (r.author ?? {}) as { screen_name?: string };
    const author = String(authorRow.screen_name ?? "");
    const createdMs = typeof r.created_timestamp === "number"
      ? r.created_timestamp * 1000
      : Date.parse(String(r.created_at ?? ""));
    if (!Number.isFinite(createdMs)) continue;
    const media = apiMediaItems(r.media);
    tweets.push({
      id: String(r.id),
      text: String(r.text ?? "").trim(),
      created_at: new Date(createdMs).toISOString(),
      url: String(r.url ?? `https://x.com/${author || "i"}/status/${String(r.id)}`),
      author,
      has_media: media.length > 0,
      photo_urls: apiPhotoUrls(r.media),
      is_reply: r.replying_to != null,
      is_retweet: r.reposted_by != null,
    });
  }
  return tweets;
}

/** X の投稿IDは数字の文字列。桁数が違えば桁数、同じなら辞書順で比べる */
export function compareIds(a: string, b: string) {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function selectOwn(tweets: FxTweet[], handle: string, options: { sinceId?: string | null; startTime?: string }) {
  const since = options.sinceId && /^\d+$/.test(options.sinceId) ? options.sinceId : null;
  const startMs = !since && options.startTime ? Date.parse(options.startTime) : Number.NaN;
  const seen = new Set<string>();
  return tweets
    .filter((tweet) => tweet.author.toLowerCase() === handle.toLowerCase())
    .filter((tweet) => !tweet.is_reply && !tweet.is_retweet)
    .filter((tweet) => (since ? compareIds(tweet.id, since) > 0 : !Number.isFinite(startMs) || Date.parse(tweet.created_at) >= startMs))
    .sort((a, b) => compareIds(b.id, a.id))
    .filter((tweet) => {
      if (seen.has(tweet.id)) return false;
      seen.add(tweet.id);
      return true;
    });
}

function describeFailure(rssStatus: number, apiStatus: number, apiMessage: string) {
  if (/suspended/i.test(apiMessage)) return { error: "Xのアカウントが凍結されています", needsAttention: true };
  if (/not found/i.test(apiMessage)) return { error: "Xにこのアカウントが見つかりません（削除・ID変更の可能性）", needsAttention: true };
  if (apiStatus === 429 || rssStatus === 429) return { error: "FxTwitterの読み取り上限に達しました。次の回に読み直します", needsAttention: false };
  const status = apiStatus >= 500 ? apiStatus : rssStatus;
  return { error: `FxTwitterが一時的に応答しませんでした（HTTP ${status || 0}）。次の回に読み直します`, needsAttention: false };
}

/**
 * 本人のXの投稿（リポスト・返信を除く）。since_id より新しいもの、なければ start_time 以降。新しい順。
 * RSS（一時的な失敗なら少し待って1回やり直す）→ だめなら FxTwitter API v2 の順に試す。どちらも APIキー不要・無料。
 * どちらもだめなときは、プロフィール API で「アカウントが無い」のか「FxTwitter の一時不調」なのかを見分ける。
 */
export async function fxUserTweets(
  username: string,
  options: { sinceId?: string | null; startTime?: string; fetchImpl?: typeof fetch; feedBase?: string; apiBase?: string; retryDelayMs?: number } = {},
): Promise<FxUserTweetsResult> {
  const handle = username.replace(/^@/, "").trim();
  if (!handle) return { ok: false, status: 0, tweets: [], via: null, error: "XのIDが空です" };
  const fetchImpl = options.fetchImpl ?? fetch;
  const feedBase = options.feedBase ?? FX_FEED_URL;
  const apiBase = options.apiBase ?? FX_API_URL;
  const rssUrl = `${feedBase}/${encodeURIComponent(handle)}/feed.xml?count=${MAX_ITEMS}`;
  const apiUrl = `${apiBase}/2/profile/${encodeURIComponent(handle)}/statuses?count=${MAX_ITEMS}`;
  const retryDelayMs = options.retryDelayMs ?? 500;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  let rssStatus = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(rssUrl, {
        headers: { Accept: "application/rss+xml, application/xml;q=0.9, */*;q=0.8", "User-Agent": "EnkaOS/1.0 (cast X reader)" },
        signal: AbortSignal.timeout(10_000),
      });
      rssStatus = response.status;
      if (response.ok) {
        const xml = await response.text();
        if (/<rss[\s>]/i.test(xml)) {
          const tweets = selectOwn(parseFxRss(xml), handle, options);
          return { ok: true, status: response.status, tweets, via: "rss" };
        }
      }
    } catch {
      rssStatus = 0;
    }
    if (attempt === 0) await sleep(retryDelayMs);
  }

  let apiStatus = 0;
  let apiMessage = "";
  try {
    const response = await fetchImpl(apiUrl, {
      headers: { Accept: "application/json", "User-Agent": "EnkaOS/1.0 (cast X reader)" },
      signal: AbortSignal.timeout(10_000),
    });
    apiStatus = response.status;
    const body = await response.json().catch(() => null) as { message?: unknown } | null;
    apiMessage = typeof body?.message === "string" ? body.message : "";
    if (response.ok && body) {
      const tweets = selectOwn(parseFxApiStatuses(body), handle, options);
      return { ok: true, status: response.status, tweets, via: "api" };
    }
  } catch {
    apiStatus = 0;
  }

  // アカウントが存在するかどうかをプロフィール API で確かめる（存在するなら一時不調として次の回に読み直す）
  let profileMessage = apiMessage;
  try {
    const profile = await fetchImpl(`${apiBase}/${encodeURIComponent(handle)}`, {
      headers: { Accept: "application/json", "User-Agent": "EnkaOS/1.0 (cast X reader)" },
      signal: AbortSignal.timeout(10_000),
    });
    const body = await profile.json().catch(() => null) as { message?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message : "";
    if (profile.ok) {
      return { ok: false, status: apiStatus || rssStatus, tweets: [], via: null, error: "FxTwitterが一時的に応答しませんでした。次の回に読み直します", needsAttention: false };
    }
    if (message) profileMessage = message;
  } catch {
    // プロフィール API にも届かないときは、以下の判定に任せる
  }

  return { ok: false, status: apiStatus || rssStatus, tweets: [], via: null, ...describeFailure(rssStatus, apiStatus, profileMessage) };
}
