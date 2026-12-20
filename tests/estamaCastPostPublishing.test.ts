import assert from "node:assert/strict";
import test from "node:test";

import { canDeleteFailedCastPost } from "../src/lib/cast-post-deletion.ts";
import { castPostImagePaths } from "../server/cast-post-image-paths.ts";

const basePost = {
  status: "pending",
  o2_status: "posted",
  esutama_status: "pending",
  o2_error: null,
  esutama_error: null,
  o2ReviewRequired: false,
  estamaReviewRequired: false,
};

test("O2投稿済みでも魂側に通常エラーがあれば履歴を削除できる", () => {
  assert.equal(canDeleteFailedCastPost({
    ...basePost,
    esutama_error: "ログイン情報を確認してください",
  }), true);
});

test("HP掲載済み相当の投稿でも外部媒体エラーがあれば履歴を削除できる", () => {
  assert.equal(canDeleteFailedCastPost({
    ...basePost,
    status: "failed",
    esutama_status: "failed",
  }), true);
});

test("結果不明または送信中の投稿は履歴を削除できない", () => {
  assert.equal(canDeleteFailedCastPost({
    ...basePost,
    o2_status: "failed",
    o2_error: "【要確認・再送停止】O2の掲載状態を確認できません",
    o2ReviewRequired: true,
  }), false);
  assert.equal(canDeleteFailedCastPost({
    ...basePost,
    esutama_error: "【要確認・再送停止】掲載状態を確認できません",
    estamaReviewRequired: true,
  }), false);
  assert.equal(canDeleteFailedCastPost({
    ...basePost,
    esutama_status: "posting",
    esutama_error: "一時エラー",
  }), false);
});

test("エラーのない投稿には削除操作を表示しない", () => {
  assert.equal(canDeleteFailedCastPost({
    ...basePost,
    status: "posted",
    esutama_status: "posted",
  }), false);
});

test("対象投稿専用の保存画像パスだけを抽出する", () => {
  const origin = "https://project.supabase.co";
  const storeId = "store-1";
  const castId = "cast-1";
  const result = castPostImagePaths([
    `${origin}/storage/v1/object/public/cast-photos/admin-posts/${storeId}/${castId}/admin.jpg`,
    `${origin}/storage/v1/object/public/cast-photos/posts/${castId}/therapist.jpg`,
    `${origin}/storage/v1/object/public/cast-photos/posts/${castId}/therapist.jpg`,
    `${origin}/storage/v1/object/public/cast-photos/admin-posts/other-store/${castId}/other.jpg`,
    `${origin}/storage/v1/object/public/cast-photos/posts/other-cast/other.jpg`,
    `${origin}/storage/v1/object/public/cast-photos/estama-diary/${castId}/0.jpg`,
    "https://example.com/external.jpg",
  ], origin, storeId, castId);

  assert.deepEqual(result, [
    `admin-posts/${storeId}/${castId}/admin.jpg`,
    `posts/${castId}/therapist.jpg`,
  ]);
});

test("パストラバーサルを含む保存先URLは削除対象にしない", () => {
  const origin = "https://project.supabase.co";
  assert.deepEqual(castPostImagePaths([
    `${origin}/storage/v1/object/public/cast-photos/posts/cast-1/%2E%2E/profile.jpg`,
  ], origin, "store-1", "cast-1"), []);
});

test("Cloudflare R2 の公開URL（media.enka-salon.jp/cast-photos/…）からも保存パスを取り出す", () => {
  const origin = "https://project.supabase.co";
  const storeId = "store-1";
  const castId = "cast-1";
  const result = castPostImagePaths([
    `https://media.enka-salon.jp/cast-photos/admin-posts/${storeId}/${castId}/admin.jpg`,
    "https://media.enka-salon.jp/cast-photos/posts/cast-1/therapist.jpg",
    "https://media.enka-salon.jp/cast-photos/posts/cast-1/%E5%AE%A3%E4%BC%9D%201.jpg",
    "https://media.enka-salon.jp/cast-photos/posts/other-cast/other.jpg",
    "https://media.enka-salon.jp/banner-images/posts/cast-1/x.jpg",
    "https://example.com/external.jpg",
  ], origin, storeId, castId);

  assert.deepEqual(result, [
    `admin-posts/${storeId}/${castId}/admin.jpg`,
    "posts/cast-1/therapist.jpg",
    "posts/cast-1/宣伝 1.jpg",
  ]);
});
