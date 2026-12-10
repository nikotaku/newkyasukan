import assert from "node:assert/strict";
import test from "node:test";

import {
  activeShiftsOn,
  buildChangePayload,
  buildSubmitPayload,
  businessDateOf,
  calendarCounts,
  canChangeShift,
  canSubmitDay,
  monthGrid,
  parseMonth,
  reservationsOnBusinessDay,
  shiftMonth,
  type CalendarShift,
} from "../src/lib/shiftCalendar.ts";

const shift = (date: string, approval: string, start = "12:00:00", end = "00:00:00", id = `s-${date}-${approval}`): CalendarShift => ({
  id, shift_date: date, start_time: start, end_time: end, room: null, notes: null, approval_status: approval, approval_comment: null,
});

test("営業日は日本時間の朝6時で切り替わる", () => {
  assert.equal(businessDateOf(Date.parse("2026-12-14T20:59:00Z")), "2026-12-14"); // 12/15 5:59 JST
  assert.equal(businessDateOf(Date.parse("2026-12-14T21:00:00Z")), "2026-12-15"); // 12/15 6:00 JST
});

test("月のマス：1日の曜日の分だけ空けて、月末まで", () => {
  const dec = monthGrid(2026, 12);
  assert.equal(dec.leading, 2); // 2026-12-01 は火曜
  assert.equal(dec.dates.length, 31);
  assert.equal(dec.dates[0], "2026-12-01");
  assert.equal(dec.dates[30], "2026-12-31");
  assert.equal(monthGrid(2028, 2).dates.length, 29);
  assert.deepEqual(shiftMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftMonth(2026, 1, -1), { year: 2025, month: 12 });
  assert.deepEqual(parseMonth("2026-12"), { year: 2026, month: 12 });
  assert.deepEqual(parseMonth("2026-12-14"), { year: 2026, month: 12 });
  assert.equal(parseMonth("2026-13"), null);
  assert.equal(parseMonth(""), null);
});

test("出せる日・変えられる出勤", () => {
  const shifts = [shift("2026-12-14", "approved"), shift("2026-12-15", "rejected"), shift("2026-12-16", "pending")];
  assert.equal(canSubmitDay("2026-12-13", "2026-12-14", shifts), false, "過ぎた日");
  assert.equal(canSubmitDay("2026-12-14", "2026-12-14", shifts), false, "確定のある日");
  assert.equal(canSubmitDay("2026-12-15", "2026-12-14", shifts), true, "却下だけの日は出し直せる");
  assert.equal(canSubmitDay("2026-12-16", "2026-12-14", shifts), false, "承認待ちの日");
  assert.equal(canSubmitDay("2026-12-17", "2026-12-14", shifts), true);
  assert.equal(canChangeShift(shifts[0], "2026-12-14"), true);
  assert.equal(canChangeShift(shifts[0], "2026-12-15"), false, "過ぎた日");
  assert.equal(canChangeShift(shifts[1], "2026-12-14"), false, "却下");
  assert.deepEqual(activeShiftsOn("2026-12-15", shifts), []);
  assert.deepEqual(calendarCounts(shifts), { approved: 1, pending: 1 });
});

test("時間の変更：変わっていない日は送らない・申請中を同じ時間に戻すと取り下げ", () => {
  const base = { currentStart: "12:00", currentEnd: "22:00", hasPending: false };
  const result = buildChangePayload([
    { shiftId: "b", date: "2026-12-19", ...base, start: "12:00", end: "00:00" },
    { shiftId: "a", date: "2026-12-14", ...base, start: "12:00", end: "00:00" },
    { shiftId: "c", date: "2026-12-21", ...base, start: "12:00", end: "22:00" },
    { shiftId: "d", date: "2026-12-23", ...base, hasPending: true, start: "12:00", end: "22:00" },
  ]);
  assert.ok(result.ok);
  assert.deepEqual(result.changes.map((c) => c.shift_id), ["a", "b", "d"]);
  assert.equal(result.changes[0].end_time, "00:00");

  const none = buildChangePayload([{ shiftId: "a", date: "2026-12-14", ...base, start: "12:00", end: "22:00" }]);
  assert.equal(none.ok, false);
  const bad = buildChangePayload([{ shiftId: "a", date: "2026-12-14", ...base, start: "22:00", end: "12:00" }]);
  assert.ok(!bad.ok && bad.error.startsWith("12/14："));
});

test("出勤の提出：日付順・時間の確認", () => {
  const result = buildSubmitPayload([
    { date: "2026-12-20", start: "13:00", end: "01:00" },
    { date: "2026-12-18", start: "12:00", end: "00:00" },
  ]);
  assert.ok(result.ok);
  assert.deepEqual(result.shifts, [
    { shift_date: "2026-12-18", start_time: "12:00", end_time: "00:00" },
    { shift_date: "2026-12-20", start_time: "13:00", end_time: "01:00" },
  ]);
  assert.equal(buildSubmitPayload([]).ok, false);
  const bad = buildSubmitPayload([{ date: "2026-12-18", start: "00:00", end: "23:00" }]);
  assert.ok(!bad.ok && bad.error.startsWith("12/18："));
});

test("その営業日の予約（朝6時より前は前日の営業日）", () => {
  const reservations = [
    { id: "1", reservation_date: "2026-12-14", start_time: "20:00:00" },
    { id: "2", reservation_date: "2026-12-15", start_time: "00:30:00" },
    { id: "3", reservation_date: "2026-12-14", start_time: "01:00:00" },
    { id: "4", reservation_date: "2026-12-14", start_time: "13:00:00" },
  ];
  assert.deepEqual(reservationsOnBusinessDay("2026-12-14", reservations).map((r) => r.id), ["4", "1", "2"]);
  assert.deepEqual(reservationsOnBusinessDay("2026-12-13", reservations).map((r) => r.id), ["3"]);
});
