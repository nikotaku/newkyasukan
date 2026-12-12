import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// エステ魂の在庫表示用に用意したダミーキャスト（casts.is_estama_dummy = true）は、
// HPのプロフィールとしては今まで通り表示する（一覧・詳細・写メ日記・口コミ・トップの新着/バナー）。
// ただし次の2点だけは一般のお客様向けに出さない。
//   1. 出勤（出勤スケジュール・本日の出勤・週間ウィジェット・公開API）
//   2. Web予約（予約フォーム・セラピスト専用フォーム・LINE LIFF）
// 管理画面（月次シフト・スタッフ管理・予約一覧）とエステ魂への同期では今まで通り扱う。

const attendanceSources: Array<[string, RegExp]> = [
  ["src/pages/public/Schedule.tsx", /!sh\.casts\?\.is_estama_dummy|casts \(name, photo, type, status, age, height, cup_size, tags, message, x_account, title_badge_id, is_active, is_visible, is_estama_dummy\)/],
  ["src/pages/public/Home.tsx", /casts\?\.is_estama_dummy/],
  ["src/pages/public/EnkaHome.tsx", /s\.casts\?\.is_estama_dummy/],
  ["src/components/public/WeeklyScheduleWidget.tsx", /sh\.casts\?\.is_estama_dummy/],
];

for (const [path, pattern] of attendanceSources) {
  test(`${path} は出勤表示からダミーキャストを除外する`, async () => {
    const source = await readFile(path, "utf8");
    assert.match(source, /is_estama_dummy/, `${path} の casts 埋め込み`);
    assert.match(source, pattern, `${path} の除外判定`);
  });
}

test("シフトから組み立てる出勤表示は、埋め込みの casts に is_estama_dummy を足して除外する", async () => {
  const schedule = await readFile("src/pages/public/Schedule.tsx", "utf8");
  assert.match(schedule, /is_active, is_visible, is_estama_dummy\)/);
  const home = await readFile("src/pages/public/Home.tsx", "utf8");
  assert.match(home, /title_badge_id, is_active, is_visible, is_estama_dummy\)/);
  const enkaHome = await readFile("src/pages/public/EnkaHome.tsx", "utf8");
  assert.match(enkaHome, /is_active, is_visible, is_estama_dummy, join_date/);
});

const bookingSources = [
  "src/pages/public/BookingReservation.tsx",
  "src/pages/public/CastBooking.tsx",
  "src/pages/public/LiffBooking.tsx",
];

for (const path of bookingSources) {
  test(`${path} はWeb予約の選択肢・送信からダミーキャストを除外する`, async () => {
    assert.match(await readFile(path, "utf8"), /\.eq\("is_estama_dummy", false\)/);
  });
}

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

test("セラピスト詳細はダミーでもページを出し、Web予約ボタンだけを外す", async () => {
  const detail = await readFile("src/pages/public/CastDetail.tsx", "utf8");
  assert.doesNotMatch(
    detail,
    /\.eq\("is_estama_dummy", false\)/,
    "詳細ページ自体は表示する（見つかりませんにしない）",
  );
  assert.match(detail, /is_estama_dummy/, "ダミー判定列を取得する");
  assert.match(detail, /現在ネット予約は受け付けておりません/);
});

test("HPのプロフィール紹介（一覧・写メ日記・口コミ・新着）はダミーキャストを表示したままにする", async () => {
  for (const path of [
    "src/pages/public/Casts.tsx",
    "src/pages/public/CastDetail.tsx",
    "src/pages/public/CastDiary.tsx",
    "src/pages/public/Voice.tsx",
  ]) {
    assert.doesNotMatch(
      await readFile(path, "utf8"),
      /\.eq\("is_estama_dummy", false\)/,
      `${path} はダミーキャストを除外しない`,
    );
  }
  const enkaHome = await readFile("src/pages/public/EnkaHome.tsx", "utf8");
  assert.doesNotMatch(enkaHome, /\.eq\("casts\.is_estama_dummy", false\)/, "写メ日記タブ");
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
