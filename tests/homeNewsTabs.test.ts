import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_HOME_NEWS_TAB,
  HOME_NEWS_TABS,
  couponTabCount,
  diaryThumbnailUrl,
  formatDiaryTimestamp,
  hasHomeNewsContent,
} from "../src/lib/homeNewsTabs.ts";

test("4タブは左からニュース・写メ日記・お得なクーポン・店長ブログ、初期選択はニュース", () => {
  assert.deepEqual(
    HOME_NEWS_TABS.map((tab) => tab.label),
    ["ニュース", "写メ日記", "お得なクーポン", "店長ブログ"],
  );
  assert.deepEqual(
    HOME_NEWS_TABS.map((tab) => tab.id),
    ["news", "diary", "coupon", "blog"],
  );
  assert.equal(DEFAULT_HOME_NEWS_TAB, "news");
});

test("写メ日記の投稿日時は日本時間で M/D HH:MM", () => {
  assert.equal(formatDiaryTimestamp("2026-12-11T04:31:00.000Z"), "12/11 13:31");
  assert.equal(formatDiaryTimestamp("2026-12-11T02:51:27.343587+00:00"), "12/11 11:51");
  assert.equal(formatDiaryTimestamp("2026-01-01T15:05:00.000Z"), "1/2 00:05");
});

test("日時が空・不正なら空文字", () => {
  assert.equal(formatDiaryTimestamp(null), "");
  assert.equal(formatDiaryTimestamp(""), "");
  assert.equal(formatDiaryTimestamp("not-a-date"), "");
});

test("サムネイルは image_urls の1枚目、無ければ image_url", () => {
  assert.equal(diaryThumbnailUrl(["a.jpg", "b.jpg"], "c.jpg"), "a.jpg");
  assert.equal(diaryThumbnailUrl([], "c.jpg"), "c.jpg");
  assert.equal(diaryThumbnailUrl(null, "c.jpg"), "c.jpg");
  assert.equal(diaryThumbnailUrl(null, null), null);
  assert.equal(diaryThumbnailUrl(["", " "], ""), null);
});

test("ニュースが0件でも他のタブに中身があればセクションを出す", () => {
  assert.equal(hasHomeNewsContent({ news: 0, diary: 6, coupon: 0, blog: 0 }), true);
  assert.equal(hasHomeNewsContent({ news: 0, diary: 0, coupon: 2, blog: 0 }), true);
  assert.equal(hasHomeNewsContent({ news: 1, diary: 0, coupon: 0, blog: 0 }), true);
  assert.equal(hasHomeNewsContent({ news: 0, diary: 0, coupon: 0, blog: 0 }), false);
});

test("クーポンタブの件数はクーポン＋キャンペーン記事＋バナー", () => {
  assert.equal(couponTabCount(6, 2, 2), 10);
  assert.equal(couponTabCount(0, 0, 0), 0);
  assert.equal(couponTabCount(-1, 1, 0), 1);
});
