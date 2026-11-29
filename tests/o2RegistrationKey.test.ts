import assert from "node:assert/strict";
import test from "node:test";
import { registerErrorHint } from "../supabase/functions/o2-control/protocol.ts";
import { isO2RegistrationKey, O2_REGISTRATION_KEY_PHP } from "../src/lib/o2RegistrationKey.ts";

test("02が登録を受け付けなかったときのエラー文を短く取り出し、送った値は伏せる", () => {
  const html = `<form><div class="alert alert-danger">人間であることを確認できませんでした（secretpass99）</div>
    <input name="password_confirm"><input name="stage_name_verify"></form>`;
  assert.equal(registerErrorHint(html, ["secretpass99"]), "人間であることを確認できませんでした（＊＊＊）");
  assert.equal(
    registerErrorHint("<p>このユーザー名は既に使用されています。別の名前にしてください</p>"),
    "このユーザー名は既に使用されています",
  );
  assert.equal(registerErrorHint("<p>セラピスト登録</p>"), "");
});

test("合言葉の形と、02側の見本は一致比較に hash_equals を使う", () => {
  assert.ok(isO2RegistrationKey("zr_" + "a1".repeat(24)));
  assert.ok(!isO2RegistrationKey("zr_short"));
  assert.match(O2_REGISTRATION_KEY_PHP, /hash_equals/);
  assert.match(O2_REGISTRATION_KEY_PHP, /HTTP_X_ZR_REGISTRATION_KEY/);
  assert.doesNotMatch(O2_REGISTRATION_KEY_PHP, /zr_[0-9a-f]{48}/);
});
