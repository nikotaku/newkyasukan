// HPのトップバナー（stores.settings.hero_banners）を、エステ魂の店舗ページ上部のカバー画像（3枠）へ揃える依頼。
// 呼び出し：api/automations/estama.ts の action = "sync-cover-banners"（ログイン中の店長・オーナー）。
//   HPのトップバナー管理画面で保存したとき／「今すぐ反映」を押したときに走る。
// 実際に入れ替える処理は server/estama-cover-banners.ts（rotateEstamaCoverBanners の sync モード）。
//   ・GitHub Actions の直接実行の店舗：automation_jobs（estama_task・mode=cover-banners）に積むだけ（起動役が1〜3分でランナーを起こす）
//   ・それ以外の店舗：一回限りのトークンを発行して Browserbase の処理をレスポンスの後に動かす
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { rotateEstamaCoverBanners } from "./estama-cover-banners.js";
import { heroBannerImages, parseEstamaCoverSync } from "./estama-cover-slots.js";
import type { Connection } from "./estama-automation.js";

const SUPABASE_URL = process.env.SUPABASE_URL
  || process.env.VITE_SUPABASE_URL
  || "https://imrxzkivwrkqbhqfbbes.supabase.co";
const PUBLISHABLE_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_T0a9mtOIbupU5n_VAe9caw_xlnbbWfB";

type SyncResult = { statusCode: number; body: Record<string, unknown> };

type ClaimedRun = {
  runToken?: string;
  storeId?: string;
  connection?: Connection;
  deferred?: boolean;
  unavailable?: boolean;
  reason?: string;
};

/** 同じ画像なら同じ並び・同じ内容であることが分かる短い印（作業の重複をまとめるのに使う） */
function bannerSignature(images: string[]) {
  return createHash("sha256").update(images.join("\n")).digest("hex").slice(0, 12);
}

/**
 * HPのトップバナーをエステ魂へ反映する依頼を出す。実際の入れ替えは数分後に走る。
 * 戻り値はそのまま API の応答に使う（queued: true なら受け付けた、skipped: true なら何もしない）。
 */
export async function requestHpBannerEstamaSync(
  admin: SupabaseClient,
  storeId: string,
  options: { runInBackground?: (work: Promise<unknown>) => void } = {},
): Promise<SyncResult> {
  const { data: store, error: storeError } = await admin
    .from("stores")
    .select("settings")
    .eq("id", storeId)
    .maybeSingle();
  if (storeError) return { statusCode: 500, body: { error: `HPのバナー設定を読めませんでした：${storeError.message}` } };
  if (!store) return { statusCode: 404, body: { error: "店舗が見つかりません" } };

  const settings = (store.settings ?? {}) as Record<string, unknown>;
  // 設定が無い店舗は「連動する（1〜3枠）」として扱う（農さんの「揃えて自動連動」）
  const sync = parseEstamaCoverSync(settings.estama_cover_sync);
  if (!sync.enabled) return { statusCode: 200, body: { skipped: true, reason: "disabled" } };

  const images = heroBannerImages(settings.hero_banners);
  if (!images.length) {
    return { statusCode: 422, body: { error: "HPのトップバナーがまだありません。先に画像を追加して保存してください" } };
  }

  const signature = bannerSignature(images);
  const { data: runner } = await admin
    .from("automation_runner_settings")
    .select("tasks_enabled")
    .eq("store_id", storeId)
    .maybeSingle();

  if (runner?.tasks_enabled) {
    // すでに同じ依頼が待っているなら積み増さない（保存を続けて押されても1回で済む）
    const { data: pending } = await admin
      .from("automation_jobs")
      .select("id,payload")
      .eq("store_id", storeId)
      .eq("job_type", "estama_task")
      .eq("status", "queued")
      .contains("payload", { mode: "cover-banners" })
      .limit(1)
      .maybeSingle();
    if (pending?.id) return { statusCode: 202, body: { queued: true, jobId: pending.id, alreadyQueued: true } };

    const { data: jobId, error: queueError } = await admin.rpc("enqueue_estama_job", {
      p_store_id: storeId,
      p_job_type: "estama_task",
      p_cast_id: null,
      p_shift_id: null,
      // dedupe_key は一意なので、画像の印＋毎回変わる値を付ける
      p_dedupe_key: `estama:task:cover-banners:${signature}:${randomUUID()}`,
      p_payload: { mode: "cover-banners", source: "hp_top_banner", signature },
    });
    if (queueError) return { statusCode: 500, body: { error: `エステ魂への反映を依頼できませんでした：${queueError.message}` } };
    return { statusCode: 202, body: { queued: true, jobId, signature, images: images.length } };
  }

  // 直接実行に移していない店舗：一回限りのトークンで Browserbase の処理を動かす
  const token = randomBytes(32).toString("hex");
  const { error: tokenError } = await admin.from("estama_sync_tokens").insert({
    token_hash: createHash("sha256").update(token).digest("hex"),
    purpose: `estama-scout:${storeId}`,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  if (tokenError) return { statusCode: 500, body: { error: `エステ魂への反映を依頼できませんでした：${tokenError.message}` } };

  const client = createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: claimed, error: claimError } = await client.rpc("claim_estama_scout_run", { p_token: token });
  if (claimError) return { statusCode: 500, body: { error: `エステ魂への反映を依頼できませんでした：${claimError.message}` } };
  const run = (claimed || null) as ClaimedRun | null;
  if (!run?.runToken || !run.connection) {
    return {
      statusCode: 409,
      body: { error: run?.reason || "エステ魂の自動化がログイン済みではありません（エスたま自動化から再ログインしてください）" },
    };
  }

  const work = rotateEstamaCoverBanners(client, run.runToken, run.connection);
  if (options.runInBackground) options.runInBackground(work);
  else await work;
  return { statusCode: 202, body: { queued: true, background: true, signature, images: images.length } };
}
