import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findEarliestGuideStart,
  formatAvailabilityTime,
  guideIntervalMinutes,
  MIN_GUIDE_INTERVAL_MINUTES,
} from "../src/lib/availability.ts";

const hm = (h: number, m = 0) => h * 60 + m;

test("案内のインターバルは店舗設定が何分でも最低20分になる", () => {
  assert.equal(MIN_GUIDE_INTERVAL_MINUTES, 20);
  assert.equal(guideIntervalMinutes(10), 20);
  assert.equal(guideIntervalMinutes(0), 20);
  assert.equal(guideIntervalMinutes(20), 20);
  assert.equal(guideIntervalMinutes(30), 30);
  assert.equal(guideIntervalMinutes(Number.NaN), 20);
});

test("10分設定でも、21:00終了の60分予約のあとは21:10ではなく21:20から案内する", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(24) }],
    reservations: [{ start: hm(20), duration: 60 }],
    nowMinutes: hm(20),
    isToday: true,
    intervalMinutes: 10,
    minimumDuration: 60,
  });
  assert.equal(start, hm(21, 20));
  assert.equal(formatAvailabilityTime(start!), "21:20");
});

test("店舗設定が20分ならそのまま20分、30分なら30分空ける", () => {
  const base = {
    shifts: [{ start: hm(13), end: hm(24) }],
    reservations: [{ start: hm(20), duration: 60 }],
    nowMinutes: hm(20),
    isToday: true,
    minimumDuration: 60,
  };
  assert.equal(findEarliestGuideStart({ ...base, intervalMinutes: 20 }), hm(21, 20));
  assert.equal(findEarliestGuideStart({ ...base, intervalMinutes: 30 }), hm(21, 30));
});

test("予約が無ければ出勤開始から。今日は現在時刻を10分刻みに切り上げた時刻から", () => {
  const shift = [{ start: hm(13), end: hm(22) }];
  assert.equal(
    findEarliestGuideStart({
      shifts: shift,
      reservations: [],
      nowMinutes: hm(9),
      isToday: true,
      intervalMinutes: 10,
    }),
    hm(13),
  );
  assert.equal(
    findEarliestGuideStart({
      shifts: shift,
      reservations: [],
      nowMinutes: hm(14, 32),
      isToday: true,
      intervalMinutes: 10,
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
      intervalMinutes: 10,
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
    intervalMinutes: 10,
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
    intervalMinutes: 10,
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
    intervalMinutes: 10,
    minimumDuration: 60,
  });
  // 13:00〜16:00（180分）＋案内インターバル20分＝16:20まで塞がるが、17:00終了のシフトには60分入らない → 18:00〜
  assert.equal(start, hm(18));
});

test("深夜跨ぎのシフトでも20分インターバルで案内する", () => {
  const start = findEarliestGuideStart({
    shifts: [{ start: hm(13), end: hm(26) }],
    reservations: [{ start: hm(23), duration: 60 }],
    nowMinutes: hm(23),
    isToday: true,
    intervalMinutes: 10,
    minimumDuration: 60,
  });
  assert.equal(start, hm(24, 20));
  assert.equal(formatAvailabilityTime(start!), "00:20");
});
