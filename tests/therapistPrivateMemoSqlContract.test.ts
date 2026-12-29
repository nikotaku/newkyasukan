import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// セラピストマイページ「自分メモ」の本人限定化（本番マイグレーション）の契約テスト。
// ・本人専用テーブルは RLS 有効・ポリシーなし・anon/authenticated から権限剥奪（直接アクセス不可）
// ・get_therapist_customers は共有の preference_notes を返さず、トークンの本人のメモだけを my_memo で返す
// ・update_therapist_customer_notes はトークンの本人が担当した顧客の本人行だけを upsert し、
//   他のセラピストのメモ・顧客の共有好みメモ（customer_profiles）には触れない。空なら削除。
const migration = readFileSync(
  new URL("../supabase/migrations/20261229180000_therapist_private_customer_memo.sql", import.meta.url),
  "utf8",
);

const functionBody = (startMarker: string): string => {
  const start = migration.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} must exist in the migration`);
  const bodyStart = migration.indexOf("as $$", start);
  assert.ok(bodyStart >= 0, `${startMarker} must have an as $$ body`);
  const end = migration.indexOf("$$;", bodyStart);
  assert.ok(end > bodyStart, `${startMarker} must have an end marker`);
  return migration.slice(bodyStart + "as $$".length, end);
};

const customersBody = functionBody("create function public.get_therapist_customers(");
const updateBody = functionBody("create or replace function public.update_therapist_customer_notes(");

test("自分メモは cast_id×customer_id の本人専用テーブルで、anon/authenticated から直接読み書きできない", () => {
  assert.match(migration, /create table if not exists public\.therapist_customer_memos \(/);
  assert.match(migration, /cast_id uuid not null references public\.casts\(id\) on delete cascade/);
  assert.match(migration, /customer_id uuid not null references public\.customers\(id\) on delete cascade/);
  assert.match(migration, /primary key \(cast_id, customer_id\)/);
  assert.match(migration, /alter table public\.therapist_customer_memos enable row level security/);
  assert.match(migration, /revoke all on table public\.therapist_customer_memos from public;/);
  assert.match(migration, /revoke all on table public\.therapist_customer_memos from anon;/);
  assert.match(migration, /revoke all on table public\.therapist_customer_memos from authenticated;/);
  // ポリシーは作らない（作ると権限が戻ってしまう）
  assert.doesNotMatch(migration, /create policy[^;]*therapist_customer_memos/i);
});

test("担当顧客カルテ取得は共有 preference_notes を返さず、トークン本人の my_memo だけを返す", () => {
  assert.match(migration, /drop function if exists public\.get_therapist_customers\(text\);/);
  assert.match(migration, /ng_items text, my_memo text,/);
  assert.doesNotMatch(customersBody, /preference_notes/);
  assert.match(customersBody, /left join public\.customer_profiles|left join customer_profiles/);
  assert.match(customersBody, /left join therapist_customer_memos tm on tm\.customer_id = cu\.id and tm\.cast_id = v_cast_id/);
  assert.match(customersBody, /nullif\(btrim\(coalesce\(tm\.memo, ''\)\), ''\) as my_memo/);
  assert.match(customersBody, /select c\.id, c\.store_id into v_cast_id, v_store\s+from casts c where c\.access_token = p_token/);
  assert.match(customersBody, /if p_token is null or length\(p_token\) < 8 then\s+raise exception 'invalid token'/);
  assert.match(customersBody, /join customers cu on cu\.store_id = v_store and norm_phone\(cu\.phone\) = m\.np/);
  assert.match(
    migration,
    /grant execute on function public\.get_therapist_customers\(text\) to anon, authenticated, service_role;/,
  );
});

test("保存RPCはトークン本人が担当した同店舗の顧客だけを対象に、本人の行だけを upsert する", () => {
  assert.match(updateBody, /select c\.id, c\.store_id into v_cast_id, v_store_id\s+from public\.casts c\s+where c\.access_token = p_token/);
  assert.match(updateBody, /if v_cast_id is null then\s+raise exception 'invalid token'/);
  assert.match(updateBody, /where cu\.id = p_customer_id\s+and cu\.store_id = v_store_id/);
  assert.match(updateBody, /from public\.reservations r\s+where r\.cast_id = v_cast_id\s+and r\.status = 'completed'/);
  assert.match(updateBody, /public\.norm_phone\(r\.customer_phone\) = public\.norm_phone\(cu\.phone\)/);
  assert.match(updateBody, /if v_customer_id is null then\s+raise exception 'customer not found or not assigned to this cast'/);
  assert.match(
    updateBody,
    /insert into public\.therapist_customer_memos \(cast_id, customer_id, memo\)\s+values \(v_cast_id, v_customer_id, v_memo\)\s+on conflict \(cast_id, customer_id\) do update\s+set memo = excluded\.memo,\s+updated_at = now\(\);/,
  );
  // 他のセラピストのメモや、管理画面の共有「好みメモ」（customer_profiles）には一切触れない
  assert.doesNotMatch(updateBody, /customer_profiles/);
  assert.doesNotMatch(updateBody, /preference_notes/);
  // 空文字・空白だけなら削除（クリア）
  assert.match(updateBody, /v_memo text := nullif\(btrim\(coalesce\(p_notes, ''\)\), ''\)/);
  assert.match(updateBody, /if v_memo is null then\s+delete from public\.therapist_customer_memos tm\s+where tm\.cast_id = v_cast_id and tm\.customer_id = v_customer_id;\s+return;/);
  // 長すぎるメモは日本語の理由で止める
  assert.match(updateBody, /if char_length\(v_memo\) > 2000 then\s+raise exception 'メモは2000文字以内で入力してください'/);
  assert.match(
    migration,
    /grant execute on function public\.update_therapist_customer_notes\(text, uuid, text\) to anon, authenticated, service_role;/,
  );
});

test("担当が1人に特定できる既存メモ（スガワラ様→望月せなさん）は本人専用メモへ引き継ぎ、元データは消さない", () => {
  assert.match(migration, /insert into public\.therapist_customer_memos \(cast_id, customer_id, memo\)/);
  assert.match(migration, /'52e9f3a1-7be3-4228-8b01-60d2cb1c20a5'::uuid/);
  assert.match(migration, /cp\.customer_id = 'cb2b5789-c721-4063-9daf-89b27dff8064'::uuid/);
  assert.match(migration, /r\.status = 'completed'/);
  assert.match(migration, /on conflict \(cast_id, customer_id\) do nothing/);
  assert.doesNotMatch(migration, /update public\.customer_profiles/);
  assert.doesNotMatch(migration, /delete from public\.customer_profiles/);
});
