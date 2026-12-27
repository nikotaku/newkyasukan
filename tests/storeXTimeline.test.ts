import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  O2_STORE_TEXT_MAX_CHARS,
  buildStoreO2Body,
  convertStoreXPhotoToJpeg,
  decideStoreO2OnInsert,
  isO2ImageRequiredError,
  normalizeStoreXHandle,
  pickStorePhotoUrls,
  storeXTimelineImagePath,
} from "../server/store-x-timeline-core.ts";

test("店舗のXの@IDは URL・@付き・IDだけのどれからでも取り出す", () => {
  assert.equal(normalizeStoreXHandle("https://x.com/enka_sendai3"), "enka_sendai3");
  assert.equal(normalizeStoreXHandle("https://twitter.com/enka_sendai3?s=21"), "enka_sendai3");
  assert.equal(normalizeStoreXHandle("@enka_sendai3"), "enka_sendai3");
  assert.equal(normalizeStoreXHandle("enka_sendai3"), "enka_sendai3");
  assert.equal(normalizeStoreXHandle(""), "");
  assert.equal(normalizeStoreXHandle(null), "");
  assert.equal(normalizeStoreXHandle("https://example.com/enka_sendai3"), "");
  assert.equal(normalizeStoreXHandle("https://x.com/"), "");
  assert.equal(normalizeStoreXHandle("not a handle"), "");
});

test("O2店舗の本文は280文字まで。収まるときは #ハッシュタグ・リンクをそのまま残す", () => {
  const fits = "【本日の出勤】\n#仙台メンエス #艶華\nhttps://enka-salon.jp/timeline";
  assert.equal(buildStoreO2Body(`  ${fits}  `), fits);
  assert.equal(Array.from(buildStoreO2Body(fits)).length <= O2_STORE_TEXT_MAX_CHARS, true);

  const long = `${"あ".repeat(300)} #タグ https://enka-salon.jp/`;
  const clipped = buildStoreO2Body(long);
  assert.equal(Array.from(clipped).length, O2_STORE_TEXT_MAX_CHARS);
  assert.ok(long.startsWith(clipped));

  const emoji = `🎀${"🎄".repeat(200)}`;
  const clippedEmoji = buildStoreO2Body(emoji);
  assert.equal(clippedEmoji.includes("\uFFFD"), false);
  assert.ok(Array.from(clippedEmoji).length <= O2_STORE_TEXT_MAX_CHARS);
  assert.equal(buildStoreO2Body(""), "");
  assert.equal(buildStoreO2Body(null), "");
});

test("Xの写真URLは pbs.twimg.com の /media/ だけを重複なし・4枚までにする", () => {
  const urls = pickStorePhotoUrls([
    "https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig",
    "https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig",
    "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/x.jpg",
    "https://video.twimg.com/ext_tw_video/1/vid/a.mp4",
    "https://evil.example/media/a.jpg",
    "https://pbs.twimg.com/media/a.jpg?name=orig",
    "https://pbs.twimg.com/media/b.jpg?name=orig",
    "https://pbs.twimg.com/media/c.jpg?name=orig",
    "https://pbs.twimg.com/media/d.jpg?name=orig",
  ]);
  assert.deepEqual(urls, [
    "https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig",
    "https://pbs.twimg.com/media/a.jpg?name=orig",
    "https://pbs.twimg.com/media/b.jpg?name=orig",
    "https://pbs.twimg.com/media/c.jpg?name=orig",
  ]);
});

test("Xの写真は縦横比を保って長辺1200px以下のJPEGにする（小さい写真は拡大しない）", async () => {
  const wide = await sharp({ create: { width: 2400, height: 1200, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const out = await convertStoreXPhotoToJpeg(wide);
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 1200);
  assert.equal(meta.height, 600);
  const stats = await sharp(out).stats();
  assert.ok(stats.channels[0].mean > 240);

  const small = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 10, g: 20, b: 30 } } }).jpeg().toBuffer();
  const smallOut = await convertStoreXPhotoToJpeg(small);
  const smallMeta = await sharp(smallOut).metadata();
  assert.equal(smallMeta.width, 400);
  assert.equal(smallMeta.height, 300);
});

test("取り込んだX投稿は、O2がオフ・開始前・本文なしのときO2へ回さない", () => {
  const postedAt = "2026-12-25T06:50:27.000Z";
  assert.deepEqual(
    decideStoreO2OnInsert({ text: "もえサンタ🎄", postedAt, o2Enabled: false, o2StartedAt: null }),
    { skip: true, reason: "O2自動転送がオフのため転送していません" },
  );
  assert.deepEqual(
    decideStoreO2OnInsert({ text: "もえサンタ🎄", postedAt, o2Enabled: true, o2StartedAt: "2026-12-25T07:00:00.000Z" }),
    { skip: true, reason: "O2自動転送を開始する前の投稿のためスキップしました" },
  );
  assert.deepEqual(
    decideStoreO2OnInsert({ text: "   ", postedAt, o2Enabled: true, o2StartedAt: "2026-12-25T06:00:00.000Z" }),
    { skip: true, reason: "本文が空のためO2へ転送しません" },
  );
  assert.deepEqual(
    decideStoreO2OnInsert({ text: "もえサンタ🎄", postedAt, o2Enabled: true, o2StartedAt: "2026-12-25T06:00:00.000Z" }),
    { skip: false, reason: null },
  );
  assert.deepEqual(
    decideStoreO2OnInsert({ text: "もえサンタ🎄", postedAt, o2Enabled: true, o2StartedAt: null }),
    { skip: false, reason: null },
  );
});

test("O2店舗が画像必須で受け付けなかった文を見分ける", () => {
  assert.equal(isO2ImageRequiredError("画像は必須です"), true);
  assert.equal(isO2ImageRequiredError("画像を選択してください"), true);
  assert.equal(isO2ImageRequiredError("投稿には画像が必要です"), true);
  assert.equal(isO2ImageRequiredError("ポイントが不足しています"), false);
  assert.equal(isO2ImageRequiredError("画像は最大3枚までです"), false);
  assert.equal(isO2ImageRequiredError(""), false);
});

test("画像の保存先は店舗・X投稿ごとに決まったパス", () => {
  assert.equal(
    storeXTimelineImagePath("404499ab-5350-490f-9608-5814faffda6f", "2136489761217159603", 0),
    "store-x-timeline/404499ab-5350-490f-9608-5814faffda6f/2136489761217159603-1.jpg",
  );
});
