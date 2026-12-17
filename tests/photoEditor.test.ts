import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adjustPixels,
  clampOffsets,
  frameSize,
  initialPhotoEditState,
  offsetLimits,
  rotatedSize,
} from "../src/lib/photoEditor.ts";

test("回転すると幅と高さが入れ替わる", () => {
  assert.deepEqual(rotatedSize(1200, 1600, 90), { width: 1600, height: 1200 });
  assert.deepEqual(rotatedSize(1200, 1600, 180), { width: 1200, height: 1600 });
});

test("枠の大きさは比率に合わせ、元の画像より大きくしない", () => {
  const base = initialPhotoEditState();
  assert.deepEqual(frameSize(1200, 1600, { ...base, aspect: "original" }, 2000), { width: 1200, height: 1600 });
  assert.deepEqual(frameSize(1200, 1600, { ...base, aspect: "1:1" }, 2000), { width: 1600, height: 1600 });
  assert.deepEqual(frameSize(3000, 4000, { ...base, aspect: "3:4" }, 2000), { width: 1500, height: 2000 });
  assert.deepEqual(frameSize(1200, 1600, { ...base, aspect: "original", rotation: 90 }, 800), { width: 800, height: 600 });
});

test("寄っていないときは、比率が同じなら動かせない", () => {
  const base = initialPhotoEditState();
  assert.deepEqual(offsetLimits(1200, 1600, base), { x: 0, y: 0 });
  const clamped = clampOffsets({ width: 1200, height: 1600 }, { ...base, offsetX: 0.3 });
  assert.equal(clamped.offsetX, 0);
});

test("寄ると動かせる幅が増え、限度で止まる", () => {
  const base = { ...initialPhotoEditState(), zoom: 2 };
  const limit = offsetLimits(1200, 1600, base);
  assert.ok(Math.abs(limit.x - 0.5) < 1e-9);
  const clamped = clampOffsets({ width: 1200, height: 1600 }, { ...base, offsetX: 0.9, offsetY: -0.9 });
  assert.ok(Math.abs(clamped.offsetX - 0.5) < 1e-9);
  assert.ok(Math.abs(clamped.offsetY + 0.5) < 1e-9);
});

test("明るさ・彩度の調整", () => {
  const px = new Uint8ClampedArray([100, 100, 100, 255]);
  adjustPixels(px, 50, 0, 0);
  assert.equal(px[0], 164);
  const color = new Uint8ClampedArray([200, 100, 50, 255]);
  adjustPixels(color, 0, 0, -100);
  assert.equal(color[0], color[1]);
  assert.equal(color[1], color[2]);
  const same = new Uint8ClampedArray([10, 20, 30, 255]);
  adjustPixels(same, 0, 0, 0);
  assert.deepEqual([...same], [10, 20, 30, 255]);
});

test("なぞった2点から残す楕円を作る（小さすぎない）", async () => {
  const { ellipseFromDrag } = await import("../src/lib/photoEditor.ts");
  assert.deepEqual(ellipseFromDrag({ x: 0.2, y: 0.1 }, { x: 0.8, y: 0.9 }), { x: 0.5, y: 0.5, rx: 0.30000000000000004, ry: 0.4 });
  const tiny = ellipseFromDrag({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 });
  assert.equal(tiny.rx, 0.03);
  assert.equal(tiny.ry, 0.03);
});

test("白ぼかしの粒は同じ位置なら毎回同じ並びになる", async () => {
  const { seededRandom } = await import("../src/lib/photoEditor.ts");
  const a = seededRandom(12345);
  const b = seededRandom(12345);
  const seqA = [a(), a(), a()];
  assert.deepEqual(seqA, [b(), b(), b()]);
  assert.ok(seqA.every((v) => v >= 0 && v < 1));
  assert.notDeepEqual(seqA, [seededRandom(999)(), 0, 0]);
});

test("人の確からしさからマスクの濃さを作る（迷う所は人に寄せる）", async () => {
  const { personAlpha } = await import("../src/lib/subjectSegmentation.ts");
  const alpha = personAlpha(new Float32Array([0, 0.2, 0.5, 0.75, 1]));
  assert.deepEqual([3, 7, 11, 15, 19].map((i) => alpha[i]), [0, 0, 128, 255, 255]);
});

test("背景モザイクのマスクはふちをくっきりそろえる", async () => {
  const { sharpenAlpha } = await import("../src/lib/photoEditor.ts");
  assert.equal(sharpenAlpha(90, [0.42, 0.58]), 0);
  assert.ok(Math.abs(sharpenAlpha(128, [0.42, 0.58]) - 128) < 8);
  assert.equal(sharpenAlpha(170, [0.42, 0.58]), 255);
});

test("まわりの平均（箱ぼかし）は端で暗くならず、平らな所は変えない", async () => {
  const { boxMean } = await import("../src/lib/maskRefine.ts");
  const flat = new Float32Array(5 * 4).fill(0.6);
  const out = boxMean(flat, 5, 4, 2);
  assert.ok(out.every((v) => Math.abs(v - 0.6) < 1e-6));
  // 1列だけ明るい：横の平均は端でも数えた分だけで割る
  const line = new Float32Array([1, 0, 0, 0, 0]);
  const row = boxMean(line, 5, 1, 1);
  assert.ok(Math.abs(row[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(row[1] - 1 / 3) < 1e-6);
  assert.equal(row[3], 0);
});

test("ガウスぼかしに近い3回の箱ぼかしの半径", async () => {
  const { boxRadiiForGauss } = await import("../src/lib/maskRefine.ts");
  const radii = boxRadiiForGauss(10);
  assert.equal(radii.length, 3);
  // 3回の箱（幅 2r+1）の分散の合計が σ² に近い
  const variance = radii.reduce((sum, r) => sum + ((2 * r + 1) ** 2 - 1) / 12, 0);
  assert.ok(Math.abs(Math.sqrt(variance) - 10) < 1);
  assert.deepEqual(boxRadiiForGauss(0), [0, 0, 0]);
});

test("人のマスクのふちを写真の色の境目に合わせる", async () => {
  const { refineSubjectMask } = await import("../src/lib/maskRefine.ts");
  // 長い辺 1024（実際に見分ける大きさ）。左 500 列が人（赤）、右が背景（青）。
  // モデルのマスクは境目が 8 列ずれて、16 列かけてぼやけている
  const w = 1024;
  const h = 4;
  const guide = new Uint8ClampedArray(w * h * 4);
  const coarse = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const person = x < 500;
      guide[i * 4] = person ? 220 : 40;
      guide[i * 4 + 1] = 60;
      guide[i * 4 + 2] = person ? 50 : 200;
      guide[i * 4 + 3] = 255;
      coarse[i] = Math.min(1, Math.max(0, (516 - x) / 16));
    }
  }
  const refined = refineSubjectMask(coarse, w, h, guide, w, h);
  const at = (x: number) => refined[2 * w + x];
  // 境目のすぐ外の背景は消え、すぐ内側の人は残る（ぼやけたままだと背景に人の形が食い込む）
  assert.ok(coarse[2 * w + 504] > 0.7 && at(504) < 0.15, `背景 ${at(504)}`);
  assert.ok(at(496) > 0.9, `人 ${at(496)}`);
  assert.ok(at(100) > 0.99);
  assert.ok(at(900) < 0.01);
});

test("小さいマスクを広げる（同じ値はそのまま・端はそろえる）", async () => {
  const { resizeBilinear } = await import("../src/lib/maskRefine.ts");
  const out = resizeBilinear(new Float32Array([0, 1, 0, 1]), 2, 2, 4, 2);
  assert.deepEqual([...out.slice(0, 4)], [0, 0.25, 0.75, 1]);
  assert.deepEqual([...resizeBilinear(new Float32Array([0.3]), 1, 1, 3, 3)], Array(9).fill(Float32Array.from([0.3])[0]));
});

test("光の量と sRGB の行き来・ポートレートのぼかしの強さ", async () => {
  const { SRGB_TO_LINEAR, linearToSrgb, portraitSigma } = await import("../src/lib/maskRefine.ts");
  for (const v of [0, 12, 128, 200, 255]) assert.equal(linearToSrgb(SRGB_TO_LINEAR[v]), v);
  assert.equal(linearToSrgb(1.7), 255);
  assert.equal(linearToSrgb(-1), 0);
  assert.ok(Math.abs(portraitSigma(50, 2000) - 24) < 1e-9);
  assert.ok(portraitSigma(100, 2000) > portraitSigma(50, 2000));
  assert.equal(portraitSigma(500, 1000), portraitSigma(100, 1000));
});

test("白ぼかしの強さ：既定は今までと同じ白さ、弱いほど透け、強いほどまっ白な範囲が広い", async () => {
  const { DEFAULT_GLOW_STRENGTH, glowLook } = await import("../src/lib/photoEditor.ts");
  const base = glowLook(DEFAULT_GLOW_STRENGTH);
  assert.ok(Math.abs(base.white - 0.98) < 1e-9);
  assert.ok(Math.abs(base.core - 0.35) < 1e-9);
  assert.equal(base.sparkle, 1);
  const weak = glowLook(1);
  const strong = glowLook(100);
  assert.ok(weak.white < 0.25 && weak.white > 0);
  assert.ok(strong.white <= 1 && strong.white > base.white);
  assert.ok(strong.core > base.core && strong.core < 1);
  assert.ok(weak.blur < base.blur && base.blur < strong.blur);
  let prev = glowLook(1).white;
  for (let s = 2; s <= 100; s++) {
    const w = glowLook(s).white;
    assert.ok(w >= prev);
    prev = w;
  }
  // 範囲の外・壊れた値は端か既定にそろえる
  assert.deepEqual(glowLook(-5), glowLook(1));
  assert.deepEqual(glowLook(500), glowLook(100));
  assert.deepEqual(glowLook(Number.NaN), base);
});
