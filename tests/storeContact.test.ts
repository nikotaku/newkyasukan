import assert from "node:assert/strict";
import test from "node:test";
import { normalizeContact, normalizeXUrl, normalizeRecruitLineUrl, resolveRecruitLineUrl, validateContact, validateRecruitLineUrl, ENKA_RECRUIT_LINE_URL } from "../src/lib/storeContact.ts";

const emailOk = (email: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);

test("正本の入れ方をそろえる", () => {
  assert.equal(normalizeXUrl("@sample_id"), "https://x.com/sample_id");
  assert.equal(normalizeXUrl("https://twitter.com/sample_id?s=1"), "https://x.com/sample_id");
  const values = normalizeContact({ phone: "０５０-１２３４-５６７８", line_url: " https://lin.ee/abc ", email: "Info@Example.jp", x_url: "@sample_id", blog_url: "https://m-sns.net/s/@sample" });
  assert.deepEqual(values, { phone: "05012345678", line_url: "https://lin.ee/abc", email: "info@example.jp", x_url: "https://x.com/sample_id", blog_url: "https://m-sns.net/s/@sample" });
  assert.equal(validateContact(values, emailOk), null);
});

test("おかしな入れ方は理由を返す", () => {
  const base = { phone: "05012345678", line_url: "", email: "", x_url: "", blog_url: "" };
  assert.match(validateContact({ ...base, phone: "123" }, emailOk) ?? "", /電話番号/);
  assert.match(validateContact({ ...base, line_url: "https://example.com" }, emailOk) ?? "", /公式LINE/);
  assert.match(validateContact({ ...base, email: "abc" }, emailOk) ?? "", /メール/);
  assert.match(validateContact({ ...base, x_url: "https://x.com/" }, emailOk) ?? "", /X/);
  assert.match(validateContact({ ...base, blog_url: "m-sns.net" }, emailOk) ?? "", /外部ブログ/);
  assert.equal(validateContact(base, emailOk), null);
});

test("求人用LINEは正本の値を使い、未設定なら既定の line.me/ti/p/XgF2NXcP0T にそろえる", () => {
  assert.equal(ENKA_RECRUIT_LINE_URL, "https://line.me/ti/p/XgF2NXcP0T");
  // 未設定・空・URLでない値は、既定の求人用LINE
  assert.equal(resolveRecruitLineUrl(null), ENKA_RECRUIT_LINE_URL);
  assert.equal(resolveRecruitLineUrl({}), ENKA_RECRUIT_LINE_URL);
  assert.equal(resolveRecruitLineUrl({ recruit_line_url: "" }), ENKA_RECRUIT_LINE_URL);
  assert.equal(resolveRecruitLineUrl({ recruit_line_url: 123 }), ENKA_RECRUIT_LINE_URL);
  // 正本に入れた値は、お客様向けの公式LINEとは別に、そのまま使う
  assert.equal(resolveRecruitLineUrl({ line_url: "https://lin.ee/oF21UzD", recruit_line_url: "https://lin.ee/recruit01" }), "https://lin.ee/recruit01");
  assert.equal(resolveRecruitLineUrl({ recruit_line_url: " https://line.me/ti/p/ABCDEF " }), "https://line.me/ti/p/ABCDEF");
  // 前後の空白・全角はそろえる
  assert.equal(normalizeRecruitLineUrl("  https://lin.ee/abc  "), "https://lin.ee/abc");
});

test("求人用LINEのおかしい入れ方は理由を返す（空欄は既定に戻すのでOK）", () => {
  assert.equal(validateRecruitLineUrl(""), null);
  assert.equal(validateRecruitLineUrl("https://line.me/ti/p/XgF2NXcP0T"), null);
  assert.equal(validateRecruitLineUrl("https://lin.ee/abc"), null);
  assert.match(validateRecruitLineUrl("https://example.com/line") ?? "", /求人用LINE/);
  assert.match(validateRecruitLineUrl("line.me/ti/p/abc") ?? "", /求人用LINE/);
});
