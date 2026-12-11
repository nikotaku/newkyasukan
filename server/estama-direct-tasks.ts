/**
 * GitHub Actions の直接実行（scripts/estama-direct-runner.ts）で行う、プロフィール同期と「そのほかの作業」
 * （ニュース・セラピストアピール・カバー画像・連絡先・スカウト）の受け渡しの決まり。
 *
 * ランナーには管理鍵を渡さない。DB の読み書きは Vercel の受け口（server/estama-direct-runner-handler.ts）が行い、
 * ランナーからは画面の結果だけを受け取る。ここではその結果を、作業の種類に合う形・長さに切りそろえる
 * （ランナーから来た値をそのまま DB に書かない）。
 */
import type { ProfileJobPlan, ProfilePageOutcome } from "./estama-automation.js";

/** ランナーで行う「そのほかの作業」（automation_jobs.job_type = estama_task の payload.mode） */
export const DIRECT_TASK_MODES = [
  "store-news",
  "therapist-appeal",
  "cover-banners",
  "store-contact",
  "o2-contact",
  "collect",
  "send",
  "inspect-urls",
  "inspect",
  "inspect-detail",
] as const;
export type DirectTaskMode = typeof DIRECT_TASK_MODES[number];

export const isDirectTaskMode = (value: unknown): value is DirectTaskMode =>
  typeof value === "string" && (DIRECT_TASK_MODES as readonly string[]).includes(value);

/** 一回限りの実行トークンの用途。スカウト系は claim_estama_scout_run、アピールは claim_estama_appeal_dispatch が受け取る */
export function directTaskTokenPurpose(mode: DirectTaskMode, storeId: string) {
  return mode === "therapist-appeal" ? `therapist-appeal:${storeId}` : `estama-scout:${storeId}`;
}

const REVIEW_REQUIRED_PREFIX = "【要確認・再送停止】";
const MAIL_PATTERN = /[^\s@"'<>]+@[^\s@"'<>]+/g;

/** 画面の文字・エラー文から、メールアドレスらしいものを消して長さをそろえる */
export function cleanText(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(MAIL_PATTERN, "[mail]").slice(0, max) : "";
}

const estamaUrl = (value: unknown, max = 500) =>
  typeof value === "string" && /^https:\/\/estama\.jp\//.test(value) && value.length <= max ? value : null;
const smallInt = (value: unknown, max: number) => Math.max(0, Math.min(max, Math.trunc(Number(value) || 0)));
const optionalText = (value: unknown, max: number) => typeof value === "string" ? cleanText(value, max) : null;
/** メールを消さずに切りそろえる（SNS欄のURLのように「@」を含む値で、送った値と比べられるように）。
 * ブログ欄はO2のURL（https://m-sns.net/profile/@ID）なので、メールとして消すと同期の確認ができなくなる。 */
const plainOptionalText = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : null;

function sanitizeSoul(raw: unknown) {
  const soul = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const status = soul.status === "configured" || soul.status === "issued" ? soul.status : "error";
  return {
    status,
    loginUrl: estamaUrl(soul.loginUrl),
    ...(typeof soul.error === "string" ? { error: cleanText(soul.error, 300) } : {}),
  };
}

/**
 * ランナーから来たプロフィール同期の画面の結果を、準備した作業（plan）に合う形に切りそろえる。
 * 作業の種類が合わないものは受け取らない（エラー）。
 */
export function sanitizeProfileOutcome(plan: Exclude<ProfileJobPlan, { kind: "done" }>, raw: unknown): ProfilePageOutcome {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  if (value.kind !== plan.kind) throw new Error("画面の操作の結果が作業と合いません");
  const result = value.result && typeof value.result === "object" ? value.result as Record<string, unknown> : {};
  if (plan.kind === "hide") return { kind: "hide", result: { hidden: result.hidden === true, ...(result.already === true ? { already: true } : {}) } };
  if (plan.kind === "show") return { kind: "show", result: { shown: result.shown === true, ...(result.already === true ? { already: true } : {}) } };
  if (plan.kind === "open") return { kind: "open" };
  if (plan.kind === "soul") return { kind: "soul", soul: sanitizeSoul(value.soul) };
  const removal = value.photoRemoval && typeof value.photoRemoval === "object" ? value.photoRemoval as Record<string, unknown> : {};
  const sns = value.savedSns && typeof value.savedSns === "object" ? value.savedSns as Record<string, unknown> : {};
  const externalId = typeof value.externalId === "string" && /^\d{1,12}$/.test(value.externalId) ? value.externalId : null;
  return {
    kind: "register",
    externalId,
    isExisting: value.isExisting === true,
    linkedByName: value.linkedByName === true,
    savedEditUrl: estamaUrl(value.savedEditUrl) || "https://estama.jp/admin/cast_edit/",
    publicUrl: estamaUrl(value.publicUrl),
    missingSnsFields: Array.isArray(value.missingSnsFields)
      ? [...new Set(value.missingSnsFields.filter((field): field is string => ["blog", "twitter", "instagram"].includes(field as string)))]
      : [],
    uploadedPhotos: smallInt(value.uploadedPhotos, 6),
    photoRemoval: { requested: smallInt(removal.requested, 6), marked: smallInt(removal.marked, 6) },
    saveTrace: cleanText(value.saveTrace, 1_200),
    // SNS欄は「@」を含むURL（O2のプロフィール）で、送った値とそのまま比べるためメールのマスクをしない
    savedSns: { blog: plainOptionalText(sns.blog, 500), twitter: plainOptionalText(sns.twitter, 500), instagram: plainOptionalText(sns.instagram, 500) },
    soul: plan.kind === "register" && plan.soulLogin && value.soul ? sanitizeSoul(value.soul) : null,
  };
}

/** 作業の記録（automation_jobs.result）に残す準備の中身。魂セラピストのパスワードは残さない */
export function profilePlanForStorage(plan: Exclude<ProfileJobPlan, { kind: "done" }>): Exclude<ProfileJobPlan, { kind: "done" }> {
  if (plan.kind === "soul") return { ...plan, soulLogin: { loginId: plan.soulLogin.loginId, email: plan.soulLogin.email, password: "" } };
  if (plan.kind === "register" && plan.soulLogin) {
    return { ...plan, soulLogin: { loginId: plan.soulLogin.loginId, email: plan.soulLogin.email, password: "" } };
  }
  return plan;
}

/** 作業の記録から準備の中身を読み戻す（受け口が claim のときに保存したもの） */
export function storedProfilePlan(result: unknown): Exclude<ProfileJobPlan, { kind: "done" }> | null {
  const plan = result && typeof result === "object" ? (result as Record<string, unknown>).plan : null;
  if (!plan || typeof plan !== "object") return null;
  const kind = (plan as Record<string, unknown>).kind;
  return kind === "hide" || kind === "show" || kind === "open" || kind === "soul" || kind === "register"
    ? plan as Exclude<ProfileJobPlan, { kind: "done" }>
    : null;
}

/**
 * スカウト・カバー画像・連絡先・アピールの処理（Vercel の関数と同じもの）がランナーの中で返した結果から、
 * 作業の状態と記録を決める。別の作業中で後回しになったもの（deferred）は失敗にしない（起動役が次の回に積み直す）。
 */
export function directTaskOutcome(mode: DirectTaskMode, httpStatus: number, body: unknown) {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const inspect = mode === "inspect-urls" || mode === "inspect" || mode === "inspect-detail";
  const limit = inspect ? 200_000 : 8_000;
  const text = JSON.stringify(value) ?? "";
  let recorded: unknown = { truncated: true, text: cleanText(text, limit) };
  if (text.length <= limit) {
    // メールを消したことで文字の区切り（\"）が崩れたときは、文字のまま残す
    try { recorded = JSON.parse(text.replace(MAIL_PATTERN, "[mail]")); } catch { recorded = { text: cleanText(text, limit) }; }
  }
  const result = { mode, httpStatus, body: recorded };
  if (value.deferred === true) return { status: "completed" as const, result: { ...result, deferred: true }, error: null };
  const failedCount = Number(value.failed) || 0;
  if ((httpStatus === 200 || httpStatus === 207) && value.ok !== false && failedCount === 0) {
    return { status: "completed" as const, result, error: null };
  }
  const reason = cleanText(value.error, 300)
    || cleanText(value.reason, 300)
    || (failedCount ? `${failedCount}件の処理を確認できませんでした` : `処理に失敗しました（${httpStatus}）`);
  return { status: "failed" as const, result, error: reason };
}

/** ニュースの送信結果。掲載を確かめられた（公開ページのURLがある）ものだけ完了にする */
export function directNewsOutcome(raw: unknown, error: unknown) {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const url = estamaUrl(value.url);
  if (!error && value.posted === true && url) {
    return {
      status: "completed" as const,
      result: { posted: true, url, uploadedImages: smallInt(value.uploadedImages, 3), title: cleanText(value.title, 60) },
      error: null,
    };
  }
  const message = cleanText(error, 400) || "エステ魂のニュースに投稿できませんでした";
  return {
    status: message.startsWith(REVIEW_REQUIRED_PREFIX) ? "review_required" as const : "failed" as const,
    result: {},
    error: message,
  };
}
