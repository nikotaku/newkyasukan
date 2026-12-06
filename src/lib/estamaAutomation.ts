import { supabase } from "@/integrations/supabase/client";

export type EstamaRunResult = {
  skipped?: boolean;
  /** GitHub Actions の直接実行の店舗：作業に積んだだけ（ランナーが数分で処理する） */
  queued?: boolean;
  reason?: string;
  results: Array<{
    id: string;
    status: string;
    error?: string;
    result?: Record<string, unknown>;
  }>;
};

async function requestEstamaAutomation(body: Record<string, unknown>) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("ログインが期限切れです");
  let response: Response;
  try {
    response = await fetch("/api/automations/estama", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    // iPhoneのSafariは処理が長いと「Load failed」で通信を切る。サーバー側の処理は続き、失敗してもキューで再試行される
    throw new Error("通信が途中で切れました。エステ魂への反映はサーバー側で続いているので、数分後に画面を再読み込みして連携状態を確認してください");
  }
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "エスたま自動化の実行に失敗しました");
  return result;
}

export async function runEstamaCastAutomation(input: {
  storeId: string;
  castId: string;
  withSoul?: boolean;
  soulCredentials?: { loginId: string; password: string; email?: string };
}): Promise<EstamaRunResult> {
  return requestEstamaAutomation({
    action: "run-cast",
    storeId: input.storeId,
    castId: input.castId,
    withSoul: input.withSoul === true,
    soulCredentials: input.soulCredentials,
  }) as Promise<EstamaRunResult>;
}

export type EstamaJobStatus = {
  id: string;
  status: string;
  error_message: string | null;
  finished_at: string | null;
};

/** 登録・連携をサーバー側のバックグラウンドで開始する（画面を閉じても続く） */
export async function startEstamaCastAutomation(input: { storeId: string; castId: string; withSoul?: boolean }) {
  const result = await requestEstamaAutomation({
    action: "run-cast",
    storeId: input.storeId,
    castId: input.castId,
    withSoul: input.withSoul === true,
    background: true,
  });
  if (typeof result.jobId !== "string") throw new Error("エスたま登録ジョブを開始できませんでした");
  return result.jobId;
}

/** 魂セラピストの初回登録だけをサーバー側で始める（ボタン1つ。画面を閉じても続く） */
export async function startSoulSetup(input: { storeId: string; castId: string }) {
  const result = await requestEstamaAutomation({
    action: "soul-setup",
    storeId: input.storeId,
    castId: input.castId,
    background: true,
  });
  if (result.alreadyConfigured === true) return { alreadyConfigured: true, busy: false, jobId: null };
  // 同じ人のエスたま作業が動いている間は始めない
  if (result.skipped === true) return { alreadyConfigured: false, busy: true, jobId: null };
  if (typeof result.jobId !== "string") throw new Error("魂セラピストの初回登録を開始できませんでした");
  return { alreadyConfigured: false, busy: false, jobId: result.jobId };
}

export async function getEstamaJobStatus(storeId: string, jobId: string): Promise<EstamaJobStatus | null> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("ログインが期限切れです");
  const response = await fetch(`/api/automations/estama?storeId=${encodeURIComponent(storeId)}`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (!response.ok) return null;
  const body = await response.json().catch(() => ({})) as { jobs?: EstamaJobStatus[] };
  return (body.jobs || []).find((job) => job.id === jobId) || null;
}

export async function runQueuedEstamaAutomation(storeId: string): Promise<EstamaRunResult> {
  return requestEstamaAutomation({ action: "run-queued", storeId }) as Promise<EstamaRunResult>;
}

/** プロフィールの反映待ちをサーバー側のバックグラウンドで反映する（画面を閉じても続く。すでに実行中なら何もしない） */
export async function startQueuedEstamaProfileSync(storeId: string) {
  const result = await requestEstamaAutomation({
    action: "run-queued",
    storeId,
    jobType: "estama_register_cast",
    background: true,
  });
  return { queued: result.queued === true, reason: typeof result.reason === "string" ? result.reason : undefined };
}

/** 1人分のプロフィール変更をバックグラウンドで反映する（保存直後・反映できなかった変更のやり直し） */
export async function startEstamaProfileSync(input: { storeId: string; castId: string }) {
  const result = await requestEstamaAutomation({
    action: "run-profile-sync",
    storeId: input.storeId,
    castId: input.castId,
    background: true,
  });
  return { queued: result.queued === true, skipped: result.skipped === true, reason: typeof result.reason === "string" ? result.reason : undefined };
}
