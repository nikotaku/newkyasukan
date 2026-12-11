/**
 * 公開サイト（HP）のアクセス計測で「どのページを数えるか」の判定。
 * 管理画面・ログイン画面はお客様のアクセスではないので数えない。
 *
 * 2026-12-11：以前は "/schedule" を前方一致で公開扱いしていたため、
 * /schedule-dashboard や /schedule/monthly-shift（管理画面）まで計測され、
 * 流入元が「直接（ブックマーク・URL入力）」に膨らんでいた。
 * ここでは公開ページを明示列挙（ホワイトリスト）し、管理画面は先に除外する。
 */

/** 完全一致で公開ページとみなすパス */
export const PUBLIC_PATHS: string[] = [
  "/",
  "/lp",
  "/system",
  "/campaigns",
  "/pricing",
  "/access",
  "/booking",
  "/survey",
  "/review",
  "/review-maker",
  "/voice",
  "/recruit-talk",
  "/haru",
  "/links",
  // 公開の出勤情報。配下（/schedule/monthly-shift など）は管理画面なので前方一致にしない
  "/schedule",
];

/** 前方一致で公開ページとみなすパス（/casts/:id や /book/:castId などの動的ページ） */
export const PUBLIC_PREFIXES: string[] = ["/casts", "/page/", "/book/", "/r/"];

/**
 * 管理画面のパス。公開ページの判定より先に除外する（将来 PUBLIC_PREFIXES を広げても管理画面を数えないための保険）。
 */
const ADMIN_PATH_PATTERNS: RegExp[] = [
  /^\/login(\/|$)/,
  /^\/dashboard(\/|$)/,
  /^\/schedule-dashboard(\/|$)/,
  /^\/admin-schedule(\/|$)/,
  /^\/schedule\//, // 公開は /schedule のみ。配下は管理画面
  /^\/analytics(\/|$)/,
  /^\/inquiry-stats(\/|$)/,
  /^\/media-strategy(\/|$)/,
  /^\/system\//, // 公開は /system のみ
  /^\/staff(\/|$)/,
  /^\/shift(\/|$)/,
  /^\/reservations(\/|$)/,
  /^\/customers(\/|$)/,
  /^\/database(\/|$)/,
  /^\/therapists(\/|$)/,
  /^\/therapist\//,
  /^\/hp(\/|$)/,
  /^\/sales(\/|$)/,
  /^\/knowledge(\/|$)/,
  /^\/agreement(\/|$)/,
  /^\/rooms(\/|$)/,
  /^\/design(\/|$)/,
  /^\/business-flow(\/|$)/,
  /^\/report(\/|$)/,
  /^\/salary(\/|$)/,
  /^\/pricing-management(\/|$)/,
  /^\/shop(\/|$)/,
  /^\/expenses(\/|$)/,
  /^\/board(\/|$)/,
  /^\/admin-notices(\/|$)/,
  /^\/templates(\/|$)/,
  /^\/image-stock(\/|$)/,
  /^\/cti-calls(\/|$)/,
  /^\/settings(\/|$)/,
  /^\/notifications(\/|$)/,
  /^\/payment(\/|$)/,
  /^\/line-inbox(\/|$)/,
  /^\/sms(\/|$)/,
  /^\/x-operations(\/|$)/,
  /^\/marketing(\/|$)/,
  /^\/media(\/|$)/,
  /^\/o2-management(\/|$)/,
  /^\/estama-\w+/,
  /^\/promotion-\w+/,
  /^\/pr(\/|$)/,
  /^\/recruit-(scout|lp)(\/|$)/,
  /^\/recruitment-criteria(\/|$)/,
  /^\/interview-\w+/,
  /^\/ai-editor(\/|$)/,
  /^\/bios(\/|$)/,
  /^\/education(\/|$)/,
  /^\/facilities-\w+/,
  /^\/purchase-orders(\/|$)/,
  /^\/phone-settings(\/|$)/,
  /^\/iphone-widgets(\/|$)/,
  /^\/cast-import(\/|$)/,
  /^\/reservation-import(\/|$)/,
  /^\/customer-import(\/|$)/,
  /^\/realtime-notice\w*(\/|$)/,
  /^\/customer-service-manual(\/|$)/,
];

/** クエリ・末尾スラッシュを落として比べる */
export function normalizePath(path: string): string {
  const withoutQuery = (path ?? "").split("?")[0].split("#")[0];
  const trimmed = withoutQuery.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/** 管理画面（ログイン画面を含む）のパスか */
export function isAdminPath(path: string): boolean {
  const clean = normalizePath(path);
  if (clean === "/") return false;
  return ADMIN_PATH_PATTERNS.some((pattern) => pattern.test(clean));
}

/** 公開サイトとしてアクセスを計測してよいパスか */
export function isPublicPath(path: string): boolean {
  const clean = normalizePath(path);
  if (isAdminPath(clean)) return false;
  if (PUBLIC_PATHS.includes(clean)) return true;
  return PUBLIC_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

/**
 * 過去に hp_analytics_traffic へ入ってしまった管理画面の入口か（集計から外す判定）。
 * path は計測時の location.pathname。
 */
export function isAdminLandingPath(path: string): boolean {
  return isAdminPath(path);
}

/** 検索エンジン等のボットか（アクセス計測から外す） */
export function isBot(userAgent?: string): boolean {
  const ua = (userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent)).toLowerCase();
  return /bot|crawler|spider|crawling|googlebot|bingbot|slurp|duckduckbot|baiduspider|yandexbot|facebot|ia_archiver|semrushbot|ahrefsbot/.test(ua);
}
