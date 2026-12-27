import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const migrationPath = new URL(
  "../supabase/migrations/20261228150000_store_x_timeline.sql",
  import.meta.url,
);

async function loadMigration() {
  return readFile(migrationPath, "utf8");
}

function functionBody(sql: string, signature: string) {
  const start = sql.indexOf(signature);
  assert.ok(start >= 0, `関数が見つかりません: ${signature}`);
  const at = sql.indexOf("$$", start);
  assert.ok(at >= 0);
  const end = sql.indexOf("$$", at + 2);
  assert.ok(end > at);
  return sql.slice(at, end);
}

test("店舗Xタイムライン: 設定はHP既定ON・O2既定OFFで、O2開始前の投稿はスキップする", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("hp_enabled boolean not null default true"));
  assert.ok(sql.includes("o2_enabled boolean not null default false"));
  assert.ok(sql.includes("o2_started_at timestamptz"));
  const toggle = functionBody(sql, "create or replace function public.set_store_x_timeline_settings(");
  assert.ok(toggle.includes("o2_enabled = true, o2_started_at = v_now"));
  assert.ok(toggle.includes("o2_status = 'skipped'"));
  assert.ok(toggle.includes("posted_at < v_now"));
  assert.ok(toggle.includes("O2自動転送を開始する前の投稿のためスキップしました"));
});

test("店舗Xタイムライン: O2へ転送するのは開始時刻以降の未処理だけ（過去投稿を一斉に送らない）", async () => {
  const sql = await loadMigration();
  const claim = functionBody(sql, "create or replace function public.claim_store_x_timeline_o2()");
  assert.ok(claim.includes("p.posted_at >= s.o2_started_at"));
  assert.ok(claim.includes("s.o2_started_at is null or p.posted_at < s.o2_started_at"));
  assert.ok(claim.includes("s.o2_enabled"));
  assert.ok(claim.includes("p.o2_status = 'pending'"));
  assert.ok(claim.includes("p.o2_attempts < 3"));
  assert.ok(claim.includes("for update of p skip locked"));
  assert.ok(claim.includes("coalesce(cardinality(p.image_urls), 0) = 0 or cardinality(p.media_urls) > 0"));
});

test("店舗Xタイムライン: 同じX投稿を二重に作らない一意制約と、公開タイムラインのRPCがある", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("tweet_id text not null unique"));
  const pub = functionBody(sql, "create or replace function public.get_public_store_timeline(");
  assert.ok(pub.includes("s.hp_enabled"));
  assert.ok(pub.includes("p.hp_visible"));
  assert.ok(pub.includes("order by p.posted_at desc"));
  assert.ok(!pub.includes("o2_status"));
  assert.ok(sql.includes("grant execute on function public.get_public_store_timeline(uuid, integer, integer) to anon, authenticated;"));
});

test("店舗Xタイムライン: 2分ごとのcron・ワーカートークン・HPのRLSがある", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("create or replace function private.dispatch_store_x_timeline()"));
  assert.ok(sql.includes("body := jsonb_build_object('action', 'store-x-timeline-worker', 'token', v_raw_token)"));
  assert.ok(sql.includes("'store-x-timeline-every-two-minutes'"));
  assert.ok(sql.includes("'*/2 * * * *'"));
  assert.ok(sql.includes("'store-x-timeline-worker'"));
  assert.ok(sql.includes("create or replace function public.claim_store_x_timeline_worker_token(p_token text)"));
  assert.ok(sql.includes("create table if not exists public.store_x_timeline_settings"));
  assert.ok(sql.includes("create table if not exists public.store_x_posts"));
  assert.ok(sql.includes("revoke all on public.%I from anon"));
  // 読み取りが失敗したあとは2分ごとにやり直す（FxTwitterの一時不調から早く戻る）
  const dispatch = functionBody(sql, "create or replace function private.dispatch_store_x_timeline()");
  assert.ok(dispatch.includes("s.last_error_at > s.last_ok_at"));
  assert.ok(dispatch.includes("interval '1 minute'"));
});
