import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  DEFAULT_RESERVATION_INTERVAL_MINUTES,
  findNextAvailableStart,
  formatAvailabilityTime,
  isAvailabilitySlotOpen,
} from "../src/lib/availability.ts";

test("一ノ瀬ひなたの22:30開始・110分予約後は20分空けて00:40から案内する", () => {
  const result = findNextAvailableStart({
    shiftStart: 13 * 60 + 30,
    shiftEnd: 26 * 60,
    currentTime: 21 * 60,
    reservations: [
      { start: 20 * 60 + 30, duration: 80 },
      { start: 22 * 60 + 30, duration: 110 },
    ],
    intervalMinutes: DEFAULT_RESERVATION_INTERVAL_MINUTES,
  });

  assert.equal(result, 24 * 60 + 40);
  assert.equal(formatAvailabilityTime(result!), "00:40");
});

test("深夜00:40の枠を30分単位へ丸めず、予約後20分から空ける", () => {
  const reservations = [{ start: 22 * 60 + 30, duration: 110 }];

  assert.equal(
    isAvailabilitySlotOpen({
      slotStart: 24 * 60 + 30,
      duration: 60,
      shiftStart: 13 * 60 + 30,
      shiftEnd: 26 * 60,
      reservations,
      intervalMinutes: 20,
    }),
    false,
  );
  assert.equal(
    isAvailabilitySlotOpen({
      slotStart: 24 * 60 + 40,
      duration: 60,
      shiftStart: 13 * 60 + 30,
      shiftEnd: 26 * 60,
      reservations,
      intervalMinutes: 20,
    }),
    true,
  );
});

test("公開ページは正本（shop_settings）の案内表示用インターバル guide_interval_minutes を読み、30分固定計算を使わない", async () => {
  for (const path of [
    "../src/pages/public/EnkaHome.tsx",
    "../src/pages/public/Schedule.tsx",
    "../src/pages/public/BookingReservation.tsx",
    "../src/pages/public/LiffBooking.tsx",
  ]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.match(source, /eq\(["']store_id["'], storeId\)/);
    assert.doesNotMatch(source, /duration\s*\+\s*30/);
    assert.match(source, /guide_interval_minutes/);
    assert.doesNotMatch(source, /select\(["']reservation_interval_minutes["']\)/);
  }
});

test("店舗設定画面はログイン中の店舗設定だけを取得し、案内表示用インターバルを編集・保存できる", async () => {
  const source = await readFile(
    new URL("../src/pages/Settings.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /eq\('store_id', adminStore!\.id\)/);
  assert.match(source, /guide_interval_minutes/);
  assert.match(source, /案内表示用インターバル/);
  // 正本は設定ダッシュボードの「店舗設定（正本）」タブからも開ける
  const dashboard = await readFile(
    new URL("../src/pages/SettingsDashboard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(dashboard, /<Settings embedded \/>/);
});

// 空き枠（AvailableSlots）は 2026-12-11 に画面ごと削除したので、管理画面で残っているのは予約表の最短案内だけ
// 2026-12-19：最短ご案内時間の表示は、登録用の予約インターバル（10分）ではなく
// 正本の案内表示用インターバル（shop_settings.guide_interval_minutes）を読む
test("管理画面の最短ご案内時間は正本の guide_interval_minutes を読む", async () => {
  const schedule = await readFile(
    new URL("../src/pages/Schedule.tsx", import.meta.url),
    "utf8",
  );
  assert.match(schedule, /findEarliestGuideStart/);
  assert.match(schedule, /select\("business_day_start, reservation_interval_minutes, guide_interval_minutes"\)/);
  assert.match(schedule, /guideIntervalMinutes: guideInterval/);
  // 登録用の予約インターバルをそのまま案内表示に使わない
  assert.doesNotMatch(schedule, /intervalMinutes\s*:\s*intervalMinutes\b/);
});

test("案内表示を使う他の画面・API・Edge Functionも正本の guide_interval_minutes を読む", async () => {
  const sources: Array<[string, RegExp]> = [
    ["../src/lib/xPostContext.ts", /select\("guide_interval_minutes"\)/],
    ["../src/lib/estamaSmsLookup.ts", /select\("guide_interval_minutes"\)/],
    ["../supabase/functions/_shared/receptionFacts.ts", /select\("guide_interval_minutes"\)/],
    ["../server/pickle-ops.ts", /guide_interval_minutes/],
    ["../server/o2-store-availability.ts", /select\("guide_interval_minutes"\)/],
    ["../server/iphone-widgets.ts", /select: "guide_interval_minutes"/],
  ];
  for (const [path, pattern] of sources) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.match(source, pattern, path);
    assert.doesNotMatch(source, /select\("reservation_interval_minutes"\)/, path);
    assert.doesNotMatch(source, /select: "reservation_interval_minutes"/, path);
  }
});

test("予約登録のシステムチェック（DBの原子的予約）は reservation_interval_minutes（10分）のまま", async () => {
  const sql = await readFile(
    new URL("../supabase/migrations/20261207013335_shared_atomic_reservations.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /ss\.reservation_interval_minutes/);
  assert.doesNotMatch(sql, /guide_interval_minutes/);
});
