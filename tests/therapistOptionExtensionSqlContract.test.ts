import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// セラピストページからオプション・延長を入力するための本番マイグレーションの契約テスト。
// ・延長は option_rates（正本）に登録し、extension_minutes で判定する（画面にハードコードしない）
// ・本人の担当・店舗・当日の予約だけを更新できる
// ・延長は1つまで、出勤時間や他の予約（同じ担当・同じルーム）と重なる延長は親切な日本語で止める
// ・更新で status / customer_email / notes / referral_source を触らない（SMS・詳細メールの誤送信防止）
const migration = readFileSync(
  new URL("../supabase/migrations/20261229100000_therapist_option_extension.sql", import.meta.url),
  "utf8",
);

const functionBody = (startMarker: string, endMarker: string) => {
  const start = migration.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} must exist in the migration`);
  const bodyStart = migration.indexOf("\n", migration.indexOf("as $", start)) + 1;
  const end = migration.indexOf(endMarker, bodyStart);
  assert.ok(end > bodyStart, `${startMarker} must have an end marker`);
  return migration.slice(bodyStart, end);
};

const salesMastersBody = functionBody("create or replace function public.get_therapist_sales_masters(", "$$;");
const dailyBody = functionBody("create function public.get_therapist_daily_reservations(", "$$;");
const updateBody = functionBody("create or replace function public.therapist_update_reservation(", "$$;");
const detailEmailMigration = readFileSync(
  new URL("../supabase/migrations/20261226130000_booking_detail_email_and_unconfirmed_autocancel.sql", import.meta.url),
  "utf8",
);
const smsTriggerMigration = readFileSync(
  new URL("../supabase/migrations/20260928120100_send_sms_internal_secret.sql", import.meta.url),
  "utf8",
);

test("延長20分・延長40分を艶華の option_rates（正本）へ戻し、checkout-only で二重登録しない", () => {
  assert.match(migration, /insert into public\.option_rates/);
  assert.match(migration, /'延長20分', 5000, 3000, 2000, 20, 10/);
  assert.match(migration, /'延長40分', 10000, 6000, 4000, 40, 11/);
  assert.match(migration, /r\.extension_minutes, true, r\.display_order, true/);
  assert.match(migration, /where s\.slug = 'tsuyaka'/);
  assert.match(migration, /on conflict \(store_id, option_name\) do nothing/);
});

test("セラピストのマスタ取得は extension_minutes を正本の option_rates から返す", () => {
  assert.match(salesMastersBody, /'extension_minutes', coalesce\(o\.extension_minutes, 0\)/);
  assert.match(salesMastersBody, /from public\.option_rates o/);
  assert.match(salesMastersBody, /c\.access_token = p_token/);
  assert.match(salesMastersBody, /c\.cast_kind = 'w_group' or c\.name ~ '\[&＆\]'/);
});

test("本日の予約取得に free_service_minutes を足し、本人の当日分だけを返す", () => {
  assert.match(migration, /drop function if exists public\.get_therapist_daily_reservations\(text, date\)/);
  assert.match(migration.slice(migration.indexOf("create function public.get_therapist_daily_reservations(")), /free_service_minutes integer\n\)/);
  assert.match(dailyBody, /r\.free_service_minutes/);
  assert.match(dailyBody, /r\.cast_id = v_cast_id\s+and r\.store_id = v_store_id/);
  assert.match(dailyBody, /r\.status in \('confirmed', 'completed'\)/);
  assert.match(migration, /grant execute on function public\.get_therapist_daily_reservations\(text, date\) to anon, authenticated, service_role/);
});

test("予約編集RPCは本人の担当予約・当日分だけを受け付け、料金は正本から検証する", () => {
  assert.match(updateBody, /c\.access_token = p_token/);
  assert.match(updateBody, /r\.id = p_reservation_id\s+and r\.cast_id = v_cast_id\s+and r\.store_id = v_store_id/);
  assert.match(updateBody, /r\.reservation_date = v_current_business_date/);
  assert.match(updateBody, /r\.status in \('confirmed', 'completed'\)/);
  assert.match(updateBody, /from public\.option_rates o\s+where o\.store_id = v_store_id/);
  assert.match(updateBody, /v_expected_price := v_base_price \+ v_option_price \+ coalesce\(v_nomination_price, 0\)/);
  assert.match(updateBody, /if p_price <> v_expected_price then\s+raise exception 'price does not match store rates'/);
});

test("延長は1つだけ・出勤時間と他の予約（同じ担当・同じルーム）の重なりを親切な日本語で止める", () => {
  assert.match(updateBody, /o\.extension_minutes > 0/);
  assert.match(updateBody, /if v_ext_count > 1 then\s+raise exception '延長は1つだけ選んでください'/);
  assert.match(updateBody, /v_effective_minutes := p_duration \+ v_ext_minutes \+ coalesce\(v_reservation\.free_service_minutes, 0\)/);
  assert.match(updateBody, /raise exception '延長すると出勤時間を過ぎます（シフトの終了は %）'/);
  assert.match(updateBody, /raise exception '延長すると次の予約と重なります（%〜）'/);
  assert.match(updateBody, /raise exception '延長すると同じルーム（%）の予約と重なります（%〜）'/);
  assert.match(updateBody, /private\.business_minutes\(s\.end_time\) <= private\.business_minutes\(s\.start_time\)/);
  assert.match(updateBody, /s\.approval_status = 'approved'/);
  // 他の予約の延長分も含めて重なりを見る
  assert.match(updateBody, /coalesce\(sum\(o\.extension_minutes\), 0\)::integer as ext_min/);
  // 既存の登録間隔（shop_settings.reservation_interval_minutes）を尊重する
  assert.match(updateBody, /ss\.reservation_interval_minutes/);
});

test("オプション・延長の更新では status・メール・メモ・紹介元を更新しない（SMS・詳細メールの誤送信なし）", () => {
  const updateStatement = updateBody.slice(updateBody.indexOf("update public.reservations"), updateBody.indexOf("where id = p_reservation_id;"));
  assert.ok(updateStatement.length > 0);
  assert.match(updateStatement, /options = coalesce\(p_options, array\[\]::text\[\]\)/);
  assert.doesNotMatch(updateStatement, /\bstatus\s*=/);
  assert.doesNotMatch(updateStatement, /\bcustomer_email\s*=/);
  assert.doesNotMatch(updateStatement, /\bnotes\s*=/);
  assert.doesNotMatch(updateStatement, /\breferral_source\s*=/);
  assert.doesNotMatch(updateStatement, /\bcustomer_phone\s*=/);
  assert.doesNotMatch(updateStatement, /\breservation_date\s*=/);
  assert.doesNotMatch(updateStatement, /\bstart_time\s*=/);

  // 詳細メールのトリガーは status / customer_email / notes / referral_source を更新したときだけ動く
  assert.match(detailEmailMigration, /create trigger reservations_send_detail_email[\s\S]*?after insert or update of status, customer_email, notes, referral_source on public\.reservations/i);
  // SMS トリガー本体も status が confirmed のときだけ送り、UPDATE で元から confirmed なら送らない
  assert.match(smsTriggerMigration, /if new\.status <> 'confirmed' then return new; end if;/);
  assert.match(smsTriggerMigration, /if tg_op = 'UPDATE' and old\.status = 'confirmed' then return new; end if;/);
});

test("延長の更新後も未承認の売上報告は取り消し、給与・売上集計に使う価格は更新後の正本で保存する", () => {
  assert.match(updateBody, /delete from public\.daily_sales_records d/);
  assert.match(updateBody, /d\.status = 'pending'/);
  assert.match(updateBody, /price = p_price/);
  assert.match(migration, /grant execute on function public\.therapist_update_reservation\(text, uuid, text, integer, text, text\[\], integer, text\[\], integer, integer, text, text\) to anon, authenticated, service_role/);
});
