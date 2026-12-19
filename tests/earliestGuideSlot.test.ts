import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_GUIDE_INTERVAL_MINUTES,
  findEarliestGuideStart,
  findNextAvailableStart,
  formatAvailabilityTime,
  guideIntervalMinutes,
  isAvailabilitySlotOpen,
} from "../src/lib/availability.ts";

const hm = (h: number, m = 0) => h * 60 + m;

test("案内表示用インターバルは正本の値に追従し、未設定・不正値は既定の20分", () => {
  assert.equal(DEFAULT_GUIDE_INTERVAL_MINUTES, 20);
  assert.equal(guideIntervalMinutes(undefined), 20);
  assert.equal(guideIntervalMinutes(null), 20);
  assert.equal(guideIntervalMinutes(Number.NaN), 20);
  assert.equal(guideIntervalMinutes(-5), 20);
  assert.equal(guideIntervalMinutes(10), 10);
  assert.equal(guideIntervalMinutes(20), 20);
  assert.equal(guideIntervalMinutes(30), 30);
});

test("正本が20分なら、21:00終了の60分予約のあとは21:20から案内する", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(24) }],
    reservations: [{ start: hm(20), duration: 60 }],
    nowMinutes: hm(20),
    isToday: true,
    guideIntervalMinutes: 20,
    minimumDuration: 60,
  });
  assert.equal(start, hm(21, 20));
  assert.equal(formatAvailabilityTime(start!), "21:20");
});

test("正本の値を変えると案内時間も追従する（30分なら21:30、10分なら21:10）", () => {
  const base = {
    shifts: [{ start: hm(13), end: hm(24) }],
    reservations: [{ start: hm(20), duration: 60 }],
    nowMinutes: hm(20),
    isToday: true,
    minimumDuration: 60,
  };
  assert.equal(findEarliestGuideStart({ ...base, guideIntervalMinutes: 30 }), hm(21, 30));
  assert.equal(findEarliestGuideStart({ ...base, guideIntervalMinutes: 10 }), hm(21, 10));
  assert.equal(findEarliestGuideStart({ ...base, guideIntervalMinutes: null }), hm(21, 20));
});

test("案内表示用インターバルを省略したときも既定20分で案内する", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(24) }],
    reservations: [{ start: hm(20), duration: 60 }],
    nowMinutes: hm(20),
    isToday: true,
    minimumDuration: 60,
  });
  assert.equal(start, hm(21, 20));
});

test("システム上の予約登録チェックは10分のまま（案内表示用の20分とは別）", () => {
  const reservations = [{ start: hm(20), duration: 60 }];
  // 予約の登録・編集チェックに使う findNextAvailableStart / isAvailabilitySlotOpen は
  // 店舗設定の reservation_interval_minutes（10分）をそのまま使う
  const next = findNextAvailableStart({
    shiftStart: hm(13),
    shiftEnd: hm(24),
    currentTime: hm(20),
    reservations,
    intervalMinutes: 10,
    minimumDuration: 60,
  });
  assert.equal(next, hm(21, 10));
  assert.equal(
    isAvailabilitySlotOpen({
      slotStart: hm(21, 10),
      duration: 60,
      shiftStart: hm(13),
      shiftEnd: hm(24),
      reservations,
      intervalMinutes: 10,
    }),
    true,
  );
  // 案内表示用の20分では21:10は空いていない
  assert.equal(
    isAvailabilitySlotOpen({
      slotStart: hm(21, 10),
      duration: 60,
      shiftStart: hm(13),
      shiftEnd: hm(24),
      reservations,
      intervalMinutes: 20,
    }),
    false,
  );
});

test("予約が無ければ出勤開始から。今日は現在時刻を10分刻みに切り上げた時刻から", () => {
  const shift = [{ start: hm(13), end: hm(22) }];
  assert.equal(
    findEarliestGuideStart({
      shifts: shift,
      reservations: [],
      nowMinutes: hm(9),
      isToday: true,
      guideIntervalMinutes: 20,
    }),
    hm(13),
  );
  assert.equal(
    findEarliestGuideStart({
      shifts: shift,
      reservations: [],
      nowMinutes: hm(14, 32),
      isToday: true,
      guideIntervalMinutes: 20,
    }),
    hm(14, 40),
  );
  // 別の日は現在時刻を見ずに出勤開始から
  assert.equal(
    findEarliestGuideStart({
      shifts: shift,
      reservations: [],
      nowMinutes: hm(14, 32),
      isToday: false,
      guideIntervalMinutes: 20,
    }),
    hm(13),
  );
});

test("中休みは飛ばし、休憩明けから案内する", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(22), breaks: [{ start: hm(15), end: hm(16) }] }],
    reservations: [],
    nowMinutes: hm(14, 30),
    isToday: true,
    guideIntervalMinutes: 20,
    minimumDuration: 60,
  });
  assert.equal(start, hm(16));
});

test("残り時間に目安コースが入らなければ null（受付終了）", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(21) }],
    reservations: [{ start: hm(19), duration: 60 }],
    nowMinutes: hm(19),
    isToday: true,
    guideIntervalMinutes: 20,
    minimumDuration: 60,
  });
  assert.equal(start, null);
});

test("最初の出勤が埋まっていれば次の出勤から探す", () => {
  const start = findEarliestGuideStart({
    shifts: [
      { start: hm(13), end: hm(17) },
      { start: hm(18), end: hm(23) },
    ],
    reservations: [{ start: hm(13), duration: 180 }],
    nowMinutes: hm(10),
    isToday: true,
    guideIntervalMinutes: 20,
    minimumDuration: 60,
  });
  // 13:00〜16:00（180分）＋案内インターバル20分＝16:20まで塞がるが、17:00終了のシフトには60分入らない → 18:00〜
  assert.equal(start, hm(18));
});

test("深夜跨ぎのシフトでも案内表示用インターバルで案内する", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(26) }],
    reservations: [{ start: hm(23), duration: 60 }],
    nowMinutes: hm(23),
    isToday: true,
    guideIntervalMinutes: 20,
    minimumDuration: 60,
  });
  assert.equal(start, hm(24, 20));
  assert.equal(formatAvailabilityTime(start!), "00:20");
});
