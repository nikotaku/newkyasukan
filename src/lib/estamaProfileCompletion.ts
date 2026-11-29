import { castProfileCompletion, type CastProfileFields } from "./castProfileCompletion.ts";
import { castToEstama, type EstamaCastRecord } from "./estamaProfileData.ts";

export type EstamaConfirmation = {
  sync_status: string;
  last_profile_hash: string | null;
  last_photo_hash: string | null;
  last_profile_sync_at: string | null;
  last_error: string | null;
};

// SNSの登録。全部そろって初めて100%にする（2026-11-29〜）。
// O2作成は「チェック」か入力欄（O2のURL・O2のログイン用メール）のどれかが埋まっていれば済み
type SnsSource = {
  o2_created?: boolean | null;
  o2_url?: string | null;
  o2_login_email?: string | null;
  o2_linkage_requested?: boolean | null;
  x_list_added?: boolean | null;
  x_ff_completed?: boolean | null;
};
const filled = (value: string | null | undefined) => Boolean(value && value.trim());

export const SNS_COMPLETION_ITEMS: Array<{ label: string; done: (cast: SnsSource) => boolean }> = [
  { label: "O2作成", done: (cast) => Boolean(cast.o2_created) || filled(cast.o2_url) || filled(cast.o2_login_email) },
  { label: "O2店舗連携", done: (cast) => Boolean(cast.o2_linkage_requested) },
  { label: "Xリスト入り", done: (cast) => Boolean(cast.x_list_added) },
  { label: "X相互フォロー", done: (cast) => Boolean(cast.x_ff_completed) },
];

export type SnsCompletionFields = SnsSource;

export type EstamaFingerprint = { signature: string; profileHash: string; photoHash: string };

export const estamaProfileSignature = (cast: EstamaCastRecord) => JSON.stringify(castToEstama(cast));

export async function estamaFingerprint(cast: EstamaCastRecord): Promise<EstamaFingerprint> {
  const data = castToEstama(cast);
  const hash = async (value: string) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const signature = JSON.stringify(data);
  const [profileHash, photoHash] = await Promise.all([hash(signature), hash(JSON.stringify(data.photos))]);
  return { signature, profileHash, photoHash };
}

// 「掲載済み」の手動チェックや古い成功履歴だけでは100%にしない。
// ワーカーが保存した内容のハッシュと、今の入力を同じ変換処理で比較する。
export function estamaProfileCompletion(
  cast: EstamaCastRecord & CastProfileFields & SnsCompletionFields,
  confirmation?: EstamaConfirmation | null,
  fingerprint?: EstamaFingerprint | null,
) {
  const confirmed = Boolean(
    confirmation?.sync_status === "synced"
    && confirmation.last_profile_sync_at
    && !confirmation.last_error
    && fingerprint?.signature === estamaProfileSignature(cast)
    && confirmation.last_profile_hash === fingerprint?.profileHash
    && confirmation.last_photo_hash === fingerprint?.photoHash,
  );
  const input = castProfileCompletion(cast);
  const snsMissing = SNS_COMPLETION_ITEMS.filter((item) => !item.done(cast)).map((item) => item.label);
  // 最新の掲載内容との一致は、入力項目とは別の1項目として数える。SNSの登録も1つずつ数える
  const total = input.total + 1 + SNS_COMPLETION_ITEMS.length;
  const done = input.done + Number(confirmed) + (SNS_COMPLETION_ITEMS.length - snsMissing.length);
  return {
    // 1つでも残っていれば99%で止める（四捨五入で100%に見えないように）
    percent: done === total ? 100 : Math.min(99, Math.round(done / total * 100)),
    confirmed,
    missingCount: input.missing.length,
    snsMissing,
    message: confirmed ? "エスたまへの登録・最新内容の反映を確認済み" : "エスたまへの登録・最新内容の反映確認待ち",
  };
}
