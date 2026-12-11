/**
 * HP内の導線（記事・クーポン・バナー）から予約フォームへ進むときのUTM付与と、
 * 予約フォーム側で「HP内のどこから来たか」を読み取るための共通処理。
 *
 * 2026-12-11：記事やクーポンの「予約する」を押しても、同じセッションの2ページ目以降は
 * 流入元（hp_analytics_traffic）に載らなかった。リンク側で hp_news / hp_blog / hp_coupon
 * などの内部導線タグを必ず付け、予約フォームでそのタグを拾ってCTAクリックとして記録する。
 */

export interface BookingAttribution {
  source: string;
  medium: string;
  campaign: string;
  content?: string;
}

/** 予約フォーム（/booking・専用フォーム /book/:id・/r/:id）とみなすパスか */
export function isBookingPath(path: string): boolean {
  const clean = (path ?? "").split("?")[0].split("#")[0].replace(/\/+$/, "");
  if (clean === "/booking" || clean === "/book") return true;
  return clean.startsWith("/book/") || clean.startsWith("/r/");
}

/** HP内の導線タグ（hp_news / hp_blog / hp_coupon / hp_home など）か */
export function isInternalCtaSource(source: string | null | undefined): boolean {
  return /^hp_[a-z0-9_]+$/.test((source ?? "").trim().toLowerCase());
}

/** 自サイトのホストか（絶対URLで書かれた予約リンクもタグ付けするため） */
function isOwnHost(host: string): boolean {
  const clean = host.replace(/^www\./, "").toLowerCase();
  return clean === "enka-salon.jp" || clean === "localhost" || clean === "127.0.0.1";
}

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:/i;

/**
 * 予約フォームへのリンクにUTMを付けて返す。
 * - 予約フォーム以外（外部サイト・/campaigns など）はそのまま返す
 * - 既存のクエリ（castId・date など）は残したまま utm_* を足す
 * - もとのURLが相対なら相対のまま（react-router の Link で使えるように）
 */
export function withBookingUtm(url: string | null | undefined, attribution: BookingAttribution): string {
  const raw = (url ?? "").trim() || "/booking";
  const relative = !ABSOLUTE_URL.test(raw) && !raw.startsWith("//");

  let parsed: URL;
  try {
    parsed = relative ? new URL(raw, "https://enka-salon.jp") : new URL(raw);
  } catch {
    return raw;
  }
  if (!relative && !isOwnHost(parsed.hostname)) return raw;
  if (!isBookingPath(parsed.pathname)) return raw;

  const params: [string, string][] = [
    ["utm_source", attribution.source],
    ["utm_medium", attribution.medium],
    ["utm_campaign", attribution.campaign],
    ["utm_content", attribution.content ?? ""],
  ];
  params.forEach(([key, value]) => {
    const trimmed = (value ?? "").trim();
    if (trimmed) parsed.searchParams.set(key, trimmed);
    else parsed.searchParams.delete(key);
  });

  return relative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
}

/** 予約フォームへのパスをUTM付きで組み立てる（/booking 以外のクエリを足したいときは withBookingUtm を使う） */
export function bookingPath(attribution: BookingAttribution, extraQuery = ""): string {
  const base = extraQuery ? `/booking?${extraQuery.replace(/^\?/, "")}` : "/booking";
  return withBookingUtm(base, attribution);
}

export interface InternalCta extends BookingAttribution {
  source: string;
}

/**
 * 予約フォームのURL（location.search + location.pathname）からHP内導線のタグを読む。
 * hp_ で始まる utm_source のときだけ返す（外部媒体のタグはセッション流入として扱う）。
 */
export function readInternalCta(search: string, pathname: string): InternalCta | null {
  if (!isBookingPath(pathname)) return null;
  const params = new URLSearchParams(search ?? "");
  const source = (params.get("utm_source") ?? "").trim().toLowerCase();
  if (!isInternalCtaSource(source)) return null;
  return {
    source,
    medium: (params.get("utm_medium") ?? "").trim(),
    campaign: (params.get("utm_campaign") ?? "").trim(),
    content: (params.get("utm_content") ?? "").trim(),
  };
}
