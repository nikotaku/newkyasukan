import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  THERAPIST_MEMO_MAX_LENGTH,
  normalizeTherapistMemo,
  therapistMemoSaveErrorMessage,
  therapistMemoSavedMessage,
  validateTherapistMemo,
} from "../src/lib/therapistMemo.ts";

test("前後の空白を除き、空は削除（メモなし）として扱う", () => {
  assert.equal(normalizeTherapistMemo("  次回は強め希望  "), "次回は強め希望");
  assert.equal(normalizeTherapistMemo(""), "");
  assert.equal(normalizeTherapistMemo("   \n  "), "");
  assert.equal(normalizeTherapistMemo(null), "");
  assert.equal(normalizeTherapistMemo(undefined), "");
});

test("空のままでも保存でき（削除）、2000文字を超えるときだけ保存を止める", () => {
  assert.deepEqual(validateTherapistMemo("  "), { ok: true, memo: "" });
  assert.deepEqual(validateTherapistMemo(" メモ "), { ok: true, memo: "メモ" });
  const exact = "あ".repeat(THERAPIST_MEMO_MAX_LENGTH);
  assert.deepEqual(validateTherapistMemo(exact), { ok: true, memo: exact });
  const tooLong = "あ".repeat(THERAPIST_MEMO_MAX_LENGTH + 1);
  const result = validateTherapistMemo(tooLong);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error, /2000文字以内/);
    assert.match(result.error, /2001文字/);
  }
});

test("保存失敗はDBの理由を隠さず、よくある理由は日本語で案内する", () => {
  assert.match(therapistMemoSaveErrorMessage({ message: "Invalid token" }), /リンクが無効/);
  assert.match(therapistMemoSaveErrorMessage({ message: "cast not found" }), /リンクが無効/);
  assert.match(
    therapistMemoSaveErrorMessage({ message: "customer not found or not assigned to this cast" }),
    /担当したお客様のメモだけ保存できます/,
  );
  assert.equal(
    therapistMemoSaveErrorMessage({ message: "メモは2000文字以内で入力してください" }),
    "メモは2000文字以内で入力してください",
  );
  const withDetail = therapistMemoSaveErrorMessage({
    code: "42501",
    message: "permission denied for table therapist_customer_memos",
    details: "row-level security",
  });
  assert.match(withDetail, /メモの保存に失敗しました：permission denied for table therapist_customer_memos/);
  assert.match(withDetail, /42501/);
  assert.match(therapistMemoSaveErrorMessage(null), /もう一度お試しください/);
});

test("保存成功の文言は、空で保存したら削除になる", () => {
  assert.equal(therapistMemoSavedMessage("メモ"), "メモを保存しました");
  assert.equal(therapistMemoSavedMessage("　 "), "メモを削除しました");
  assert.equal(therapistMemoSavedMessage(""), "メモを削除しました");
});

test("マイページの自分メモは共有の preference_notes を使わず my_memo を出す", () => {
  const portal = readFileSync(new URL("../src/pages/TherapistPortal.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(portal, /preference_notes/);
  assert.match(portal, /my_memo: string \| null;/);
  assert.match(portal, /c\.my_memo \|\| <span className="italic text-muted-foreground text-xs">メモなし<\/span>/);
  assert.match(portal, /setNotesValue\(c\.my_memo \?\? ""\)/);
  assert.match(portal, /あなただけに表示/);
  assert.match(portal, /本人以外には見えません/);
});

test("保存は二重送信を防ぎ、失敗時はDBの理由をトーストと画面に出す。キャンセルで元に戻る", () => {
  const portal = readFileSync(new URL("../src/pages/TherapistPortal.tsx", import.meta.url), "utf8");
  assert.match(portal, /if \(notesSaving\) return; \/\/ 保存中の二重送信を防ぐ/);
  assert.match(portal, /const checked = validateTherapistMemo\(notesValue\);/);
  assert.match(portal, /supabase\.rpc\("update_therapist_customer_notes", \{\s*p_token: token,\s*p_customer_id: customerId,\s*p_notes: checked\.memo,/);
  assert.match(portal, /const message = therapistMemoSaveErrorMessage\(error\);/);
  assert.match(portal, /setNotesError\(message\);\s*toast\.error\(message\);/);
  assert.match(portal, /role="alert"[^>]*>\{notesError\}<\/p>/);
  assert.match(portal, /prev\.map\(c => c\.customer_id === customerId \? \{ \.\.\.c, my_memo: checked\.memo \|\| null \} : c\)/);
  // キャンセルは入力前の値へ戻す（編集を閉じ、入力値を空にし、エラーを消す）
  assert.match(portal, /const cancelNotesEdit = \(\) => \{\s*setNotesEditing\(null\);\s*setNotesValue\(""\);\s*setNotesError\(null\);\s*\};/);
  // 保存・キャンセル・鉛筆ボタンはスマホ（390px）で押しやすい高さ（40px / 36px）
  assert.match(portal, /h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium/);
  assert.match(portal, /h-10 rounded-md border text-sm text-muted-foreground/);
  assert.match(portal, /className="shrink-0 flex items-center justify-center h-9 w-9 rounded-md border/);
  assert.match(portal, /aria-label=\{`\$\{c\.name\}様の自分メモを編集`\}/);
});
