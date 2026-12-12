import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// エステ魂の在庫表示用に用意したダミーキャスト（casts.is_estama_dummy = true）は、
// 一般のお客様が使うHP・出勤表・セラピスト一覧・Web予約フォームには出さない。
// 管理画面（月次シフト・スタッフ管理・予約一覧）とエステ魂への同期では今まで通り扱う。

const publicSources: Array<[string, RegExp]> = [
  ["src/pages/public/Casts.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/Home.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/EnkaHome.tsx", /\.eq\("casts\.is_estama_dummy", false\)/],
  ["src/pages/public/Schedule.tsx", /casts \(name, photo, type, status, age, height, cup_size, tags, message, x_account, title_badge_id, is_active, is_visible, is_estama_dummy\)/],
  ["src/pages/public/CastDetail.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/CastDiary.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/Voice.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/LiffBooking.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/BookingReservation.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/pages/public/CastBooking.tsx", /\.eq\("is_estama_dummy", false\)/],
  ["src/components/public/WeeklyScheduleWidget.tsx", /is_estama_dummy/],
];

for (const [path, pattern] of publicSources) {
  test(`${path} はダミーキャストを公開向けの取得から除外する`, async () => {
    assert.match(await readFile(path, "utf8"), pattern);
  });
}

test("シフトから組み立てる公開画面は、埋め込みの casts に is_estama_dummy を足して除外する", async () => {
  for (const path of [
    "src/pages/public/Home.tsx",
    "src/pages/public/EnkaHome.tsx",
    "src/pages/public/Schedule.tsx",
    "src/components/public/WeeklyScheduleWidget.tsx",
  ]) {
    const source = await readFile(path, "utf8");
    assert.match(source, /is_estama_dummy/, `${path} の casts 埋め込み`);
    assert.match(
      source,
      /casts\?\.is_estama_dummy|casts\.is_estama_dummy/,
      `${path} の除外判定`,
    );
  }
});

test("Web予約フォームは送信時にもダミーキャストを受け付けない", async () => {
  const webForm = await readFile("src/pages/public/BookingReservation.tsx", "utf8");
  assert.equal(
    (webForm.match(/\.eq\("is_estama_dummy", false\)/g) ?? []).length >= 2,
    true,
    "一覧の取得と送信前の確認の両方で除外する",
  );
  const castForm = await readFile("src/pages/public/CastBooking.tsx", "utf8");
  assert.equal(
    (castForm.match(/\.eq\("is_estama_dummy", false\)/g) ?? []).length >= 3,
    true,
    "直URLの照合・短縮URLの照合・送信前の確認で除外する",
  );
});

test("本日の出勤（公開API）とLIFFの予約可否もダミーキャストを除外する", async () => {
  const widgets = await readFile("server/iphone-widgets.ts", "utf8");
  assert.match(widgets, /"casts\.is_estama_dummy": "eq\.false"/);
  const liff = await readFile("supabase/functions/liff-reservation/index.ts", "utf8");
  assert.match(liff, /is_estama_dummy: "eq\.false"/);
});

test("管理画面はダミーキャストを今まで通り表示・設定できる", async () => {
  const monthlyShift = await readFile("src/pages/MonthlyShift.tsx", "utf8");
  assert.match(monthlyShift, /is_estama_dummy/);
  assert.doesNotMatch(monthlyShift, /\.eq\("is_estama_dummy", false\)/);
});

test("DBは匿名にダミー判定列だけを開け、公開フォームからのダミー宛て予約を拒否する", async () => {
  const sql = await readFile(
    "supabase/migrations/20261213100000_hide_estama_dummy_casts_from_public.sql",
    "utf8",
  );
  assert.match(sql, /grant select \(is_estama_dummy\) on table public\.casts to anon/);
  assert.match(sql, /before insert on public\.reservations/);
  assert.match(sql, /'web_form', 'cast_form', 'line_liff'/);
  assert.match(sql, /このセラピストはネット予約を受け付けていません/);
});
