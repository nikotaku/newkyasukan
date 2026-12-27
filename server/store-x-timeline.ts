// 店舗のX（店垢）の投稿を FxTwitter（無料・キー不要）から読み、
//  - 自社HPの「タイムライン」用に store_x_posts へ保存（画像は長辺1200pxのJPEGにしてR2へ）
//  - O2の店舗アカウントへ自動転送（管理画面でONにした時点より後の投稿だけ）
// 呼び出し元: api/automations/estama.ts の action "store-x-timeline-worker"（pg_cron が2分ごとに呼ぶ）と
//            action "store-x-timeline-sync"（管理画面の「今すぐ読み込む」）。

import { r2Storage } from "../api/_lib/r2.js";
import { fxUserTweets } from "../supabase/functions/_shared/fxTwitter.js";
import { getAdminClient } from "./estama-automation.js";
import {
  O2_STORE_LOGIN_URL,
  O2StoreReviewRequiredError,
  postToO2Store,
} from "./o2-store-availability.js";
import {
  O2_STORE_MAX_PHOTOS,
  buildStoreO2Body,
  convertStoreXPhotoToJpeg,
  decideStoreO2OnInsert,
  isO2ImageRequiredError,
  normalizeStoreXHandle,
  pickStorePhotoUrls,
  storeXTimelineImagePath,
} from "./store-x-timeline-core.js";
import { fetchXPhoto } from "./x-cast-crosspost-core.js";

type AdminClient = ReturnType<typeof getAdminClient>;

type SettingsRow = {
  store_id: string;
  handle: string | null;
  hp_enabled: boolean;
  o2_enabled: boolean;
  o2_started_at: string | null;
  read_interval_minutes: number;
  last_run_at: string | null;
};

type StoreXPostRow = {
  id: string;
  store_id: string;
  tweet_id: string;
  author: string | null;
  text: string | null;
  posted_at: string;
  url: string | null;
  image_urls: string[] | null;
  media_urls: string[] | null;
  has_media: boolean | null;
  image_attempts: number | null;
  o2_status: string | null;
  o2_attempts: number | null;
  o2_error: string | null;
  o2_post_id: string | null;
  o2_post_url: string | null;
};

type O2Credential = { login_id: string; password: string };

/** 1回の実行で画像をR2へ保存する投稿の数（重くならないように） */
const MAX_IMAGE_POSTS_PER_RUN = 2;
/** 1回の実行でO2へ転送する投稿の数 */
const MAX_O2_PER_RUN = 2;
/** 画像の取得を試す回数。3回だめならO2への転送はあきらめる（HPは元画像URLで表示を続ける） */
const MAX_IMAGE_ATTEMPTS = 3;
const MAX_RUN_MS = 210_000;
const REVIEW_REQUIRED_PREFIX = "【要確認・再送停止】";

const stringValue = (value: unknown) => typeof value === "string" ? value.trim() : "";

async function updateSettings(admin: AdminClient, storeId: string, patch: Record<string, unknown>) {
  const { error } = await admin.from("store_x_timeline_settings")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("store_id", storeId);
  if (error) console.warn(JSON.stringify({ event: "store_x_timeline_settings_update_failed", storeId, error: error.message }));
}

/** 店舗のXの@ID。設定の handle が空なら、HPのSNSリンク（site_content.store_sns_x）から読む */
async function resolveStoreHandle(admin: AdminClient, storeId: string, settingsHandle: string | null) {
  const fromSettings = normalizeStoreXHandle(settingsHandle);
  if (fromSettings) return fromSettings;
  const { data } = await admin.from("site_content")
    .select("value")
    .eq("store_id", storeId)
    .eq("key", "store_sns_x")
    .maybeSingle();
  return normalizeStoreXHandle((data as { value?: string } | null)?.value);
}

async function readStorePosts(admin: AdminClient, storeId: string, settings: SettingsRow) {
  const startedAt = new Date().toISOString();
  const handle = await resolveStoreHandle(admin, storeId, settings.handle);
  if (!handle) {
    const error = "店舗のXアカウントが設定されていません（SNSリンクの store_sns_x を確認してください）";
    await updateSettings(admin, storeId, { last_run_at: startedAt, last_error: error, last_error_at: startedAt });
    return { read: 0, inserted: 0, handle: null, error };
  }

  const result = await fxUserTweets(handle, {});
  if (!result.ok) {
    const rawError = result.error ?? "FxTwitterから読み取れませんでした";
    // 一度読めているアカウントが急に「見つかりません」になったときは、FxTwitter側の一時不調として扱う
    const error = rawError.includes("Xにこのアカウントが見つかりません") && settings.last_ok_at
      ? "FxTwitterが一時的に応答しませんでした（一時的にアカウントを確認できませんでした）。次の回に読み直します"
      : rawError;
    await updateSettings(admin, storeId, { last_run_at: startedAt, last_error: error, last_error_at: startedAt });
    return { read: 0, inserted: 0, handle, error };
  }

  const tweets = result.tweets.slice(0, 100);
  const tweetIds = tweets.map((tweet) => tweet.id);
  const existing = new Set<string>();
  if (tweetIds.length > 0) {
    const { data: existingRows } = await admin.from("store_x_posts")
      .select("tweet_id")
      .eq("store_id", storeId)
      .in("tweet_id", tweetIds);
    for (const row of (existingRows ?? []) as Array<{ tweet_id: string }>) existing.add(row.tweet_id);
  }

  const nowIso = new Date().toISOString();
  const rows = tweets
    .filter((tweet) => !existing.has(tweet.id))
    .map((tweet) => {
      const text = String(tweet.text ?? "").replace(/\r\n?/g, "\n").trim();
      const photoUrls = pickStorePhotoUrls(tweet.photo_urls);
      const decision = decideStoreO2OnInsert({
        text,
        postedAt: tweet.created_at,
        o2Enabled: settings.o2_enabled,
        o2StartedAt: settings.o2_started_at,
      });
      return {
        store_id: storeId,
        tweet_id: tweet.id,
        author: handle,
        text,
        posted_at: tweet.created_at,
        url: tweet.url || `https://x.com/${handle}/status/${tweet.id}`,
        image_urls: photoUrls,
        has_media: tweet.has_media,
        hp_visible: true,
        o2_status: decision.skip ? "skipped" : "pending",
        o2_error: decision.reason,
        o2_processed_at: decision.skip ? nowIso : null,
      };
    });

  let inserted = 0;
  if (rows.length > 0) {
    const { data: saved, error: insertError } = await admin.from("store_x_posts")
      .upsert(rows, { onConflict: "tweet_id", ignoreDuplicates: true })
      .select("id");
    if (insertError) throw new Error(`X投稿を保存できませんでした：${insertError.message}`);
    inserted = Array.isArray(saved) ? saved.length : rows.length;
  }

  await updateSettings(admin, storeId, {
    last_run_at: startedAt,
    last_ok_at: new Date().toISOString(),
    last_error: null,
    last_error_at: null,
    last_read_count: tweets.length,
  });
  return { read: tweets.length, inserted, handle, via: result.via, error: null };
}

/** 画像をまだR2へ保存していない投稿の画像を、取得してJPEGに変換しR2へ保存する */
async function processImageBacklog(admin: AdminClient, storeId: string, startedAtMs: number) {
  const { data, error } = await admin.from("store_x_posts")
    .select("id,tweet_id,image_urls,media_urls,image_attempts,o2_status")
    .eq("store_id", storeId)
    .order("posted_at", { ascending: false })
    .limit(100);
  if (error) throw error;

  const candidates = ((data ?? []) as Array<Pick<StoreXPostRow, "id" | "tweet_id" | "image_urls" | "media_urls" | "image_attempts" | "o2_status">>)
    .filter((row) => Array.isArray(row.image_urls) && row.image_urls.length > 0
      && (!Array.isArray(row.media_urls) || row.media_urls.length === 0)
      && Number(row.image_attempts || 0) < MAX_IMAGE_ATTEMPTS);

  let processed = 0;
  for (const row of candidates) {
    if (processed >= MAX_IMAGE_POSTS_PER_RUN) break;
    if (Date.now() - startedAtMs > MAX_RUN_MS) break;
    processed += 1;
    const attempts = Number(row.image_attempts || 0) + 1;
    try {
      const photoUrls = pickStorePhotoUrls(row.image_urls);
      const urls: string[] = [];
      for (let index = 0; index < photoUrls.length; index += 1) {
        const bytes = await fetchXPhoto(photoUrls[index]);
        const jpeg = await convertStoreXPhotoToJpeg(bytes);
        const path = storeXTimelineImagePath(storeId, row.tweet_id, index);
        const upload = await r2Storage.from("cast-photos").upload(path, jpeg, {
          contentType: "image/jpeg",
          cacheControl: "31536000",
          upsert: true,
        });
        if (upload.error) throw new Error(`画像をR2へ保存できませんでした：${upload.error.message}`);
        urls.push(r2Storage.from("cast-photos").getPublicUrl(path).data.publicUrl);
      }
      if (urls.length === 0) throw new Error("X投稿に写真がありません");
      const { error: saveError } = await admin.from("store_x_posts")
        .update({ media_urls: urls, image_attempts: attempts, image_error: null })
        .eq("id", row.id);
      if (saveError) throw new Error(saveError.message);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const patch: Record<string, unknown> = { image_attempts: attempts, image_error: message.slice(0, 800) };
      if (attempts >= MAX_IMAGE_ATTEMPTS && row.o2_status === "pending") {
        patch.o2_status = "failed";
        patch.o2_error = `Xの画像を取得できなかったためO2へ転送できませんでした：${message}`.slice(0, 800);
        patch.o2_processed_at = new Date().toISOString();
      }
      const { error: stateError } = await admin.from("store_x_posts").update(patch).eq("id", row.id);
      if (stateError) console.error(JSON.stringify({ event: "store_x_timeline_image_state_failed", id: row.id, error: stateError.message }));
      console.warn(JSON.stringify({ event: "store_x_timeline_image_failed", id: row.id, tweet_id: row.tweet_id, attempts, error: message }));
    }
  }
  return processed;
}

async function loadO2Credential(admin: AdminClient, storeId: string): Promise<O2Credential | null> {
  const { data } = await admin.from("store_site_credentials")
    .select("login_id,password,login_url")
    .eq("store_id", storeId)
    .eq("site", "o2")
    .maybeSingle();
  const row = data as { login_id?: string | null; password?: string | null; login_url?: string | null } | null;
  if (!row?.login_id || !row.password || row.login_url !== O2_STORE_LOGIN_URL) return null;
  return { login_id: row.login_id, password: row.password };
}

async function forwardPendingToO2(admin: AdminClient, storeId: string, startedAtMs: number) {
  const credential = await loadO2Credential(admin, storeId);
  if (!credential) return { posted: 0, results: [], error: "O2店舗ログイン情報が未設定です" };

  const results: Array<Record<string, unknown>> = [];
  for (let index = 0; index < MAX_O2_PER_RUN; index += 1) {
    if (Date.now() - startedAtMs > MAX_RUN_MS) break;
    const { data, error } = await admin.rpc("claim_store_x_timeline_o2");
    if (error) throw error;
    const row = (Array.isArray(data) ? data[0] : data) as StoreXPostRow | null;
    if (!row) break;
    const attempts = Number(row.o2_attempts || 1);

    try {
      const o2Body = buildStoreO2Body(row.text);
      if (!o2Body) {
        await admin.from("store_x_posts").update({
          o2_status: "skipped",
          o2_error: "本文が空のためO2へ転送しません",
          o2_processed_at: new Date().toISOString(),
        }).eq("id", row.id);
        results.push({ tweet_id: row.tweet_id, status: "skipped" });
        continue;
      }

      const imageUrls = (Array.isArray(row.media_urls) ? row.media_urls : []).filter(Boolean).slice(0, O2_STORE_MAX_PHOTOS);
      const posted = await postToO2Store(credential.login_id, credential.password, o2Body, imageUrls);
      const nowIso = new Date().toISOString();
      const { error: saveError } = await admin.from("store_x_posts").update({
        o2_status: "posted",
        o2_error: null,
        o2_post_id: posted.postId,
        o2_post_url: posted.url,
        o2_posted_at: nowIso,
        o2_processed_at: nowIso,
      }).eq("id", row.id);
      if (saveError) {
        throw new O2StoreReviewRequiredError("O2店舗への公開後、管理画面へ投稿結果を保存できませんでした", {
          id: posted.postId,
          url: posted.url,
        });
      }
      results.push({ tweet_id: row.tweet_id, status: "posted", url: posted.url });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      const reviewRequired = caught instanceof O2StoreReviewRequiredError || message.startsWith(REVIEW_REQUIRED_PREFIX);
      const textOnly = !Array.isArray(row.image_urls) || row.image_urls.length === 0;

      if (!reviewRequired && textOnly && isO2ImageRequiredError(message)) {
        await admin.from("store_x_posts").update({
          o2_status: "skipped",
          o2_error: `O2店舗は画像が必須のため転送しません（${message}）`.slice(0, 800),
          o2_processed_at: new Date().toISOString(),
        }).eq("id", row.id);
        results.push({ tweet_id: row.tweet_id, status: "skipped", error: message });
        continue;
      }

      const nextStatus = reviewRequired ? "review_required" : attempts >= 3 ? "failed" : "pending";
      const patch: Record<string, unknown> = {
        o2_status: nextStatus,
        o2_error: message.slice(0, 800),
        o2_processed_at: nextStatus === "pending" ? null : new Date().toISOString(),
      };
      if (caught instanceof O2StoreReviewRequiredError) {
        if (caught.postId) patch.o2_post_id = caught.postId;
        if (caught.postUrl) patch.o2_post_url = caught.postUrl;
      }
      const { error: stateError } = await admin.from("store_x_posts").update(patch).eq("id", row.id);
      if (stateError) {
        console.error(JSON.stringify({ event: "store_x_timeline_o2_state_failed", id: row.id, error: stateError.message }));
      }
      console.warn(JSON.stringify({
        event: "store_x_timeline_o2_failed",
        id: row.id,
        tweet_id: row.tweet_id,
        attempts,
        nextStatus,
        error: message,
      }));
      results.push({ tweet_id: row.tweet_id, status: nextStatus, error: message });
    }
  }
  return {
    posted: results.filter((result) => result.status === "posted").length,
    results,
    error: null as string | null,
  };
}

async function processStore(admin: AdminClient, storeId: string, startedAtMs: number) {
  const { data: settings, error } = await admin.from("store_x_timeline_settings")
    .select("*")
    .eq("store_id", storeId)
    .maybeSingle<SettingsRow>();
  if (error) throw error;
  if (!settings) return { store_id: storeId, skipped: true, reason: "設定がありません" };
  if (!settings.hp_enabled && !settings.o2_enabled) {
    return { store_id: storeId, skipped: true, reason: "読み取りがオフです" };
  }

  const read = await readStorePosts(admin, storeId, settings);
  const images = await processImageBacklog(admin, storeId, startedAtMs);
  const o2 = settings.o2_enabled
    ? await forwardPendingToO2(admin, storeId, startedAtMs)
    : { posted: 0, results: [], error: null as string | null };

  console.log(JSON.stringify({
    event: "store_x_timeline_processed",
    store_id: storeId,
    handle: read.handle,
    read: read.read,
    inserted: read.inserted,
    images,
    o2_posted: o2.posted,
    o2_error: o2.error,
  }));
  return { store_id: storeId, read, images, o2 };
}

export async function runStoreXTimelineWorker(token: string) {
  let admin: AdminClient | null = null;
  try {
    if (!/^[0-9a-f]{64}$/.test(token)) {
      return { statusCode: 401, body: { error: "転送トークンが無効または使用済みです" } };
    }
    admin = getAdminClient();
    const { data: tokenOk, error: tokenError } = await admin.rpc("claim_store_x_timeline_worker_token", { p_token: token });
    if (tokenError) throw tokenError;
    if (tokenOk !== true) {
      return { statusCode: 401, body: { error: "転送トークンが無効または使用済みです" } };
    }

    const startedAtMs = Date.now();
    const { data: stores, error: storesError } = await admin.from("store_x_timeline_settings")
      .select("store_id")
      .or("hp_enabled.eq.true,o2_enabled.eq.true")
      .limit(5);
    if (storesError) throw storesError;

    const processed: Array<Record<string, unknown>> = [];
    for (const row of (stores ?? []) as Array<{ store_id: string }>) {
      if (Date.now() - startedAtMs > MAX_RUN_MS) break;
      try {
        processed.push(await processStore(admin, row.store_id, startedAtMs));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ event: "store_x_timeline_store_failed", store_id: row.store_id, error: message }));
        processed.push({ store_id: row.store_id, error: message });
      }
    }
    return { statusCode: 200, body: { ok: true, processed } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: "store_x_timeline_worker_failed", error: message }));
    return { statusCode: 500, body: { error: message } };
  }
}

export async function syncStoreXTimeline(admin: AdminClient, storeId: string) {
  try {
    const result = await processStore(admin, storeId, Date.now());
    return { statusCode: 200, body: { ok: true, ...result } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: "store_x_timeline_sync_failed", storeId, error: message }));
    return { statusCode: 500, body: { error: message } };
  }
}
