// 画像つきX投稿（cast_x_posts）を、写メ日記（cast_posts・cast_diaries）にして
// O2（post-to-sites）とエステ魂（post-to-sites → 直接実行キュー）へ送る。
// 呼び出し元: api/automations/estama.ts の action "x-crosspost-worker"（pg_cron が2分ごとに呼ぶ）。
// 導入前の既存投稿は migration で skipped 済み。crosspost_started_at より前もスキップする。

import { randomUUID } from "node:crypto";
import { r2Storage } from "../api/_lib/r2.js";
import { getAdminClient } from "./estama-automation.js";
import {
  buildCastPostCopy,
  convertXPhotoTo600Jpeg,
  fetchXPhoto,
} from "./x-cast-crosspost-core.js";

type AdminClient = ReturnType<typeof getAdminClient>;

type CastXPostRow = {
  id: string;
  store_id: string;
  cast_id: string;
  tweet_id: string;
  text: string | null;
  posted_at: string;
  url: string | null;
  image_urls: string[] | null;
  crosspost_attempts: number | null;
};

type CastRow = {
  id: string;
  name: string | null;
  is_active: boolean;
  access_token: string | null;
};

type PostTarget = "o2" | "esutama";

const SUPABASE_URL = process.env.SUPABASE_URL
  || process.env.VITE_SUPABASE_URL
  || "https://imrxzkivwrkqbhqfbbes.supabase.co";
const MAX_ROWS_PER_RUN = 2;
const MAX_RUN_MS = 210_000;

const stringValue = (value: unknown) => typeof value === "string" ? value.trim() : "";

async function invokePostToSites(postId: string, accessToken: string, target: PostTarget) {
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/post-to-sites`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ post_id: postId, access_token: accessToken, target }),
      signal: AbortSignal.timeout(target === "esutama" ? 180_000 : 90_000),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    const results = payload.results && typeof payload.results === "object"
      ? payload.results as Record<string, unknown>
      : {};
    const o2 = results.o2 && typeof results.o2 === "object"
      ? results.o2 as Record<string, unknown>
      : {};
    const status = target === "o2" ? stringValue(o2.status) : stringValue(payload.status);
    return {
      target,
      ok: response.ok,
      thrown: false,
      status: status || (response.ok ? "posted" : "failed"),
      error: stringValue(payload.error) || stringValue(o2.error) || null,
    };
  } catch (error) {
    return {
      target,
      ok: false,
      thrown: true,
      status: "threw",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function processClaimedRow(admin: AdminClient, row: CastXPostRow) {
  let uploadedPath: string | null = null;
  try {
    const { data: cast, error: castError } = await admin.from("casts")
      .select("id,name,is_active,access_token")
      .eq("id", row.cast_id)
      .eq("store_id", row.store_id)
      .maybeSingle();
    if (castError) throw castError;
    const castRow = cast as CastRow | null;
    if (!castRow?.is_active) throw new Error("在籍中のセラピストではありません");

    const copy = buildCastPostCopy(row.text, castRow.name);

    // 前回の処理で写メ日記まで作れていたら、画像は作り直さずその続き（O2・エステ魂への送信）から。
    let castPostId: string | null = null;
    const { data: existingPost, error: existingError } = await admin.from("cast_posts")
      .select("id")
      .eq("x_post_id", row.tweet_id)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existingPost?.id) castPostId = String(existingPost.id);

    if (!castPostId) {
      const imageUrls = Array.isArray(row.image_urls) ? row.image_urls : [];
      const sourceUrl = imageUrls[0];
      if (!sourceUrl) throw new Error("X投稿に画像がありません");
      const photo = await fetchXPhoto(sourceUrl);
      const jpeg = await convertXPhotoTo600Jpeg(photo);
      const path = `posts/${row.cast_id}/${randomUUID()}-600x600.jpg`;
      const upload = await r2Storage.from("cast-photos").upload(path, jpeg, {
        contentType: "image/jpeg",
        cacheControl: "31536000",
        upsert: false,
      });
      if (upload.error) throw new Error(`画像をR2へ保存できませんでした：${upload.error.message}`);
      uploadedPath = path;
      const imageUrl = r2Storage.from("cast-photos").getPublicUrl(path).data.publicUrl;
      const { data: createdId, error: createError } = await admin.rpc("create_x_cast_post", {
        p_x_post_id: row.tweet_id,
        p_store_id: row.store_id,
        p_cast_id: row.cast_id,
        p_title: copy.title,
        p_body: copy.body,
        p_image_url: imageUrl,
        p_o2_body: copy.o2Body,
        p_posted_at: row.posted_at,
      });
      if (createError || typeof createdId !== "string") {
        throw new Error(`写メ日記を作成できませんでした：${createError?.message ?? "投稿IDを取得できませんでした"}`);
      }
      castPostId = createdId;
      uploadedPath = null;
    }

    // 写メ日記をHPへ載せたあと、既存の同時投稿と同じく O2・エステ魂へ送る。
    const accessToken = stringValue(castRow.access_token);
    let results: Array<{ target: PostTarget; ok: boolean; thrown: boolean; status: string; error: string | null }> = [];
    if (accessToken) {
      results = await Promise.all([
        invokePostToSites(castPostId, accessToken, "o2"),
        invokePostToSites(castPostId, accessToken, "esutama"),
      ]);
      const thrown = results.find((result) => result.thrown);
      if (thrown) {
        throw new Error(`${thrown.target === "o2" ? "O2" : "エステ魂"}への送信を受け付けられませんでした：${thrown.error ?? "応答なし"}`);
      }
    } else {
      const reason = "セラピストのマイページ投稿トークンが未発行のため送信できません";
      const { error: skipError } = await admin.from("cast_posts").update({
        o2_status: "skipped",
        o2_error: reason,
        esutama_status: "skipped",
        esutama_error: reason,
        status: "failed",
      }).eq("id", castPostId);
      if (skipError) console.warn(JSON.stringify({ event: "x_cast_crosspost_skip_update_failed", post_id: castPostId, error: skipError.message }));
    }

    const { error: markError } = await admin.from("cast_x_posts").update({
      crosspost_status: "forwarded",
      crosspost_cast_post_id: castPostId,
      crosspost_error: null,
      crosspost_processed_at: new Date().toISOString(),
    }).eq("id", row.id);
    if (markError) throw new Error(`転送結果を保存できませんでした：${markError.message}`);

    console.log(JSON.stringify({
      event: "x_cast_crosspost_forwarded",
      x_post_id: row.tweet_id,
      cast_id: row.cast_id,
      cast_post_id: castPostId,
      results,
    }));
    return { id: row.id, tweet_id: row.tweet_id, status: "forwarded", cast_post_id: castPostId, results };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (uploadedPath) {
      const cleanup = await r2Storage.from("cast-photos").remove([uploadedPath]);
      if (cleanup.error) console.error(JSON.stringify({ event: "x_cast_crosspost_image_cleanup_failed", path: uploadedPath }));
    }
    const attempts = Number(row.crosspost_attempts || 1);
    const final = attempts >= 3;
    const { error: stateError } = await admin.from("cast_x_posts").update({
      crosspost_status: final ? "failed" : "pending",
      crosspost_error: message.slice(0, 800),
      crosspost_processed_at: final ? new Date().toISOString() : null,
    }).eq("id", row.id);
    if (stateError) {
      console.error(JSON.stringify({ event: "x_cast_crosspost_error_state_failed", id: row.id, error: stateError.message }));
    }
    console.warn(JSON.stringify({
      event: "x_cast_crosspost_failed",
      id: row.id,
      tweet_id: row.tweet_id,
      attempts,
      final,
      error: message,
    }));
    return { id: row.id, tweet_id: row.tweet_id, status: final ? "failed" : "retry", error: message };
  }
}

export async function runXCastCrosspostWorker(token: string) {
  let admin: AdminClient | null = null;
  try {
    if (!/^[0-9a-f]{64}$/.test(token)) {
      return { statusCode: 401, body: { error: "転送トークンが無効または使用済みです" } };
    }
    admin = getAdminClient();
    const { data: tokenOk, error: tokenError } = await admin.rpc("claim_x_crosspost_worker_token", { p_token: token });
    if (tokenError) throw tokenError;
    if (tokenOk !== true) {
      return { statusCode: 401, body: { error: "転送トークンが無効または使用済みです" } };
    }

    const startedAt = Date.now();
    const processed: Array<Record<string, unknown>> = [];
    for (let index = 0; index < MAX_ROWS_PER_RUN; index += 1) {
      if (Date.now() - startedAt > MAX_RUN_MS) break;
      const { data, error } = await admin.rpc("claim_cast_x_crosspost");
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as CastXPostRow | null;
      if (!row) break;
      processed.push(await processClaimedRow(admin, row));
    }
    return { statusCode: 200, body: { ok: true, processed } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: "x_cast_crosspost_worker_failed", error: message }));
    return { statusCode: 500, body: { error: message } };
  }
}
