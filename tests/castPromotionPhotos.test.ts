import { test } from "node:test";
import assert from "node:assert/strict";
import {
  promotionPhotoCount, promotionPhotoError, promotionPhotoExtension, promotionPhotoFileName,
  promotionPhotoFolder, promotionPhotoPath, promotionPhotoStoragePath, PROMOTION_PHOTO_MAX_BYTES,
} from "../src/lib/castPromotionPhotos.ts";

const CAST = "7d1f4a1e-0000-4000-8000-000000000001";

test("置くファイルの拡張子：ファイル名 → 形式 → jpg の順に見る", () => {
  assert.equal(promotionPhotoExtension({ name: "IMG_0001.JPEG", type: "image/jpeg" }), "jpeg");
  assert.equal(promotionPhotoExtension({ name: "photo", type: "image/png" }), "png");
  assert.equal(promotionPhotoExtension({ name: "IMG_0002.HEIC", type: "" }), "heic");
  assert.equal(promotionPhotoExtension({ name: "noext", type: "" }), "jpg");
  assert.equal(promotionPhotoExtension({ name: "怪しい.exe", type: "image/webp" }), "webp");
});

test("保存先は promotion-folder/<cast_id>/<写真のid>.<拡張子>", () => {
  assert.equal(promotionPhotoFolder(CAST), `promotion-folder/${CAST}`);
  assert.equal(
    promotionPhotoPath(CAST, "abc", { name: "宣伝.png", type: "image/png" }),
    `promotion-folder/${CAST}/abc.png`,
  );
});

test("公開URLからストレージのパスを取り出す（このフォルダ以外は null）", () => {
  const url = `https://example.supabase.co/storage/v1/object/public/cast-photos/promotion-folder/${CAST}/abc.jpg`;
  assert.equal(promotionPhotoStoragePath(url), `promotion-folder/${CAST}/abc.jpg`);
  assert.equal(promotionPhotoStoragePath(`${url}?v=2`), `promotion-folder/${CAST}/abc.jpg`);
  // 日本語や空白が入っていても戻せる
  assert.equal(
    promotionPhotoStoragePath(`https://example.supabase.co/storage/v1/object/public/cast-photos/promotion-folder/${CAST}/%E5%AE%A3%E4%BC%9D%201.jpg`),
    `promotion-folder/${CAST}/宣伝 1.jpg`,
  );
  // ほかの写真（HPに出す写真・バナー素材・Google Drive）は消さない
  assert.equal(promotionPhotoStoragePath("https://example.supabase.co/storage/v1/object/public/cast-photos/abc.jpg"), null);
  assert.equal(promotionPhotoStoragePath(`https://example.supabase.co/storage/v1/object/public/cast-photos/banner-assets/${CAST}/a.jpg`), null);
  assert.equal(promotionPhotoStoragePath("https://drive.google.com/uc?id=abc"), null);
  assert.equal(promotionPhotoStoragePath(""), null);
  assert.equal(promotionPhotoStoragePath(null), null);
});

test("保存するときのファイル名に名前と番号を入れる", () => {
  const url = `https://example.supabase.co/storage/v1/object/public/cast-photos/promotion-folder/${CAST}/abc.PNG`;
  assert.equal(promotionPhotoFileName(url, "望月せな", 0), "宣伝写真_望月せな_1.png");
  assert.equal(promotionPhotoFileName(url, "りりか&ももか", 11), "宣伝写真_りりか&ももか_12.png");
  // 名前に使えない記号は空白にする（空なら「セラピスト」）
  assert.equal(promotionPhotoFileName("https://example.supabase.co/storage/v1/object/public/cast-photos/promotion-folder/x/a.jpg", "a/b\nc", 0), "宣伝写真_a b c_1.jpg");
  assert.equal(promotionPhotoFileName("https://example.supabase.co/storage/v1/object/public/cast-photos/promotion-folder/x/a", "", 0), "宣伝写真_セラピスト_1.jpg");
});

test("枚数は同じURLを二重に数えない", () => {
  assert.equal(promotionPhotoCount(null), 0);
  assert.equal(promotionPhotoCount([]), 0);
  assert.equal(promotionPhotoCount(["a", "b", "a", ""]), 2);
});

test("置けないファイルの理由", () => {
  assert.equal(promotionPhotoError({ name: "a.jpg", type: "image/jpeg", size: 1000 }), null);
  // iPhone の写真は type が空のことがある
  assert.equal(promotionPhotoError({ name: "IMG_0001.HEIC", type: "", size: 1000 }), null);
  assert.match(promotionPhotoError({ name: "doc.pdf", type: "application/pdf", size: 1000 }) ?? "", /写真/);
  assert.match(promotionPhotoError({ name: "empty.jpg", type: "image/jpeg", size: 0 }) ?? "", /空/);
  assert.match(promotionPhotoError({ name: "big.jpg", type: "image/jpeg", size: PROMOTION_PHOTO_MAX_BYTES + 1 }) ?? "", /MB/);
});
