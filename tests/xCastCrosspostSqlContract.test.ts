import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const migrationPath = new URL(
  "../supabase/migrations/20261228120000_cast_x_crosspost.sql",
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

test("X自動転送: 既存投稿はスキップされ、開始時刻より前は転送対象にしない", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("add column if not exists crosspost_started_at timestamptz not null default now()"));
  assert.ok(sql.includes("crosspost_enabled boolean not null default true"));
  assert.match(sql, /update public\.cast_x_posts\s+set crosspost_status = 'skipped'[\s\S]*?where crosspost_status = 'pending'/);
  const claim = functionBody(sql, "create or replace function public.claim_cast_x_crosspost()");
  assert.ok(claim.includes("xp.posted_at < rs.crosspost_started_at"));
  assert.ok(claim.includes("xp.posted_at >= rs.crosspost_started_at"));
  assert.ok(claim.includes("rs.crosspost_enabled"));
  // 文字だけ・動画だけ（画像なし）はスキップ、在籍していないセラピストもスキップ
  assert.ok(claim.includes("coalesce(cardinality(xp.image_urls), 0) = 0"));
  assert.ok(claim.includes("画像つき投稿ではないためスキップしました"));
  assert.ok(claim.includes("c.id = xp.cast_id and c.store_id = xp.store_id and c.is_active = true"));
});

test("X自動転送: 同じX投稿を二重に作らない一意インデックスと既存IDを返す仕組みがある", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("create unique index if not exists cast_posts_x_post_id_key"));
  assert.ok(sql.includes("on public.cast_posts (x_post_id) where x_post_id is not null"));
  const create = functionBody(sql, "create or replace function public.create_x_cast_post(");
  assert.ok(create.includes("select id into v_post_id from public.cast_posts where x_post_id = p_x_post_id"));
  assert.ok(create.includes("on conflict (x_post_id) where x_post_id is not null do nothing"));
  assert.ok(create.includes("insert into public.cast_posts"));
  assert.ok(create.includes("insert into public.cast_diaries"));
  assert.ok(create.includes("'posted', 'pending', 'pending', p_x_post_id"));
  assert.ok(create.includes("'写メ日記'"));
});

test("X自動転送: 2分ごとのcron・ワーカートークン・管理画面ON/OFFの関数がある", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("create or replace function private.dispatch_x_cast_crossposts()"));
  assert.ok(sql.includes("body := jsonb_build_object('action', 'x-crosspost-worker', 'token', v_raw_token)"));
  assert.ok(sql.includes("'x-cast-crosspost-every-two-minutes'"));
  assert.ok(sql.includes("'*/2 * * * *'"));
  assert.ok(sql.includes("'x-crosspost-worker'"));
  assert.ok(sql.includes("create or replace function public.claim_x_crosspost_worker_token(p_token text)"));
  assert.ok(sql.includes("create or replace function public.set_cast_x_crosspost_settings(p_store_id uuid, p_enabled boolean)"));
  assert.ok(sql.includes("grant execute on function public.set_cast_x_crosspost_settings(uuid, boolean) to authenticated;"));
});
