// セラピストごとの「宣伝用写真」フォルダ。
// お店が用意した宣伝用の写真（バナー・SNSに使う素材）を女の子ごとにためておく場所で、
// 写真そのものは公開バケット cast-photos の promotion-folder/<cast_id>/ に置き、
// 並びは casts.promotion_photos（公開URLの配列）で持つ。HPには出さない（HPに出す写真は写真タブの「HP表示」）。
// 表示は StorageImage（/api/img）で縮めて読み、保存（ダウンロード）は原本をそのまま渡す。
// テスト: npm run test:cast-promotion-photos

export const PROMOTION_PHOTO_BUCKET = "cast-photos";
export const PROMOTION_PHOTO_PREFIX = "promotion-folder";
/** 1枚あたりの上限（大きい写真は置く前に長辺2000pxのJPEGへ軽くする） */
export const PROMOTION_PHOTO_MAX_BYTES = 25 * 1024 * 1024;

const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "heic", "heif", "gif", "avif"];
const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/gif": "gif",
  "image/avif": "avif",
};

/** promotion-folder/<cast_id>（保存先のフォルダ） */
export function promotionPhotoFolder(castId: string): string {
  return `${PROMOTION_PHOTO_PREFIX}/${castId}`;
}

function extensionOfName(name: string | null | undefined): string | null {
  const base = (name || "").split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext) ? ext : null;
}

/** 置くファイルの拡張子（ファイル名 → 形式の順に見る。分からなければ jpg） */
export function promotionPhotoExtension(file: { name?: string | null; type?: string | null }): string {
  return extensionOfName(file.name) || MIME_EXTENSIONS[(file.type || "").toLowerCase()] || "jpg";
}

/** 保存先のパス（promotion-folder/<cast_id>/<写真のid>.<拡張子>） */
export function promotionPhotoPath(castId: string, id: string, file: { name?: string | null; type?: string | null }): string {
  return `${promotionPhotoFolder(castId)}/${id}.${promotionPhotoExtension(file)}`;
}

/** 保存（ダウンロード）したときのファイル名。例：宣伝写真_望月せな_1.jpg */
export function promotionPhotoFileName(url: string, castName: string, index: number): string {
  const name = (castName || "").replace(/[\\/:*?"<>|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim() || "セラピスト";
  const ext = extensionOfName((url || "").split("?")[0]) || "jpg";
  return `宣伝写真_${name}_${index + 1}.${ext}`;
}

/**
 * 公開URLからストレージのパスを取り出す（削除に使う）。
 * このフォルダ（cast-photos/promotion-folder/…）の写真でなければ null（外の写真は消さない）。
 */
export function promotionPhotoStoragePath(url: string | null | undefined): string | null {
  const raw = (url || "").split("?")[0];
  if (!raw) return null;
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    path = raw;
  }
  const marker = `/${PROMOTION_PHOTO_BUCKET}/`;
  const at = path.indexOf(marker);
  const storagePath = at >= 0 ? path.slice(at + marker.length) : path.replace(/^\/+/, "");
  if (!storagePath.startsWith(`${PROMOTION_PHOTO_PREFIX}/`)) return null;
  return storagePath;
}

/** フォルダの写真の枚数（同じURLが二重に入っていても1枚と数える） */
export function promotionPhotoCount(photos: string[] | null | undefined): number {
  return new Set((photos || []).filter(Boolean)).size;
}

/** 置けないファイルの理由（置けるときは null） */
export function promotionPhotoError(file: { name?: string | null; type?: string | null; size: number }): string | null {
  const type = (file.type || "").toLowerCase();
  const namedPhoto = extensionOfName(file.name) !== null;
  // iPhone の写真は type が空のことがあるので、名前の拡張子でも見る
  const photo = type.startsWith("image/") || ((type === "" || type === "application/octet-stream") && namedPhoto);
  if (!photo) return `${file.name || "ファイル"}：写真（jpg・png・webp）だけ置けます`;
  if (file.size <= 0) return `${file.name || "ファイル"}：中身が空のファイルです`;
  if (file.size > PROMOTION_PHOTO_MAX_BYTES) {
    return `${file.name || "ファイル"}：${Math.round(PROMOTION_PHOTO_MAX_BYTES / 1024 / 1024)}MBより大きい写真は置けません`;
  }
  return null;
}
