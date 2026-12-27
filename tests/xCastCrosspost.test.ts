import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  buildCastPostCopy,
  buildCastPostTitle,
  clipChars,
  convertXPhotoTo600Jpeg,
  fetchXPhoto,
  isAllowedXPhotoUrl,
} from "../server/x-cast-crosspost-core.ts";

test("タイトルは本文1行目（120文字まで）。空ならキャスト名、それも空なら無題", () => {
  assert.equal(buildCastPostTitle("おはよう♡\n今日も出勤です", "白石もえ"), "おはよう♡");
  assert.equal(buildCastPostTitle("   \n\n  ", "白石もえ"), "白石もえ");
  assert.equal(buildCastPostTitle("", ""), "無題");
  assert.equal(buildCastPostTitle(null, null), "無題");
  const long = "あ".repeat(130);
  assert.equal(Array.from(buildCastPostTitle(long, "x")).length, 120);
  const emoji = "🎀".repeat(130);
  const clipped = buildCastPostTitle(emoji, "x");
  assert.equal(Array.from(clipped).length, 120);
  assert.equal(clipped.includes("\uFFFD"), false);
  assert.equal(clipChars("🎀🎀", 1), "🎀");
});

test("本文はハッシュタグ・リンクをそのまま残し、前後の空白だけ整える", () => {
  const text = "\n  #メンエス #サンタコス\nhttps://m-sns.net/profile/@noa_sendaii  \n";
  const copy = buildCastPostCopy(text, "香山のあ");
  assert.equal(copy.title, "#メンエス #サンタコス");
  assert.equal(copy.body, "#メンエス #サンタコス\nhttps://m-sns.net/profile/@noa_sendaii");
  assert.equal(copy.o2Body, null);
});

test("O2の280文字（タイトル＋本文）に収まるときは o2Body なし、超えるときだけ O2用に切り出す", () => {
  const body = "あ".repeat(260);
  const fits = buildCastPostCopy(`短いタイトル\n${body}`, "キャスト");
  assert.equal(fits.o2Body, null);

  const longTitle = "タ".repeat(40);
  const longBody = `${longTitle}\n${"い".repeat(300)} #タグ https://enka-salon.jp/`;
  const over = buildCastPostCopy(longBody, "キャスト");
  assert.equal(over.body, longBody.trim());
  assert.ok(over.o2Body);
  assert.ok(Array.from(over.o2Body ?? "").length + Array.from(over.title).length + 1 <= 280);
  assert.ok(over.body.startsWith(over.o2Body ?? ""));
  assert.ok((over.o2Body ?? "").length > 200);
});

test("O2用の本文も絵文字の途中で切らない", () => {
  const text = `${"🎀".repeat(10)}\n${"🎀".repeat(300)}`;
  const copy = buildCastPostCopy(text, "キャスト");
  assert.ok(copy.o2Body);
  assert.equal(copy.o2Body?.includes("\uFFFD"), false);
  assert.ok(Array.from(copy.o2Body ?? "").length <= 280);
});

test("取得してよいXの写真URLは pbs.twimg.com の /media/ だけ", () => {
  assert.equal(isAllowedXPhotoUrl("https://pbs.twimg.com/media/HVxmH4LaoAAlFQL.jpg?name=orig"), true);
  assert.equal(isAllowedXPhotoUrl("https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/THUMB.jpg"), false);
  assert.equal(isAllowedXPhotoUrl("https://video.twimg.com/ext_tw_video/123/pu/vid/abc.mp4"), false);
  assert.equal(isAllowedXPhotoUrl("http://pbs.twimg.com/media/a.jpg"), false);
  assert.equal(isAllowedXPhotoUrl("https://evil.example/media/a.jpg"), false);
  assert.equal(isAllowedXPhotoUrl("not a url"), false);
});

test("Xの画像を取得し、JPEG・PNG・WebP以外や大きすぎる画像は拒否する", async () => {
  const okFetch = (async () => new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { "Content-Type": "image/jpeg" },
  })) as typeof fetch;
  const buffer = await fetchXPhoto("https://pbs.twimg.com/media/a.jpg?name=orig", okFetch);
  assert.equal(buffer.byteLength, 3);

  const htmlFetch = (async () => new Response("<html>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  })) as typeof fetch;
  await assert.rejects(() => fetchXPhoto("https://pbs.twimg.com/media/a.jpg?name=orig", htmlFetch), /JPEG・PNG・WebP/);

  const bigFetch = (async () => new Response(new Uint8Array(20), {
    status: 200,
    headers: { "Content-Type": "image/jpeg", "Content-Length": "20" },
  })) as typeof fetch;
  await assert.rejects(() => fetchXPhoto("https://pbs.twimg.com/media/a.jpg?name=orig", bigFetch, 10), /大きすぎます/);

  await assert.rejects(() => fetchXPhoto("https://evil.example/media/a.jpg", okFetch), /許可されていません/);
});

test("Xの画像を既存同時投稿と同じく600×600のJPEGに変換する（透明部分は白）", async () => {
  const source = await sharp({
    create: { width: 1200, height: 600, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } },
  }).png().toBuffer();
  const out = await convertXPhotoTo600Jpeg(source);
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 600);
  assert.equal(meta.height, 600);
  const stats = await sharp(out).stats();
  // 透明だった部分が白く埋まっている（全チャンネルが高い）
  assert.ok(stats.channels[0].mean > 240);
  assert.ok(stats.channels[1].mean > 240);
  assert.ok(stats.channels[2].mean > 240);
});
