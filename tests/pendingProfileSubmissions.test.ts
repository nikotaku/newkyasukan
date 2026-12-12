import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pendingProfileSubmissions,
  profileSubmissionUrl,
  PROFILE_SUBMISSIONS_URL,
} from "../src/lib/pendingProfileSubmissions.ts";

test("まだ確認していない提出だけを、新しく届いた順に並べる", () => {
  const list = pendingProfileSubmissions([
    { id: "a", cast_id: "c1", fields: { age: "24", height: "158", therapist_comment: null }, submitted_at: "2026-12-12T03:00:00Z", status: "pending" },
    { id: "b", cast_id: "c2", fields: { hobby: "映画" }, submitted_at: "2026-12-12T05:00:00Z", status: "pending" },
    { id: "c", cast_id: "c1", fields: { age: "25" }, submitted_at: "2026-12-11T05:00:00Z", status: "applied" },
    { id: "d", cast_id: "c3", fields: { age: "30" }, submitted_at: "2026-12-10T05:00:00Z", status: "rejected" },
    { id: "e", cast_id: null, fields: { age: "20" }, submitted_at: "2026-12-12T06:00:00Z", status: "pending" },
  ]);
  assert.deepEqual(list.map((item) => item.id), ["b", "a"]);
  // 空の項目は数えない
  assert.equal(list[1].fieldCount, 2);
});

test("status が無い行（古いデータ）も未確認として扱う", () => {
  const list = pendingProfileSubmissions([
    { id: "a", cast_id: "c1", fields: {}, submitted_at: "2026-12-12T03:00:00Z" },
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].fieldCount, 0);
});

test("ベルから開くURL", () => {
  assert.equal(PROFILE_SUBMISSIONS_URL, "/staff?profiles=1");
  assert.equal(profileSubmissionUrl("abc"), "/staff?profiles=1&cast=abc");
  assert.equal(profileSubmissionUrl("a b"), "/staff?profiles=1&cast=a%20b");
});
