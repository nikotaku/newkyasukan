import assert from "node:assert/strict";
import test from "node:test";
import {
  bookingPath,
  isBookingPath,
  isInternalCtaSource,
  readInternalCta,
  withBookingUtm,
} from "../src/lib/bookingAttribution.ts";

const NEWS = { source: "hp_news", medium: "article", campaign: "article-123", content: "news_article" };

test("予約フォームのパスを判定する", () => {
  ["/booking", "/booking?castId=x", "/book/keika", "/r/3155fd7c", "/booking/"].forEach((path) => {
    assert.equal(isBookingPath(path), true, path);
  });
  ["/", "/campaigns", "/casts/1", "/blog/abc", "/system"].forEach((path) => {
    assert.equal(isBookingPath(path), false, path);
  });
});

test("HP内導線のタグだけ内部CTAとみなす", () => {
  ["hp_news", "hp_blog", "hp_coupon", "hp_home"].forEach((source) => {
    assert.equal(isInternalCtaSource(source), true, source);
  });
  ["google", "line", "o2", "", "hp-news", null].forEach((source) => {
    assert.equal(isInternalCtaSource(source), false, String(source));
  });
});

test("予約リンクにUTMを付ける（既存クエリは残す）", () => {
  assert.equal(
    withBookingUtm("/booking?castId=abc&date=2026-12-11", NEWS),
    "/booking?castId=abc&date=2026-12-11&utm_source=hp_news&utm_medium=article&utm_campaign=article-123&utm_content=news_article",
  );
});

test("URL未設定なら /booking にタグを付ける", () => {
  assert.equal(
    withBookingUtm("", NEWS),
    "/booking?utm_source=hp_news&utm_medium=article&utm_campaign=article-123&utm_content=news_article",
  );
});

test("自サイトの絶対URLにもタグを付ける", () => {
  const tagged = withBookingUtm("https://enka-salon.jp/booking", NEWS);
  assert.match(tagged, /^https:\/\/enka-salon\.jp\/booking\?/);
  assert.match(tagged, /utm_source=hp_news/);
});

test("外部サイト・予約フォーム以外はそのまま返す", () => {
  assert.equal(withBookingUtm("https://example.com/booking", NEWS), "https://example.com/booking");
  assert.equal(withBookingUtm("/campaigns", NEWS), "/campaigns");
  assert.equal(withBookingUtm("/casts/abc", NEWS), "/casts/abc");
});

test("専用予約フォーム (/r/:id) にもタグを付ける", () => {
  const tagged = withBookingUtm("/r/3155fd7c", { source: "hp_home", medium: "hero", campaign: "ririka_momoka_banner" });
  assert.equal(tagged, "/r/3155fd7c?utm_source=hp_home&utm_medium=hero&utm_campaign=ririka_momoka_banner");
});

test("予約ページのURLから内部CTAを読む", () => {
  assert.deepEqual(readInternalCta("?utm_source=hp_blog&utm_medium=article&utm_campaign=my-post", "/booking"), {
    source: "hp_blog",
    medium: "article",
    campaign: "my-post",
    content: "",
  });
});

test("外部媒体のタグや予約ページ以外では内部CTAを返さない", () => {
  assert.equal(readInternalCta("?utm_source=instagram&utm_medium=social", "/booking"), null);
  assert.equal(readInternalCta("?utm_source=hp_news", "/campaigns"), null);
  assert.equal(readInternalCta("", "/booking"), null);
});

test("bookingPath はクエリ付きでも組み立てられる", () => {
  assert.equal(
    bookingPath({ source: "hp_coupon", medium: "cta", campaign: "coupon_abc" }, "castId=1"),
    "/booking?castId=1&utm_source=hp_coupon&utm_medium=cta&utm_campaign=coupon_abc",
  );
});
