import assert from "node:assert/strict";
import test from "node:test";

import { buildImagePdf, dataUrlToBytes, type PdfImagePage } from "../src/lib/imagePdf.ts";

const fakeJpeg = (length = 64) => {
  const bytes = new Uint8Array(length);
  bytes[0] = 0xff; bytes[1] = 0xd8;
  bytes[length - 2] = 0xff; bytes[length - 1] = 0xd9;
  return bytes;
};

const page = (width = 1200, height = 1696): PdfImagePage => ({ jpeg: fakeJpeg(), width, height });

const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

test("2ページのPDFを作る", () => {
  const pdf = buildImagePdf([page(), page(1200, 1420)], "月次締めレポート 2026年11月");
  const text = decode(pdf);
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.trimEnd().endsWith("%%EOF"));
  assert.equal((text.match(/\/Type \/Page\b/g) ?? []).length, 2);
  assert.ok(text.includes("/Count 2"));
  assert.equal((text.match(/\/Subtype \/Image/g) ?? []).length, 2);
  assert.equal((text.match(/\/Filter \/DCTDecode/g) ?? []).length, 2);
  assert.ok(text.includes("/Root 1 0 R"));
});

test("ページの高さは画像の縦横比から決まる（幅はA4）", () => {
  const pdf = buildImagePdf([page(1200, 1696)], "テスト");
  const text = decode(pdf);
  // 595.28 * 1696 / 1200 = 841.33
  assert.ok(text.includes("/MediaBox [0 0 595.28 841.33]"), text.match(/\/MediaBox \[[^\]]+\]/)?.[0]);
});

test("JPEGのバイト列がそのまま入り、Lengthが合う", () => {
  const jpeg = fakeJpeg(128);
  const pdf = buildImagePdf([{ jpeg, width: 10, height: 20 }], "テスト");
  const text = decode(pdf);
  assert.ok(text.includes("/Length 128"));
  // stream の中身がそのまま（先頭の SOI を確認）
  const streamAt = text.indexOf("/Filter /DCTDecode /Length 128 >>\nstream\n") + "/Filter /DCTDecode /Length 128 >>\nstream\n".length;
  assert.equal(pdf[streamAt], 0xff);
  assert.equal(pdf[streamAt + 1], 0xd8);
  assert.equal(pdf[streamAt + 128 - 2], 0xff);
  assert.equal(pdf[streamAt + 128 - 1], 0xd9);
});

test("xref のオフセットがオブジェクトの位置を指す", () => {
  const pdf = buildImagePdf([page(), page()], "テスト");
  const text = decode(pdf);
  const xrefStart = Number(text.match(/startxref\n(\d+)/)![1]);
  assert.equal(text.slice(xrefStart, xrefStart + 4), "xref");
  const entries = text.slice(xrefStart).split("\n").filter((line) => /^\d{10} 00000 n $/.test(line));
  assert.equal(entries.length, 2 + 2 * 3 + 1); // カタログ・ページツリー・各3オブジェクト・情報
  for (const entry of entries) {
    const offset = Number(entry.slice(0, 10));
    assert.match(text.slice(offset, offset + 40), /^\d+ 0 obj/);
  }
});

test("ページが無いときはエラー", () => {
  assert.throws(() => buildImagePdf([], "テスト"), /ページがありません/);
});

test("data URL をバイト列に戻す", () => {
  const bytes = dataUrlToBytes("data:image/jpeg;base64,/9j/2Q==");
  assert.deepEqual([...bytes], [0xff, 0xd8, 0xff, 0xd9]);
});
