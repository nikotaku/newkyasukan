// AI電話受付（設定 → 電話）の画面用の小さな計算。
// Twilio の番号の書き方（SUBLINEの転送先に入れる国際電話の書き方）・通話の長さ・終わり方の言葉。

/** +1XXXXXXXXXX などを、見やすい書き方と、日本から国際電話でかける書き方（010-国番号-…）にする */
export function twilioNumberForms(e164: string | null | undefined) {
  const raw = (e164 ?? "").replace(/[^0-9+]/g, "");
  if (!raw.startsWith("+")) return null;
  const digits = raw.slice(1);
  if (digits.startsWith("1") && digits.length === 11) {
    const [a, b, c] = [digits.slice(1, 4), digits.slice(4, 7), digits.slice(7)];
    return { e164: raw, display: `+1 ${a}-${b}-${c}`, international: `010-1-${a}-${b}-${c}`, japan: false };
  }
  if (digits.startsWith("81")) {
    const local = `0${digits.slice(2)}`;
    return { e164: raw, display: local, international: local, japan: true };
  }
  return { e164: raw, display: raw, international: `010-${digits}`, japan: false };
}

export function durationLabel(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m ? `${m}分${s ? `${s}秒` : ""}` : `${s}秒`;
}

const END_REASON: Record<string, string> = {
  ai_end: "AIが用件を終えて切りました",
  hangup: "お客様が切りました",
  silent: "無言だったので切りました",
  ai_timeout: "AIの返事が遅れ、折り返しをお約束して切りました",
  too_long: "長くなったので、折り返しをお約束して切りました",
  disabled: "AI受付がオフのときの着信",
  no_status_callback: "終わりの合図が来ず、自動で閉じました",
};
export const endReasonLabel = (reason: string | null | undefined) => (reason ? END_REASON[reason] ?? reason : "");
