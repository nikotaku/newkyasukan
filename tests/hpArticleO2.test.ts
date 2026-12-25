import assert from "node:assert/strict";
import test from "node:test";

import { buildO2NewsBody, O2_NEWS_MAX_LENGTH, pickO2NewsImage, plainArticleText } from "../src/lib/hpArticleO2.ts";

test("短い記事はタイトルと本文をそのまま", () => {
  assert.equal(buildO2NewsBody("新人入店", "## ようこそ\n**明るい**子です", "https://example.com/"), "【新人入店】\n\nようこそ\n明るい子です");
});

test("長い記事は切って最後にHPのリンクを付ける", () => {
  const body = buildO2NewsBody("お知らせ", "あ".repeat(2000), "https://example.com/", 200);
  assert.equal(body.length, 200);
  assert.ok(body.endsWith("…\n\n続きはHPで👇\nhttps://example.com/"));
  assert.ok(body.startsWith("【お知らせ】"));
});

test("O2の既定の上限は280文字以内に収める", () => {
  assert.equal(O2_NEWS_MAX_LENGTH, 280);
  const long = "✨セラピスト紹介✨\n望月せな（22歳）\n" + "明るくて話しやすいと好評です。".repeat(50);
  const body = buildO2NewsBody("【紹介】望月せな(22) Eカップ・上品", long, "https://enka-salon.jp/");
  assert.ok(body.length <= 280, `body length ${body.length}`);
  assert.ok(body.startsWith("【【紹介】望月せな(22) Eカップ・上品】"));
  assert.ok(body.endsWith("…\n\n続きはHPで👇\nhttps://enka-salon.jp/"));
});

test("長い本文は文の切れ目で切り、絵文字の途中で切らない", () => {
  const sentence = "本日の出勤は3名です。ご予約をお待ちしています。";
  const body = buildO2NewsBody("本日の出勤", sentence.repeat(20), "https://enka-salon.jp/");
  assert.ok(body.length <= 280);
  assert.ok(body.includes("。…\n\n続きはHPで👇"));
  // サロゲートペアの片割れだけで終わらない（壊れた文字を残さない）
  const brokenPair = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(brokenPair.test(body), false);

  const beforeEmoji = "あ".repeat(O2_NEWS_MAX_LENGTH - "…\n\n続きはHPで👇\nhttps://enka-salon.jp/".length - 1);
  const emojiBody = buildO2NewsBody("題", beforeEmoji + "🌸🌸🌸", "https://enka-salon.jp/");
  assert.ok(emojiBody.length <= 280);
  assert.equal(brokenPair.test(emojiBody), false);
});

test("画像は記事の1枚目、無ければお店の画像。許可されていない置き場所は使わない", () => {
  const store = "https://abc.supabase.co/storage/v1/object/public/x/hero.jpg";
  assert.equal(pickO2NewsImage(["https://abc.supabase.co/a.jpg"], [store]), "https://abc.supabase.co/a.jpg");
  assert.equal(pickO2NewsImage([], [null, store]), store);
  assert.equal(pickO2NewsImage(["https://evil.example/a.jpg"], ["http://abc.supabase.co/b.jpg"]), null);
});

test("本文の記号を外す", () => {
  assert.equal(plainArticleText("[予約](https://x) ![img](y)\n\n\n\n#見出し"), "予約\n\n見出し");
});

test("Cloudflare R2（media.enka-salon.jp）の画像も O2 に送れる", () => {
  const store = "https://media.enka-salon.jp/cast-photos/image-stock/hero.jpg";
  assert.equal(pickO2NewsImage([], [store]), store);
  assert.equal(pickO2NewsImage(["https://media.enka-salon.jp/article-images/a.jpg"], [store]), "https://media.enka-salon.jp/article-images/a.jpg");
});
