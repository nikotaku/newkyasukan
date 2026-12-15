// エステ魂のトップバナー（カバー画像）を HP のトップバナーと揃える設定の、画面側の読み取り。
//   stores.settings.estama_cover_sync = { "enabled": true, "slots": [1, 2, 3] }
// サーバー側にも同じ決まり（server/estama-cover-slots.ts）がある。同じ結果になることは
// tests/estamaCoverBanners.test.ts で確かめる（サーバーは実行環境の都合で「.js」の import しか読めないため）。

export interface EstamaCoverSyncSettings {
  enabled: boolean;
  slots: number[];
}

/** エステ魂のカバー画像の枠は1〜3（3枠） */
export const ESTAMA_COVER_SLOTS = [1, 2, 3];
export const DEFAULT_ESTAMA_COVER_SYNC_SLOTS = [1, 2, 3];

const normalizedSlots = (value: unknown) => {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((slot) => Number.isInteger(slot) && slot >= 1 && slot <= 3))]
    .sort((a, b) => a - b);
};

/** 指定が無い店舗は「連動する（1〜3枠）」。明示的に false のときだけオフ */
export function parseEstamaCoverSync(value: unknown): EstamaCoverSyncSettings {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const slots = normalizedSlots(raw.slots);
  return {
    enabled: raw.enabled !== false,
    slots: slots.length ? slots : DEFAULT_ESTAMA_COVER_SYNC_SLOTS,
  };
}
