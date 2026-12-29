export const THERAPIST_MEMO_MAX_LENGTH = 2000;

export type TherapistMemoValidation =
  | { ok: true; memo: string }
  | { ok: false; error: string };

/** 前後の空白を除いた自分メモ。空文字なら「メモなし（削除してクリア）」として扱う。 */
export function normalizeTherapistMemo(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/** 保存前の入力チェック。空は削除として許可し、2000文字を超えるときだけ弾く。 */
export function validateTherapistMemo(value: string | null | undefined): TherapistMemoValidation {
  const memo = normalizeTherapistMemo(value);
  if (memo.length > THERAPIST_MEMO_MAX_LENGTH) {
    return {
      ok: false,
      error: `メモは${THERAPIST_MEMO_MAX_LENGTH}文字以内で入力してください（いま${memo.length}文字）`,
    };
  }
  return { ok: true, memo };
}

type ErrorFields = { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * 自分メモの保存が失敗したときのトースト文言。
 * DBの理由を隠さず添え、よくある理由（無効なリンク・担当外の顧客）は日本語で案内する。
 */
export function therapistMemoSaveErrorMessage(error: unknown): string {
  const fields: ErrorFields =
    typeof error === "string" ? { message: error } : error && typeof error === "object" ? (error as ErrorFields) : {};
  const message = text(fields.message);
  if (!message) return "メモの保存に失敗しました。時間をおいてもう一度お試しください。";
  const lower = message.toLowerCase();
  if (lower.includes("invalid token") || lower.includes("cast not found")) {
    return "メモの保存に失敗しました：マイページのリンクが無効です。開き直してください。";
  }
  if (lower.includes("customer not found") || lower.includes("not assigned")) {
    return "メモの保存に失敗しました：担当したお客様のメモだけ保存できます。";
  }
  if (message.includes("2000文字")) return message;
  const detail = [text(fields.code), text(fields.details)].filter(Boolean).join("・");
  return `メモの保存に失敗しました：${message}${detail ? `（${detail}）` : ""}`;
}

/** 保存成功時のトースト文言。空で保存したときは削除。 */
export function therapistMemoSavedMessage(memo: string): string {
  return normalizeTherapistMemo(memo) ? "メモを保存しました" : "メモを削除しました";
}
