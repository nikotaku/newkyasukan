import { castProfileCompletion, type CastProfileFields } from "./castProfileCompletion.ts";
import { castToEstama, type EstamaCastRecord } from "./estamaProfileData.ts";

export type EstamaConfirmation = {
  sync_status: string;
  last_profile_hash: string | null;
  last_photo_hash: string | null;
  last_profile_sync_at: string | null;
  last_error: string | null;
};

// SNSの登録（媒体登録状況の手でチェックする項目と同じ）。全部そろって初めて100%にする（2026-11-29〜）
export const SNS_COMPLETION_ITEMS = [
  { field: "o2_created", label: "O2作成" },
  { field: "o2_linkage_requested", label: "O2店舗連携" },
  { field: "x_created", label: "X作成" },
  { field: "x_list_added", label: "Xリスト入り" },
  { field: "x_ff_completed", label: "X相互フォロー" },
  { field: "self_intro_tweeted", label: "X自己紹介ツイート" },
] as const;

export type SnsCompletionFields = Partial<Record<(typeof SNS_COMPLETION_ITEMS)[number]["field"], boolean | null>>;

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
  const snsMissing = SNS_COMPLETION_ITEMS.filter((item) => !cast[item.field]).map((item) => item.label);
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
