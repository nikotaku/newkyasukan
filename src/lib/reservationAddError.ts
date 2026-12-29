const DEFAULT_REASON = "時間をおいてもう一度お試しください。";
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff々]/;

type ErrorFields = { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * 予約追加（reservations INSERT）が失敗したとき、トーストの説明文に出す理由を返す。
 *
 * DBのトリガーは「担当者または部屋の時間が重なっています」のような日本語の理由を
 * error.message で返すので、そのまま表示する。Postgres/PostgREST の英語のエラーは
 * そのままでは意味が分かりにくいので、コードや詳細（details/hint）を添える。
 */
export function reservationAddErrorMessage(error: unknown): string {
  const fields: ErrorFields =
    typeof error === "string" ? { message: error } : error && typeof error === "object" ? (error as ErrorFields) : {};
  const message = text(fields.message);
  if (!message) return DEFAULT_REASON;
  if (JAPANESE.test(message)) return message;

  const details = [text(fields.details), text(fields.hint)].filter(
    (value): value is string => Boolean(value) && value !== message,
  );
  const code = text(fields.code);
  const meta = [code ? `コード ${code}` : null, ...details].filter(Boolean).join("・");
  return meta ? `${message}（${meta}）` : message;
}
