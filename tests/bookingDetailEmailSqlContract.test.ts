import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const migrationPath = new URL(
  "../supabase/migrations/20261226130000_booking_detail_email_and_unconfirmed_autocancel.sql",
  import.meta.url,
);

async function loadMigration() {
  return readFile(migrationPath, "utf8");
}

function functionBody(sql: string, signature: string) {
  const start = sql.indexOf(signature);
  assert.ok(start >= 0, `関数が見つかりません: ${signature}`);
  const candidates = ["$function$", "$$"].map((marker) => ({ marker, at: sql.indexOf(marker, start) }))
    .filter((candidate) => candidate.at >= 0);
  assert.ok(candidates.length > 0);
  const { marker, at } = candidates.sort((a, b) => a.at - b.at)[0];
  const bodyEnd = sql.indexOf(marker, at + marker.length);
  assert.ok(bodyEnd > at);
  return sql.slice(at, bodyEnd);
}

test("えすたま予約のEメール: 状態の列と自動送信のトリガー・再送cronがある", async () => {
  const sql = await loadMigration();
  for (const column of [
    "booking_email_status",
    "booking_email_sent_at",
    "booking_email_last_error",
    "booking_email_attempt_count",
    "booking_email_last_attempt_at",
  ]) {
    assert.ok(sql.includes(`add column if not exists ${column}`), column);
  }
  assert.ok(sql.includes("create trigger reservations_send_detail_email"));
  assert.ok(sql.includes("after insert or update of status, customer_email, notes, referral_source on public.reservations"));
  assert.ok(sql.includes("functions/v1/send-booking-email"));
  assert.ok(sql.includes("cron.schedule(\n  'reservation-detail-email-dispatch'"));
  assert.ok(sql.includes("private.dispatch_reservation_detail_emails()"));
});

test("えすたま予約のEメール: 有効化より前の予約とメール未入力・過去の予約は送らない", async () => {
  const sql = await loadMigration();
  const trigger = functionBody(sql, "create or replace function public.trg_send_reservation_detail_email()");
  assert.ok(trigger.includes("if new.status <> 'confirmed' then return new;"));
  assert.ok(trigger.includes("if new.store_id <> '404499ab-5350-490f-9608-5814faffda6f' then return new;"));
  assert.ok(trigger.includes("btrim(new.customer_email), '') = ''"));
  assert.ok(trigger.includes("if v_after is null or new.created_at < v_after then return new;"));
  assert.ok(trigger.includes("private.is_estama_reservation(new)"));
  assert.ok(trigger.includes("exception when others then"));

  const dispatch = functionBody(sql, "create or replace function private.dispatch_reservation_detail_emails()");
  assert.ok(dispatch.includes("res.created_at >= v_after"));
  assert.ok(dispatch.includes("res.booking_email_attempt_count < 5"));
  assert.ok(dispatch.includes("res.booking_email_status = 'failed'"));
  assert.ok(dispatch.includes("booking_email_status = 'sending'"));
});

test("自動キャンセル: status=confirmed・未確認・ルームあり・有効化以降・1時間前〜開始前だけが対象", async () => {
  const sql = await loadMigration();
  const body = functionBody(sql, "create or replace function private.auto_cancel_unconfirmed_reservations()");

  assert.ok(body.includes("and res.status = 'confirmed'"));
  assert.ok(body.includes("and res.guide_confirmed_at is null"));
  assert.ok(body.includes("and res.guide_token is not null"));
  assert.ok(body.includes("nullif(btrim(res.room), '') is not null"));
  assert.ok(body.includes("from public.rooms rm"));
  assert.ok(body.includes("rm.store_id = res.store_id and rm.name = res.room"));
  assert.ok(body.includes("and res.created_at >= v_after"));
  // まだ始まっていない・開始まで1時間以内
  assert.ok(body.includes("at time zone 'Asia/Tokyo' > now()"));
  assert.ok(body.includes("at time zone 'Asia/Tokyo' <= now() + interval '1 hour'"));
  // 直前予約の保護（作成から開始まで2時間未満は対象外・作成から30分未満は対象外）
  assert.ok(body.includes(") - res.created_at >= interval '2 hours'"));
  assert.ok(body.includes("and res.created_at <= now() - interval '30 minutes'"));

  // キャンセルは状態の更新だけ（お客様へのSMS・メール送信の呼び出しは入れない）
  assert.ok(body.includes("set status = 'cancelled'"));
  assert.ok(body.includes("cancel_reason = '自動キャンセル：予約1時間前までに詳細確認未完了'"));
  assert.ok(body.includes("cancelled_at = now()"));
  assert.equal(body.includes("send-sms"), false);
  assert.equal(body.includes("send-booking-email"), false);
  assert.equal(body.includes("net.http_post"), false);

  // 更新時も status と guide_confirmed_at を確認する（押された直後を上書きしない）
  assert.ok(body.includes("where id = r.id\n      and status = 'confirmed'\n      and guide_confirmed_at is null"));
});

test("自動キャンセルのcronは5分おき、Eメールの再送cronは毎分", async () => {
  const sql = await loadMigration();
  assert.ok(sql.includes("'reservation-unconfirmed-autocancel',\n  '2-57/5 * * * *'"));
  assert.ok(sql.includes("'reservation-detail-email-dispatch',\n  '* * * * *'"));
  assert.ok(sql.includes("add column if not exists cancel_reason text"));
  assert.ok(sql.includes("add column if not exists cancelled_at timestamptz"));
});
