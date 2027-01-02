// セラピストマイページ「O2のDM」の日時表示。O2のDM APIは日本時間の "YYYY-MM-DD HH:mm:ss" で返す。
// 返信の上限文字数（Edge Function 側の validateDmReply と同じ値。テストで一致を確認している）
export const O2_DM_REPLY_MAX = 2000;

export function o2DmDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value.trim());
  if (m) {
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}+09:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function formatO2DmTime(value: string | null | undefined, nowMs = Date.now()): string {
  const d = o2DmDate(value);
  if (!d) return "";
  const diff = nowMs - d.getTime();
  if (diff >= 0 && diff < 60_000) return "たった今";
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)}分前`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}時間前`;
  if (diff >= 0 && diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}日前`;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  return `${jst.getUTCMonth() + 1}/${jst.getUTCDate()}`;
}
