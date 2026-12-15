import type { CastHeroBanner } from "./castHeroBanners.js";

// エステ魂のカバー画像（店舗ページ上部のスライド・3枠）に何を入れるか。テスト: npm run test:estama
// ・HPのトップバナーと揃える連動（estama_cover_sync・既定オン）：HPの画像バナーを上から順に、選んだ枠へ同じ並びで入れる
// ・毎日の入れ替え（estama_cover_banners・既定オフ）：その日のセラピストのバナーが先、空いた枠にはHPの画像バナー
//
// 画面（src/components/EstamaCoverSyncCard.tsx）が使う決まりは src/lib/estamaCoverSync.ts にもある。
// サーバー側（Vercel・GitHub Actions のランナー）はこのファイルを読み込み、テストもこのファイルを使うので、
// 同じ決まりが2か所にある。ずれていないことは tests/estamaCoverBanners.test.ts で確かめる。

export type CoverAssignment =
  | { slot: number; banner: CastHeroBanner; imageUrl?: undefined }
  | { slot: number; banner?: undefined; imageUrl: string };

/**
 * HPのトップバナー（カバー画像）を HP のトップバナーと揃える設定。
 *   stores.settings.estama_cover_sync = { "enabled": true, "slots": [1, 2, 3] }
 * 指定が無い店舗は「連動する（3枠すべて）」として扱う（農さんの「HPのトップバナーとえすたまのトップバナーは揃えて自動連動」）。
 * 毎日入れ替える estama_cover_banners とは別の設定で、こちらがオンのあいだはそちらは動かさない。
 */
export interface EstamaCoverSyncSettings {
  enabled: boolean;
  slots: number[];
}

export const DEFAULT_ESTAMA_COVER_SYNC_SLOTS = [1, 2, 3];
export const ESTAMA_COVER_SLOTS = [1, 2, 3];

const normalizedSlots = (value: unknown) => {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((slot) => Number.isInteger(slot) && slot >= 1 && slot <= 3))]
    .sort((a, b) => a - b);
};

export function parseEstamaCoverSync(value: unknown): EstamaCoverSyncSettings {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const slots = normalizedSlots(raw.slots);
  return {
    enabled: raw.enabled !== false,
    slots: slots.length ? slots : DEFAULT_ESTAMA_COVER_SYNC_SLOTS,
  };
}

/** HPの画像バナー（stores.settings.hero_banners）のうち、送れる画像（https）だけ */
export function heroBannerImages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item : item && typeof item === "object" ? (item as { image_url?: unknown; url?: unknown }).image_url ?? (item as { url?: unknown }).url : null))
    .filter((url): url is string => typeof url === "string" && /^https:\/\//.test(url))
    .filter((url, index, list) => list.indexOf(url) === index);
}

/**
 * HPのトップバナー（上から順）を、選んだ枠へ上から順に入れる。枠より画像が多いときは先頭の枠の数だけ。
 * 画像が枠より少ないときは、余った枠はそのまま（エステ魂で入れた画像を消さない）。
 */
export function syncCoverAssignments(slots: number[], heroImages: string[]): CoverAssignment[] {
  return normalizedSlots(slots)
    .slice(0, heroImages.length)
    .map((slot, index) => ({ slot, imageUrl: heroImages[index] }) as CoverAssignment);
}

/**
 * 枠（小さい順）に、セラピストのバナーを先頭から入れ、残った枠にHPの画像バナーを入れる。
 * それでも枠が余れば、余った枠はそのまま（前の画像のまま）
 */
export function assignCoverSlots(slots: number[], banners: CastHeroBanner[], heroImages: string[] = []): CoverAssignment[] {
  const usable = normalizedSlots(slots);
  const items: Array<{ banner: CastHeroBanner } | { imageUrl: string }> = [
    ...banners.map((banner) => ({ banner })),
    ...heroImages.map((imageUrl) => ({ imageUrl })),
  ];
  return usable.slice(0, items.length).map((slot, index) => ({ slot, ...items[index] }) as CoverAssignment);
}

/** バナーを画像にする画面（HPの /banner-render）のURL */
export function bannerRenderUrl(siteUrl: string, storeId: string, date: string, castId: string) {
  const params = new URLSearchParams({ store: storeId, date, cast: castId });
  return `${siteUrl.replace(/\/$/, "")}/banner-render?${params.toString()}`;
}
