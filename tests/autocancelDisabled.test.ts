import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const migrationPath = new URL(
  "../supabase/migrations/20261229141500_disable_unconfirmed_autocancel.sql",
  import.meta.url,
);
const messagePath = new URL("../supabase/functions/send-booking-email/message.ts", import.meta.url);

test("自動キャンセル停止: 有効化時刻をNULLにし、cronを外して関数を消す（詳細メールは残す）", async () => {
  const sql = await readFile(migrationPath, "utf8");
  assert.ok(sql.includes("set auto_cancel_active_from = null"));
  assert.ok(sql.includes("where store_id = '404499ab-5350-490f-9608-5814faffda6f'"));
  assert.ok(sql.includes("cron.unschedule(jobid)"));
  assert.ok(sql.includes("where jobname = 'reservation-unconfirmed-autocancel'"));
  assert.ok(sql.includes("drop function if exists private.auto_cancel_unconfirmed_reservations()"));

  // えすたま予約の詳細メール自動送信は止めない（有効化時刻・cronを触らない）
  assert.equal(sql.includes("cron.schedule("), false);
  assert.equal(sql.includes("detail_email_active_from ="), false);
  assert.equal(sql.includes("dispatch_reservation_detail_emails"), false);
});

test("予約詳細メールの文面に自動キャンセル・1時間前の期限の案内を入れない", async () => {
  const src = await readFile(messagePath, "utf8");
  assert.equal(src.includes("includeAutoCancelNote"), false);
  assert.equal(src.includes("自動でキャンセル"), false);
  assert.equal(src.includes("1時間前までに"), false);
  assert.equal(src.includes("期限までに"), false);
  // 確認ボタン自体の案内は残す
  assert.ok(src.includes("「予約内容を確認しました」ボタンを押してください。"));
});
