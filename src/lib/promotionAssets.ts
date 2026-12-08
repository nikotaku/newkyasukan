// 企画スケジュールの素材（事前に作った画像・動画・文章のファイル）。表 promotion_plan_assets・非公開バケット promotion-assets。
// 保存先は <store>/<plan>/<task>/<素材のid>/<半角の名前>（DBの CHECK と storage のポリシーがこの形を見る）。
// テスト: npm run test:promotion-assets

export const PROMOTION_ASSET_BUCKET = "promotion-assets";
export const PROMOTION_ASSET_MAX_BYTES = 50 * 1024 * 1024;

/** DB（promotion_plan_assets の CHECK）とバケットで許している形式 */
export const PROMOTION_ASSET_MIME_TYPES = [
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/avif",
  "image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence",
  "video/mp4", "video/quicktime", "video/webm", "video/x-m4v",
  "application/pdf", "text/plain", "text/markdown", "application/rtf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/zip", "application/x-zip-compressed",
] as const;

export const PROMOTION_ASSET_ACCEPT = "image/*,video/*,.pdf,.txt,.md,.rtf,.doc,.docx,.zip";

export interface PromotionAsset {
  id: string;
  store_id: string;
  plan_id: string;
  task_id: string;
  storage_path: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  sort_order: number;
  created_at: string;
}

export const PROMOTION_ASSET_COLUMNS = "id,store_id,plan_id,task_id,storage_path,original_name,mime_type,size_bytes,sort_order,created_at";

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  heic: "image/heic", heif: "image/heif", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/x-m4v",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", rtf: "application/rtf", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", zip: "application/zip",
};
const MIME_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_MIME).filter(([ext]) => !["jpeg"].includes(ext)).map(([ext, mime]) => [mime, ext]),
);

const extensionOf = (name: string) => {
  const match = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return match ? match[1] : "";
};

/** ファイルの形式。ブラウザが空・違う値を渡すこと（iPhone の .mov など）があるので拡張子でも見る */
export function promotionAssetMime(file: { type?: string | null; name: string }) {
  const type = (file.type ?? "").toLowerCase();
  if ((PROMOTION_ASSET_MIME_TYPES as readonly string[]).includes(type)) return type;
  return EXT_MIME[extensionOf(file.name)] ?? null;
}

/** 登録できないときの理由（できるなら null） */
export function promotionAssetError(file: { type?: string | null; name: string; size: number }) {
  if (!file.size) return `${file.name}：ファイルが空です`;
  if (file.size > PROMOTION_ASSET_MAX_BYTES) return `${file.name}：50MBまでです（${formatAssetSize(file.size)}）`;
  if (!promotionAssetMime(file)) return `${file.name}：この形式は登録できません（画像・動画・PDF・文書・zip）`;
  return null;
}

/** 表示・ダウンロードの名前（DBの CHECK：1〜255文字・改行と / \ なし） */
export function safeAssetName(name: string) {
  const cleaned = name.replace(/[\r\n/\\]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "素材").slice(0, 255);
}

/** 保存先。名前は半角だけにする（日本語のファイル名は storage のキーにしない） */
export function promotionAssetPath(storeId: string, planId: string, taskId: string, assetId: string, file: { type?: string | null; name: string }) {
  const mime = promotionAssetMime(file);
  const ext = extensionOf(file.name) || (mime ? MIME_EXT[mime] : "") || "bin";
  return `${storeId}/${planId}/${taskId}/${assetId}/material.${ext}`;
}

export type PromotionAssetKind = "image" | "video" | "file";
export function promotionAssetKind(mime: string): PromotionAssetKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

export function formatAssetSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

/** タスクごとに並べる（並び順 → 登録順） */
export function groupAssetsByTask<T extends Pick<PromotionAsset, "task_id" | "sort_order" | "created_at">>(assets: T[]) {
  const map = new Map<string, T[]>();
  for (const asset of [...assets].sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))) {
    map.set(asset.task_id, [...(map.get(asset.task_id) ?? []), asset]);
  }
  return map;
}
