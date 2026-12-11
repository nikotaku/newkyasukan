import assert from "node:assert/strict";
import test from "node:test";

import {
  directNewsOutcome,
  directTaskOutcome,
  directTaskTokenPurpose,
  isDirectTaskMode,
  profilePlanForStorage,
  sanitizeProfileOutcome,
  storedProfilePlan,
} from "../server/estama-direct-tasks.ts";

const STORE = "404499ab-5350-490f-9608-5814faffda6f";

test("そのほかの作業の種類と一回限りのトークンの用途", () => {
  assert.equal(isDirectTaskMode("cover-banners"), true);
  assert.equal(isDirectTaskMode("store-news"), true);
  assert.equal(isDirectTaskMode("reserve-sync"), false);
  assert.equal(isDirectTaskMode(1), false);
  assert.equal(directTaskTokenPurpose("therapist-appeal", STORE), `therapist-appeal:${STORE}`);
  assert.equal(directTaskTokenPurpose("collect", STORE), `estama-scout:${STORE}`);
  assert.equal(directTaskTokenPurpose("store-contact", STORE), `estama-scout:${STORE}`);
});

test("プロフィールの画面の結果：作業の種類が合わなければ受け取らない", () => {
  const plan = { kind: "hide" } as never;
  assert.throws(() => sanitizeProfileOutcome(plan, { kind: "show", result: { shown: true } }));
  assert.deepEqual(sanitizeProfileOutcome(plan, { kind: "hide", result: { hidden: true, extra: "x" } }), {
    kind: "hide",
    result: { hidden: true },
  });
});

test("プロフィールの画面の結果：ID・URL・数・文字を切りそろえる", () => {
  const plan = { kind: "register", soulLogin: null } as never;
  const outcome = sanitizeProfileOutcome(plan, {
    kind: "register",
    externalId: "12345",
    isExisting: true,
    savedEditUrl: "https://evil.example/admin/",
    publicUrl: "https://estama.jp/shop/1/cast/12345/",
    missingSnsFields: ["blog", "blog", "password"],
    uploadedPhotos: 99,
    photoRemoval: { requested: -3, marked: "2" },
    saveTrace: "送った項目 mail=owner@example.com " + "あ".repeat(2000),
    savedSns: { blog: "https://m-sns.net/x", twitter: 5 },
    soul: { status: "configured" },
  });
  assert.equal(outcome.kind, "register");
  if (outcome.kind !== "register") return;
  assert.equal(outcome.externalId, "12345");
  assert.equal(outcome.savedEditUrl, "https://estama.jp/admin/cast_edit/");
  assert.equal(outcome.publicUrl, "https://estama.jp/shop/1/cast/12345/");
  assert.deepEqual(outcome.missingSnsFields, ["blog"]);
  assert.equal(outcome.uploadedPhotos, 6);
  assert.deepEqual(outcome.photoRemoval, { requested: 0, marked: 2 });
  assert.ok(outcome.saveTrace.length <= 1200);
  assert.doesNotMatch(outcome.saveTrace, /owner@example\.com/);
  assert.equal(outcome.savedSns.twitter, null);
  // 魂セラピストの準備が無い作業では、魂の結果を受け取らない
  assert.equal(outcome.soul, null);
  assert.equal(
    sanitizeProfileOutcome(plan, { kind: "register", externalId: "12;drop" }).kind === "register"
      && (sanitizeProfileOutcome(plan, { kind: "register", externalId: "12;drop" }) as { externalId: string | null }).externalId,
    null,
  );
});

test("SNS欄の保存後の値は、@を含むURLでも消さずにそのまま返す（送った値と比べられるように）", () => {
  const plan = { kind: "register", soulLogin: null } as never;
  const outcome = sanitizeProfileOutcome(plan, {
    kind: "register",
    externalId: "12345",
    savedSns: {
      blog: "https://m-sns.net/profile/@enka_ebihara",
      twitter: "https://x.com/enka_ebihara",
      instagram: null,
    },
  });
  assert.equal(outcome.kind, "register");
  if (outcome.kind !== "register") return;
  // ここを [mail] にすると、送った値（同じURL）と必ず違って同期が失敗し続ける
  assert.equal(outcome.savedSns.blog, "https://m-sns.net/profile/@enka_ebihara");
  assert.equal(outcome.savedSns.twitter, "https://x.com/enka_ebihara");
});

test("作業の記録には魂セラピストのパスワードを残さない", () => {
  const plan = {
    kind: "soul",
    soulLogin: { loginId: "enka_a", email: "enka_a@enka-salon.jp", password: "secret-pass" },
  } as never;
  const stored = profilePlanForStorage(plan) as { soulLogin: { password: string } };
  assert.equal(stored.soulLogin.password, "");
  assert.equal(JSON.stringify(stored).includes("secret-pass"), false);
  assert.equal(storedProfilePlan({ plan: stored })?.kind, "soul");
  assert.equal(storedProfilePlan({ plan: { kind: "done" } }), null);
  assert.equal(storedProfilePlan(null), null);
});

test("そのほかの作業の結果：後回しは完了・失敗の数があれば失敗", () => {
  assert.equal(directTaskOutcome("collect", 200, { ok: true, candidates: 3 }).status, "completed");
  const deferred = directTaskOutcome("send", 409, { deferred: true, reason: "別のエスたま処理が実行中です" });
  assert.equal(deferred.status, "completed");
  assert.equal(deferred.result.deferred, true);
  const partial = directTaskOutcome("therapist-appeal", 207, { failed: 2 });
  assert.equal(partial.status, "failed");
  assert.match(partial.error ?? "", /2件/);
  const failed = directTaskOutcome("store-contact", 500, { error: "欄が見つかりません owner@example.com" });
  assert.equal(failed.status, "failed");
  assert.doesNotMatch(failed.error ?? "", /owner@example\.com/);
  assert.doesNotMatch(JSON.stringify(failed.result), /owner@example\.com/);
  const big = directTaskOutcome("cover-banners", 200, { ok: true, html: "x".repeat(20_000) });
  assert.equal((big.result.body as { truncated?: boolean }).truncated, true);
});

test("ニュース：掲載を確かめたものだけ完了・送信後の不明は要確認", () => {
  assert.equal(directNewsOutcome({ posted: true, url: "https://estama.jp/shop/1/newslist/" }, null).status, "completed");
  assert.equal(directNewsOutcome({ posted: true, url: "https://example.com/" }, null).status, "failed");
  assert.equal(directNewsOutcome({ posted: false }, "本日の残り回数を使い切っています").status, "failed");
  assert.equal(directNewsOutcome({}, "【要確認・再送停止】送信後に掲載を確認できませんでした").status, "review_required");
});
