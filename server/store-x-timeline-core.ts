// 店舗のX（店垢）の投稿をHPタイムラインへ載せ、O2の店舗アカウントへ自動転送するときの決まりごと。
// テストは tests/storeXTimeline.test.ts。実際の取り込み・転送は server/store-x-timeline.ts。

import sharp from "sharp";

/** 文字（コードポイント）単位で切り出す。絵文字の途中で切らない。 */
function clipCharsAt(value: string, max: number) {
  if (max <= 0) return "";
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

/** Xの写真URLとして取得してよいか（pbs.twimg.com の /media/ の静止画だけ） */
function isAllowedPhotoUrl(raw: string | null | undefined) {
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.hostname !== "pbs.twimg.com") return false;
  return /^\/media\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/i.test(url.pathname);
}

/** O2の店舗投稿フォームの本文上限（画面の「0 / 280」に合わせる） */
export const O2_STORE_TEXT_MAX_CHARS = 280;
/** HPタイムライン用にR2へ保存するXの写真の枚数上限（Xは最大4枚） */
export const STORE_X_MAX_PHOTOS = 4;
/** O2の店舗投稿に付けられる画像は最大3枚 */
export const O2_STORE_MAX_PHOTOS = 3;
/** R2へ保存する画像の長辺の上限（HPで綺麗に見え、O2の上限にも収まる大きさ） */
export const STORE_X_PHOTO_MAX_EDGE = 1200;
export const STORE_X_PHOTO_MAX_BYTES = 15 * 1024 * 1024;

/**
 * 店舗のXの@IDを、URL（https://x.com/...）・@付き・IDだけのどれからでも取り出す。
 * XのIDとして正しくないものは空文字。
 */
export function normalizeStoreXHandle(raw: string | null | undefined): string {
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
  } else if (/^(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(value)) {
    value = value.replace(/^(?:www\.|mobile\.)?(?:x|twitter)\.com\//i, "").split(/[/?#]/)[0] ?? "";
  }
  value = value.replace(/^@+/, "").trim();
  return /^[A-Za-z0-9_]{1,15}$/.test(value) ? value : "";
}

/** Xの本文をO2の店舗投稿に使う形にする。280文字に収まるときはそのまま（#タグ・リンクを保持） */
export function buildStoreO2Body(text: string | null | undefined, limit = O2_STORE_TEXT_MAX_CHARS): string {
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  return clipCharsAt(normalized, limit).trimEnd();
}

/** Xの写真URLのうち取得してよいものだけを、重複なし・最大 max 枚にする */
export function pickStorePhotoUrls(photoUrls: string[] | null | undefined, max = STORE_X_MAX_PHOTOS): string[] {
  const picked: string[] = [];
  for (const raw of Array.isArray(photoUrls) ? photoUrls : []) {
    if (!isAllowedPhotoUrl(raw) || picked.includes(raw)) continue;
    picked.push(raw);
    if (picked.length >= max) break;
  }
  return picked;
}

/** Xの写真を、縦横比を保ったまま長辺 maxEdge px 以下のJPEG（画質88・透過は白）にする */
export async function convertStoreXPhotoToJpeg(input: Uint8Array, maxEdge = STORE_X_PHOTO_MAX_EDGE): Promise<Buffer> {
  return sharp(Buffer.from(input), { failOn: "none", animated: false })
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}

export type StoreO2InsertDecision = { skip: boolean; reason: string | null };

/**
 * 取り込んだX投稿を、そのままO2へ転送待ち（pending）にしてよいか。
 * O2自動転送がオフのとき・ONにした時刻より前の投稿・本文が空の投稿はスキップする。
 */
export function decideStoreO2OnInsert(input: {
  text: string | null | undefined;
  postedAt: string;
  o2Enabled: boolean;
  o2StartedAt: string | null | undefined;
}): StoreO2InsertDecision {
  if (!String(input.text ?? "").trim()) {
    return { skip: true, reason: "本文が空のためO2へ転送しません" };
  }
  if (!input.o2Enabled) {
    return { skip: true, reason: "O2自動転送がオフのため転送していません" };
  }
  const postedMs = Date.parse(input.postedAt);
  const startedMs = input.o2StartedAt ? Date.parse(input.o2StartedAt) : Number.NaN;
  if (Number.isFinite(postedMs) && Number.isFinite(startedMs) && postedMs < startedMs) {
    return { skip: true, reason: "O2自動転送を開始する前の投稿のためスキップしました" };
  }
  return { skip: false, reason: null };
}

/** O2の店舗投稿が「画像必須」で受け付けなかったときの文かどうか（HPのみに載せて理由を残す） */
export function isO2ImageRequiredError(message: string | null | undefined): boolean {
  const text = String(message ?? "");
  return /画像/.test(text) && /(必須|必要|未選択|選択して|指定して|ありません|ないと)/.test(text);
}

/** R2（cast-photos バケット）に保存するときのパス */
export function storeXTimelineImagePath(storeId: string, tweetId: string, index: number): string {
  return `store-x-timeline/${storeId}/${tweetId}-${index + 1}.jpg`;
}
