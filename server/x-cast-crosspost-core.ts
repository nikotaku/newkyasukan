// 画像つきX投稿を写メ日記（O2・エステ魂・自社HP）へ自動転送するときの決まりごと。
// テストは tests/xCastCrosspost.test.ts。実際の転送は server/x-cast-crosspost.ts。

import sharp from "sharp";

export const O2_POST_MAX_CHARS = 280;
export const CAST_POST_TITLE_MAX_CHARS = 120;
export const CAST_POST_BODY_MAX_CHARS = 5000;
export const X_PHOTO_MAX_BYTES = 15 * 1024 * 1024;
export const X_PHOTO_HOST = "pbs.twimg.com";

/** 文字（コードポイント）単位で切り出す。絵文字の途中で切らない。 */
export function clipChars(value: string, max: number) {
  if (max <= 0) return "";
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

/** 写メ日記のタイトル：本文の1行目（120文字まで）。空ならキャスト名、それも空なら「無題」。 */
export function buildCastPostTitle(text: string | null | undefined, castName?: string | null) {
  const lines = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const fallback = clipChars((castName ?? "").trim(), CAST_POST_TITLE_MAX_CHARS) || "無題";
  if (!lines[0]) return fallback;
  return clipChars(lines[0], CAST_POST_TITLE_MAX_CHARS).trim() || fallback;
}

export type CastPostCopy = {
  title: string;
  /** HP・エステ魂へ渡す本文。Xの文面（#ハッシュタグ・リンクを含む）をそのまま使う */
  body: string;
  /** O2の280文字上限に収まるときは null。超えるときだけ、O2用に切り詰めた本文 */
  o2Body: string | null;
};

/**
 * Xの本文から写メ日記のタイトル・本文を作る。
 * 本文は前後の空白だけ整えてそのまま。O2は本文とタイトルを合わせて280文字に収まるようにし、
 * 超えるときだけ O2用の本文（o2Body）を切り出す（HP・エステ魂の本文は削らない）。
 */
export function buildCastPostCopy(
  text: string | null | undefined,
  castName?: string | null,
  o2Limit = O2_POST_MAX_CHARS,
): CastPostCopy {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  const title = buildCastPostTitle(raw, castName);
  const body = clipChars(raw || title, CAST_POST_BODY_MAX_CHARS);
  const titleChars = Array.from(title).length;
  const bodyChars = Array.from(body).length;
  let o2Body: string | null = null;
  if (titleChars + 1 + bodyChars > o2Limit) {
    const budget = Math.max(1, o2Limit - titleChars - 1);
    o2Body = clipChars(body, budget).trimEnd() || clipChars(body, 1);
  }
  return { title, body, o2Body };
}

/** Xの写真URLとして取得してよいか（pbs.twimg.com の /media/ の静止画だけ） */
export function isAllowedXPhotoUrl(raw: string | null | undefined) {
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.hostname !== X_PHOTO_HOST) return false;
  return /^\/media\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/i.test(url.pathname);
}

/** X投稿の画像を取得する（pbs.twimg.com の写真URLだけ許可、15MBまで） */
export async function fetchXPhoto(
  url: string,
  fetchImpl: typeof fetch = fetch,
  maxBytes = X_PHOTO_MAX_BYTES,
): Promise<Buffer> {
  if (!isAllowedXPhotoUrl(url)) throw new Error("Xの画像URLが許可されていません");
  const response = await fetchImpl(url, {
    headers: { Accept: "image/*", "User-Agent": "EnkaOS/1.0 (cast X crosspost)" },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Xの画像を取得できません（HTTP ${response.status}）`);
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!/^image\/(jpeg|jpg|png|webp)\b/.test(contentType)) {
    throw new Error(`Xの画像はJPEG・PNG・WebPのみ対応です（${contentType || "種類不明"}）`);
  }
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new Error("Xの画像が大きすぎます");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) throw new Error("Xの画像が大きすぎます");
  if (buffer.byteLength === 0) throw new Error("Xの画像が空でした");
  return buffer;
}

/** 既存の同時投稿と同じく、中央を基準に600×600の正方形へ切り抜いてJPEG（画質92）にする */
export async function convertXPhotoTo600Jpeg(input: Uint8Array): Promise<Buffer> {
  return sharp(Buffer.from(input), { failOn: "none", animated: false })
    .rotate()
    .resize(600, 600, { fit: "cover", position: "centre" })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();
}
