import { test } from "node:test";
import assert from "node:assert/strict";
import {
  groupPendingPhotoSubmissions,
  pendingPhotoSubmissions,
  photoSubmissionUrl,
  PHOTO_SUBMISSIONS_URL,
} from "../src/lib/pendingPhotoSubmissions.ts";

test("まだ確認していない写真だけを、新しく届いた順に並べる", () => {
  const list = pendingPhotoSubmissions([
    { id: "a", cast_id: "c1", photo_url: "https://x/a.jpg", submitted_at: "2026-12-19T03:00:00Z", status: "pending" },
    { id: "b", cast_id: "c2", photo_url: "https://x/b.jpg", submitted_at: "2026-12-19T05:00:00Z", status: "pending" },
    { id: "c", cast_id: "c1", photo_url: "https://x/c.jpg", submitted_at: "2026-12-18T05:00:00Z", status: "reviewed" },
    { id: "d", cast_id: null, photo_url: "https://x/d.jpg", submitted_at: "2026-12-19T06:00:00Z", status: "pending" },
    { id: "e", cast_id: "c3", photo_url: "", submitted_at: "2026-12-19T07:00:00Z", status: "pending" },
  ]);
  assert.deepEqual(list.map((item) => item.id), ["b", "a"]);
});

test("status が無い行（古いデータ）も未確認として扱う", () => {
  const list = pendingPhotoSubmissions([
    { id: "a", cast_id: "c1", photo_url: "https://x/a.jpg", submitted_at: "2026-12-19T03:00:00Z" },
  ]);
  assert.equal(list.length, 1);
});

test("セラピストごとにまとめて、新しく届いた人から並べる", () => {
  const groups = groupPendingPhotoSubmissions(
    pendingPhotoSubmissions([
      { id: "a1", cast_id: "c1", photo_url: "https://x/a1.jpg", submitted_at: "2026-12-19T01:00:00Z", status: "pending" },
      { id: "b1", cast_id: "c2", photo_url: "https://x/b1.jpg", submitted_at: "2026-12-19T03:00:00Z", status: "pending" },
      { id: "a2", cast_id: "c1", photo_url: "https://x/a2.jpg", submitted_at: "2026-12-19T04:00:00Z", status: "pending" },
    ]),
  );
  assert.deepEqual(groups.map((group) => group.castId), ["c1", "c2"]);
  assert.equal(groups[0].count, 2);
  assert.deepEqual(groups[0].ids, ["a2", "a1"]);
  assert.equal(groups[0].latestSubmittedAt, "2026-12-19T04:00:00Z");
  assert.equal(groups[1].count, 1);
});

test("ベルから開くURL", () => {
  assert.equal(PHOTO_SUBMISSIONS_URL, "/staff?photos=1");
  assert.equal(photoSubmissionUrl("abc"), "/staff?photos=1&cast=abc");
  assert.equal(photoSubmissionUrl("a b"), "/staff?photos=1&cast=a%20b");
});
