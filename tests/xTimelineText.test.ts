import assert from "node:assert/strict";
import test from "node:test";
import { formatXTimelineDate, splitXText, storeHandleFromSnsUrl } from "../src/lib/xTimelineText.ts";

test("Xの本文を素の文字・URL・#ハッシュタグに分ける（本文は変えない）", () => {
  const text = "本日の出勤🌸\n#仙台メンエス #艶華\nご予約は https://enka-salon.jp/booking から！";
  const tokens = splitXText(text);
  assert.equal(tokens.map((token) => token.value).join(""), text);
  const hashtags = tokens.filter((token) => token.type === "hashtag").map((token) => token.value);
  assert.deepEqual(hashtags, ["#仙台メンエス", "#艶華"]);
  const urls = tokens.filter((token) => token.type === "url");
  assert.equal(urls.length, 1);
  assert.equal(urls[0].value, "https://enka-salon.jp/booking");
  assert.equal(urls[0].href, "https://enka-salon.jp/booking");
});

test("URLの末尾の句読点はリンクに含めない", () => {
  const tokens = splitXText("詳細はhttps://enka-salon.jp/、見てね");
  const url = tokens.find((token) => token.type === "url");
  assert.equal(url?.value, "https://enka-salon.jp/");
  assert.equal(tokens.map((token) => token.value).join(""), "詳細はhttps://enka-salon.jp/、見てね");
});

test("日時は日本時間の 年/月/日 時:分 で出す", () => {
  assert.equal(formatXTimelineDate("2026-12-25T06:50:27.000Z"), "2026/12/25 15:50");
  assert.equal(formatXTimelineDate(""), "");
  assert.equal(formatXTimelineDate("not a date"), "");
});

test("HPのSNSリンク（X）から@IDを取り出す", () => {
  assert.equal(storeHandleFromSnsUrl("https://x.com/enka_sendai3"), "enka_sendai3");
  assert.equal(storeHandleFromSnsUrl("@enka_sendai3"), "enka_sendai3");
  assert.equal(storeHandleFromSnsUrl("https://example.com/x"), "");
  assert.equal(storeHandleFromSnsUrl(""), "");
});
