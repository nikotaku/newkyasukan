import assert from "node:assert/strict";
import test from "node:test";
import {
  isValidO2SessionUrl,
  o2JobStatus,
  sanitizeO2Cookies,
} from "../server/o2-registration-session.ts";

test("ブラウザから受け取るCookieは02の名前と短い値だけ通す", () => {
  const cookies = sanitizeO2Cookies({
    PHPSESSID: "abc123",
    "__cf_bm": "x-y_z.1",
    "": "empty-name",
    "bad name": "space",
    "line\nbreak": "value",
    long: "x".repeat(5000),
    nested: { a: 1 },
    number: 42,
  });
  assert.deepEqual(cookies, { PHPSESSID: "abc123", __cf_bm: "x-y_z.1" });
  assert.deepEqual(sanitizeO2Cookies(null), {});
  assert.deepEqual(sanitizeO2Cookies(["PHPSESSID=1"]), {});
});

test("認証コードの入力に使う画面は02のhttpsだけ受け付ける", () => {
  assert.ok(isValidO2SessionUrl("https://m-sns.net/cast/register/verify.php"));
  for (const url of [
    "http://m-sns.net/cast/",
    "https://m-sns.net.evil.test/",
    "https://evil.test/?m-sns.net",
    "javascript:alert(1)",
    "",
    null,
  ])
    assert.equal(isValidO2SessionUrl(url), false);
});

test("送れたか分からないときは再送せず確認待ちにする", () => {
  assert.equal(o2JobStatus("awaiting_email"), "awaiting_email");
  assert.equal(o2JobStatus("blocked"), "failed");
  assert.equal(o2JobStatus("rejected"), "failed");
  assert.equal(o2JobStatus("unknown"), "review_required");
  assert.equal(o2JobStatus(""), "review_required");
});
