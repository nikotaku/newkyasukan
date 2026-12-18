import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availabilityDateKeys,
  buildAvailabilityFacts,
  formatBusinessMinutes,
  nowBusinessMinutes,
  openStartRanges,
  type AvailabilityShiftInput,
} from "../supabase/functions/_shared/receptionAvailability.ts";
import {
  formatReceptionFacts,
  guardReservationAvailability,
  isBusinessTimeOpen,
  type ReceptionFacts,
} from "../supabase/functions/_shared/lineAiReception.ts";

const moe: AvailabilityShiftInput = {
  castId: "cast-moe", castName: "白石もえ", date: "2026-12-18",
  startTime: "12:00:00", endTime: "00:00:00",
};

// 2026-12-18 12:41時点の実際の事故（本日14:00から白石もえさん100分→15:00〜110分の先約と重なる）
const incident = buildAvailabilityFacts(
  [moe],
  [{ castId: "cast-moe", date: "2026-12-18", startTime: "15:00:00", duration: 110, freeServiceMinutes: 0 }],
  {
    today: "2026-12-18", nowMinutes: 12 * 60 + 41, intervalMinutes: 10,
    durations: [60, 70, 80, 100, 110],
  },
);

test("先約がある日は、コースの分数ごとに開始できる時刻の範囲が変わる（60分は14:00まで、100分は13:20まで・次は17:00から）", () => {
  assert.equal(incident.length, 1);
  const courses = incident[0].courses!;
  assert.deepEqual(courses["60"], [
    { from: "12:50", to: "14:00" },
    { from: "17:00", to: "23:00" },
  ]);
  assert.deepEqual(courses["80"], [
    { from: "12:50", to: "13:40" },
    { from: "17:00", to: "22:40" },
  ]);
  assert.deepEqual(courses["100"], [
    { from: "12:50", to: "13:20" },
    { from: "17:00", to: "22:20" },
  ]);
  assert.deepEqual(courses["110"], [
    { from: "12:50", to: "13:10" },
    { from: "17:00", to: "22:10" },
  ]);
  assert.equal(incident[0].earliest, "12:50");
  assert.equal(incident[0].start, "12:00");
  assert.equal(incident[0].end, "24:00");
});

test("先の日（12/21）の出勤も入り、予約が無ければ出勤時間いっぱいが空きになる", () => {
  const facts = buildAvailabilityFacts(
    [{ castId: "cast-sena", castName: "望月せな", date: "2026-12-21", startTime: "13:00:00", endTime: "22:00:00" }],
    [],
    { today: "2026-12-18", nowMinutes: 12 * 60 + 41, intervalMinutes: 10, durations: [60, 80, 100] },
  );
  assert.equal(facts.length, 1);
  assert.equal(facts[0].date, "2026-12-21");
  assert.deepEqual(facts[0].courses!["60"], [{ from: "13:00", to: "21:00" }]);
  assert.deepEqual(facts[0].courses!["80"], [{ from: "13:00", to: "20:40" }]);
  assert.deepEqual(facts[0].courses!["100"], [{ from: "13:00", to: "20:20" }]);
});

test("今日〜13日後（14日分）の外は含めない。休憩の時間は空きから外す", () => {
  const dates = availabilityDateKeys("2026-12-18");
  assert.equal(dates.length, 14);
  assert.equal(dates[0], "2026-12-18");
  assert.equal(dates[13], "2026-12-31");
  const facts = buildAvailabilityFacts(
    [
      { ...moe, date: "2026-12-31" },
      { ...moe, date: "2027-01-01" },
      { castId: "cast-a", castName: "休憩あり", date: "2026-12-19", startTime: "12:00:00", endTime: "22:00:00", breakStart: "15:00:00", breakEnd: "16:00:00" },
    ],
    [],
    { today: "2026-12-18", nowMinutes: 12 * 60 + 41, intervalMinutes: 10, durations: [60] },
  );
  assert.deepEqual(facts.map((f) => `${f.date} ${f.name}`), ["2026-12-19 休憩あり", "2026-12-31 白石もえ"]);
  assert.deepEqual(facts[0].courses!["60"], [{ from: "12:00", to: "14:00" }, { from: "16:00", to: "21:00" }]);
});

test("深夜の予約（25:00など）も同じ営業日の予約として塞ぐ", () => {
  const ranges = openStartRanges(
    { startTime: "22:00:00", endTime: "02:00:00" },
    [{ castId: "c", date: "2026-12-18", startTime: "01:00:00", duration: 60 }],
    60,
    { intervalMinutes: 10 },
  );
  assert.deepEqual(ranges, [{ from: "22:00", to: "24:00" }]);
});

test("参照データの空きは分数ごとの範囲で文章になる（3日後の出勤も日付付きで出る）", () => {
  const facts: ReceptionFacts = {
    storeName: "艶華", hours: null, holiday: null, address: null, phone: null, siteUrl: "https://example.jp",
    courses: [{ type: "艶華", minutes: 100, price: 24000 }], options: [], nominations: [],
    shifts: [
      { name: "白石もえ", date: "2026-12-18", start: "12:00:00", end: "00:00:00" },
      { name: "望月せな", date: "2026-12-21", start: "13:00:00", end: "22:00:00" },
    ],
    today: "2026-12-18", now: "12:41", instructions: null, accountLabel: "メイン",
    availability: [
      incident[0],
      { date: "2026-12-21", name: "望月せな", start: "13:00", end: "22:00", earliest: "13:00", courses: { "100": [{ from: "13:00", to: "20:20" }] } },
    ],
    coupons: [], campaigns: [], recruit: null,
  };
  const text = formatReceptionFacts(facts);
  assert.match(text, /・本日 白石もえ 出勤12:00〜24:00: 60分 12:50〜14:00 \/ 17:00〜23:00 ｜ 70分/);
  assert.match(text, /100分 12:50〜13:20 \/ 17:00〜22:20/);
  assert.match(text, /12\/21\(月\) 望月せな 出勤13:00〜22:00: 100分 13:00〜20:20/);
  assert.match(text, /10分刻み/);
  assert.match(text, /空き（12\/18\(金\)〜12\/31\(木\)の出勤日/);
  assert.match(text, /12\/21\(月\)の出勤/); // 「明日12/21(月)」にならない
});

test("取れない時刻・コースを「承ります」と答えたら、実際の空きの文に差し替える", () => {
  const facts = {
    today: "2026-12-18", availability: incident,
  } as unknown as ReceptionFacts;
  const reservation = {
    date: "2026-12-18", time: "14:00", cast: "白石もえ", free: false,
    courseMinutes: 100, course: "100分", name: null, phone: null, note: null,
  };
  const wrong = guardReservationAvailability(facts, reservation, "100分で承ります。オプションは…");
  assert.doesNotMatch(wrong, /承ります/);
  assert.match(wrong, /100分で開始できる時間は 12:50〜13:20 \/ 17:00〜22:20/);
  assert.match(wrong, /12\/18\(金\)/);

  // 60分なら14:00は取れる → そのまま
  const ok60 = "14時から60分で承ります。";
  assert.equal(guardReservationAvailability(facts, { ...reservation, courseMinutes: 60 }, ok60), ok60);
  // 100分でも17:00なら取れる → そのまま
  assert.equal(guardReservationAvailability(facts, { ...reservation, time: "17:00" }, "17時から100分で承ります。"), "17時から100分で承ります。");
  // すでに「難しい」と伝えている返事は尊重する
  const negative = "恐れ入ります。14:00からは100分のご案内が難しいです。17:00以降はいかがでしょうか？";
  assert.equal(guardReservationAvailability(facts, reservation, negative), negative);
  // フリー・名前が違う場合は判定しない
  assert.equal(guardReservationAvailability(facts, { ...reservation, free: true, cast: null }, "100分で承ります。"), "100分で承ります。");
  assert.equal(guardReservationAvailability(facts, { ...reservation, cast: "別の人" }, "100分で承ります。"), "100分で承ります。");
});

test("時刻の判定と表示の細かい決まり", () => {
  assert.equal(formatBusinessMinutes(1440), "24:00");
  assert.equal(formatBusinessMinutes(1470), "24:30");
  assert.equal(nowBusinessMinutes({ date: "2026-12-19", time: "01:20", businessDate: "2026-12-18" }), 25 * 60 + 20);
  assert.equal(nowBusinessMinutes({ date: "2026-12-18", time: "12:41", businessDate: "2026-12-18" }), 12 * 60 + 41);
  const ranges = incident[0].courses!["100"];
  assert.equal(isBusinessTimeOpen(ranges, "14:00"), false);
  assert.equal(isBusinessTimeOpen(ranges, "13:20"), true);
  assert.equal(isBusinessTimeOpen(ranges, "17:00"), true);
  assert.equal(isBusinessTimeOpen(ranges, "22:30"), false);
  assert.equal(isBusinessTimeOpen(ranges, "13:25"), false); // 10分刻みの範囲外（13:20が最後）
  assert.equal(isBusinessTimeOpen(ranges, "25:00"), false); // 営業日いっぱいの夜は範囲外
});
