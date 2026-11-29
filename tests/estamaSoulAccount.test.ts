import assert from "node:assert/strict";
import test from "node:test";

import {
  accountEmail,
  accountNameCandidates,
  decideSoulAccount,
  isEmailAddress,
  kanaToRomaji,
  o2SoulLogin,
  pickAccountLocalPart,
  storedSoulLogin,
  takenLocalParts,
} from "../server/estama-soul-account.ts";
import {
  accountEmail as srcAccountEmail,
  accountNameCandidates as srcAccountNameCandidates,
  kanaToRomaji as srcKanaToRomaji,
  pickAccountLocalPart as srcPickAccountLocalPart,
} from "../src/lib/therapistAccountId.ts";

// server 側にも同じユーザー名の作り方を持っている（Vercel の関数から src/lib の .ts を読めないため）。
// 2つがずれていないことを確かめる
test("サーバー側のユーザー名の作り方が画面側と同じ", () => {
  const samples = [
    { name: "如月ゆず", name_kana: "キサラギユズ" },
    { name: "天音かれん", name_kana: "アマネカレン" },
    { name: "三上りりか" },
    { name: "テスト花子", name_en: "Hanako Test" },
    { name: "りりか&ももか" },
    { name: "源氏名未定" },
    { name: "しょうこ", name_kana: "ショウコ" },
  ] as const;
  for (const sample of samples) {
    assert.deepEqual(accountNameCandidates(sample), srcAccountNameCandidates(sample));
    for (const used of [[], ["enka_yuzu"], ["enka_karen", "enka_amane"]]) {
      assert.deepEqual(pickAccountLocalPart(sample, used), srcPickAccountLocalPart(sample, used));
    }
  }
  assert.equal(kanaToRomaji("まっちゃ"), srcKanaToRomaji("まっちゃ"));
  assert.equal(accountEmail("enka_yuzu"), srcAccountEmail("enka_yuzu"));
});

test("保存済みの魂セラピストのログイン情報はそのまま使う（メールのIDにも対応）", () => {
  assert.deepEqual(
    storedSoulLogin({ login_id: "enka_yuzu@enka-salon.jp", password: "shared" }),
    { loginId: "enka_yuzu@enka-salon.jp", password: "shared", email: "enka_yuzu@enka-salon.jp" },
  );
  // IDだけの人はO2の登録メールをメール欄に使う
  assert.deepEqual(
    storedSoulLogin({ login_id: "zenryoku_haru3", password: "pw" }, "haru@enka-salon.jp"),
    { loginId: "zenryoku_haru3", password: "pw", email: "haru@enka-salon.jp" },
  );
  assert.equal(storedSoulLogin({ login_id: "", password: "pw" }), null);
  assert.equal(storedSoulLogin({ login_id: "enka_moe", password: "" }), null);
  assert.equal(storedSoulLogin(null), null);
});

test("O2のアカウントは登録メールが分かるときだけ魂セラピストにも使う", () => {
  assert.deepEqual(
    o2SoulLogin({ login_id: "enka_ririka", password: "shared" }, "enka_ririka@enka-salon.jp"),
    { loginId: "enka_ririka@enka-salon.jp", password: "shared", email: "enka_ririka@enka-salon.jp" },
  );
  assert.equal(o2SoulLogin({ login_id: "enka_ririka", password: "shared" }, null), null);
  assert.equal(o2SoulLogin({ login_id: "enka_ririka", password: "shared" }, "ririka@example"), null);
});

test("保存済みの情報は上書きしない", () => {
  // 手で別のID・パスワードを入れている人は、O2と違ってもそのまま使う
  const decision = decideSoulAccount({
    esutama: { login_id: "mai@enka-salon.jp", password: "manual" },
    o2: { login_id: "enka_mai", password: "shared" },
    o2LoginEmail: "enka_mai@enka-salon.jp",
    name: { name: "桐生まい" },
  });
  assert.equal(decision.action, "use");
  assert.equal(decision.action === "use" ? decision.login.password : "", "manual");
});

test("IDかパスワードが欠けた行は触らず、確認をうながす", () => {
  const decision = decideSoulAccount({
    esutama: { login_id: null, password: "something" },
    o2: null,
    name: { name: "如月ゆず" },
  });
  assert.equal(decision.action, "blocked");
  assert.match(decision.action === "blocked" ? decision.reason : "", /不完全/);
});

test("O2のアカウントがあれば、その値を魂セラピストにも写す", () => {
  const decision = decideSoulAccount({
    esutama: null,
    o2: { login_id: "enka_karen", password: "shared" },
    o2LoginEmail: "enka_karen@enka-salon.jp",
    name: { name: "天音かれん" },
  });
  assert.deepEqual(decision, {
    action: "mirror",
    login: { loginId: "enka_karen@enka-salon.jp", password: "shared", email: "enka_karen@enka-salon.jp" },
  });
});

test("O2の登録メールが無いときは、別名の魂アカウントを作らない", () => {
  const decision = decideSoulAccount({
    esutama: null,
    o2: { login_id: "enka_karen", password: "shared" },
    o2LoginEmail: null,
    name: { name: "天音かれん" },
  });
  assert.equal(decision.action, "blocked");
});

test("どちらも無ければ enka_〇〇 を作る（ほかの人の名前は避ける）", () => {
  const first = decideSoulAccount({
    esutama: null,
    o2: null,
    name: { name: "如月ゆず", name_kana: "キサラギユズ" },
  });
  assert.deepEqual(first, { action: "create", localPart: "enka_yuzu", email: "enka_yuzu@enka-salon.jp" });

  const next = decideSoulAccount({
    esutama: null,
    o2: null,
    name: { name: "如月ゆず", name_kana: "キサラギユズ" },
    usedLocalParts: ["enka_yuzu"],
  });
  assert.deepEqual(next, { action: "create", localPart: "enka_kisaragi", email: "enka_kisaragi@enka-salon.jp" });

  // 読みが無い・2人1組は自動で作らず理由を返す
  const pending = decideSoulAccount({ esutama: null, o2: null, name: { name: "源氏名未定" } });
  assert.equal(pending.action, "blocked");
  const pair = decideSoulAccount({ esutama: null, o2: null, name: { name: "りりか&ももか" } });
  assert.equal(pair.action, "blocked");
});

test("使われているユーザー名はメールの@より前で数える", () => {
  assert.deepEqual(
    [...takenLocalParts(["enka_yuzu@enka-salon.jp", "enka_mai", "", null, "ENKA_MOE"])].sort(),
    ["enka_mai", "enka_moe", "enka_yuzu"],
  );
  assert.equal(isEmailAddress("a@b.co"), true);
  assert.equal(isEmailAddress("enka_yuzu"), false);
});

// Vercel の関数は src/lib を .js に変換して配置するが、コード中の .ts 指定は変換しない。
// server 配下で .ts 拡張子の相対 import を書くと、本番で ERR_MODULE_NOT_FOUND になる（2026-11-29 の障害）
test("server の相対 import は拡張子 .js に統一する", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL("../server/", import.meta.url);
  const broken = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts")) continue;
    const source = readFileSync(new URL(file, dir), "utf8");
    if (/from ["']\.{1,2}\/[^"']*\.ts["']/.test(source)) broken.push(file);
  }
  assert.deepEqual(broken, []);
});
