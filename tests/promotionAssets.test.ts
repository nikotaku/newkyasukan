import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatAssetSize, groupAssetsByTask, promotionAssetError, promotionAssetKind, promotionAssetMime,
  promotionAssetPath, safeAssetName, PROMOTION_ASSET_MAX_BYTES,
} from "../src/lib/promotionAssets.ts";

test("形式：ブラウザの値か拡張子で決める", () => {
  assert.equal(promotionAssetMime({ type: "image/png", name: "a.png" }), "image/png");
  assert.equal(promotionAssetMime({ type: "", name: "IMG_0001.MOV" }), "video/quicktime");
  assert.equal(promotionAssetMime({ type: "application/octet-stream", name: "banner.jpg" }), "image/jpeg");
  assert.equal(promotionAssetMime({ type: "", name: "notes.exe" }), null);
});

test("登録できないファイルの理由", () => {
  assert.equal(promotionAssetError({ type: "image/png", name: "a.png", size: 1000 }), null);
  assert.match(promotionAssetError({ type: "image/png", name: "a.png", size: 0 }) ?? "", /空/);
  assert.match(promotionAssetError({ type: "video/mp4", name: "v.mp4", size: PROMOTION_ASSET_MAX_BYTES + 1 }) ?? "", /50MB/);
  assert.match(promotionAssetError({ type: "application/x-msdownload", name: "a.exe", size: 10 }) ?? "", /形式/);
});

test("保存先は半角の名前・表示名は改行やスラッシュを外す", () => {
  assert.equal(promotionAssetPath("s", "p", "t", "a", { type: "image/png", name: "りりか×ももか.PNG" }), "s/p/t/a/material.png");
  assert.equal(promotionAssetPath("s", "p", "t", "a", { type: "video/quicktime", name: "動画" }), "s/p/t/a/material.mov");
  assert.equal(safeAssetName("告知/バナー\n最終.png"), "告知 バナー 最終.png");
  assert.equal(safeAssetName("   "), "素材");
  assert.equal(safeAssetName("あ".repeat(300)).length, 255);
});

test("種類・大きさの表示・タスクごとのまとめ", () => {
  assert.equal(promotionAssetKind("image/heic"), "image");
  assert.equal(promotionAssetKind("video/mp4"), "video");
  assert.equal(promotionAssetKind("application/pdf"), "file");
  assert.equal(formatAssetSize(2.5 * 1024 * 1024), "2.5MB");
  assert.equal(formatAssetSize(2048), "2KB");
  const grouped = groupAssetsByTask([
    { task_id: "t1", sort_order: 0, created_at: "2026-12-08T10:00:00Z", id: "b" },
    { task_id: "t2", sort_order: 0, created_at: "2026-12-08T09:00:00Z", id: "c" },
    { task_id: "t1", sort_order: 0, created_at: "2026-12-08T09:00:00Z", id: "a" },
  ]);
  assert.deepEqual(grouped.get("t1")?.map((a) => a.id), ["a", "b"]);
  assert.deepEqual(grouped.get("t2")?.map((a) => a.id), ["c"]);
});
