import assert from "node:assert/strict";
import test from "node:test";
import { registerErrorHint } from "../supabase/functions/o2-control/protocol.ts";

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
