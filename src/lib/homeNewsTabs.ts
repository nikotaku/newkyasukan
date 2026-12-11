// 公開HPトップ（EnkaHome）の「NEWS / 艶華からのお知らせ」セクションで使う4タブの定義と表示用の小道具。
// タブの並び・文言はここだけを見れば分かるようにし、表示の有無は各タブの中身の件数で決める。

export type HomeNewsTabId = "news" | "diary" | "coupon" | "blog";

export interface HomeNewsTab {
  id: HomeNewsTabId;
  label: string;
  /** 中身が0件のときに出す案内 */
  emptyMessage: string;
}

export const HOME_NEWS_TABS: readonly HomeNewsTab[] = [
  { id: "news", label: "ニュース", emptyMessage: "新しいお知らせはありません" },
  { id: "diary", label: "写メ日記", emptyMessage: "現在公開中の写メ日記はありません" },
  { id: "coupon", label: "お得なクーポン", emptyMessage: "現在ご利用いただけるクーポンはありません" },
  { id: "blog", label: "店長ブログ", emptyMessage: "店長ブログは準備中です" },
] as const;

export const DEFAULT_HOME_NEWS_TAB: HomeNewsTabId = "news";

const JST_TIMESTAMP = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 写メ日記の投稿日時を「12/11 11:51」の形にする（日本時間） */
export const formatDiaryTimestamp = (value: string | null | undefined): string => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return JST_TIMESTAMP.format(date).replace(/\s+/g, " ");
};

/** 写メ日記のサムネイル（image_urls の1枚目 → image_url の順で使えるものを返す） */
export const diaryThumbnailUrl = (
  imageUrls: string[] | null | undefined,
  imageUrl: string | null | undefined,
): string | null => {
  const fromList = (imageUrls ?? []).find((url) => typeof url === "string" && url.trim().length > 0);
  if (fromList) return fromList;
  if (typeof imageUrl === "string" && imageUrl.trim().length > 0) return imageUrl;
  return null;
};

export interface HomeNewsContentCounts {
  news: number;
  diary: number;
  coupon: number;
  blog: number;
}

/** 4タブのどれかに中身があればセクションを出す（ニュースが0件でも写メ日記などがあれば表示する） */
export const hasHomeNewsContent = (counts: HomeNewsContentCounts): boolean =>
  HOME_NEWS_TABS.some((tab) => counts[tab.id] > 0);

/** タブ内のクーポン件数（有効クーポン＋キャンペーン記事＋キャンペーンバナー） */
export const couponTabCount = (discounts: number, campaignArticles: number, campaignBanners: number): number =>
  Math.max(0, discounts) + Math.max(0, campaignArticles) + Math.max(0, campaignBanners);
