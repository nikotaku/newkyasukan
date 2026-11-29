import type { CastHeroBanner } from "../src/lib/castHeroBanners.js";

// エステ魂のカバー画像（3枠）の、どの枠にどのバナーを入れるか。テスト: npm run test:estama（tests/estamaCoverBanners.test.ts）
// HPのトップと同じ並び：その日のセラピストのバナーが先、空いた枠にはHPの画像バナー（stores.settings.hero_banners）

export type CoverAssignment =
  | { slot: number; banner: CastHeroBanner; imageUrl?: undefined }
  | { slot: number; banner?: undefined; imageUrl: string };

/** HPの画像バナー（stores.settings.hero_banners）のうち、送れる画像（https）だけ */
export function heroBannerImages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item : item && typeof item === "object" ? (item as { image_url?: unknown; url?: unknown }).image_url ?? (item as { url?: unknown }).url : null))
    .filter((url): url is string => typeof url === "string" && /^https:\/\//.test(url))
    .filter((url, index, list) => list.indexOf(url) === index);
}

/**
 * 枠（小さい順）に、セラピストのバナーを先頭から入れ、残った枠にHPの画像バナーを入れる。
 * それでも枠が余れば、余った枠はそのまま（前の画像のまま）
 */
export function assignCoverSlots(slots: number[], banners: CastHeroBanner[], heroImages: string[] = []): CoverAssignment[] {
  const usable = [...new Set(slots)].filter((slot) => Number.isInteger(slot) && slot >= 1 && slot <= 3).sort((a, b) => a - b);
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
